/** Which mails belong to one conversation, from their RFC 5322 headers. */

export interface ThreadMail {
  id: string;
  messageId: string | null;
  threadId: string | null;
  rawHeaders: string | null;
}

const IDS = /<[^<>\s]+>/g;

/** The first entry of References is the mail that started the conversation. */
export function threadRootId(mail: {
  references?: string | string[] | null;
  inReplyTo?: string | null;
  messageId?: string | null;
}): string | null {
  const references = [mail.references ?? []].flat().join(" ").match(IDS);
  return references?.[0] || mail.inReplyTo || mail.messageId || null;
}

function referencesOf(rawHeaders: string | null): string[] {
  try {
    const lines: { key: string; line: string }[] = JSON.parse(rawHeaders ?? "[]");
    return lines
      .filter((h) => h.key === "references" || h.key === "in-reply-to")
      .flatMap((h) => h.line.match(IDS) ?? []);
  } catch {
    return [];
  }
}

export function threadLinkIds(mail: ThreadMail): string[] {
  const ids = [mail.messageId, mail.threadId, ...referencesOf(mail.rawHeaders)];
  return [...new Set(ids.filter((id) => id !== null && id !== ""))] as string[];
}

/** Every mail in the pool reachable from the seed through a shared id. */
export function connectedThread<T extends ThreadMail>(seed: ThreadMail, pool: T[]): T[] {
  const byId = new Map<string, T[]>();
  for (const mail of pool) {
    for (const id of threadLinkIds(mail)) {
      const list = byId.get(id);
      if (list) list.push(mail);
      else byId.set(id, [mail]);
    }
  }
  const found = new Set<T>();
  const queue = threadLinkIds(seed);
  const seen = new Set(queue);
  for (const id of queue) {
    for (const mail of byId.get(id) ?? []) {
      if (found.has(mail)) continue;
      found.add(mail);
      for (const next of threadLinkIds(mail)) {
        if (!seen.has(next)) {
          seen.add(next);
          queue.push(next);
        }
      }
    }
  }
  return [...found];
}
