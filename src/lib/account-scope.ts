import type { Prisma } from "@prisma/client";

/**
 * Which accounts' mail a message query may return.
 *
 * Unified views (no account picked) show only accounts with sync turned on: a
 * disabled account stops contributing mail, counts and notifications. Picking
 * a disabled account explicitly still opens what was already stored, and an
 * account id that belongs to someone else matches nothing.
 */
export function messageAccountScope(
  userId: string,
  accountId?: string | null,
  opts: { explicitFolder?: boolean } = {},
): Prisma.MessageWhereInput {
  if (accountId) return { accountId, account: { userId } };
  // A folder picked by id is an explicit choice too.
  if (opts.explicitFolder) return { account: { userId } };
  return { account: { userId, syncActive: true } };
}
