import test from "node:test";
import assert from "node:assert/strict";
import ICAL from "ical.js";
import { dropOccurrence, editEventIcs, eventTimes, forCalendarServer, newEventIcs, splitEventId } from "../src/lib/event-ics";
import { eventEnd, eventStart, occursOn } from "../src/lib/event-dates";

const vevents = (ics: string) => new ICAL.Component(ICAL.parse(ics)).getAllSubcomponents("vevent");
const prop = (ics: string, name: string, index = 0) => vevents(ics)[index]!.getFirstPropertyValue(name)?.toString();
const occurrences = (ics: string, count: number) => {
  const it = new ICAL.Event(vevents(ics)[0]!).iterator();
  return Array.from({ length: count }, () => it.next()?.toString()).filter(Boolean);
};
const base = {
  uid: "u1",
  summary: "Lunch, then; walk",
  description: "a\nb",
  location: "Here, there",
  start: new Date("2026-12-24T10:00:00Z"),
  end: new Date("2026-12-24T11:00:00Z"),
  isAllDay: false,
  rrule: null,
};
const SERIES = [
  "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//x//EN",
  "BEGIN:VEVENT", "UID:s1", "DTSTAMP:20260101T000000Z", "SEQUENCE:2",
  "DTSTART;TZID=Europe/Berlin:20260105T100000", "DTEND;TZID=Europe/Berlin:20260105T110000",
  "RRULE:FREQ=WEEKLY", "SUMMARY:Standup", "ATTENDEE;PARTSTAT=ACCEPTED:mailto:a@example.com",
  "BEGIN:VALARM", "ACTION:DISPLAY", "TRIGGER:-PT15M", "DESCRIPTION:x", "END:VALARM", "END:VEVENT",
  "BEGIN:VEVENT", "UID:s1", "DTSTAMP:20260101T000000Z", "RECURRENCE-ID;TZID=Europe/Berlin:20260112T100000",
  "DTSTART;TZID=Europe/Berlin:20260112T140000", "DTEND;TZID=Europe/Berlin:20260112T150000", "SUMMARY:Standup late", "END:VEVENT",
  "END:VCALENDAR",
].join("\r\n");

test("dates without a time are whole days, the last one included", () => {
  const t = eventTimes({ startDate: "2026-12-24", endDate: "2026-12-26", isAllDay: true });
  assert.equal(t.start.toISOString(), "2026-12-24T00:00:00.000Z");
  assert.equal(t.end.toISOString(), "2026-12-27T00:00:00.000Z");
});

test("an all-day event sent as moments still lasts a day", () => {
  const t = eventTimes({ startDate: "2026-12-24T09:00:00Z", endDate: "2026-12-24T10:00:00Z", isAllDay: true });
  assert.equal(t.end.toISOString(), "2026-12-25T00:00:00.000Z");
});

test("impossible times are refused", () => {
  assert.throws(() => eventTimes({ startDate: "soon", endDate: "2026-12-24", isAllDay: false }), /date/i);
  assert.throws(() => eventTimes({ startDate: "2026-12-24T10:00Z", endDate: "2026-12-24T09:00Z", isAllDay: false }), /before/i);
  assert.throws(() => eventTimes({ startDate: "2026-12-24", endDate: "2026-12-23", isAllDay: true }), /before/i);
});

test("a new event survives commas, semicolons and line breaks, and cannot smuggle in lines", () => {
  const ics = newEventIcs({ ...base, summary: "Lunch, then; walk\r\nATTENDEE:mailto:evil@example.com", organizer: { name: 'A "B"', email: "a@example.com" }, attendees: ["b@example.com"] });
  assert.equal(prop(ics, "location"), "Here, there");
  assert.equal(prop(ics, "description"), "a\nb");
  assert.equal(vevents(ics)[0]!.getAllProperties("attendee").length, 1);
  assert.match(ics, /DTSTART:20261224T100000Z/);
  assert.match(ics, /METHOD:REQUEST/);
  assert.doesNotMatch(forCalendarServer(ics), /METHOD/);
});

