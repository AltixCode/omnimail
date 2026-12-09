import test from "node:test";
import assert from "node:assert/strict";
import prisma from "../src/lib/db";
import { isOfflineDemoHost } from "../src/lib/offline-demo-host";
import { imapWorkerPool } from "../src/server/imap-worker";
import { createFixture } from "./helpers/fixtures";

test("reserved example domains are offline demo hosts", () => {
  for (const host of [
    "example.com",
    "imap.example.com",
    "SMTP.Example.Org",
    "mail.example.net",
    "imap.example.com.",
    "anything.example",
    "imap.demo.invalid",
  ]) {
    assert.equal(isOfflineDemoHost(host), true, host);
  }
});

test("real and look-alike hosts are not offline demo hosts", () => {
  for (const host of [
    "imap.gmail.com",
    "mail.purelymail.com",
    "notexample.com",
    "example.com.evil.net",
    "myexample.org",
    "imap.example.test",
    "localhost",
    "",
    null,
    undefined,
  ]) {
    assert.equal(isOfflineDemoHost(host), false, String(host));
  }
});

async function demoAccount(tag: string) {
  const fx = await createFixture({
    tag,
    imapHost: "imap.example.com",
    smtpHost: "smtp.example.com",
    syncActive: true,
    folders: [{ name: "INBOX", path: "INBOX", specialUse: "\\Inbox" }],
  });
  return { fx, demo: fx.account };
}

test("syncing a demo-host account succeeds without contacting a server", { timeout: 10_000 }, async () => {
  const { fx, demo } = await demoAccount("offline-sync");
  try {
    const started = Date.now();
    const result = await imapWorkerPool.syncAccount(demo.id);
    assert.deepEqual(result, { success: true, newCount: 0 });
    assert.ok(Date.now() - started < 2_000, "returned without a network round trip");
    await imapWorkerPool.startIdle(demo.id);
    assert.equal(imapWorkerPool.hasPendingReconnect(demo.id), false);
  } finally {
    await imapWorkerPool.stopAccount(demo.id);
    await fx.cleanup();
  }
});

test("queued actions on a demo-host account complete locally", { timeout: 10_000 }, async () => {
  const { fx, demo } = await demoAccount("offline-queue");
  try {
    const item = await prisma.syncActionQueue.create({
      data: { accountId: demo.id, action: "trash", folderPath: "INBOX", uids: "[1]", status: "pending" },
    });
    await imapWorkerPool.processActionQueue(demo.id);
    const after = await prisma.syncActionQueue.findUnique({ where: { id: item.id } });
    assert.equal(after?.status, "completed");
  } finally {
    await fx.cleanup();
  }
});
