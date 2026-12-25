import ICAL from "ical.js";
import { BadRequestError } from "./bad-request";
import { getWallClockInTimezone, normalizeTimezone } from "./timezone";

/** Reading and writing one calendar event as iCalendar, without losing what other apps put in it. */

export interface EventFields {
  summary: string;
  description: string | null;
  location: string | null;
  start: Date;
  /** Exclusive, as iCalendar has it. */
  end: Date;
  isAllDay: boolean;
  rrule: string | null;
}

const DAY = 86_400_000;
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * The start and end a request asks for. Plain dates ("2026-12-24") name the
 * first and last day; whole days are kept as UTC midnights.
 */
export function eventTimes(input: { startDate: unknown; endDate: unknown; isAllDay: boolean }): { start: Date; end: Date } {
  let start = new Date(String(input.startDate));
  let end = new Date(String(input.endDate));
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) throw new BadRequestError("Enter a valid start and end date");
  if (input.isAllDay) {
    start = new Date(Math.floor(start.getTime() / DAY) * DAY);
    end = new Date(Math.floor(end.getTime() / DAY) * DAY + (DATE_ONLY.test(String(input.endDate)) ? DAY : 0));
    if (end.getTime() === start.getTime() && !DATE_ONLY.test(String(input.endDate))) end = new Date(end.getTime() + DAY);
    if (end <= start) throw new BadRequestError("The event cannot end before it starts");
  } else if (end < start) throw new BadRequestError("The event cannot end before it starts");
  return { start, end };
}

/** Occurrences of a series are listed as `<id>_<start in ms>`. */
export function splitEventId(id: string): { id: string; occurrence: Date | null } {
  const match = id.match(/^(.+)_(\d{10,})$/);
  return match ? { id: match[1]!, occurrence: new Date(Number(match[2])) } : { id, occurrence: null };
}

/** `tzid` as the event writes it, which may be a Windows name. */
function icalTime(at: Date, isAllDay: boolean, tzid: string | null): ICAL.Time {
  if (isAllDay) return new ICAL.Time({ year: at.getUTCFullYear(), month: at.getUTCMonth() + 1, day: at.getUTCDate(), isDate: true }, ICAL.Timezone.localTimezone);
  const zone = normalizeTimezone(tzid);
  if (!zone || zone === "UTC") return ICAL.Time.fromJSDate(at, true);
  const { year, month, day, hour, minute, second } = getWallClockInTimezone(at, zone);
  return new ICAL.Time({ year, month, day, hour, minute, second, isDate: false }, ICAL.Timezone.localTimezone);
}

function setTime(vevent: ICAL.Component, name: string, at: Date, isAllDay: boolean, tzid: string | null) {
  vevent.removeAllProperties(name);
  addTime(vevent, name, icalTime(at, isAllDay, tzid), isAllDay ? null : tzid);
}

function addTime(vevent: ICAL.Component, name: string, value: ICAL.Time, tzid: string | null) {
  const property = new ICAL.Property(name);
  if (value.isDate) property.resetType("date");
  property.setValue(value);
  if (tzid && normalizeTimezone(tzid) !== "UTC") property.setParameter("tzid", tzid);
  vevent.addProperty(property);
}

const zoneOf = (vevent: ICAL.Component, name = "dtstart"): string | null => {
  const tzid = vevent.getFirstProperty(name)?.getParameter("tzid");
  return typeof tzid === "string" && normalizeTimezone(tzid) ? tzid : null;
};

const oneLine = (text: string) => text.replace(/[\r\n]+/g, " ");

function setText(vevent: ICAL.Component, name: string, value: string | null) {
  if (value) vevent.updatePropertyWithValue(name, value);
  else vevent.removeAllProperties(name);
}

function parse(ics: string) {
  const root = new ICAL.Component(ICAL.parse(ics.startsWith("BEGIN:VCALENDAR") ? ics : `BEGIN:VCALENDAR\r\nVERSION:2.0\r\n${ics}\r\nEND:VCALENDAR`));
  const vevents = root.getAllSubcomponents("vevent");
  const recurrenceId = (v: ICAL.Component) => v.getFirstPropertyValue("recurrence-id")?.toString() ?? null;
  return {
    root,
    /** The changed occurrence with that id, or without one the event itself. */
    find: (id: string | null) => vevents.find((v) => recurrenceId(v) === id) ?? (id === null ? vevents[0] : undefined),
  };
}

function touch(vevent: ICAL.Component) {
  vevent.updatePropertyWithValue("dtstamp", ICAL.Time.fromJSDate(new Date(), true));
  vevent.updatePropertyWithValue("sequence", Number(vevent.getFirstPropertyValue("sequence") ?? 0) + 1);
}

