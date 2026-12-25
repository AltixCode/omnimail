import type { ImapFlow } from "imapflow";

/** Files a message in a server folder, creating the folder once if it exists only here so far. */
export async function appendToFolder(
  client: ImapFlow,
  path: string,
  raw: Buffer,
  flags: string[],
  date: Date,
): Promise<{ uid?: number } | false> {
  const append = async () => {
    const res = await client.append(path, raw, flags, date);
    return res ? { uid: res.uid } : false;
  };
  try {
    return await append();
  } catch (err) {
    const e = err as { responseText?: string; message?: string };
    if (!/TRYCREATE|nonexistent|does not exist|not exist/i.test(String(e?.responseText || e?.message || err))) throw err;
    await client.mailboxCreate(path).catch(() => {});
    return append();
  }
}
