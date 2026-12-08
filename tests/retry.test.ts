import test from "node:test";
import assert from "node:assert/strict";
import { retryWithBackoff, RetryableError } from "../src/lib/retry";

const noSleep = async () => {};

test("retryWithBackoff returns the first success without retrying", async () => {
  let calls = 0;
  const out = await retryWithBackoff(async () => ++calls, { delaysMs: [10, 20], sleep: noSleep });
  assert.equal(out, 1);
  assert.equal(calls, 1);
});

test("retryWithBackoff retries retryable failures with the given delays and reports each attempt", async () => {
  const slept: number[] = [];
  const attempts: number[] = [];
  let calls = 0;
  const out = await retryWithBackoff(
    async () => {
      calls++;
      if (calls < 3) throw new RetryableError("temporary");
      return "ok";
    },
    {
      delaysMs: [100, 200, 400],
      sleep: async (ms) => void slept.push(ms),
      onRetry: (attempt) => void attempts.push(attempt),
    },
  );
  assert.equal(out, "ok");
  assert.deepEqual(slept, [100, 200]);
  assert.deepEqual(attempts, [1, 2]);
});

test("retryWithBackoff stops at once on a non-retryable failure", async () => {
  let calls = 0;
  await assert.rejects(
    retryWithBackoff(
      async () => {
        calls++;
        throw new Error("permanent");
      },
      { delaysMs: [1, 1], sleep: noSleep },
    ),
    /permanent/,
  );
  assert.equal(calls, 1);
});

test("retryWithBackoff gives up after the last delay and rethrows the last error", async () => {
  let calls = 0;
  await assert.rejects(
    retryWithBackoff(
      async () => {
        calls++;
        throw new RetryableError(`fail ${calls}`);
      },
      { delaysMs: [1, 1], sleep: noSleep },
    ),
    /fail 3/,
  );
  assert.equal(calls, 3);
});

test("retryWithBackoff stops retrying when aborted", async () => {
  const ac = new AbortController();
  let calls = 0;
  await assert.rejects(
    retryWithBackoff(
      async () => {
        calls++;
        ac.abort();
        throw new RetryableError("x");
      },
      { delaysMs: [1, 1, 1], sleep: noSleep, signal: ac.signal },
    ),
  );
  assert.equal(calls, 1);
});
