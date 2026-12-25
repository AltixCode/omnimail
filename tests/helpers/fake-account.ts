import { NextRequest } from "next/server";
import { COOKIE_NAME, createSessionToken } from "../../src/lib/session-token";
import { imapWorkerPool } from "../../src/server/imap-worker";
import { setImapConnector } from "../../src/server/imap-client";
import type { ImapFlow } from "imapflow";
import { FakeImap } from "./fake-imap";
import { createFixture } from "./fixtures";

export const USUAL_BOXES = [
  { name: "INBOX", path: "INBOX", specialUse: "\\Inbox" },
  { name: "Archive", path: "Archive", specialUse: "\\Archive" },
  { name: "Trash", path: "Trash", specialUse: "\\Trash" },
  { name: "Spam", path: "Spam", specialUse: "\\Junk" },
];

/** A user with one account on an in-memory mail server, and signed-in requests for them. */
export async function fakeAccount(tag: string, folders: { name: string; path: string; specialUse?: string | null }[] = USUAL_BOXES) {
  const server = new FakeImap(folders.map((f) => f.path));
  const fx = await createFixture({ tag, folders, imapHost: "imap.fake.test" });
  const restore = setImapConnector((account) => (account.imapUser === fx.account.imapUser ? (server as unknown as ImapFlow) : null));
  return {
    fx,
    server,
    request: (path: string, method = "GET", body?: unknown) =>
      new NextRequest(`http://localhost${path}`, {
        method,
        headers: { cookie: `${COOKIE_NAME}=${createSessionToken(fx.user.id)}`, "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
    sync: () => imapWorkerPool.syncAccount(fx.account.id),
    settle: () => imapWorkerPool.processActionQueue(fx.account.id),
    async done() {
      await imapWorkerPool.processActionQueue(fx.account.id);
      restore();
      await fx.cleanup();
    },
  };
}
