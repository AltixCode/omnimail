import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";

// The dark theme works by remapping classes. `.bg-white` does not match
// `focus:bg-white` or `bg-white/80`, which then stay white under light text.
test("every white background utility has a dark theme override", () => {
  const src = new URL("../src/", import.meta.url);
  const used = new Set<string>();
  for (const file of readdirSync(src, { recursive: true, encoding: "utf8" })) {
    if (!file.endsWith(".tsx")) continue;
    for (const [, name, variant, opacity] of readFileSync(new URL(file, src), "utf8").matchAll(
      /(?<=[\s"'`])((?:(focus|hover|focus-within|group-hover):)?bg-white(?:\/(\d+))?)(?=[\s"'`])/g,
    )) {
      // A faint wash (bg-white/5) is meant to lighten a dark surface.
      if (opacity ? Number(opacity) >= 50 : variant) used.add(name!);
    }
  }
  const css = readFileSync(new URL("app/globals.css", src), "utf8");
  const dark = css.split("\n").filter((line) => line.startsWith(':root[data-theme="dark"]')).join("\n");
  const missing = [...used].filter((name) => !dark.includes(`.${name.replaceAll(":", "\\:").replaceAll("/", "\\/")}`));
  assert.ok(used.size > 0);
  assert.deepEqual(missing, []);
});
