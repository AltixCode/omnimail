import test from "node:test";
import assert from "node:assert/strict";
import { parseIcsString } from "../src/lib/calendar-invite";

const ics = (...lines: string[]) =>
  ["BEGIN:VCALENDAR", "VERSION:2.0", "METHOD:REQUEST", "BEGIN:VEVENT", "UID:a", "SUMMARY:x", ...lines, "END:VEVENT", "END:VCALENDAR"].join("\r\n");
const times = (raw: string) => {
  const invite = parseIcsString(raw)!;
  return [invite.startDate, invite.endDate, invite.isAllDay];
};

// The answers may not depend on where the server runs.
for (const zone of ["UTC", "Europe/Berlin", "America/Los_Angeles"]) {
  test(`invitation times are right on a server in ${zone}`, () => {
    const before = process.env.TZ;
    process.env.TZ = zone;
    try {
      assert.deepEqual(times(ics("DTSTART;VALUE=DATE:20270105", "DTEND;VALUE=DATE:20270106")), ["2027-01-05T00:00:00.000Z", "2027-01-06T00:00:00.000Z", true]);
      assert.deepEqual(times(ics("DTSTART;TZID=America/New_York:20270105T090000", "DTEND;TZID=America/New_York:20270105T100000")), ["2027-01-05T14:00:00.000Z", "2027-01-05T15:00:00.000Z", false]);
      assert.deepEqual(times(ics("DTSTART:20270105T090000Z", "DTEND:20270105T100000Z")), ["2027-01-05T09:00:00.000Z", "2027-01-05T10:00:00.000Z", false]);
    } finally {
      if (before === undefined) delete process.env.TZ;
      else process.env.TZ = before;
    }
  });
}
