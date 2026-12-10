import { test } from "node:test";
import assert from "node:assert/strict";

import { buildMailPush, previewText, shouldNotifyFolder } from "../src/lib/mail-notification";
import { DEFAULT_PREFERENCES, mergePreferences } from "../src/lib/preferences";

const mail = {
  messageId: "m1",
  accountId: "a1",
  folderId: "f1",
  accountEmail: "me@demo.example",
  fromName: "Priya Nair",
  fromAddress: "priya@example.test",
  subject: "Quarterly report",
  bodyText: "Hello,\n\nThe numbers are in.",
  bodyHtml: "",
  hasAttachments: false,
};

test("preview drops quoted replies, links and invisible padding", () => {
  const body = [
    "Sounds good, see you then. https://track.example/x?y=1",
    "͏ ‌ ­ ​",
    "On Tue, 1 Dec 2026 at 10:00, Marco <marco@example.test> wrote:",
    "> Lunch on Thursday?",
  ].join("\n");
  assert.equal(previewText(body, ""), "Sounds good, see you then.");
  assert.equal(previewText("Yes.\n> old text\nBye.", ""), "Yes. Bye.");
});

test("preview falls back to the HTML body, without styles, scripts or tags", () => {
  const html =
    "<style>p{color:red}</style><script>alert(1)</script><p>Your&nbsp;order &amp; receipt</p><div>ready</div>";
  assert.equal(previewText("", html), "Your order & receipt ready");
});

test("preview is capped with an ellipsis and survives empty input", () => {
  const out = previewText("word ".repeat(200), "");
  assert.ok(out.length <= 180);
  assert.ok(out.endsWith("…"));
  assert.equal(previewText(null, undefined), "");
});

test("iOS shows sender, subject and preview on separate lines", () => {
  const push = buildMailPush(mail, DEFAULT_PREFERENCES, "ios", 3);
  assert.equal(push.title, "Priya Nair");
  assert.equal(push.subtitle, "Quarterly report");
  assert.equal(push.body, "Hello, The numbers are in.");
  assert.equal(push.badge, 3);
  assert.equal(push.threadId, "a1");
  assert.equal(push.collapseId, "m1");
  assert.equal(push.categoryId, "email_actions");
  assert.equal(push.data.messageId, "m1");
});

test("Android puts subject and preview in the expandable body, account in the header", () => {
  const push = buildMailPush({ ...mail, hasAttachments: true }, DEFAULT_PREFERENCES, "android", 1);
  assert.equal(push.body, "Quarterly report\n📎 Hello, The numbers are in.");
  assert.equal(push.subtitle, "me@demo.example");
  assert.equal(push.tag, "m1");
  // FCM only keeps four collapse keys per device: one per message would drop mail.
  assert.equal(push.collapseId, undefined);
});

test("sender, subject and preview have sensible fallbacks", () => {
  const push = buildMailPush(
    { ...mail, fromName: null, subject: "", bodyText: "" },
    DEFAULT_PREFERENCES,
    "ios",
    0,
  );
  assert.equal(push.title, "priya@example.test");
  assert.equal(push.subtitle, "(No subject)");
  assert.equal(push.body, "me@demo.example");
});

test("subject-only hides the preview; private hides sender and subject too", () => {
  const subject = buildMailPush(mail, { ...DEFAULT_PREFERENCES, notificationPreview: "subject" }, "ios", 1);
  assert.equal(subject.title, "Priya Nair");
  assert.equal(subject.body, "Quarterly report");
  assert.equal(subject.subtitle, undefined);

  const hidden = buildMailPush(mail, { ...DEFAULT_PREFERENCES, notificationPreview: "none" }, "android", 1);
  assert.equal(JSON.stringify(hidden).includes("Priya"), false);
  assert.equal(JSON.stringify(hidden).includes("Quarterly"), false);
  assert.equal(JSON.stringify(hidden).includes("numbers"), false);
  assert.equal(hidden.title, "New email");
});

test("sound and second action follow preferences", () => {
  const push = buildMailPush(
    mail,
    { ...DEFAULT_PREFERENCES, notificationSound: false, notificationAction: "trash" },
    "android",
    1,
  );
  assert.equal(push.sound, null);
  assert.equal(push.channelId, "mail_silent");
  assert.equal(push.categoryId, "email_actions_trash");
});

test("only incoming folders notify", () => {
  assert.equal(shouldNotifyFolder("\\Inbox", "INBOX"), true);
  assert.equal(shouldNotifyFolder(null, "Receipts"), true);
  for (const use of ["\\Junk", "\\Trash", "\\Sent", "\\Drafts", "\\Archive", "\\All"]) {
    assert.equal(shouldNotifyFolder(use, "x"), false, use);
  }
  assert.equal(shouldNotifyFolder(null, "INBOX.Spam"), false);
  assert.equal(shouldNotifyFolder(null, "Deleted Items"), false);
});

test("notification preferences are validated", () => {
  const next = mergePreferences(DEFAULT_PREFERENCES, {
    notifications: false,
    notificationPreview: "everything",
    mutedAccountIds: ["a1", 5, "", "a1", "a2"],
  });
  assert.equal(next.notifications, false);
  assert.equal(next.notificationPreview, "full");
  assert.deepEqual(next.mutedAccountIds, ["a1", "a2"]);
});
