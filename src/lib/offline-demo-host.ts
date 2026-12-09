/**
 * Mail hosts that can never belong to a real mailbox: the documentation
 * domains reserved by RFC 2606 (example.com/.net/.org) and the `.example` and
 * `.invalid` top-level domains. Accounts on them hold seeded demo data (the
 * store-review account, screenshot fixtures), so the IMAP worker treats them
 * as offline: it shows their stored mail and never opens a connection.
 *
 * `.test` is deliberately not included: local test servers use it.
 */
const RESERVED_SECOND_LEVEL = new Set(["example.com", "example.net", "example.org"]);
const RESERVED_TLDS = new Set(["example", "invalid"]);

export function isOfflineDemoHost(host: string | null | undefined): boolean {
  if (!host) return false;
  const labels = host.trim().toLowerCase().replace(/\.$/, "").split(".");
  const tld = labels.at(-1);
  if (tld && RESERVED_TLDS.has(tld)) return true;
  return RESERVED_SECOND_LEVEL.has(labels.slice(-2).join("."));
}
