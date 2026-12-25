import assert from "node:assert/strict";
import test from "node:test";
import prisma from "../src/lib/db";
import { fakeAccount } from "./helpers/fake-account";

const inInbox = (accountId: string) =>
  prisma.message.findMany({ where: { accountId, folder: { path: "INBOX" } }, orderBy: { uid: "asc" } });

test("a failed search neither empties the folder nor marks its mail unread", async () => {
  const t = await fakeAccount("search-fail");
  try {
    t.server.deliver("INBOX", "<a@x>");
    t.server.boxes.get("INBOX")!.get(1)!.flags.add("\\Seen");
    await t.sync();
    assert.equal((await inInbox(t.fx.account.id))[0]?.isRead, true);
    t.server.failSearch = "all";
    await t.sync();
    assert.equal((await inInbox(t.fx.account.id)).length, 1);
    t.server.failSearch = "seen";
    await t.sync();
    assert.equal((await inInbox(t.fx.account.id))[0]?.isRead, true);
  } finally {
    await t.done();
  }
});

test("the last message removed elsewhere disappears here too", async () => {
  const t = await fakeAccount("emptied");
  try {
    t.server.deliver("INBOX", "<a@x>");
    await t.sync();
    t.server.boxes.get("INBOX")!.clear();
    await t.sync();
    assert.equal((await inInbox(t.fx.account.id)).length, 0);
  } finally {
    await t.done();
  }
});

test("a rebuilt mailbox (new UIDVALIDITY) is read again instead of mixing up messages", async () => {
  const t = await fakeAccount("uidvalidity");
  try {
    t.server.deliver("INBOX", "<old@x>");
    await t.sync();
    t.server.boxes.get("INBOX")!.clear();
    t.server.next.set("INBOX", 1);
    t.server.uidValidity = BigInt(2);
    t.server.deliver("INBOX", "<new@x>"); // same UID, other message
    await t.sync();
    assert.deepEqual((await inInbox(t.fx.account.id)).map((m) => m.messageId), ["<new@x>"]);
  } finally {
    await t.done();
  }
});

test("a folder deleted or renamed elsewhere goes away here, one with unsent local mail stays", async () => {
  const t = await fakeAccount("pruned");
  try {
    t.server.addBox("Old name");
    t.server.deliver("Old name", "<a@x>");
    await t.sync();
    await t.server.mailboxRename("Old name", "New name");
    const local = await prisma.folder.create({ data: { accountId: t.fx.account.id, name: "Local", path: "Local" } });
    await prisma.message.create({
      data: { accountId: t.fx.account.id, folderId: local.id, uid: -5, fromAddress: "me@example.test", toAddresses: "[]", date: new Date() },
    });
    await t.sync();
    await t.sync(); // the mail turns up in the new folder at the latest now
    const paths = (await prisma.folder.findMany({ where: { accountId: t.fx.account.id } })).map((f) => f.path);
    assert.ok(!paths.includes("Old name"));
    assert.ok(paths.includes("New name") && paths.includes("Local"));
    assert.equal(await prisma.message.count({ where: { accountId: t.fx.account.id, messageId: "<a@x>" } }), 1);
  } finally {
    await t.done();
  }
});

test("mail with a NUL character or an emoji at the preview's edge is stored", async () => {
  const t = await fakeAccount("bad-text");
  try {
    const utf8 = { "Content-Type": "text/plain; charset=utf-8" };
    t.server.deliver("INBOX", "<nul@x>", utf8, "before\0after");
    t.server.deliver("INBOX", "<emoji@x>", utf8, `${"a".repeat(249)}😀 end`);
    await t.sync();
    const [nul, emoji] = await inInbox(t.fx.account.id);
    assert.equal(nul?.bodyText?.trim(), "beforeafter");
    assert.equal(emoji?.snippet, "a".repeat(249));
    assert.ok(emoji?.bodyText?.includes("😀 end"));
  } finally {
    await t.done();
  }
});
