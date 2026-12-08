import prisma from "@/lib/db";

/**
 * Per-user activity log: every send, Sent-copy step, sync, IMAP action and
 * account change is recorded here so the user (Settings → Activity) and an
 * operator can see exactly what happened and whether it worked.
 *
 * Rules:
 * - logActivity never throws: logging must not break the operation it records.
 * - details are sanitized: no credentials, tokens, message bodies or attachment data.
 * - every row is also written to stdout as one JSON line, so container logs carry
 *   the same trail even if the database write fails.
 */

export type ActivityCategory = "send" | "sync" | "action" | "account" | "scheduled" | "client";
export type ActivityStatus = "started" | "success" | "failure" | "retry" | "info";

export interface ActivityInput {
  userId: string;
  accountId?: string | null;
  category: ActivityCategory;
  action: string;
  status: ActivityStatus;
  message: string;
  details?: unknown;
  correlationId?: string | null;
}

export interface ActivityItem {
  id: string;
  accountId: string | null;
  category: string;
  action: string;
  status: string;
  message: string;
  details: unknown;
  correlationId: string | null;
  createdAt: string;
}

export const ACTIVITY_RETENTION_DAYS = 30;
const MAX_STRING = 1000;
const MAX_MESSAGE = 500;
const SENSITIVE_KEY =
  /pass(word)?|passenc|secret|token|authorization|cookie|api[-_]?key|^body(html|text)?$|^html$|^text$|^content$|attachments?|database[-_]?url|dsn/i;

export function sanitizeDetails(value: unknown, seen = new WeakSet<object>(), depth = 0): unknown {
  if (value === null || value === undefined) return value ?? null;
  if (typeof value === "string") {
    return value.length > MAX_STRING ? `${value.slice(0, MAX_STRING)}…` : value;
  }
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value === "bigint") return value.toString();
  if (value instanceof Date) return value.toISOString();
  if (value instanceof Error) return { name: value.name, message: sanitizeDetails(value.message) };
  if (typeof value !== "object") return String(value);
  if (seen.has(value)) return "[circular]";
  if (depth > 5) return "[depth]";
  seen.add(value);
  if (Array.isArray(value)) {
    return value.slice(0, 50).map((v) => sanitizeDetails(v, seen, depth + 1));
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] = SENSITIVE_KEY.test(k) ? "[redacted]" : sanitizeDetails(v, seen, depth + 1);
  }
  return out;
}

let writesSincePrune = 0;

export async function logActivity(input: ActivityInput): Promise<void> {
  const details = input.details === undefined ? undefined : sanitizeDetails(input.details);
  const message = (input.message || "").slice(0, MAX_MESSAGE);
  try {
    // One structured line per event for the container log.
    console.log(
      JSON.stringify({
        at: new Date().toISOString(),
        scope: "activity",
        userId: input.userId,
        accountId: input.accountId ?? null,
        category: input.category,
        action: input.action,
        status: input.status,
        message,
        correlationId: input.correlationId ?? null,
        details,
      }),
    );
  } catch {
    // stdout failures are not worth failing over
  }
  try {
    await prisma.activityLog.create({
      data: {
        userId: input.userId,
        accountId: input.accountId ?? null,
        category: input.category,
        action: input.action.slice(0, 100),
        status: input.status,
        message,
        details: details === undefined ? null : JSON.stringify(details),
        correlationId: input.correlationId?.slice(0, 200) ?? null,
      },
    });
    if (++writesSincePrune >= 500) {
      writesSincePrune = 0;
      pruneActivity(ACTIVITY_RETENTION_DAYS).catch(() => {});
    }
  } catch (err) {
    console.warn("[activity-log] write failed:", err instanceof Error ? err.message : err);
  }
}

/** Logs the same event for every owner of `accountId` without the caller looking the user up. */
export async function logAccountActivity(
  accountId: string,
  input: Omit<ActivityInput, "userId" | "accountId">,
): Promise<void> {
  try {
    const acc = await prisma.mailAccount.findUnique({ where: { id: accountId }, select: { userId: true } });
    if (!acc) return;
    await logActivity({ ...input, userId: acc.userId, accountId });
  } catch {
    // never throw
  }
}

export async function pruneActivity(retentionDays = ACTIVITY_RETENTION_DAYS): Promise<number> {
  const cutoff = new Date(Date.now() - retentionDays * 24 * 3600 * 1000);
  const res = await prisma.activityLog.deleteMany({ where: { createdAt: { lt: cutoff } } });
  return res.count;
}

export interface ActivityQuery {
  category?: string;
  status?: string;
  accountId?: string;
  correlationId?: string;
  cursor?: string;
  limit?: number;
}

export async function listActivity(
  userId: string,
  q: ActivityQuery,
): Promise<{ items: ActivityItem[]; nextCursor: string | null }> {
  const limit = Math.min(200, Math.max(1, q.limit ?? 50));
  const rows = await prisma.activityLog.findMany({
    where: {
      userId,
      ...(q.category ? { category: q.category } : {}),
      ...(q.status ? { status: q.status } : {}),
      ...(q.accountId ? { accountId: q.accountId } : {}),
      ...(q.correlationId ? { correlationId: q.correlationId } : {}),
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: limit + 1,
    ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
  });
  const page = rows.slice(0, limit);
  return {
    items: page.map((r) => ({
      id: r.id,
      accountId: r.accountId,
      category: r.category,
      action: r.action,
      status: r.status,
      message: r.message,
      details: parseDetails(r.details),
      correlationId: r.correlationId,
      createdAt: r.createdAt.toISOString(),
    })),
    nextCursor: rows.length > limit ? page[page.length - 1].id : null,
  };
}

function parseDetails(raw: string | null): unknown {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}
