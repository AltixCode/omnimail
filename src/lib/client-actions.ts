import { retryWithBackoff } from "./retry";
import { toast, type ToastAction } from "./toast";

/**
 * Every user action in the web app goes through runAction:
 * - temporary failures (offline, timeout, 5xx, 409 "in progress", 429) are
 *   retried automatically with backoff while a toast says so;
 * - the outcome is always shown: a success toast, or an error toast with a
 *   Retry button;
 * - a failure the server may never have seen is reported to /api/logs so the
 *   activity log has the client's side of the story too.
 */

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly retryable: boolean,
    readonly body: Record<string, unknown> | null,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export function isRetryableStatus(status: number): boolean {
  return status === 0 || status === 408 || status === 409 || status === 425 || status === 429 || status >= 500;
}

/** fetch + JSON with errors that know whether a retry can help. */
export async function apiJson<T = unknown>(url: string, init: RequestInit = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, init);
  } catch {
    // Offline, DNS, connection reset: the request may not have reached us.
    throw new ApiError(
      navigator.onLine === false ? "You are offline" : "Could not reach the server",
      0,
      true,
      null,
    );
  }
  let body: { error?: string; retryable?: boolean } & Record<string, unknown> | null = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  if (!res.ok) {
    const retryable =
      typeof body?.retryable === "boolean" ? body.retryable : isRetryableStatus(res.status);
    throw new ApiError(String(body?.error || `Request failed (${res.status})`), res.status, retryable, body);
  }
  return body as T;
}

export function postJson<T = unknown>(url: string, payload: unknown, init: RequestInit = {}): Promise<T> {
  return apiJson<T>(url, {
    ...init,
    method: init.method ?? "POST",
    headers: { "Content-Type": "application/json", ...(init.headers || {}) },
    body: JSON.stringify(payload),
  });
}

export interface RunActionOptions<T> {
  /** Short verb phrase, e.g. "Archive 3 messages". Used in toasts and logs. */
  label: string;
  run: () => Promise<T>;
  success?: string | ((result: T) => string | null) | null;
  /** Extra success line, e.g. "Saved to Sent". */
  successDescription?: (result: T) => string | undefined;
  /** A button on the success toast, e.g. Undo. It stays longer then. */
  successAction?: ToastAction;
  /** Show a spinner toast while running (for slow actions like Send). */
  loading?: string;
  retryDelaysMs?: number[];
  accountId?: string | null;
  correlationId?: string;
  /** Called after the final failure, after the toast is shown. */
  onFinalFailure?: (err: unknown) => void;
  /** Stable id so a retry reuses the same toast. */
  toastId?: string;
  /**
   * Called when the error toast's Retry later succeeds. The original caller
   * already got `undefined` back, so this is its chance to finish the job
   * (close the composer, refresh a list).
   */
  onRetrySuccess?: (result: T) => void;
}

const DEFAULT_DELAYS = [1500, 4000, 9000];

export async function runAction<T>(opts: RunActionOptions<T>): Promise<T | undefined> {
  const toastId = opts.toastId ?? crypto.randomUUID();
  if (opts.loading) toast.loading(opts.loading, { id: toastId });
  try {
    const result = await retryWithBackoff(() => opts.run(), {
      delaysMs: opts.retryDelaysMs ?? DEFAULT_DELAYS,
      isRetryable: (err) => err instanceof ApiError && err.retryable,
      onRetry: (attempt, err, delay) => {
        const total = (opts.retryDelaysMs ?? DEFAULT_DELAYS).length;
        toast.loading(`${opts.label}: retrying (${attempt}/${total})…`, {
          id: toastId,
          description: `${errorMessage(err)}. Trying again in ${Math.round(delay / 1000)}s.`,
        });
      },
    });
    const msg =
      typeof opts.success === "function" ? opts.success(result) : opts.success === undefined ? `${opts.label}: done` : opts.success;
    if (msg) {
      toast.success(msg, {
        id: toastId,
        description: opts.successDescription?.(result),
        action: opts.successAction,
        duration: opts.successAction && 8000,
      });
    } else {
      toast.dismiss(toastId);
    }
    return result;
  } catch (err) {
    toast.error(`${opts.label} failed`, {
      id: toastId,
      description: errorMessage(err),
      action: {
        label: "Retry",
        onClick: () => {
          void runAction({ ...opts, toastId }).then((r) => {
            if (r !== undefined) opts.onRetrySuccess?.(r);
          });
        },
      },
    });
    reportClientFailure(opts, err);
    opts.onFinalFailure?.(err);
    return undefined;
  }
}

export function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

function reportClientFailure(opts: Pick<RunActionOptions<unknown>, "label" | "accountId" | "correlationId">, err: unknown) {
  // Best effort: if we are offline this fails too, and that is fine.
  void fetch("/api/logs", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    keepalive: true,
    body: JSON.stringify({
      action: opts.label.slice(0, 100),
      status: "failure",
      message: `${opts.label} failed in the browser: ${errorMessage(err)}`,
      accountId: opts.accountId ?? undefined,
      correlationId: opts.correlationId,
      details: err instanceof ApiError ? { status: err.status, retryable: err.retryable } : undefined,
    }),
  }).catch(() => {});
}