export function newEventIcs(
  event: EventFields & { uid: string; organizer?: { name: string; email: string } | null; attendees?: string[] },
): string {
  const root = new ICAL.Component("vcalendar");
  root.addPropertyWithValue("version", "2.0");
  root.addPropertyWithValue("prodid", "-//OmniMail//EN");
  root.addPropertyWithValue("calscale", "GREGORIAN");
  root.addPropertyWithValue("method", "REQUEST");
  const vevent = new ICAL.Component("vevent");
  root.addSubcomponent(vevent);
  vevent.addPropertyWithValue("uid", event.uid);
  vevent.addPropertyWithValue("dtstamp", ICAL.Time.fromJSDate(new Date(), true));
  setTime(vevent, "dtstart", event.start, event.isAllDay, null);
  setTime(vevent, "dtend", event.end, event.isAllDay, null);
  vevent.addPropertyWithValue("summary", oneLine(event.summary));
  if (event.organizer) {
    const organizer = vevent.addPropertyWithValue("organizer", `mailto:${oneLine(event.organizer.email)}`);
    organizer.setParameter("cn", oneLine(event.organizer.name).replaceAll('"', ""));
  }
  for (const email of event.attendees ?? []) {
    const attendee = vevent.addPropertyWithValue("attendee", `mailto:${oneLine(email)}`);
    for (const [key, value] of Object.entries({ cutype: "INDIVIDUAL", role: "REQ-PARTICIPANT", partstat: "NEEDS-ACTION", rsvp: "TRUE", cn: oneLine(email) })) {
      attendee.setParameter(key, value);
    }
  }
  if (event.rrule) vevent.addPropertyWithValue("rrule", ICAL.Recur.fromString(event.rrule.replace(/^RRULE:/i, "")));
  setText(vevent, "description", event.description);
  setText(vevent, "location", event.location && oneLine(event.location));
  vevent.addPropertyWithValue("status", "CONFIRMED");
  return root.toString();
}

export function editEventIcs(ics: string, recurrenceId: string | null, patch: Partial<EventFields>): string {
  const { root, find } = parse(ics);
  const vevent = find(recurrenceId);
  if (!vevent) throw new BadRequestError("This event has changed. Refresh the calendar and try again.");
  if (patch.summary !== undefined) vevent.updatePropertyWithValue("summary", oneLine(patch.summary));
  if (patch.description !== undefined) setText(vevent, "description", patch.description);
  if (patch.location !== undefined) setText(vevent, "location", patch.location && oneLine(patch.location));
  if (patch.start && patch.end) {
    const before = vevent.getFirstPropertyValue("dtstart") as ICAL.Time;
    const isAllDay = patch.isAllDay ?? before.isDate;
    const tzid = zoneOf(vevent);
    setTime(vevent, "dtstart", patch.start, isAllDay, tzid);
    vevent.removeAllProperties("duration");
    setTime(vevent, "dtend", patch.end, isAllDay, tzid);
    moveExceptions(vevent, before, tzid);
  }
  touch(vevent);
  return root.toString();
}

/** Left-out dates name exact starts, so they have to move along with the series. */
function moveExceptions(vevent: ICAL.Component, before: ICAL.Time, tzid: string | null) {
  const start = vevent.getFirstPropertyValue("dtstart") as ICAL.Time;
  const left = vevent.getAllProperties("exdate").flatMap((p) => p.getValues() as ICAL.Time[]);
  if (left.length === 0) return;
  const days = Math.round((Date.UTC(start.year, start.month - 1, start.day) - Date.UTC(before.year, before.month - 1, before.day)) / DAY);
  vevent.removeAllProperties("exdate");
  for (const old of left) {
    const moved = start.clone();
    moved.year = old.year;
    moved.month = old.month;
    moved.day = old.day + days;
    addTime(vevent, "exdate", moved, start.isDate ? null : tzid);
  }
}

/** Leaves one occurrence out of a series: by its start, or by the recurrence id of one that was changed. */
export function dropOccurrence(ics: string, which: Date | string): string {
  const { root, find } = parse(ics);
  const series = find(null);
  if (!series) throw new BadRequestError("This event has changed. Refresh the calendar and try again.");
  if (typeof which === "string") {
    const changed = find(which);
    const id = changed?.getFirstPropertyValue("recurrence-id") as ICAL.Time | undefined;
    if (!changed || !id) throw new BadRequestError("This event has changed. Refresh the calendar and try again.");
    const tzid = zoneOf(changed, "recurrence-id");
    root.removeSubcomponent(changed);
    if (series !== changed) addTime(series, "exdate", id.clone(), tzid);
  } else {
    const tzid = zoneOf(series);
    const { isDate } = series.getFirstPropertyValue("dtstart") as ICAL.Time;
    addTime(series, "exdate", icalTime(which, isDate, tzid), isDate ? null : tzid);
  }
  touch(series);
  return root.toString();
}

/** METHOD belongs in invitation mail; calendar servers may refuse a file that has it. */
export function forCalendarServer(ics: string): string {
  return ics.replace(/^METHOD:.*\r?\n/gim, "");
}
