import { postJson, runAction } from "./client-actions";
import { toast } from "./toast";

export interface SendResponse {
  success: true;
  duplicate?: boolean;
  messageId?: string;
  correlationId?: string;
  scheduled?: boolean;
  scheduledAt?: string;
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
  } = {},
): Promise<SendResponse | undefined> {
  const clientSendId = opts.clientSendId ?? crypto.randomUUID();
  const subject = (payload.subject as string) || "(no subject)";
  return runAction<SendResponse>({
    label: opts.label ?? (opts.scheduled ? "Schedule message" : "Send message"),
    loading: opts.scheduled ? "Scheduling…" : `Sending "${truncate(subject)}"…`,
    accountId: payload.accountId ?? null,
    correlationId: clientSendId,
    onRetrySuccess: opts.onRetrySuccess,
    run: () => postJson<SendResponse>("/api/messages/send", { ...payload, clientSendId, origin: "web" }),
    success: (res) => {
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
}

function truncate(s: string, n = 40) {
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}
