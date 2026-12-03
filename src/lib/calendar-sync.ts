export interface IncomingCalendarEvent {
  uid: string;
  summary: string;
  description: string | null;
  location: string | null;
  startDate: Date;
  endDate: Date;
  isAllDay: boolean;
  timezone: string | null;
  rrule: string | null;
  etag: string | null;
  rawIcs: string | null;
}

export interface ExistingCalendarEvent {
  id: string;
  uid: string;
  summary: string;
  description: string | null;
  location: string | null;
  startDate: Date;
  endDate: Date;
  isAllDay: boolean;
  timezone: string | null;
  rrule: string | null;
  etag: string | null;
  rawIcs: string | null;
}

/**
 * Verifies a CalDAV REPORT response body is an actual XML multistatus payload
 * rather than an HTML login page or empty response, preventing accidental wipe.
 */
export function isValidCalDavMultistatus(xml: string): boolean {
  if (!xml || typeof xml !== "string") return false;
  return /<[^:>]*:?multistatus\b/i.test(xml);
}

/**
 * Allows pruning stale local events whenever parsing completed with zero errors,
 * including when the remote calendar is completely empty (activeUidCount === 0).
 */
export function shouldPruneCalendarEvents(opts: {
  parseErrors: number;
  activeUidCount: number;
}): boolean {
  return opts.parseErrors === 0;
}

function sameOptionalString(a: string | null | undefined, b: string | null | undefined): boolean {
  return (a ?? null) === (b ?? null);
}

function isEventUnchanged(
  incoming: IncomingCalendarEvent,
  existing: ExistingCalendarEvent
): boolean {
  if (incoming.etag && existing.etag) {
    return incoming.etag === existing.etag;
  }

  return (
    incoming.summary === existing.summary &&
    sameOptionalString(incoming.description, existing.description) &&
    sameOptionalString(incoming.location, existing.location) &&
    incoming.startDate.getTime() === existing.startDate.getTime() &&
    incoming.endDate.getTime() === existing.endDate.getTime() &&
    incoming.isAllDay === existing.isAllDay &&
    sameOptionalString(incoming.timezone, existing.timezone) &&
    sameOptionalString(incoming.rrule, existing.rrule) &&
    sameOptionalString(incoming.rawIcs, existing.rawIcs) &&
    sameOptionalString(incoming.etag, existing.etag)
  );
}

/**
 * Diffs incoming parsed events against existing DB rows for a calendar so
 * unchanged rows are skipped and new/modified rows can be batched.
 */
export function partitionCalendarEventChanges(
  incoming: IncomingCalendarEvent[],
  existing: ExistingCalendarEvent[]
): {
  toCreate: IncomingCalendarEvent[];
  toUpdate: Array<{ id: string; data: IncomingCalendarEvent }>;
  unchangedCount: number;
} {
  const existingByUid = new Map<string, ExistingCalendarEvent>();
  for (const row of existing) {
    existingByUid.set(row.uid, row);
  }

  // Deduplicate incoming events by uid (last-write-wins if duplicate uid appears)
  const dedupedIncoming = new Map<string, IncomingCalendarEvent>();
  for (const ev of incoming) {
    dedupedIncoming.set(ev.uid, ev);
  }

  const toCreate: IncomingCalendarEvent[] = [];
  const toUpdate: Array<{ id: string; data: IncomingCalendarEvent }> = [];
  let unchangedCount = 0;

  for (const ev of dedupedIncoming.values()) {
    const match = existingByUid.get(ev.uid);
    if (!match) {
      toCreate.push(ev);
    } else if (isEventUnchanged(ev, match)) {
      unchangedCount++;
    } else {
      toUpdate.push({ id: match.id, data: ev });
    }
  }

  return { toCreate, toUpdate, unchangedCount };
}
