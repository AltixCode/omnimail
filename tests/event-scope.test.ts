import test from "node:test";
import assert from "node:assert/strict";
import { createEventGate, shouldDeliverEvent, type SubscriberScope } from "../src/server/event-scope";
import type { StreamEvent } from "../src/server/event-bus";

function ev(type: StreamEvent["type"], data: any): StreamEvent {
  return { type, data, timestamp: new Date().toISOString() };
}

const scope: SubscriberScope = {
  userId: "u1",
  allAccountIds: new Set(["acc-on", "acc-off"]),
  activeAccountIds: new Set(["acc-on"]),
  folderAccount: new Map([
    ["f-on", "acc-on"],
    ["f-off", "acc-off"],
  ]),
  calendarAccount: new Map([["cal-on", "acc-on"]]),
};

test("events for another user's account are never delivered", () => {
  assert.equal(shouldDeliverEvent(ev("new-message", { accountId: "someone-else", message: {} }), scope), false);
  assert.equal(shouldDeliverEvent(ev("folder-updated", { folderId: "someone-elses-folder" }), scope), false);
  assert.equal(shouldDeliverEvent(ev("calendar-updated", { calendarId: "cal-x" }), scope), false);
});

test("new mail from a disabled account is not delivered", () => {
  assert.equal(shouldDeliverEvent(ev("new-message", { accountId: "acc-off", message: {} }), scope), false);
  assert.equal(shouldDeliverEvent(ev("new-message", { accountId: "acc-on", message: {} }), scope), true);
});

test("folder- and calendar-only events are resolved to their owning account", () => {
  assert.equal(shouldDeliverEvent(ev("folder-updated", { folderId: "f-on", unreadCount: 1 }), scope), true);
  assert.equal(shouldDeliverEvent(ev("message-deleted", { id: "m", folderId: "f-on" }), scope), true);
  assert.equal(shouldDeliverEvent(ev("calendar-updated", { calendarId: "cal-on" }), scope), true);
});

test("non-mail events of a disabled account still reach its owner (status, deletes)", () => {
  assert.equal(shouldDeliverEvent(ev("sync-status", { accountId: "acc-off", status: "idle" }), scope), true);
  assert.equal(shouldDeliverEvent(ev("message-deleted", { id: "m", folderId: "f-off" }), scope), true);
});

test("events with no owner at all are dropped, except heartbeats and the owner's own account changes", () => {
  assert.equal(shouldDeliverEvent(ev("folder-updated", { unreadCount: 3 }), scope), false);
  assert.equal(shouldDeliverEvent(ev("heartbeat", {}), scope), true);
  assert.equal(shouldDeliverEvent(ev("accounts-changed", { userId: "u1" }), scope), true);
  assert.equal(shouldDeliverEvent(ev("accounts-changed", { userId: "u2" }), scope), false);
});

test("the gate reloads its scope when an unknown folder appears, then decides", async () => {
  let loads = 0;
  let current: SubscriberScope = { ...scope, folderAccount: new Map() };
  const gate = createEventGate("u1", async () => {
    loads++;
    return current;
  }, { minReloadIntervalMs: 0 });
  await gate.ready;
  assert.equal(loads, 1);
  current = scope;
  assert.equal(await gate.allow(ev("folder-updated", { folderId: "f-on" })), true);
  assert.equal(loads, 2);
});

test("the gate reloads after its owner changes accounts, so disabling takes effect at once", async () => {
  let current: SubscriberScope = { ...scope, activeAccountIds: new Set(["acc-on", "acc-off"]) };
  const gate = createEventGate("u1", async () => current, { minReloadIntervalMs: 0 });
  await gate.ready;
  assert.equal(await gate.allow(ev("new-message", { accountId: "acc-off", message: {} })), true);
  current = scope; // acc-off disabled
  assert.equal(await gate.allow(ev("accounts-changed", { userId: "u1" })), true);
  assert.equal(await gate.allow(ev("new-message", { accountId: "acc-off", message: {} })), false);
});
