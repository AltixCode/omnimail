import test from "node:test";
import assert from "node:assert/strict";
import prisma from "../src/lib/db";
import { messageAccountScope } from "../src/lib/account-scope";
import { imapWorkerPool } from "../src/server/imap-worker";
import { createFixture } from "./helpers/fixtures";

test("the unified mailbox scope excludes accounts whose sync is disabled", async () => {
  const fx = await createFixture({
    tag: "disabled-scope",
    folders: [{ name: "INBOX", path: "INBOX", specialUse: "\\Inbox" }],
  });
  const off = await prisma.mailAccount.create({
    data: {
      userId: fx.user.id,
      label: "Disabled",
      emailAddress: `off-${fx.user.id}@example.test`,
      imapHost: "imap.example.test",
      imapUser: "off",
      imapPassEnc: "",
      smtpHost: "smtp.example.test",
      smtpUser: "off",
      smtpPassEnc: "",
      syncActive: false,
      folders: { create: { name: "INBOX", path: "INBOX", specialUse: "\\Inbox" } },
    },
    include: { folders: true },
  });
  try {
    for (const [accountId, folderId, subject] of [
      [fx.account.id, fx.folders[0].id, "from enabled"],
      [off.id, off.folders[0].id, "from disabled"],
    ] as const) {
      await prisma.message.create({
        data: { accountId, folderId, uid: 1, fromAddress: "x@example.test", toAddresses: "[]", subject, date: new Date() },
      });
    }

    const unified = await prisma.message.findMany({ where: messageAccountScope(fx.user.id) });
    assert.deepEqual(unified.map((m) => m.subject), ["from enabled"]);

    // Opening the disabled account explicitly still shows its stored mail.
    const explicit = await prisma.message.findMany({ where: messageAccountScope(fx.user.id, off.id) });
    assert.deepEqual(explicit.map((m) => m.subject), ["from disabled"]);

    // And an account id belonging to someone else yields nothing.
    const other = await createFixture({ tag: "disabled-scope-other" });
    try {
      const foreign = await prisma.message.findMany({ where: messageAccountScope(other.user.id, off.id) });
      assert.equal(foreign.length, 0);
    } finally {
      await other.cleanup();
    }
  } finally {
    await fx.cleanup();
  }
});

test("syncAccount refuses a disabled account and stores nothing", async () => {
  const fx = await createFixture({ tag: "disabled-sync", syncActive: false });
  try {
    const result = await imapWorkerPool.syncAccount(fx.account.id);
    assert.equal(result.success, false);
    assert.match(result.error ?? "", /disabled/i);
    assert.equal(await prisma.message.count({ where: { accountId: fx.account.id } }), 0);
  } finally {
    await fx.cleanup();
  }
});

test("stopAccount cancels a pending reconnect so a disabled account is never re-opened", async () => {
  imapWorkerPool.scheduleReconnect("acct-reconnect-test", 60_000);
  assert.equal(imapWorkerPool.hasPendingReconnect("acct-reconnect-test"), true);
  await imapWorkerPool.stopAccount("acct-reconnect-test");
  assert.equal(imapWorkerPool.hasPendingReconnect("acct-reconnect-test"), false);
});

test("worker singletons live on globalThis in every environment, so all routes share one pool", async () => {
  const g = globalThis as Record<string, unknown>;
  assert.equal(g.imapWorkerPool, imapWorkerPool);
  const { eventBus } = await import("../src/server/event-bus");
  assert.equal(g.mailEventBus, eventBus);
});
