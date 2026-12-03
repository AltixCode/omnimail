import assert from "node:assert/strict";
import test from "node:test";
import { icalTimeToUTC, wallTimeToUTC } from "../src/lib/timezone";
import {
  isValidCalDavMultistatus,
  partitionCalendarEventChanges,
  shouldPruneCalendarEvents,
} from "../src/lib/calendar-sync";
import ICAL from "ical.js";

test("converts rescheduled 11:00 Cyprus time meeting to accurate UTC timestamp", () => {
  // Asia/Nicosia in October 2026 is EEST (UTC+3)
  const utcDate = wallTimeToUTC(2026, 10, 21, 11, 0, 0, "Asia/Nicosia");
  assert.equal(utcDate.toISOString(), "2026-10-21T08:00:00.000Z");
});

test("parses rescheduled VEVENT and extracts 11:00 Asia/Nicosia start date", () => {
  const icsText = `BEGIN:VCALENDAR
VERSION:2.0
PRODID:-//Google Inc//Google Calendar 70.9054//EN
BEGIN:VEVENT
DTSTART;TZID=Asia/Nicosia:20261021T110000
DTEND;TZID=Asia/Nicosia:20261021T113000
UID:cm6mc0ggtrtq0qrhjvele5lvm2_R20260930T110000@google.com
RECURRENCE-ID;TZID=Europe/Berlin:20261021T130000
SEQUENCE:2
STATUS:CONFIRMED
SUMMARY:Company Update
END:VEVENT
END:VCALENDAR`;

  const jcalData = ICAL.parse(icsText);
  const comp = new ICAL.Component(jcalData);
  const vevent = comp.getFirstSubcomponent("vevent");
  assert.ok(vevent);
  const event = new ICAL.Event(vevent);

  const recurrenceId = vevent.getFirstPropertyValue("recurrence-id")?.toString();
  assert.ok(recurrenceId);
  const baseUid = event.uid;
  const uid = recurrenceId ? `${baseUid}#${recurrenceId}` : baseUid;
  assert.equal(
    uid,
    "cm6mc0ggtrtq0qrhjvele5lvm2_R20260930T110000@google.com#2026-10-21T13:00:00"
  );

  const dtstartProp = vevent.getFirstProperty("dtstart");
  const tzid = dtstartProp?.getParameter("tzid");
  assert.equal(tzid, "Asia/Nicosia");

  const { date: startDate, timezone } = icalTimeToUTC(event.startDate, tzid);
  assert.equal(timezone, "Asia/Nicosia");
  assert.equal(startDate.toISOString(), "2026-10-21T08:00:00.000Z");
});

test("indexes recurrence-id original date so master recurring iterator suppresses overridden instance", () => {
  const dbEvents = [
    {
      uid: "cm6mc0ggtrtq0qrhjvele5lvm2_R20260930T110000@google.com#2026-10-21T13:00:00",
      startDate: new Date("2026-10-21T08:00:00.000Z"),
    },
  ];

  const exceptionMap = new Set<string>();
  for (const ev of dbEvents) {
    if (ev.uid.includes("#")) {
      const [baseUid, recurrenceId] = ev.uid.split("#");
      exceptionMap.add(`${baseUid}_${ev.startDate.toISOString().slice(0, 10)}`);
      if (recurrenceId) {
        const dateMatch = recurrenceId.match(/(\d{4})-?(\d{2})-?(\d{2})/);
        if (dateMatch) {
          exceptionMap.add(`${baseUid}_${dateMatch[1]}-${dateMatch[2]}-${dateMatch[3]}`);
        }
      }
    }
  }

  assert.ok(
    exceptionMap.has(
      "cm6mc0ggtrtq0qrhjvele5lvm2_R20260930T110000@google.com_2026-10-21"
    )
  );
});

test("shouldPruneCalendarEvents prunes empty remote calendars when parseErrors is zero and aborts on parse errors", () => {
  assert.equal(shouldPruneCalendarEvents({ parseErrors: 0, activeUidCount: 0 }), true);
  assert.equal(shouldPruneCalendarEvents({ parseErrors: 0, activeUidCount: 5 }), true);
  assert.equal(shouldPruneCalendarEvents({ parseErrors: 1, activeUidCount: 0 }), false);
  assert.equal(shouldPruneCalendarEvents({ parseErrors: 2, activeUidCount: 3 }), false);
});

test("isValidCalDavMultistatus accepts XML multistatus responses and rejects HTML or empty strings", () => {
  assert.equal(
    isValidCalDavMultistatus('<?xml version="1.0"?><D:multistatus xmlns:D="DAV:"></D:multistatus>'),
    true
  );
  assert.equal(
    isValidCalDavMultistatus('<multistatus xmlns="DAV:"/>'),
    true
  );
  assert.equal(isValidCalDavMultistatus("<html><body>Sign in</body></html>"), false);
  assert.equal(isValidCalDavMultistatus(""), false);
});

test("partitionCalendarEventChanges skips unchanged events, updates modified ones, and creates new ones", () => {
  const baseStart = new Date("2026-12-03T10:00:00.000Z");
  const baseEnd = new Date("2026-12-03T11:00:00.000Z");

  const existing = [
    {
      id: "ev_unchanged",
      uid: "uid-1",
      summary: "Standup",
      description: null,
      location: "Room A",
      startDate: baseStart,
      endDate: baseEnd,
      isAllDay: false,
      timezone: "UTC",
      rrule: null,
      etag: '"etag-1"',
      rawIcs: "BEGIN:VEVENT...",
    },
    {
      id: "ev_modified",
      uid: "uid-2",
      summary: "Old Title",
      description: "Old desc",
      location: null,
      startDate: baseStart,
      endDate: baseEnd,
      isAllDay: false,
      timezone: "UTC",
      rrule: null,
      etag: null,
      rawIcs: "BEGIN:VEVENT...old",
    },
  ];

  const incoming = [
    {
      uid: "uid-1",
      summary: "Standup",
      description: null,
      location: "Room A",
      startDate: baseStart,
      endDate: baseEnd,
      isAllDay: false,
      timezone: "UTC",
      rrule: null,
      etag: '"etag-1"',
      rawIcs: "BEGIN:VEVENT...",
    },
    {
      uid: "uid-2",
      summary: "New Title",
      description: "Old desc",
      location: null,
      startDate: baseStart,
      endDate: baseEnd,
      isAllDay: false,
      timezone: "UTC",
      rrule: null,
      etag: null,
      rawIcs: "BEGIN:VEVENT...new",
    },
    {
      uid: "uid-3",
      summary: "Brand New",
      description: null,
      location: null,
      startDate: baseStart,
      endDate: baseEnd,
      isAllDay: false,
      timezone: "UTC",
      rrule: null,
      etag: null,
      rawIcs: "BEGIN:VEVENT...3",
    },
  ];

  const diff = partitionCalendarEventChanges(incoming, existing);
  assert.equal(diff.unchangedCount, 1);
  assert.equal(diff.toUpdate.length, 1);
  assert.equal(diff.toUpdate[0].id, "ev_modified");
  assert.equal(diff.toUpdate[0].data.summary, "New Title");
  assert.equal(diff.toCreate.length, 1);
  assert.equal(diff.toCreate[0].uid, "uid-3");
});
