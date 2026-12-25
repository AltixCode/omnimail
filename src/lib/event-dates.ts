/**
 * When an event happens, for the person looking at it. All-day events are
 * stored as UTC midnights with an exclusive end, so reading them as plain
 * times puts them on the wrong day outside UTC.
 */
interface EventTimes {
  startDate: string | Date;
  endDate: string | Date;
  isAllDay: boolean;
}

const localMidnight = (utc: Date) => new Date(utc.getUTCFullYear(), utc.getUTCMonth(), utc.getUTCDate());

export function eventStart(event: EventTimes): Date {
  const start = new Date(event.startDate);
  return event.isAllDay ? localMidnight(start) : start;
}

/** The last moment that belongs to the event. */
export function eventEnd(event: EventTimes): Date {
  const start = eventStart(event);
  const end = new Date(event.endDate);
  if (!event.isAllDay) return end > start ? new Date(end.getTime() - 1) : start;
  const last = localMidnight(end);
  if (last <= start) last.setTime(new Date(start.getFullYear(), start.getMonth(), start.getDate() + 1).getTime());
  return new Date(last.getTime() - 1);
}

export function occursOn(event: EventTimes, day: Date): boolean {
  const from = new Date(day.getFullYear(), day.getMonth(), day.getDate());
  const to = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1);
  return eventStart(event) < to && eventEnd(event) >= from;
}
