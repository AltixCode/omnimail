import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_PREFERENCES, parsePreferences, mergePreferences } from "../src/lib/preferences";
import { parseListUnsubscribe } from "../src/lib/list-unsubscribe";

test("missing or broken stored preferences give the defaults", () => {
  for (const raw of [null, undefined, "", "not json", "[1]", "42"]) {
    assert.deepEqual(parsePreferences(raw), DEFAULT_PREFERENCES);
  }
});

test("a patch keeps valid values and ignores unknown or invalid ones", () => {
  const next = mergePreferences(DEFAULT_PREFERENCES, {
    swipeLeft: "snooze",
    swipeRight: "explode",
    undoSendSeconds: 7,
    theme: "dark",
    previewLines: 2,
    confirmDelete: "yes",
    surprise: true,
  });
  assert.equal(next.swipeLeft, "snooze");
  assert.equal(next.swipeRight, DEFAULT_PREFERENCES.swipeRight);
  assert.equal(next.undoSendSeconds, DEFAULT_PREFERENCES.undoSendSeconds);
  assert.equal(next.theme, "dark");
  assert.equal(next.previewLines, 2);
  assert.equal(next.confirmDelete, DEFAULT_PREFERENCES.confirmDelete);
  assert.equal("surprise" in next, false);
});

test("templates are trimmed to valid entries and bounded", () => {
  const next = mergePreferences(DEFAULT_PREFERENCES, {
    templates: [
      { id: "a", name: "Thanks", body: "Thank you!" },
      { id: "b", name: "", body: "no name" },
      { name: "no id", body: "x" },
      ...Array.from({ length: 60 }, (_, i) => ({ id: `t${i}`, name: `T${i}`, body: "y".repeat(30_000) })),
    ],
  });
  assert.equal(next.templates.length, 30);
  assert.equal(next.templates[0]?.name, "Thanks");
  assert.ok(next.templates.every((t) => t.body.length <= 20_000));
});

const headers = (...lines: string[]) =>
  JSON.stringify(lines.map((line) => ({ key: line.split(":")[0]!.toLowerCase(), line })));

test("List-Unsubscribe gives the https link and the mail address", () => {
  const raw = headers(
    "Subject: News",
    "List-Unsubscribe: <mailto:leave@list.example?subject=unsubscribe>,\r\n <https://list.example/u/123>",
  );
  assert.deepEqual(parseListUnsubscribe(raw), {
    url: "https://list.example/u/123",
    mailto: "mailto:leave@list.example?subject=unsubscribe",
  });
});

test("unsafe or absent unsubscribe targets give null", () => {
  assert.equal(parseListUnsubscribe(headers("List-Unsubscribe: <javascript:alert(1)>")), null);
  assert.equal(parseListUnsubscribe(headers("List-Unsubscribe: <http://plain.example/u>")), null);
  assert.equal(parseListUnsubscribe(headers("Subject: hi")), null);
  assert.equal(parseListUnsubscribe("not json"), null);
  assert.equal(parseListUnsubscribe(null), null);
});