test("an all-day event has date values and an exclusive end", () => {
  const ics = newEventIcs({ ...base, ...eventTimes({ startDate: "2026-12-24", endDate: "2026-12-24", isAllDay: true }), isAllDay: true });
  assert.match(ics, /DTSTART;VALUE=DATE:20261224/);
  assert.match(ics, /DTEND;VALUE=DATE:20261225/);
});

test("an edit changes only what was edited and keeps zone, guests, alarm and the moved occurrence", () => {
  const ics = editEventIcs(SERIES, null, { summary: "Daily", start: new Date("2026-01-05T08:00:00Z"), end: new Date("2026-01-05T09:00:00Z") });
  assert.match(ics, /DTSTART;TZID=Europe\/Berlin:20260105T090000/);
  assert.equal(prop(ics, "summary"), "Daily");
  assert.equal(prop(ics, "sequence"), "3");
  assert.match(ics, /PARTSTAT=ACCEPTED/);
  assert.match(ics, /BEGIN:VALARM/);
  assert.equal(prop(ics, "summary", 1), "Standup late");
});

test("one moved occurrence can be edited on its own", () => {
  const ics = editEventIcs(SERIES, "2026-01-12T10:00:00", { summary: "Later" });
  assert.equal(prop(ics, "summary"), "Standup");
  assert.equal(prop(ics, "summary", 1), "Later");
});

test("emptying a field removes it, switching to all day rewrites both ends", () => {
  const made = newEventIcs(base);
  const ics = editEventIcs(made, null, { location: null, isAllDay: true, start: new Date("2026-12-24T00:00:00Z"), end: new Date("2026-12-25T00:00:00Z") });
  assert.equal(prop(ics, "location"), undefined);
  assert.match(ics, /DTSTART;VALUE=DATE:20261224/);
  const back = editEventIcs(ics, null, { isAllDay: false, start: base.start, end: base.end });
  assert.match(back, /DTSTART:20261224T100000Z/);
});

test("deleting one occurrence leaves the rest of the series", () => {
  assert.equal(occurrences(SERIES, 3)[2], "2026-01-19T10:00:00");
  const ics = dropOccurrence(SERIES, new Date("2026-01-19T09:00:00Z"));
  assert.deepEqual(occurrences(ics, 3), ["2026-01-05T10:00:00", "2026-01-12T10:00:00", "2026-01-26T10:00:00"]);
});

test("deleting a moved occurrence removes it and does not bring the original back", () => {
  const ics = dropOccurrence(SERIES, "2026-01-12T10:00:00");
  assert.equal(vevents(ics).length, 1);
  assert.deepEqual(occurrences(ics, 2), ["2026-01-05T10:00:00", "2026-01-19T10:00:00"]);
});

test("a deleted occurrence stays deleted when the series moves to another hour", () => {
  const dropped = dropOccurrence(SERIES, new Date("2026-01-19T09:00:00Z"));
  const ics = editEventIcs(dropped, null, { start: new Date("2026-01-05T08:00:00Z"), end: new Date("2026-01-05T09:00:00Z") });
  assert.deepEqual(occurrences(ics, 3), ["2026-01-05T09:00:00", "2026-01-12T09:00:00", "2026-01-26T09:00:00"]);
});

test("ids of occurrences point at their series", () => {
  assert.deepEqual(splitEventId("abc"), { id: "abc", occurrence: null });
  assert.deepEqual(splitEventId("abc_1767603600000"), { id: "abc", occurrence: new Date(1767603600000) });
});

test("an all-day event is on its own day only, whatever the time zone", () => {
  const ev = { startDate: "2026-12-24T00:00:00.000Z", endDate: "2026-12-25T00:00:00.000Z", isAllDay: true };
  assert.equal(eventStart(ev).getDate(), 24);
  assert.equal(eventEnd(ev).getDate(), 24);
  assert.deepEqual([23, 24, 25].map((d) => occursOn(ev, new Date(2026, 11, d))), [false, true, false]);
});

test("a long event is on each of its days; one ending at midnight is not on the next", () => {
  const ev = { startDate: new Date(2026, 11, 24, 22), endDate: new Date(2026, 11, 26), isAllDay: false };
  assert.deepEqual([23, 24, 25, 26].map((d) => occursOn(ev, new Date(2026, 11, d))), [false, true, true, false]);
});
