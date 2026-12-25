import test from "node:test";
import assert from "node:assert/strict";
import prisma from "../src/lib/db";
import { deleteDraft, saveDraft } from "../src/lib/drafts";
import { USUAL_BOXES, fakeAccount } from "./helpers/fake-account";

const BOXES = [...USUAL_BOXES, { name: "Drafts", path: "Drafts", specialUse: "\\Drafts" }];
const texts = (box: Map<number, { raw?: string }>) => [...box.values()].map((m) => m.raw ?? "");

async function setup(tag: string, folders: { name: string; path: string; specialUse?: string }[] = BOXES) {
  const mail = await fakeAccount(tag, folders);
  const save = (subject: string, extra: object = {}) =>
    saveDraft(mail.fx.user.id, { accountId: mail.fx.account.id, to: ["a@example.test"], subject, bodyText: subject, bodyHtml: `<p>${subject}</p>`, ...extra });
  const rows = () => prisma.message.findMany({ where: { accountId: mail.fx.account.id }, include: { attachments: true, folder: true } });
  return { ...mail, save, rows, drafts: () => texts(mail.server.boxes.get("Drafts")!) };
}

test("a saved draft survives sync and is on the mail server, Bcc included", async () => {
  const t = await setup("draft-up");
  try {
    const draft = await t.save("First", { bcc: ["hidden@example.test"] });
    await t.sync();
    await t.sync();
    const rows = await t.rows();
    assert.deepEqual(rows.map((r) => [r.id, r.uid]), [[draft.id, 1]]);
    assert.equal(t.drafts().length, 1);
    assert.match(t.drafts()[0]!, /^Subject: First/m);
    assert.match(t.drafts()[0]!, /^Bcc: hidden@example\.test/m);
    assert.deepEqual([...t.server.boxes.get("Drafts")!.get(1)!.flags].toSorted(), ["\\Draft", "\\Seen"]);
  } finally {
    await t.done();
  }
});

test("an edit replaces the server's copy and keeps attachments that were not sent again", async () => {
  const t = await setup("draft-edit");
  try {
    const content = Buffer.from("proof").toString("base64");
    const draft = await t.save("One", { attachments: [{ filename: "a.txt", contentType: "text/plain", size: 5, content }] });
    await t.sync();
    await t.save("Two", { draftId: draft.id });
    await t.sync();
    const [row, ...others] = await t.rows();
    assert.equal(others.length, 0);
    assert.equal(row!.id, draft.id);
    assert.equal(row!.hasAttachments, true);
    assert.equal(t.drafts().length, 1);
    assert.match(t.drafts()[0]!, /^Subject: Two/m);
    assert.match(t.drafts()[0]!, /filename=a\.txt/);
  } finally {
    await t.done();
  }
});

test("a draft written elsewhere is downloaded next to one saved here", async () => {
  const t = await setup("draft-both");
  try {
    await t.save("Here");
    t.server.deliver("Drafts", "<phone@example.test>");
    await t.sync();
    await t.sync();
    assert.deepEqual((await t.rows()).map((r) => r.subject).toSorted(), ["Here", "phone@example.test"]);
    assert.equal(t.drafts().length, 2);
  } finally {
    await t.done();
  }
});

test("deleting a draft removes it from the server too", async () => {
  const t = await setup("draft-del");
  try {
    const draft = await t.save("Gone");
    await t.sync();
    assert.deepEqual(await deleteDraft(t.fx.user.id, draft.id), { success: true });
    await t.sync();
    assert.equal(t.drafts().length, 0);
    assert.equal((await t.rows()).length, 0);
  } finally {
    await t.done();
  }
});

test("an edit made during the upload wins", async () => {
  const t = await setup("draft-race");
  try {
    const draft = await t.save("Old");
    t.server.onAppend = async () => {
      t.server.onAppend = null;
      await t.save("New", { draftId: draft.id });
    };
    await t.sync();
    await t.sync();
    await t.sync();
    assert.equal(t.drafts().length, 1);
    assert.match(t.drafts()[0]!, /^Subject: New/m);
    assert.deepEqual((await t.rows()).map((r) => r.subject), ["New"]);
  } finally {
    await t.done();
  }
});

test("works on a server that does not report the new UID", async () => {
  const t = await setup("draft-nouid");
  try {
    t.server.capabilities.delete("UIDPLUS");
    const draft = await t.save("Plain");
    await t.sync();
    await t.sync();
    assert.deepEqual((await t.rows()).map((r) => [r.id, r.uid]), [[draft.id, 1]]);
    assert.equal(t.drafts().length, 1);
  } finally {
    await t.done();
  }
});

test("a draft saved by an older version, with a made-up UID, is uploaded and not erased", async () => {
  const t = await setup("draft-old");
  try {
    t.server.deliver("Drafts", "<phone@example.test>");
    const folder = await prisma.folder.findFirstOrThrow({ where: { accountId: t.fx.account.id, path: "Drafts" } });
    const old = await prisma.message.create({
      data: { accountId: t.fx.account.id, folderId: folder.id, uid: 1, fromAddress: "me@example.test", toAddresses: "[]", subject: "Precious", bodyText: "x", bodyHtml: "<p>x</p>", date: new Date(), flags: '["\\\\Draft"]', isRead: true },
    });
    await t.sync();
    await t.sync();
    assert.deepEqual((await t.rows()).map((r) => r.subject).toSorted(), ["Precious", "phone@example.test"]);
    assert.ok(await prisma.message.findUnique({ where: { id: old.id } }));
    assert.equal(t.drafts().length, 2);
  } finally {
    await t.done();
  }
});

test("drafts never land in a folder that only sounds like Drafts", async () => {
  const t = await setup("draft-name", [...USUAL_BOXES, { name: "Draft contracts", path: "Draft contracts" }]);
  try {
    const draft = await t.save("Mine");
    assert.equal((await t.rows()).find((r) => r.id === draft.id)!.folder.path, "Drafts");
    await t.sync();
    assert.equal(t.server.boxes.get("Draft contracts")!.size, 0);
    assert.equal(t.drafts().length, 1);
  } finally {
    await t.done();
  }
});
