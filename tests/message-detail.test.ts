import test from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import prisma from "../src/lib/db";
import { createSessionToken, COOKIE_NAME } from "../src/lib/session-token";
import { GET } from "../src/app/api/messages/[id]/route";
import { createFixture } from "./helpers/fixtures";

const BIG = Buffer.alloc(200_000, 7).toString("base64");
const ICS = Buffer.from(
  [
    "BEGIN:VCALENDAR",
    "METHOD:REQUEST",
    "BEGIN:VEVENT",
    "UID:detail-test-1",
    "SUMMARY:Planning",
    "DTSTART:20270101T100000Z",
    "DTEND:20270101T110000Z",
    "ORGANIZER:mailto:boss@example.test",
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n"),
).toString("base64");

async function setup(tag: string) {
  const fx = await createFixture({
    tag,
    folders: [
      { name: "INBOX", path: "INBOX", specialUse: "\\Inbox" },
      { name: "Drafts", path: "Drafts", specialUse: "\\Drafts" },
    ],
  });
  let uid = 1;
  const add = (folder: number, subject: string, attachments: Array<[string, string, string]> = []) =>
    prisma.message.create({
      data: {
        accountId: fx.account.id,
        folderId: fx.folders[folder].id,
        uid: uid++,
        fromAddress: "x@example.test",
        toAddresses: "[]",
        subject,
        date: new Date(),
        hasAttachments: attachments.length > 0,
        attachments: {
          create: attachments.map(([filename, contentType, dataBase64]) => ({
            filename,
            contentType,
            dataBase64,
            size: dataBase64.length,
          })),
        },
      },
    });
  const read = async (id: string) => {
    const res = await GET(
      new NextRequest(`http://localhost/api/messages/${id}`, {
        headers: { cookie: `${COOKIE_NAME}=${createSessionToken(fx.user.id)}` },
      }),
      { params: Promise.resolve({ id }) },
    );
    const text = await res.text();
    return { text, body: JSON.parse(text) };
  };
  return { fx, add, read };
}

test("opening a message does not ship attachment bytes", async () => {
  const { fx, add, read } = await setup("detail-bytes");
  try {
    const msg = await add(0, "Quarterly report", [["report.pdf", "application/pdf", BIG]]);
    const { text, body } = await read(msg.id);
    assert.ok(text.length < 20_000, `response was ${text.length} bytes`);
    assert.equal(body.message.attachments[0].filename, "report.pdf");
    assert.equal(body.message.attachments[0].dataBase64, undefined);
    assert.equal(body.thread[0].attachments[0].dataBase64, undefined);
  } finally {
    await fx.cleanup();
  }
});

test("a draft still carries its attachment bytes for editing", async () => {
  const { fx, add, read } = await setup("detail-draft");
  try {
    const draft = await add(1, "Unsent", [["photo.jpg", "image/jpeg", BIG]]);
    const { body } = await read(draft.id);
    assert.equal(body.message.attachments[0].dataBase64, BIG);
  } finally {
    await fx.cleanup();
  }
});

test("calendar invites are still recognised", async () => {
  const { fx, add, read } = await setup("detail-ics");
  try {
    const msg = await add(0, "Invite: Planning", [["invite.ics", "text/calendar", ICS]]);
    const { body } = await read(msg.id);
    assert.equal(body.message.calendarInvite?.uid, "detail-test-1");
    assert.equal(body.message.attachments[0].dataBase64, undefined);
  } finally {
    await fx.cleanup();
  }
});

test("the subject fallback joins replies, not merely similar subjects", async () => {
  const { fx, add, read } = await setup("detail-thread");
  try {
    const original = await add(0, "Invoice");
    await add(0, "Re: Invoice");
    await add(0, "Invoice for March");
    await add(0, "Your invoice is overdue");
    const { body } = await read(original.id);
    assert.deepEqual(
      body.thread.map((m: { subject: string }) => m.subject).sort(),
      ["Invoice", "Re: Invoice"],
    );
  } finally {
    await fx.cleanup();
  }
});
