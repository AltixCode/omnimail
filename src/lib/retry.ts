/**
 * Retry with backoff, shared by the browser (toasts) and the server (Sent-copy
 * append). Only errors marked retryable are retried: a failure that will fail
 * the same way again (bad password, rejected recipient) surfaces at once.
 */

export class RetryableError extends Error {
  readonly retryable = true;
  constructor(message: string) {
    super(message);
    this.name = "RetryableError";
  }
}

export function isRetryable(err: unknown): boolean {
  return Boolean(err && typeof err === "object" && (err as { retryable?: unknown }).retryable === true);
}

export interface RetryOptions {
  /** Delay before each retry; its length is the number of retries. */
  delaysMs: readonly number[];
  isRetryable?: (err: unknown) => boolean;
  onRetry?: (attempt: number, err: unknown, delayMs: number) => void;
  sleep?: (ms: number) => Promise<void>;
  signal?: AbortSignal;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export async function retryWithBackoff<T>(fn: (attempt: number) => Promise<T>, opts: RetryOptions): Promise<T> {
  const check = opts.isRetryable ?? isRetryable;
  const sleep = opts.sleep ?? defaultSleep;
  let attempt = 0;
  for (;;) {
    try {
      return await fn(attempt);
    } catch (err) {
      const delay = opts.delaysMs[attempt];
      if (delay === undefined || !check(err) || opts.signal?.aborted) throw err;
      attempt++;
      opts.onRetry?.(attempt, err, delay);
      await sleep(delay);
      if (opts.signal?.aborted) throw err;
    }
  }
}
