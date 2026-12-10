import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

/** Runs public/sw.js against a fake service worker scope and clicks one notification. */
async function click(action: string, { ok = true, windows = 1 } = {}) {
  const listeners: Record<string, (e: unknown) => void> = {};
  const calls = { fetch: [] as [string, RequestInit][], posted: [] as unknown[], opened: [] as string[], shown: [] as string[] };
  const client = { postMessage: (m: unknown) => calls.posted.push(m), focus: async () => {} };
  const scope = {
    addEventListener: (type: string, fn: (e: unknown) => void) => (listeners[type] = fn),
    registration: { showNotification: async (title: string) => void calls.shown.push(title) },
    clients: {
      matchAll: async () => (windows ? [client] : []),
      openWindow: async (url: string) => void calls.opened.push(url),
    },
  };
  vm.runInNewContext(readFileSync(new URL("../public/sw.js", import.meta.url), "utf8"), {
    self: scope,
    fetch: async (url: string, init: RequestInit) => {
      calls.fetch.push([url, init]);
      return { ok };
    },
  });
  let work: Promise<unknown> = Promise.resolve();
  listeners.notificationclick({
    action,
    notification: { close() {}, data: { messageId: "m1", url: "/?msg=m1" } },
    waitUntil: (p: Promise<unknown>) => (work = p),
  });
  await work;
  return calls;
}

test("an action button changes the message without opening the app", async () => {
  for (const action of ["mark-read", "archive", "trash"]) {
    const calls = await click(action);
    assert.equal(calls.fetch[0][0], "/api/messages/batch");
    assert.deepEqual(JSON.parse(String(calls.fetch[0][1].body)), { messageIds: ["m1"], action });
    assert.equal(calls.posted.length + calls.opened.length, 0);
  }
});

test("a failed action says so", async () => {
  const calls = await click("archive", { ok: false });
  assert.equal(calls.shown.length, 1);
});

test("clicking the notification opens the message in the open tab, or a new one", async () => {
  const focused = await click("");
  assert.deepEqual(JSON.parse(JSON.stringify(focused.posted)), [{ type: "notification-open", url: "/?msg=m1" }]);
  assert.equal(focused.fetch.length, 0);
  assert.deepEqual((await click("", { windows: 0 })).opened, ["/?msg=m1"]);
});
