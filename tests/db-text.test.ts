import assert from "node:assert/strict";
import test from "node:test";
import { dbSafe, snippetOf } from "../src/lib/db-text";

test("a preview never ends in half an emoji", () => {
  assert.equal(snippetOf(`${"a".repeat(249)}😀`), "a".repeat(249));
  assert.equal(snippetOf(`${"a".repeat(248)}😀b`), `${"a".repeat(248)}😀`);
  assert.equal(snippetOf(""), "");
});

test("text the database refuses is cleaned at every depth, all else is kept", () => {
  const date = new Date();
  assert.deepEqual(
    dbSafe({ a: "x\0y", b: null, c: undefined, d: 3, date, list: [{ name: "\uD83Dz", ok: "😀" }] }),
    { a: "xy", b: null, c: undefined, d: 3, date, list: [{ name: "\uFFFDz", ok: "😀" }] },
  );
});
