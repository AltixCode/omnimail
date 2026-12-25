/** Postgres refuses NUL characters, and Prisma refuses half an emoji (a lone surrogate). Mail has both. */
const cleanText = (text: string) => text.replaceAll("\0", "").toWellFormed();

/** The first 250 characters, never ending in half an emoji. */
export const snippetOf = (text: string) => cleanText(text.slice(0, 250).replace(/[\uD800-\uDBFF]$/, ""));

/** A copy of row data in which every text can be stored. Dates and other objects are kept as they are. */
export function dbSafe<T>(data: T): T {
  if (typeof data === "string") return cleanText(data) as T;
  if (Array.isArray(data)) return data.map(dbSafe) as T;
  if (data !== null && typeof data === "object" && Object.getPrototypeOf(data) === Object.prototype) {
    return Object.fromEntries(Object.entries(data).map(([key, value]) => [key, dbSafe(value)])) as T;
  }
  return data;
}
