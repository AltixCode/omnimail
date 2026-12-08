import prisma from "@/lib/db";

/**
 * Two guards that make it safe for clients to retry a send automatically:
 *
 * - classifySendError says whether trying again can help (a timeout can; a
 *   wrong password or a rejected recipient cannot) and gives the user a message
 *   they can act on.
 * - runIdempotentSend makes a retry with the same client key a no-op once the
 *   first attempt was accepted by the SMTP server, so a lost response never
 *   turns into a second copy in the recipient's inbox.
 */

export interface SendErrorInfo {
  retryable: boolean;
  code: "network" | "temporary" | "auth" | "rejected" | "config" | "unknown";
  message: string;
}

const NETWORK_CODES = new Set(["ETIMEDOUT", "ECONNECTION", "ESOCKET", "EDNS", "ECONNRESET", "ECONNREFUSED", "EPIPE", "EAI_AGAIN", "ENETUNREACH", "EHOSTUNREACH", "ETLS"]);

export function classifySendError(err: unknown): SendErrorInfo {
  const e = (err ?? {}) as { code?: string; responseCode?: number; message?: string; response?: string };
  const raw = (e.response || e.message || String(err) || "Unknown error").toString();
  const code = typeof e.code === "string" ? e.code : "";
  const rc = typeof e.responseCode === "number" ? e.responseCode : 0;

  if (code === "EAUTH" || rc === 535 || rc === 534 || rc === 530) {
    return {
      retryable: false,
      code: "auth",
      message: `The mail server rejected the SMTP login. Check this account's password or app password in Settings. (${raw})`,
    };
  }
  if (NETWORK_CODES.has(code)) {
    return { retryable: true, code: "network", message: `Could not reach the mail server (${code}). ${raw}` };
  }
  if (rc >= 400 && rc < 500) {
    return { retryable: true, code: "temporary", message: `The mail server asked to try again later (${rc}). ${raw}` };
  }
  if (rc >= 500) {
    return { retryable: false, code: "rejected", message: `The mail server refused the message (${rc}). ${raw}` };
  }
  if (code === "EENVELOPE" || code === "EMESSAGE") {
    return { retryable: false, code: "rejected", message: raw };
  }
  if (/account not found|no smtp|not configured/i.test(raw)) {
    return { retryable: false, code: "config", message: raw };
  }
  return { retryable: false, code: "unknown", message: raw };
}

export type SendOutcome =
  | { success: true; messageId?: string; [k: string]: unknown }
  | { success: false; error?: string; retryable?: boolean; [k: string]: unknown };

export class SendInProgressError extends Error {
  readonly status = 409;
  readonly retryable = true;
  constructor() {
    super("This message is already being sent. Wait for it to finish.");
    this.name = "SendInProgressError";
  }
}

const globalForGuard = globalThis as unknown as { omnimailSendsInFlight?: Map<string, number> };
const inFlight = (globalForGuard.omnimailSendsInFlight ??= new Map<string, number>());
const recentSuccess = new Map<string, { at: number; result: SendOutcome }>();
const IN_FLIGHT_TTL_MS = 5 * 60 * 1000;

export async function runIdempotentSend<T extends SendOutcome>(
  userId: string,
  key: string | undefined | null,
  send: () => Promise<T>,
): Promise<{ duplicate: boolean; result: T }> {
  if (!key) return { duplicate: false, result: await send() };
  const k = `${userId}:${key}`;

  const cached = recentSuccess.get(k);
  if (cached) return { duplicate: true, result: cached.result as T };

  const startedAt = inFlight.get(k);
  if (startedAt && Date.now() - startedAt < IN_FLIGHT_TTL_MS) throw new SendInProgressError();

  // Claim the key before any await, so a concurrent duplicate sees it.
  inFlight.set(k, Date.now());
  try {
    const prior = await prisma.activityLog.findFirst({
      where: { userId, correlationId: key, category: "send", action: "smtp", status: "success" },
      orderBy: { createdAt: "desc" },
      select: { details: true },
    });
    if (prior) {
      let messageId: string | undefined;
      try {
        messageId = (JSON.parse(prior.details || "{}") as { messageId?: string }).messageId;
      } catch {}
      return { duplicate: true, result: { success: true, messageId } as T };
    }

    const result = await send();
    if (result.success) {
      recentSuccess.set(k, { at: Date.now(), result });
      if (recentSuccess.size > 2000) {
        const cutoff = Date.now() - 24 * 3600 * 1000;
        for (const [key2, v] of recentSuccess) if (v.at < cutoff) recentSuccess.delete(key2);
      }
    }
    return { duplicate: false, result };
  } finally {
    inFlight.delete(k);
  }
}
