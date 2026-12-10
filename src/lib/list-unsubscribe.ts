export interface UnsubscribeTargets {
  url?: string;
  mailto?: string;
}

/**
 * Reads the List-Unsubscribe header from stored header lines. Only https links
 * and mailto addresses are offered; the user opens them, the server never does.
 */
export function parseListUnsubscribe(rawHeaders: string | null | undefined): UnsubscribeTargets | null {
  let lines: Array<{ key?: string; line?: string }>;
  try {
    lines = JSON.parse(rawHeaders || "[]");
  } catch {
    return null;
  }
  if (!Array.isArray(lines)) return null;
  const header = lines.find((h) => h?.key === "list-unsubscribe")?.line;
  if (!header) return null;

  const out: UnsubscribeTargets = {};
  for (const [, target = ""] of header.matchAll(/<([^<>]+)>/g)) {
    const value = target.replace(/\s+/g, "");
    if (/^https:\/\//i.test(value) && URL.canParse(value)) out.url ??= value;
    else if (/^mailto:[^@]+@[^@]+/i.test(value)) out.mailto ??= value;
  }
  return out.url || out.mailto ? out : null;
}
