import test from "node:test";
import assert from "node:assert/strict";
import prisma from "../src/lib/db";
import {
  providerAutoSavesSent,
  pickSentFolder,
  isLocalPlaceholderUid,
  storeSentCopy,
  adoptSentPlaceholder,
  planExpungedMessages,
} from "../src/server/sent-copy";
import { createFixture } from "./helpers/fixtures";

const raw = Buffer.from("From: me@example.test\r\nSubject: hi\r\n\r\nbody\r\n");

function sentMessage(messageId: string) {
  return {
    messageId,
    to: ["you@example.test"],
    cc: [],
    bcc: ["hidden@example.test"],
    subject: "Quarterly numbers",
    bodyText: "See attached",
    bodyHtml: "<p>See attached</p>",
    date: new Date(),
    threadId: null,
    attachments: [],
  };
}

test("providerAutoSavesSent is true only for providers whose SMTP files the Sent copy itself", () => {
  assert.equal(providerAutoSavesSent({ imapHost: "imap.gmail.com", smtpHost: "smtp.gmail.com", emailAddress: "a@gmail.com" }), true);
  assert.equal(providerAutoSavesSent({ imapHost: "imap.gmail.com", smtpHost: "smtp.gmail.com", emailAddress: "a@workspace-domain.com" }), true);
  assert.equal(providerAutoSavesSent({ imapHost: "outlook.office365.com", smtpHost: "smtp.office365.com", emailAddress: "a@corp.com" }), true);
  assert.equal(providerAutoSavesSent({ imapHost: "imap.purelymail.com", smtpHost: "smtp.purelymail.com", emailAddress: "a@itsata.com" }), false);
  assert.equal(providerAutoSavesSent({ imapHost: "imap.fastmail.com", smtpHost: "smtp.fastmail.com", emailAddress: "a@fastmail.com" }), false);
});

test("pickSentFolder prefers the \\Sent special-use folder over name lookalikes", () => {
  const folders = [
    { name: "Unsent ideas", path: "INBOX.Unsent ideas", specialUse: null },
    { name: "Sent Archive 2019", path: "Sent Archive 2019", specialUse: null },
    { name: "Sent Mail", path: "[Gmail]/Sent Mail", specialUse: "\\Sent" },
  ];
  assert.equal(pickSentFolder(folders)?.path, "[Gmail]/Sent Mail");
});

test("pickSentFolder falls back to common Sent names and never picks a lookalike", () => {
  assert.equal(
    pickSentFolder([
      { name: "Unsent ideas", path: "Unsent ideas", specialUse: null },
      { name: "Sent Items", path: "Sent Items", specialUse: null },
    ])?.path,
    "Sent Items",
  );
  assert.equal(pickSentFolder([{ name: "Sent", path: "INBOX.Sent", specialUse: null }])?.path, "INBOX.Sent");
  assert.equal(pickSentFolder([{ name: "Unsent ideas", path: "Unsent ideas", specialUse: null }]), null);
});

test("storeSentCopy appends to the server Sent folder and stores the row under the server's UID", async () => {
  const fx = await createFixture({
    tag: "sent-append",
    imapHost: "imap.purelymail.com",
    smtpHost: "smtp.purelymail.com",
    folders: [
      { name: "INBOX", path: "INBOX", specialUse: "\\Inbox" },
      { name: "Sent", path: "Sent", specialUse: "\\Sent" },
    ],
  });
  try {
    const appended: Array<{ path: string; raw: Buffer }> = [];
    const result = await storeSentCopy({
      account: fx.account,
      raw,
      message: sentMessage("<append-1@example.test>"),
      appendToServer: async (path, r) => {
        appended.push({ path, raw: r });
        return { uid: 77 };
      },
      retryDelaysMs: [0, 0],
    });
    assert.equal(result.stored, true);
    assert.equal(result.serverCopy, "appended");
    assert.equal(appended.length, 1);
    assert.equal(appended[0].path, "Sent");
    const row = await prisma.message.findUnique({ where: { id: result.messageRowId! } });
    assert.equal(row?.uid, 77);
    assert.equal(row?.folderId, fx.folders[1].id);
    assert.equal(row?.messageId, "<append-1@example.test>");
    assert.equal(row?.isRead, true);
    assert.deepEqual(JSON.parse(row!.bccAddresses!), ["hidden@example.test"]);
    const folder = await prisma.folder.findUnique({ where: { id: fx.folders[1].id } });
    assert.equal(folder?.totalCount, 1);
  } finally {
    await fx.cleanup();
  }
});

