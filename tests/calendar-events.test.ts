import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import prisma from "../src/lib/db";
import { encryptSecret } from "../src/lib/crypto";
import { fakeAccount } from "./helpers/fake-account";
import { GET as list, POST as create } from "../src/app/api/calendar/route";
import { DELETE as remove, PATCH as edit } from "../src/app/api/calendar/[id]/route";

/** A calendar server that keeps files in memory and can be told to refuse. */
async function calendarServer() {
  const files = new Map<string, string>();
  const state = { refuse: false };
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    if (state.refuse && req.method !== "REPORT") return res.writeHead(403).end();
    if (req.method === "PUT") files.set(req.url!, body);
    if (req.method === "DELETE") return res.writeHead(files.delete(req.url!) ? 204 : 404).end();
    if (req.method === "REPORT") {
      const uid = body.match(/<c:text-match[^>]*>([^<]+)</)![1]!;
      const hits = [...files].filter(([, ics]) => ics.includes(`UID:${uid}`));
      const xml = hits.map(([href]) => `<d:response><d:href>${href}</d:href></d:response>`).join("");
      return res.writeHead(207, { "content-type": "application/xml" }).end(`<d:multistatus xmlns:d="DAV:">${xml}</d:multistatus>`);
    }
    res.writeHead(201).end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { files, state, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/cal/`, close: () => server.close() };
}

async function setup(tag: string) {
  const fake = await fakeAccount(tag);
  const dav = await calendarServer();
  await prisma.mailAccount.update({ where: { id: fake.fx.account.id }, data: { caldavPassEnc: encryptSecret("fake-server-has-no-login") } });
  const calendar = await prisma.calendar.create({ data: { accountId: fake.fx.account.id, name: "Work", color: "#3b82f6", caldavUrl: dav.url } });
  const events = async (start = "2026-01-01T00:00:00Z", end = "2026-02-28T00:00:00Z") => {
    const res = await list(fake.request(`/api/calendar?calendarId=${calendar.id}&start=${start}&end=${end}`));
    return (await res.json()).events as { id: string; summary: string; startDate: string; endDate: string; location: string | null }[];
  };
  const call = (handler: typeof edit | typeof remove, id: string, method: string, body?: unknown, query = "") =>
    handler(fake.request(`/api/calendar/${id}${query}`, method, body), { params: Promise.resolve({ id }) });
  return {
    ...dav,
    calendar,
    events,
    create: (body: object) => create(fake.request("/api/calendar", "POST", { calendarId: calendar.id, sendInvites: false, ...body })),
    edit: (id: string, body: object) => call(edit, id, "PATCH", body),
    remove: (id: string, query = "") => call(remove, id, "DELETE", undefined, query),
    done: async () => {
      dav.close();
      await fake.done();
    },
  };
}
const lunch = { summary: "Lunch", startDate: "2026-01-05T11:00:00Z", endDate: "2026-01-05T12:00:00Z" };

test("an edited event keeps its new time after a reload and on the calendar server", async () => {
  const t = await setup("cal-edit");
  try {
    const { event } = await (await t.create(lunch)).json();
    assert.equal(t.files.size, 1);
    const res = await t.edit(event.id, { summary: "Late lunch", startDate: "2026-01-06T13:00:00Z", endDate: "2026-01-06T14:00:00Z", location: "Café" });
    assert.equal(res.status, 200);
    const [shown] = await t.events();
    assert.equal(shown!.startDate, "2026-01-06T13:00:00.000Z");
    assert.equal(shown!.location, "Café");
    const [ics] = [...t.files.values()];
    assert.match(ics!, /DTSTART:20260106T130000Z/);
    assert.match(ics!, /SUMMARY:Late lunch/);
    assert.doesNotMatch(ics!, /METHOD/);
  } finally {
    await t.done();
  }
});

test("an event another app stored under its own file name is changed in place", async () => {
  const t = await setup("cal-href");
  try {
    const { event } = await (await t.create(lunch)).json();
    const [[path, ics]] = [...t.files] as [[string, string]];
    t.files.delete(path);
    t.files.set("/cal/other-name.ics", ics);
    await t.edit(event.id, { summary: "Renamed" });
    assert.deepEqual([...t.files.keys()], ["/cal/other-name.ics"]);
    assert.equal((await t.remove(event.id)).status, 200);
    assert.equal(t.files.size, 0);
  } finally {
    await t.done();
  }
});

test("when the calendar server refuses, nothing changes here and the person is told", async () => {
  const t = await setup("cal-refuse");
  try {
    const { event } = await (await t.create(lunch)).json();
    t.state.refuse = true;
    const res = await t.edit(event.id, { summary: "No" });
    assert.equal(res.status, 502);
    assert.match((await res.json()).error, /refused/);
    assert.equal((await t.remove(event.id)).status, 502);
    assert.equal((await t.create({ ...lunch, summary: "Never" })).status, 502);
    assert.deepEqual((await t.events()).map((e) => e.summary), ["Lunch"]);
  } finally {
    await t.done();
  }
});

test("a series can lose one date, be edited as a whole and be deleted", async () => {
  const t = await setup("cal-series");
  try {
    await t.create({ ...lunch, rrule: "FREQ=WEEKLY;COUNT=4" });
    const all = await t.events();
    assert.equal(all.length, 4);
    assert.equal((await t.remove(all[1]!.id, "?scope=occurrence")).status, 200);
    const left = await t.events();
    assert.deepEqual(left.map((e) => e.startDate.slice(0, 10)), ["2026-01-05", "2026-01-19", "2026-01-26"]);
    await t.edit(left[1]!.id, { summary: "Team lunch" });
    assert.deepEqual([...new Set((await t.events()).map((e) => e.summary))], ["Team lunch"]);
    assert.equal((await t.remove(left[2]!.id)).status, 200);
    assert.equal((await t.events()).length, 0);
    assert.equal(t.files.size, 0);
  } finally {
    await t.done();
  }
});

test("a moved date of a series is shown where it was moved to", async () => {
  const t = await setup("cal-moved");
  try {
    const rawIcs = [
      "BEGIN:VCALENDAR", "VERSION:2.0", "BEGIN:VEVENT", "UID:m1", "DTSTART:20260105T100000Z", "DTEND:20260105T110000Z", "RRULE:FREQ=WEEKLY;COUNT=2", "SUMMARY:A", "END:VEVENT",
      "BEGIN:VEVENT", "UID:m1", "RECURRENCE-ID:20260112T100000Z", "DTSTART:20260113T150000Z", "DTEND:20260113T160000Z", "SUMMARY:B", "END:VEVENT", "END:VCALENDAR",
    ].join("\r\n");
    const row = { calendarId: t.calendar.id, rawIcs };
    await prisma.calendarEvent.create({ data: { ...row, uid: "m1", summary: "A", startDate: new Date("2026-01-05T10:00:00Z"), endDate: new Date("2026-01-05T11:00:00Z"), rrule: "FREQ=WEEKLY;COUNT=2" } });
    await prisma.calendarEvent.create({ data: { ...row, uid: "m1#2026-01-12T10:00:00Z", summary: "B", startDate: new Date("2026-01-13T15:00:00Z"), endDate: new Date("2026-01-13T16:00:00Z") } });
    const shown = await t.events();
    assert.deepEqual(shown.map((e) => [e.summary, e.startDate]), [["A", "2026-01-05T10:00:00.000Z"], ["B", "2026-01-13T15:00:00.000Z"]]);
    assert.equal((await t.remove(shown[1]!.id)).status, 200);
    assert.deepEqual((await t.events()).map((e) => e.summary), ["A"]);
  } finally {
    await t.done();
  }
});

test("a whole-day event lasts through its last day", async () => {
  const t = await setup("cal-allday");
  try {
    const { event } = await (await t.create({ summary: "Trip", startDate: "2026-01-05", endDate: "2026-01-06", isAllDay: true })).json();
    assert.equal(event.endDate, "2026-01-07T00:00:00.000Z");
    const bad = await t.create({ summary: "Trip", startDate: "2026-01-06", endDate: "2026-01-05", isAllDay: true });
    assert.equal(bad.status, 400);
  } finally {
    await t.done();
  }
});

test("an event that has repeated every day for years is still shown", async () => {
  const t = await setup("cal-old-series");
  try {
    const old = { summary: "Standup", startDate: "2023-01-02T09:00:00Z", endDate: "2023-01-02T09:15:00Z", rrule: "FREQ=DAILY" };
    assert.equal((await t.create(old)).status, 200);
    const shown = await t.events("2026-01-05T00:00:00Z", "2026-01-07T23:59:00Z");
    assert.deepEqual(shown.map((e) => e.startDate.slice(0, 10)), ["2026-01-05", "2026-01-06", "2026-01-07"]);
  } finally {
    await t.done();
  }
});
