import assert from "node:assert/strict";
import test from "node:test";
import { NextRequest } from "next/server";
import prisma from "../src/lib/db";
import { COOKIE_NAME, createSessionToken } from "../src/lib/session-token";
import { imapWorkerPool } from "../src/server/imap-worker";
import { pickFolder } from "../src/lib/folder-roles";
import * as batchRoute from "../src/app/api/messages/batch/route";
import * as detailRoute from "../src/app/api/messages/[id]/route";
import { FakeImap } from "./helpers/fake-imap";
import { createFixture } from "./helpers/fixtures";

const BOXES = [
  { name: "INBOX", path: "INBOX", specialUse: "\\Inbox" },
  { name: "Archive", path: "Archive", specialUse: "\\Archive" },
  { name: "Trash", path: "Trash", specialUse: "\\Trash" },
];

async function setup(tag: string, folders = BOXES, server = new FakeImap(folders.map((f) => f.path))) {
  // A public-looking host: example.* hosts are treated as offline demo servers.
  const fx = await createFixture({ tag, folders, imapHost: "imap.fake.test" });
  const pool = imapWorkerPool as unknown as { createClient: (account: { id: string }) => unknown };
  const original = pool.createClient;
  pool.createClient = (account) => (account.id === fx.account.id ? server : original.call(imapWorkerPool, account));
  const call = (path: string, method: string, body?: unknown) =>
    new NextRequest(`http://localhost${path}`, {
      method,
      headers: { cookie: `${COOKIE_NAME}=${createSessionToken(fx.user.id)}`, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const add = async (path: string, messageId: string) => {
    const uid = server.put(path, messageId);
    const folder = fx.folders.find((f) => f.path === path)!;
    return prisma.message.create({
      data: { accountId: fx.account.id, folderId: folder.id, uid, messageId, fromAddress: "x@example.test", toAddresses: "[]", subject: messageId, date: new Date() },
    });
  };
  const batch = async (id: string, action: string, extra = {}) => {
    const res = await batchRoute.POST(call("/api/messages/batch", "POST", { messageIds: [id], action, ...extra }));
    assert.equal(res.status, 200);
  };
  const settle = () => imapWorkerPool.processActionQueue(fx.account.id);
  const where = async (id: string) => {
    const m = await prisma.message.findUnique({ where: { id }, include: { folder: true } });
    return m && { folder: m.folder.path, uid: m.uid };
  };
  return { fx, server, call, add, batch, settle, where, async done() { await settle(); pool.createClient = original; await fx.cleanup(); } };
}

for (const uidplus of [true, false]) {
  test(`archive then undo ends in the Inbox on the server too (UIDPLUS ${uidplus})`, async () => {
    const t = await setup("undo", BOXES, new FakeImap(BOXES.map((b) => b.path), { uidplus }));
    try {
      const m = await t.add("INBOX", "<a@x>");
      await t.batch(m.id, "archive");
      await t.batch(m.id, "inbox"); // at once, before the server has answered
      await t.settle();
      assert.deepEqual(t.server.find("<a@x>"), ["INBOX"]);
      const row = await t.where(m.id);
      assert.equal(row?.folder, "INBOX");
      assert.ok(t.server.boxes.get("INBOX")!.has(row!.uid), "row knows the server's UID");
    } finally {
      await t.done();
    }
  });
}

test("flags set right after a move reach the server", async () => {
  const t = await setup("flags");
  try {
    const m = await t.add("INBOX", "<b@x>");
    await t.batch(m.id, "archive");
    await t.batch(m.id, "star");
    const res = await detailRoute.PATCH(t.call(`/api/messages/${m.id}`, "PATCH", { isRead: true }), { params: Promise.resolve({ id: m.id }) });
    assert.equal(res.status, 200);
    await t.settle();
    assert.deepEqual(t.server.flags("<b@x>").sort(), ["\\Flagged", "\\Seen"]);
  } finally {
    await t.done();
  }
});

test("a missing target mailbox is created rather than losing the move", async () => {
  const t = await setup("create", BOXES, new FakeImap(["INBOX", "Trash"]));
  try {
    const m = await t.add("INBOX", "<c@x>");
    await t.batch(m.id, "archive");
    await t.settle();
    assert.deepEqual(t.server.find("<c@x>"), ["Archive"]);
  } finally {
    await t.done();
  }
});

test("a move the server keeps refusing is put back where the server has it", async () => {
  const t = await setup("refused");
  try {
    const m = await t.add("INBOX", "<d@x>");
    t.server.failMoves = 100;
    await t.batch(m.id, "archive");
    for (let i = 0; i < 4; i++) await t.settle();
    const row = await t.where(m.id);
    assert.deepEqual(row, { folder: "INBOX", uid: m.uid });
    assert.equal(await prisma.tombstone.count({ where: { accountId: t.fx.account.id } }), 0);
    const failed = await prisma.syncActionQueue.findFirst({ where: { accountId: t.fx.account.id }, orderBy: { createdAt: "desc" } });
    assert.equal(failed?.status, "failed");
  } finally {
    await t.done();
  }
});

test("real UIDs above one million still work", async () => {
  const t = await setup("big-uid");
  try {
    t.server.next.set("INBOX", 3_000_000);
    const m = await t.add("INBOX", "<e@x>");
    await t.batch(m.id, "archive");
    await t.settle();
    assert.deepEqual(t.server.find("<e@x>"), ["Archive"]);
  } finally {
    await t.done();
  }
});

test("deleting from a folder whose name merely contains 'bin' does not destroy the mail", async () => {
  const folders = [...BOXES.filter((b) => b.path !== "Trash"), { name: "Robin", path: "Robin", specialUse: null as never }, BOXES[2]!];
  const t = await setup("robin", folders);
  try {
    const m = await t.add("Robin", "<f@x>");
    const res = await detailRoute.DELETE(t.call(`/api/messages/${m.id}`, "DELETE"), { params: Promise.resolve({ id: m.id }) });
    assert.equal(res.status, 200);
    await t.settle();
    assert.deepEqual(t.server.find("<f@x>"), ["Trash"]);
    assert.equal((await t.where(m.id))?.folder, "Trash");
  } finally {
    await t.done();
  }
});

test("folder roles: special use wins, then exact names, never fragments", () => {
  const f = (path: string, specialUse: string | null = null) => ({ path, name: path.split(/[/.]/).pop()!, specialUse });
  assert.equal(pickFolder("trash", [f("Cabinet"), f("Robin"), f("INBOX.Trash")])?.path, "INBOX.Trash");
  assert.equal(pickFolder("trash", [f("Trash"), f("Deleted Items", "\\Trash")])?.path, "Deleted Items");
  assert.equal(pickFolder("trash", [f("Cabinet")]), null);
  assert.equal(pickFolder("spam", [f("Anti-spam tips"), f("Junk E-mail")])?.path, "Junk E-mail");
  // Gmail has no Archive: archiving means "only All Mail".
  assert.equal(pickFolder("archive", [f("INBOX", "\\Inbox"), f("[Gmail]/All Mail", "\\All"), f("Archive", "\\Archive")])?.path, "[Gmail]/All Mail");
  assert.equal(pickFolder("archive", [f("Archive", "\\Archive"), f("Virtual/All", "\\All")])?.path, "Archive");
});