test("storeSentCopy does not append for Gmail (it files the copy itself) and keeps a local placeholder", async () => {
  const fx = await createFixture({
    tag: "sent-gmail",
    imapHost: "imap.gmail.com",
    smtpHost: "smtp.gmail.com",
    folders: [{ name: "Sent Mail", path: "[Gmail]/Sent Mail", specialUse: "\\Sent" }],
  });
  try {
    let calls = 0;
    const result = await storeSentCopy({
      account: fx.account,
      raw,
      message: sentMessage("<gmail-1@example.test>"),
      appendToServer: async () => {
        calls++;
        return { uid: 1 };
      },
      retryDelaysMs: [0],
    });
    assert.equal(calls, 0);
    assert.equal(result.serverCopy, "provider");
    const row = await prisma.message.findUnique({ where: { id: result.messageRowId! } });
    assert.ok(row && isLocalPlaceholderUid(row.uid), `uid ${row?.uid} should be a placeholder`);
  } finally {
    await fx.cleanup();
  }
});

test("storeSentCopy retries a failing append, then still stores the copy locally and reports it", async () => {
  const fx = await createFixture({
    tag: "sent-append-fail",
    folders: [{ name: "Sent", path: "Sent", specialUse: "\\Sent" }],
  });
  try {
    let calls = 0;
    const result = await storeSentCopy({
      account: fx.account,
      raw,
      message: sentMessage("<fail-1@example.test>"),
      appendToServer: async () => {
        calls++;
        throw new Error("NO [TRYCREATE] Mailbox does not exist");
      },
      retryDelaysMs: [0, 0],
    });
    assert.equal(calls, 3, "one try plus two retries");
    assert.equal(result.stored, true);
    assert.equal(result.serverCopy, "local-only");
    assert.match(result.error ?? "", /TRYCREATE/);
    const row = await prisma.message.findUnique({ where: { id: result.messageRowId! } });
    assert.ok(row && isLocalPlaceholderUid(row.uid));
    const logs = await prisma.activityLog.findMany({ where: { userId: fx.user.id, category: "send" } });
    assert.ok(logs.some((l) => l.action === "sent-copy-append" && l.status === "retry"));
    assert.ok(logs.some((l) => l.action === "sent-copy-append" && l.status === "failure"));
  } finally {
    await fx.cleanup();
  }
});

test("storeSentCopy creates a Sent folder when the account has none yet", async () => {
  const fx = await createFixture({ tag: "sent-nofolder", folders: [{ name: "INBOX", path: "INBOX", specialUse: "\\Inbox" }] });
  try {
    const result = await storeSentCopy({
      account: fx.account,
      raw,
      message: sentMessage("<nofolder@example.test>"),
      appendToServer: async () => false,
      retryDelaysMs: [],
    });
    assert.equal(result.stored, true);
    const folder = await prisma.folder.findUnique({ where: { id: result.folderId! } });
    assert.equal(folder?.specialUse, "\\Sent");
  } finally {
    await fx.cleanup();
  }
});

test("a later sync adopts the server's UID for a placeholder instead of storing a duplicate", async () => {
  const fx = await createFixture({
    tag: "sent-adopt",
    imapHost: "imap.gmail.com",
    smtpHost: "smtp.gmail.com",
    folders: [{ name: "Sent Mail", path: "[Gmail]/Sent Mail", specialUse: "\\Sent" }],
  });
  try {
    const result = await storeSentCopy({
      account: fx.account,
      raw,
      message: sentMessage("<adopt@example.test>"),
      retryDelaysMs: [],
    });
    const adopted = await adoptSentPlaceholder({
      folderId: result.folderId!,
      uid: 4242,
      rfcMessageId: "<adopt@example.test>",
      gmailMessageId: "18c0ffee",
    });
    assert.equal(adopted, true);
    const rows = await prisma.message.findMany({ where: { folderId: result.folderId! } });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].uid, 4242);
    assert.equal(rows[0].gmailMessageId, "18c0ffee");

    const again = await adoptSentPlaceholder({
      folderId: result.folderId!,
      uid: 5000,
      rfcMessageId: "<adopt@example.test>",
      gmailMessageId: null,
    });
    assert.equal(again, false, "an already-adopted row is not a placeholder anymore");
  } finally {
    await fx.cleanup();
  }
});

test("planExpungedMessages never deletes local placeholders that the server has not seen yet", () => {
  const existing = [
    { id: "a", uid: 10 },
    { id: "b", uid: 11 },
    { id: "c", uid: -1733000000 },
  ];
  const toDelete = planExpungedMessages(existing, new Set([10]));
  assert.deepEqual(toDelete.map((m) => m.id), ["b"]);
});

test("planExpungedMessages deletes nothing when the server listing is empty (an unreliable answer)", () => {
  assert.deepEqual(planExpungedMessages([{ id: "a", uid: 10 }], new Set()), []);
});

test("Message-ID dedupe never hides a received copy behind the Sent copy (or the reverse)", async () => {
  const { dedupeSide } = await import("../src/server/sent-copy");
  assert.equal(dedupeSide("\\Sent"), "sent");
  assert.equal(dedupeSide("\\Inbox"), "received");
  assert.equal(dedupeSide(null), "received");
  assert.equal(dedupeSide("\\Archive"), "received");
});
