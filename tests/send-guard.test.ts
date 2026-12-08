import test from "node:test";
import assert from "node:assert/strict";
import { classifySendError, runIdempotentSend, SendInProgressError } from "../src/server/send-guard";
import { logActivity } from "../src/lib/activity-log";
import { createFixture } from "./helpers/fixtures";

function smtpError(props: Record<string, unknown>) {
  return Object.assign(new Error(String(props.message ?? "smtp error")), props);
}

test("network and temporary SMTP failures are retryable", () => {
  for (const err of [
    smtpError({ code: "ETIMEDOUT" }),
    smtpError({ code: "ECONNECTION" }),
    smtpError({ code: "ESOCKET" }),
    smtpError({ code: "EDNS" }),
    smtpError({ code: "ECONNRESET" }),
    smtpError({ responseCode: 421 }),
    smtpError({ responseCode: 451 }),
    smtpError({ responseCode: 452 }),
  ]) {
    assert.equal(classifySendError(err).retryable, true, JSON.stringify(err));
  }
});

test("auth failures and permanent rejections are not retryable", () => {
  for (const err of [
    smtpError({ code: "EAUTH", responseCode: 535 }),
    smtpError({ responseCode: 550 }),
    smtpError({ responseCode: 553 }),
    smtpError({ code: "EENVELOPE" }),
    new Error("Account not found"),
  ]) {
    assert.equal(classifySendError(err).retryable, false, JSON.stringify(err));
  }
});

test("classifySendError gives an actionable message for auth failures", () => {
  const c = classifySendError(smtpError({ code: "EAUTH", responseCode: 535, message: "535 5.7.8 bad creds" }));
  assert.equal(c.code, "auth");
  assert.match(c.message, /password|credentials/i);
});

test("runIdempotentSend runs the send once and replays the result for the same key", async () => {
  const fx = await createFixture({ tag: "idem" });
  try {
    let calls = 0;
    const send = async () => {
      calls++;
      return { success: true as const, messageId: "<one@example.test>" };
    };
    const first = await runIdempotentSend(fx.user.id, "key-1", send);
    const second = await runIdempotentSend(fx.user.id, "key-1", send);
    assert.equal(calls, 1);
    assert.equal(first.duplicate, false);
    assert.equal(second.duplicate, true);
    assert.equal(second.result.messageId, "<one@example.test>");
  } finally {
    await fx.cleanup();
  }
});

test("runIdempotentSend replays a success recorded by an earlier process (from the activity log)", async () => {
  const fx = await createFixture({ tag: "idem-log" });
  try {
    await logActivity({
      userId: fx.user.id,
      category: "send",
      action: "smtp",
      status: "success",
      message: "Accepted",
      correlationId: "key-persisted",
      details: { messageId: "<persisted@example.test>" },
    });
    let calls = 0;
    const out = await runIdempotentSend(fx.user.id, "key-persisted", async () => {
      calls++;
      return { success: true as const, messageId: "<new@example.test>" };
    });
    assert.equal(calls, 0);
    assert.equal(out.duplicate, true);
    assert.equal(out.result.messageId, "<persisted@example.test>");
  } finally {
    await fx.cleanup();
  }
});

test("runIdempotentSend rejects a concurrent duplicate while the first is still in flight", async () => {
  const fx = await createFixture({ tag: "idem-race" });
  try {
    const { promise: gate, resolve } = Promise.withResolvers<void>();
    const first = runIdempotentSend(fx.user.id, "key-race", async () => {
      await gate;
      return { success: true as const, messageId: "<race@example.test>" };
    });
    await assert.rejects(
      runIdempotentSend(fx.user.id, "key-race", async () => ({ success: true as const, messageId: "x" })),
      SendInProgressError,
    );
    resolve();
    assert.equal((await first).result.messageId, "<race@example.test>");
  } finally {
    await fx.cleanup();
  }
});

test("runIdempotentSend lets a failed send be retried with the same key", async () => {
  const fx = await createFixture({ tag: "idem-fail" });
  try {
    let calls = 0;
    const failing = async () => {
      calls++;
      return { success: false as const, error: "ETIMEDOUT", retryable: true };
    };
    await runIdempotentSend(fx.user.id, "key-fail", failing);
    const second = await runIdempotentSend(fx.user.id, "key-fail", async () => {
      calls++;
      return { success: true as const, messageId: "<ok@example.test>" };
    });
    assert.equal(calls, 2);
    assert.equal(second.duplicate, false);
    assert.equal(second.result.success, true);
  } finally {
    await fx.cleanup();
  }
});

test("runIdempotentSend without a key always runs", async () => {
  const fx = await createFixture({ tag: "idem-nokey" });
  try {
    let calls = 0;
    const send = async () => {
      calls++;
      return { success: true as const, messageId: "m" };
    };
    await runIdempotentSend(fx.user.id, undefined, send);
    await runIdempotentSend(fx.user.id, undefined, send);
    assert.equal(calls, 2);
  } finally {
    await fx.cleanup();
  }
});
