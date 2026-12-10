import test from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import prisma from "../src/lib/db";
import { createSessionToken, COOKIE_NAME } from "../src/lib/session-token";
import { createFixture } from "./helpers/fixtures";
import * as preferencesRoute from "../src/app/api/settings/preferences/route";
import * as sendRoute from "../src/app/api/messages/send/route";
import * as undoRoute from "../src/app/api/messages/scheduled/[id]/undo/route";
import * as scheduledRoute from "../src/app/api/messages/scheduled/[id]/route";
import * as batchRoute from "../src/app/api/messages/batch/route";
import * as listRoute from "../src/app/api/messages/route";
import * as detailRoute from "../src/app/api/messages/[id]/route";
import * as accountRoute from "../src/app/api/accounts/[id]/route";
import { wakeSnoozedMessages } from "../src/server/snooze";
import * as syncRoute from "../src/app/api/sync/route";
import caldavWorker from "../src/server/caldav-worker";

const FOLDERS = [
  { name: "INBOX", path: "INBOX", specialUse: "\\Inbox" },
  { name: "Trash", path: "Trash", specialUse: "\\Trash" },
];

async function setup(tag: string) {
  const fx = await createFixture({ tag, folders: FOLDERS, syncActive: true });
  let uid = 1;
  const cookie = { cookie: `${COOKIE_NAME}=${createSessionToken(fx.user.id)}` };
  const req = (path: string, method = "GET", body?: unknown) =>
    new NextRequest(`http://localhost${path}`, {
      method,
      headers: { ...cookie, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const add = (folder: number, subject: string, extra: Record<string, unknown> = {}) =>
    prisma.message.create({
      data: {
        accountId: fx.account.id,
        folderId: fx.folders[folder]!.id,
        uid: uid++,
        fromAddress: "x@example.test",
        toAddresses: "[]",
        subject,
        date: new Date(),
        ...extra,
      },
    });
  const list = async (view: string) => {
    const res = await listRoute.GET(req(`/api/messages?view=${view}&accountId=${fx.account.id}`));
    const body = await res.json();
    return body.messages.map((m: { subject: string }) => m.subject).sort() as string[];
  };
  const params = (id: string) => ({ params: Promise.resolve({ id }) });
  return { fx, req, add, list, params };
}

test("preferences are saved per user and need a session", async () => {
  const { fx, req } = await setup("prefs");
  try {
    const put = await preferencesRoute.PUT(
      req("/api/settings/preferences", "PUT", { swipeLeft: "star", undoSendSeconds: 20 }),
    );
    assert.equal(put.status, 200);
    const get = await (await preferencesRoute.GET(req("/api/settings/preferences"))).json();
    assert.equal(get.preferences.swipeLeft, "star");
    assert.equal(get.preferences.undoSendSeconds, 20);
    const anon = await preferencesRoute.GET(new NextRequest("http://localhost/api/settings/preferences"));
    assert.equal(anon.status, 401);
  } finally {
    await fx.cleanup();
  }
});

test("a delayed send can be undone into a draft with its attachments", async () => {
  const { fx, req, params } = await setup("undo");
  try {
    const send = await sendRoute.POST(
      req("/api/messages/send", "POST", {
        accountId: fx.account.id,
        to: ["friend@example.test"],
        subject: "Hold on",
        bodyText: "wait",
        attachments: [{ filename: "a.txt", contentType: "text/plain", content: "aGk=" }],
        delaySeconds: 30,
        clientSendId: crypto.randomUUID(),
      }),
    );
    const sent = await send.json();
    assert.equal(send.status, 200);
    assert.equal(sent.undoable, true);
    const row = await prisma.scheduledEmail.findUnique({ where: { id: sent.scheduledId } });
    assert.equal(row?.status, "pending");
    assert.ok(row!.scheduledAt.getTime() > Date.now() + 20_000);

    const undo = await undoRoute.POST(
      req(`/api/messages/scheduled/${sent.scheduledId}/undo`, "POST"),
      params(sent.scheduledId),
    );
    const undone = await undo.json();
    assert.equal(undo.status, 200);
    assert.equal(await prisma.scheduledEmail.count({ where: { id: sent.scheduledId } }), 0);
    const draft = await prisma.message.findUnique({
      where: { id: undone.draftId },
      include: { attachments: true },
    });
    assert.equal(draft?.subject, "Hold on");
    assert.equal(draft?.attachments[0]?.dataBase64, "aGk=");
  } finally {
    await fx.cleanup();
  }
});

test("an email already being sent cannot be cancelled or undone", async () => {
  const { fx, req, params } = await setup("sending");
  try {
    const row = await prisma.scheduledEmail.create({
      data: {
        userId: fx.user.id,
        accountId: fx.account.id,
        toAddresses: "[]",
        subject: "Going out",
        scheduledAt: new Date(),
        timezone: "UTC",
        status: "sending",
      },
    });
    const del = await scheduledRoute.DELETE(req("/x", "DELETE"), params(row.id));
    assert.equal(del.status, 409);
    const undo = await undoRoute.POST(req("/x", "POST"), params(row.id));
    assert.equal(undo.status, 409);
    assert.equal(await prisma.scheduledEmail.count({ where: { id: row.id } }), 1);
  } finally {
    await fx.cleanup();
  }
});

test("forwarded attachments are copied from the original on the server", async () => {
  const { fx, req, add } = await setup("forward");
  const other = await setup("forward-other");
  try {
    const original = await add(0, "Report", {
      attachments: { create: [{ filename: "r.pdf", contentType: "application/pdf", size: 3, dataBase64: "cGRm" }] },
    });
    const source = await prisma.attachment.findFirstOrThrow({ where: { messageId: original.id } });
    const body = {
      accountId: fx.account.id,
      to: ["boss@example.test"],
      subject: "Fwd: Report",
      attachments: [{ filename: "r.pdf", contentType: "application/pdf", sourceAttachmentId: source.id }],
      delaySeconds: 30,
    };
    const res = await (await sendRoute.POST(req("/api/messages/send", "POST", body))).json();
    const stored = await prisma.scheduledAttachment.findFirst({ where: { scheduledEmailId: res.scheduledId } });
    assert.equal(stored?.dataBase64, "cGRm");

    // Someone else's attachment id must not be readable this way.
    const theirs = await other.req("/api/messages/send", "POST", { ...body, accountId: other.fx.account.id });
    const denied = await sendRoute.POST(theirs);
    assert.equal(denied.status, 400);
  } finally {
    await fx.cleanup();
    await other.fx.cleanup();
  }
});

test("snoozed mail leaves the inbox and comes back unread", async () => {
  const { fx, req, add, list } = await setup("snooze");
  try {
    const msg = await add(0, "Later", { isRead: true });
    await add(0, "Now");
    const until = new Date(Date.now() + 3600_000).toISOString();
    const res = await batchRoute.POST(
      req("/api/messages/batch", "POST", { messageIds: [msg.id], action: "snooze", until }),
    );
    assert.equal(res.status, 200);
    assert.deepEqual(await list("inbox"), ["Now"]);
    assert.deepEqual(await list("snoozed"), ["Later"]);

    await wakeSnoozedMessages(new Date(Date.now() + 7200_000));
    assert.deepEqual(await list("inbox"), ["Later", "Now"]);
    const woken = await prisma.message.findUnique({ where: { id: msg.id } });
    assert.equal(woken?.isRead, false);
    assert.equal(woken?.snoozedUntil, null);

    const past = await batchRoute.POST(
      req("/api/messages/batch", "POST", { messageIds: [msg.id], action: "snooze", until: "2000-01-01T00:00:00Z" }),
    );
    assert.equal(past.status, 400);
  } finally {
    await fx.cleanup();
  }
});

test("a whole view can be marked read, and only trash or spam emptied", async () => {
  const { fx, req, add } = await setup("bulk");
  try {
    await add(0, "one");
    await add(0, "two");
    await add(1, "junk");
    const call = (body: unknown) => batchRoute.POST(req("/api/messages/batch", "POST", body));
    const read = await (await call({ action: "mark-read", view: "inbox", accountId: fx.account.id })).json();
    assert.equal(read.count, 2);
    assert.equal((await call({ action: "delete", view: "inbox", accountId: fx.account.id })).status, 400);
    const emptied = await (await call({ action: "delete", view: "trash", accountId: fx.account.id })).json();
    assert.equal(emptied.count, 1);
    assert.equal(await prisma.message.count({ where: { accountId: fx.account.id } }), 2);
  } finally {
    await fx.cleanup();
  }
});

test("detail exposes the unsubscribe link", async () => {
  const { fx, req, add, params } = await setup("unsub");
  try {
    const msg = await add(0, "News", {
      rawHeaders: JSON.stringify([
        { key: "list-unsubscribe", line: "List-Unsubscribe: <https://list.example/u/1>" },
      ]),
    });
    const body = await (await detailRoute.GET(req(`/api/messages/${msg.id}`), params(msg.id))).json();
    assert.deepEqual(body.message.unsubscribe, { url: "https://list.example/u/1" });
  } finally {
    await fx.cleanup();
  }
});

test("saving a signature does not reset the account's sync state", async () => {
  const { fx, req, params } = await setup("signature");
  try {
    await prisma.mailAccount.update({
      where: { id: fx.account.id },
      data: { syncStatus: "error", lastError: "bad password" },
    });
    const res = await accountRoute.PATCH(
      req(`/api/accounts/${fx.account.id}`, "PATCH", { signature: "Best,\nAta" }),
      params(fx.account.id),
    );
    assert.equal(res.status, 200);
    const account = await prisma.mailAccount.findUnique({ where: { id: fx.account.id } });
    assert.equal(account?.signature, "Best,\nAta");
    assert.equal(account?.lastError, "bad password");
  } finally {
    await fx.cleanup();
  }
});

test("delete without an explicit permanent flag moves to Trash; permanent really removes", async () => {
  const { fx, req, add } = await setup("softdelete");
  try {
    const swiped = await add(0, "swiped");
    const purged = await add(0, "purged");
    const call = (body: unknown) => batchRoute.POST(req("/api/messages/batch", "POST", body));

    assert.equal((await call({ action: "delete", messageIds: [swiped.id] })).status, 200);
    const moved = await prisma.message.findUnique({ where: { id: swiped.id } });
    assert.equal(moved?.folderId, fx.folders[1]!.id);

    // Deleting something that is already in Trash is final.
    await call({ action: "delete", messageIds: [swiped.id] });
    assert.equal(await prisma.message.findUnique({ where: { id: swiped.id } }), null);

    await call({ action: "delete", messageIds: [purged.id], permanent: true });
    assert.equal(await prisma.message.findUnique({ where: { id: purged.id } }), null);
  } finally {
    await fx.cleanup();
  }
});

test("sync status also reports a calendar sync that is still running", async (t) => {
  const { fx, req } = await setup("calstatus");
  try {
    const status = async () => (await (await syncRoute.GET(req(`/api/sync?accountId=${fx.account.id}`))).json()).syncing;
    assert.equal(await status(), false);
    t.mock.method(caldavWorker, "isSyncing", (id: string) => id === fx.account.id);
    assert.equal(await status(), true);
  } finally {
    await fx.cleanup();
  }
});
