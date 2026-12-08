import prisma from "@/lib/db";
import type { StreamEvent } from "./event-bus";

/**
 * Per-subscriber filter for the SSE stream.
 *
 * The event bus is process-wide: every worker broadcasts every user's events
 * into it. Without this filter each connected browser or phone received every
 * other user's new-mail events (sender and subject included) and showed them
 * as notifications, which is also how mail from an account you had disabled
 * could still "arrive" when the same mailbox was connected and enabled under
 * another OmniMail user.
 *
 * An event is delivered only if it resolves to one of the subscriber's own
 * accounts; new mail additionally needs that account to have sync enabled.
 * Events that resolve to no owner are dropped (fail closed).
 */

export interface SubscriberScope {
  userId: string;
  allAccountIds: Set<string>;
  activeAccountIds: Set<string>;
  folderAccount: Map<string, string>;
  calendarAccount: Map<string, string>;
}

type Resolution = { kind: "account"; accountId: string } | { kind: "unknown-ref" } | { kind: "none" };

function resolveOwner(event: StreamEvent, scope: SubscriberScope): Resolution {
  const d = (event.data ?? {}) as Record<string, unknown> & { message?: { accountId?: unknown } };
  const accountId: unknown = d.accountId ?? d.message?.accountId;
  if (typeof accountId === "string" && accountId) return { kind: "account", accountId };
  if (typeof d.folderId === "string" && d.folderId) {
    const acc = scope.folderAccount.get(d.folderId);
    return acc ? { kind: "account", accountId: acc } : { kind: "unknown-ref" };
  }
  if (typeof d.calendarId === "string" && d.calendarId) {
    const acc = scope.calendarAccount.get(d.calendarId);
    return acc ? { kind: "account", accountId: acc } : { kind: "unknown-ref" };
  }
  return { kind: "none" };
}

export function shouldDeliverEvent(event: StreamEvent, scope: SubscriberScope): boolean {
  if (event.type === "heartbeat") return true;
  if (event.type === "accounts-changed") return (event.data as { userId?: string })?.userId === scope.userId;
  const owner = resolveOwner(event, scope);
  if (owner.kind !== "account") return false;
  if (!scope.allAccountIds.has(owner.accountId)) return false;
  if (event.type === "new-message" && !scope.activeAccountIds.has(owner.accountId)) return false;
  return true;
}

export async function loadSubscriberScope(userId: string): Promise<SubscriberScope> {
  const accounts = await prisma.mailAccount.findMany({
    where: { userId },
    select: {
      id: true,
      syncActive: true,
      folders: { select: { id: true } },
      calendars: { select: { id: true } },
    },
  });
  const scope: SubscriberScope = {
    userId,
    allAccountIds: new Set(),
    activeAccountIds: new Set(),
    folderAccount: new Map(),
    calendarAccount: new Map(),
  };
  for (const a of accounts) {
    scope.allAccountIds.add(a.id);
    if (a.syncActive) scope.activeAccountIds.add(a.id);
    for (const f of a.folders) scope.folderAccount.set(f.id, a.id);
    for (const c of a.calendars) scope.calendarAccount.set(c.id, a.id);
  }
  return scope;
}

export interface EventGate {
  ready: Promise<void>;
  allow(event: StreamEvent): Promise<boolean>;
}

/**
 * Wraps a scope with reloads: when the owner changes their accounts, and when
 * an event names a folder or calendar the cached scope does not know yet
 * (sync creates folders as it finds them).
 */
export function createEventGate(
  userId: string,
  loader: (userId: string) => Promise<SubscriberScope> = loadSubscriberScope,
  opts: { minReloadIntervalMs?: number } = {},
): EventGate {
  const minGap = opts.minReloadIntervalMs ?? 3000;
  let scope: SubscriberScope | null = null;
  let lastLoad = 0;
  let loading: Promise<void> | null = null;

  const reload = () => {
    loading ??= loader(userId)
      .then((s) => {
        scope = s;
        lastLoad = Date.now();
      })
      .catch(() => {})
      .finally(() => {
        loading = null;
      });
    return loading;
  };

  const ready = reload();

  return {
    ready,
    async allow(event) {
      if (!scope) await reload();
      if (!scope) return event.type === "heartbeat";
      if (event.type === "accounts-changed" && shouldDeliverEvent(event, scope)) {
        await reload();
        return true;
      }
      if (resolveOwner(event, scope).kind === "unknown-ref" && Date.now() - lastLoad >= minGap) {
        await reload();
      }
      return shouldDeliverEvent(event, scope);
    },
  };
}
