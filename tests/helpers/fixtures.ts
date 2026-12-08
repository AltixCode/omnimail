import prisma from "../../src/lib/db";

/**
 * Creates an isolated user with one mail account (and optional folders) so a
 * test never reads or mutates another test's rows. Call `cleanup()` at the end.
 */
export async function createFixture(opts: {
  tag: string;
  imapHost?: string;
  smtpHost?: string;
  syncActive?: boolean;
  folders?: Array<{ name: string; path: string; specialUse?: string | null }>;
}) {
  const suffix = `${opts.tag}-${crypto.randomUUID().slice(0, 8)}`;
  const user = await prisma.user.create({
    data: { email: `fixture-${suffix}@example.test`, name: `Fixture ${suffix}` },
  });
  const account = await prisma.mailAccount.create({
    data: {
      userId: user.id,
      label: `Fixture ${suffix}`,
      emailAddress: `me-${suffix}@example.test`,
      imapHost: opts.imapHost ?? "imap.example.test",
      imapPort: 993,
      imapUser: `me-${suffix}@example.test`,
      imapPassEnc: "",
      smtpHost: opts.smtpHost ?? "smtp.example.test",
      smtpPort: 587,
      smtpUser: `me-${suffix}@example.test`,
      smtpPassEnc: "",
      syncActive: opts.syncActive ?? true,
    },
  });
  const folders = [];
  for (const f of opts.folders ?? []) {
    folders.push(
      await prisma.folder.create({
        data: {
          accountId: account.id,
          name: f.name,
          path: f.path,
          specialUse: f.specialUse ?? null,
        },
      }),
    );
  }
  return {
    user,
    account,
    folders,
    async cleanup() {
      await prisma.activityLog.deleteMany({ where: { userId: user.id } }).catch(() => {});
      await prisma.user.delete({ where: { id: user.id } }).catch(() => {});
    },
  };
}
