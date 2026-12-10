import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// Mail is loaded when the page mounts and held in component state. Without a
// reload, signing in shows an empty app, and signing out keeps one user's mail
// in memory for the next. The behaviour is checked in a browser; this guards it.
const page = readFileSync(new URL("../src/app/page.tsx", import.meta.url), "utf8");

test("signing in reloads the page", () => {
  assert.match(page, /<AuthScreen [^\n]*onSuccess=\{\(\) => window\.location\.reload\(\)\}/);
});

test("signing out and deleting the account reload the page", () => {
  const logout = page.slice(page.indexOf("const handleLogout ="), page.indexOf("// Debounce search"));
  assert.match(logout, /\/api\/auth\/logout[\s\S]*window\.location\.reload\(\)/);
  assert.match(page, /onAccountDeleted=\{\(\) => window\.location\.reload\(\)\}/);
});
