import { apiJson, postJson, runAction } from "./client-actions";
import { toast } from "./toast";

export interface SendResponse {
  success: true;
  duplicate?: boolean;
  messageId?: string;
  correlationId?: string;
  scheduled?: boolean;
  scheduledAt?: string;
  /** Held for the "Undo send" window; goes out when it ends. */
  undoable?: boolean;
  scheduledId?: string;
  undoSeconds?: number;
  sentCopy?: {
    stored: boolean;
    serverCopy: "appended" | "provider" | "local-only";
    folderId?: string;
    error?: string;
  } | null;
}

/**
 * Sends (or schedules) through /api/messages/send with one idempotency key for
 * the whole life of this message: automatic retries and the toast's Retry
 * button reuse it, so a retry after a lost response can never send twice.
 */
export async function sendWithFeedback(
  payload: Record<string, unknown> & { accountId?: string; subject?: string },
  opts: {
    label?: string;
    clientSendId?: string;
    scheduled?: boolean;
    /** The toast's Retry delivered it after the first attempt gave up. */
    onRetrySuccess?: (res: SendResponse) => void;
    /** The user pressed Undo; the email is back as this draft. */
    onUndone?: (draftId: string) => void;
  } = {},
): Promise<SendResponse | undefined> {
  const clientSendId = opts.clientSendId ?? crypto.randomUUID();
  const subject = (payload.subject as string) || "(no subject)";
  const result = await runAction<SendResponse>({
    label: opts.label ?? (opts.scheduled ? "Schedule message" : "Send message"),
    loading: opts.scheduled ? "Scheduling…" : `Sending "${truncate(subject)}"…`,
    accountId: payload.accountId ?? null,
    correlationId: clientSendId,
    onRetrySuccess: opts.onRetrySuccess,
    run: () => postJson<SendResponse>("/api/messages/send", { ...payload, clientSendId, origin: "web" }),
    success: (res) => {
      if (res.undoable) return null;
      if (res.scheduled) {
        return `Scheduled for ${new Date(res.scheduledAt!).toLocaleString()}`;
      }
      const copy = res.sentCopy;
      if (copy && (!copy.stored || copy.serverCopy === "local-only")) {
        toast.warning("Message sent", {
          description: copy.stored
            ? `It is in OmniMail's Sent folder, but the mail server did not take a copy (${copy.error || "unknown error"}). Details are in Settings → Activity.`
            : `The recipients got it, but saving it to Sent failed (${copy.error || "unknown error"}). Details are in Settings → Activity.`,
        });
        return null;
      }
      return res.duplicate ? "Message was already sent" : "Message sent";
    },
    successDescription: (res) =>
      res.scheduled
        ? undefined
        : res.sentCopy?.serverCopy === "appended"
          ? "Saved to Sent on your mail server"
          : "Saved to Sent",
  });
  if (result?.undoable && result.scheduledId) {
    holdSend(result.scheduledId, result.undoSeconds ?? 5, subject, opts.onUndone);
  }
  return result;
}

/** Sends still inside their undo window: scheduled id to toast id. */
export const heldSends = new Map<string, string>();

function holdSend(id: string, seconds: number, subject: string, onUndone?: (draftId: string) => void) {
  const toastId = `held-${id}`;
  heldSends.set(id, toastId);
  toast.info(`Sending "${truncate(subject)}"…`, {
    id: toastId,
    duration: seconds * 1000,
    action: {
      label: "Undo",
      onClick: () => {
        heldSends.delete(id);
        void runAction({
          label: "Undo send",
          toastId,
          success: "Not sent. Saved as a draft.",
          retryDelaysMs: [],
          run: () => postJson<{ draftId: string }>(`/api/messages/scheduled/${id}/undo`, {}),
        }).then((res) => res && onUndone?.(res.draftId));
      },
    },
  });
  // The live stream normally confirms the delivery; check once if it did not.
  setTimeout(async () => {
    if (!heldSends.has(id)) return;
    const res = await apiJson<{ message: { status: string; error?: string | null } }>(
      `/api/messages/scheduled/${id}`,
    ).catch(() => null);
    if (!res || !heldSends.delete(id)) return;
    if (res.message.status === "sent") {
      toast.success("Message sent", { id: toastId, description: "Saved to Sent" });
    } else if (res.message.status === "failed") {
      toast.error("Message not sent", {
        id: toastId,
        description: res.message.error || "Open Scheduled to retry.",
      });
    } else {
      toast.warning("Still sending", { id: toastId, description: "It stays in Scheduled until it goes out." });
    }
  }, seconds * 1000 + 8000);
}

function truncate(s: string, n = 40) {
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}
