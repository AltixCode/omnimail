import test from "node:test";
import assert from "node:assert/strict";
import { snoozeOptions } from "../src/lib/snooze-options";
import { shortcutFor } from "../src/lib/shortcuts";

const at = (iso: string) => new Date(iso);
const options = (now: Date) => Object.fromEntries(snoozeOptions(now).map((o) => [o.id, o.until]));

test("snooze choices are all in the future", () => {
  // Wednesday 2026-12-09, 10:00 local time
  const now = at("2026-12-09T10:00:00");
  const o = options(now);
  assert.equal(o["later"]!.getTime(), at("2026-12-09T13:00:00").getTime());
  assert.equal(o["tomorrow"]!.getTime(), at("2026-12-10T08:00:00").getTime());
  assert.equal(o["weekend"]!.getTime(), at("2026-12-12T08:00:00").getTime());
  assert.equal(o["next-week"]!.getTime(), at("2026-12-14T08:00:00").getTime());
});

test("late at night and on weekends the odd choices are dropped", () => {
  const saturday = options(at("2026-12-12T23:30:00"));
  assert.equal("weekend" in saturday, false);
  assert.equal(saturday["next-week"]!.getDay(), 1);
  for (const until of Object.values(saturday)) assert.ok(until > at("2026-12-12T23:30:00"));
  // Monday: next week means the following Monday, not today.
  const monday = options(at("2026-12-14T07:00:00"));
  assert.equal(monday["next-week"]!.getTime(), at("2026-12-21T08:00:00").getTime());
});

const key = (k: string, extra: Partial<{ metaKey: boolean; ctrlKey: boolean; altKey: boolean; typing: boolean }> = {}) =>
  shortcutFor({ key: k, metaKey: false, ctrlKey: false, altKey: false, typing: false, ...extra });

test("mail shortcuts follow the common bindings", () => {
  assert.equal(key("j"), "next");
  assert.equal(key("k"), "previous");
  assert.equal(key("e"), "archive");
  assert.equal(key("#"), "delete");
  assert.equal(key("r"), "reply");
  assert.equal(key("a"), "reply-all");
  assert.equal(key("f"), "forward");
  assert.equal(key("c"), "compose");
  assert.equal(key("/"), "search");
  assert.equal(key("?"), "help");
  assert.equal(key("z"), "undo");
  assert.equal(key("y"), null);
});

test("shortcuts stay out of the way while typing or with modifiers", () => {
  assert.equal(key("e", { typing: true }), null);
  assert.equal(key("a", { metaKey: true }), null);
  assert.equal(key("r", { ctrlKey: true }), null);
  assert.equal(key("f", { altKey: true }), null);
});
