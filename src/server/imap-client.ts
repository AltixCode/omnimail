import { ImapFlow } from "imapflow";
import { decryptSecret } from "@/lib/crypto";

export interface ImapAccountConfig {
  imapHost: string;
  imapPort: number;
  imapSecure: boolean;
  imapUser: string;
  imapPassEnc: string;
}

/** Gmail app passwords are often pasted with spaces ("abcd efgh ijkl mnop"). */
export function normalizePassword(host: string, password: string): string {
  if (host.includes("gmail.com") && password) {
    const clean = password.replace(/\s+/g, "");
    if (clean.length === 16) return clean;
  }
  return password;
}

type Connector = (account: ImapAccountConfig) => ImapFlow | null;
let connector: Connector | null = null;
/** For tests: answers for chosen accounts with an in-memory server. Returns the undo. */
export function setImapConnector(next: Connector): () => void {
  const previous = connector;
  connector = (account) => next(account) ?? previous?.(account) ?? null;
  return () => void (connector = previous);
}

export function createImapClient(
  account: ImapAccountConfig,
  timeouts: { connectionTimeout?: number; greetingTimeout?: number; socketTimeout?: number } = {},
): ImapFlow {
  const replaced = connector?.(account);
  if (replaced) return replaced;
  const client = new ImapFlow({
    host: account.imapHost,
    port: account.imapPort,
    secure: account.imapSecure,
    auth: {
      user: account.imapUser,
      pass: normalizePassword(account.imapHost, decryptSecret(account.imapPassEnc)),
    },
    logger: false,
    emitLogs: false,
    clientInfo: { name: "OmniMail", version: "1.0.0" },
    ...timeouts,
  });
  client.on("error", (err: any) => {
    console.warn(`[IMAP client error: ${account.imapUser}]`, err?.message || err);
  });
  return client;
}
