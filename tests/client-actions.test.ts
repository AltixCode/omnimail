import test from "node:test";
import assert from "node:assert/strict";
import { ApiError, runAction } from "../src/lib/client-actions";
import { getToasts } from "../src/lib/toast";

// runAction reports failures to /api/logs; no server here.
globalThis.fetch = (async () => new Response("{}")) as typeof fetch;

test("a successful toast Retry runs onRetrySuccess so the caller can finish (e.g. close the composer)", async () => {
  let calls = 0;
  const finished: string[] = [];
  const first = await runAction({
    label: "Send message",
    toastId: "retry-success",
    retryDelaysMs: [],
    run: async () => {
      calls++;
      if (calls === 1) throw new ApiError("Could not reach the mail server", 503, true, null);
      return "sent";
    },
    onRetrySuccess: (r) => finished.push(r),
  });
  assert.equal(first, undefined);
  assert.deepEqual(finished, [], "nothing finished yet");

  const errorToast = getToasts().find((t) => t.id === "retry-success");
  assert.equal(errorToast?.kind, "error");
  assert.equal(errorToast?.action?.label, "Retry");
  errorToast!.action!.onClick();
  await new Promise((r) => setTimeout(r, 0));
  await new Promise((r) => setTimeout(r, 0));

  assert.deepEqual(finished, ["sent"]);
  assert.equal(getToasts().find((t) => t.id === "retry-success")?.kind, "success");
});

test("a Retry that fails again does not run onRetrySuccess and offers Retry again", async () => {
  const finished: unknown[] = [];
  await runAction({
    label: "Archive",
    toastId: "retry-fail",
    retryDelaysMs: [],
    run: async () => {
      throw new ApiError("Server error", 500, true, null);
    },
    onRetrySuccess: (r) => finished.push(r),
  });
  getToasts().find((t) => t.id === "retry-fail")!.action!.onClick();
  await new Promise((r) => setTimeout(r, 0));
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(finished, []);
  const t = getToasts().find((x) => x.id === "retry-fail");
  assert.equal(t?.kind, "error");
  assert.equal(t?.action?.label, "Retry");
});
