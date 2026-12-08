import test from "node:test";
import assert from "node:assert/strict";
import prisma from "../src/lib/db";
import {
  logActivity,
  listActivity,
  pruneActivity,
  sanitizeDetails,
} from "../src/lib/activity-log";
import { createFixture } from "./helpers/fixtures";

test("logActivity stores a row the owner can list, newest first", async () => {
  const fx = await createFixture({ tag: "log-basic" });
  try {
    await logActivity({
      userId: fx.user.id,
      accountId: fx.account.id,
      category: "send",
      action: "smtp",
      status: "started",
      message: "Sending",
      correlationId: "corr-1",
    });
    await logActivity({
      userId: fx.user.id,
      accountId: fx.account.id,
      category: "send",
      action: "smtp",
      status: "success",
      message: "Accepted by SMTP server",
      correlationId: "corr-1",
      details: { messageId: "<abc@example.test>" },
    });

    const page = await listActivity(fx.user.id, { correlationId: "corr-1" });
    assert.equal(page.items.length, 2);
    assert.equal(page.items[0].status, "success");
    assert.equal(page.items[1].status, "started");
    assert.deepEqual(page.items[0].details, { messageId: "<abc@example.test>" });
  } finally {
    await fx.cleanup();
  }
});

test("listActivity never returns another user's rows", async () => {
  const a = await createFixture({ tag: "log-iso-a" });
  const b = await createFixture({ tag: "log-iso-b" });
  try {
    await logActivity({
      userId: a.user.id,
      category: "sync",
      action: "imap-sync",
      status: "success",
      message: "a only",
    });
    const forB = await listActivity(b.user.id, {});
    assert.equal(forB.items.filter((i) => i.message === "a only").length, 0);
  } finally {
    await a.cleanup();
    await b.cleanup();
  }
});

test("listActivity filters by category, status and account and paginates with a cursor", async () => {
  const fx = await createFixture({ tag: "log-filter" });
  try {
    for (let i = 0; i < 5; i++) {
      await logActivity({
        userId: fx.user.id,
        accountId: fx.account.id,
        category: i % 2 === 0 ? "send" : "sync",
        action: "x",
        status: i === 4 ? "failure" : "success",
        message: `row ${i}`,
      });
    }
    const sends = await listActivity(fx.user.id, { category: "send" });
    assert.equal(sends.items.length, 3);
    const failures = await listActivity(fx.user.id, { status: "failure" });
    assert.equal(failures.items.length, 1);
    assert.equal(failures.items[0].message, "row 4");

    const first = await listActivity(fx.user.id, { limit: 2 });
    assert.equal(first.items.length, 2);
    assert.ok(first.nextCursor);
    const second = await listActivity(fx.user.id, { limit: 2, cursor: first.nextCursor! });
    assert.equal(second.items.length, 2);
    assert.notEqual(second.items[0].id, first.items[0].id);
  } finally {
    await fx.cleanup();
  }
});

test("sanitizeDetails redacts secrets and bodies, truncates long strings and survives cycles", () => {
  const cyclic: Record<string, unknown> = { a: 1 };
  cyclic.self = cyclic;
  const out = sanitizeDetails({
    password: "hunter2",
    smtpPassEnc: "x",
    token: "t",
    bodyHtml: "<p>secret body</p>",
    bodyText: "secret body",
    attachments: [{ content: "base64data" }],
    note: "y".repeat(5000),
    nested: { authorization: "Bearer z", ok: "kept" },
    cyclic,
  }) as Record<string, any>;
  assert.equal(out.password, "[redacted]");
  assert.equal(out.smtpPassEnc, "[redacted]");
  assert.equal(out.token, "[redacted]");
  assert.equal(out.bodyHtml, "[redacted]");
  assert.equal(out.bodyText, "[redacted]");
  assert.equal(out.attachments, "[redacted]");
  assert.ok(out.note.length <= 1001);
  assert.equal(out.nested.authorization, "[redacted]");
  assert.equal(out.nested.ok, "kept");
  assert.equal(out.cyclic.self, "[circular]");
});

test("logActivity never throws, even for a user that does not exist", async () => {
  await assert.doesNotReject(
    logActivity({
      userId: "no-such-user",
      category: "send",
      action: "smtp",
      status: "failure",
      message: "should be swallowed",
    }),
  );
});

test("pruneActivity deletes rows older than the retention window only", async () => {
  const fx = await createFixture({ tag: "log-prune" });
  try {
    await prisma.activityLog.create({
      data: {
        userId: fx.user.id,
        category: "sync",
        action: "old",
        status: "success",
        message: "old",
        createdAt: new Date(Date.now() - 40 * 24 * 3600 * 1000),
      },
    });
    await logActivity({
      userId: fx.user.id,
      category: "sync",
      action: "new",
      status: "success",
      message: "new",
    });
    await pruneActivity(30);
    const rows = await listActivity(fx.user.id, {});
    assert.deepEqual(rows.items.map((r) => r.message), ["new"]);
  } finally {
    await fx.cleanup();
  }
});
