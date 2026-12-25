import type { MailAccount, MailRule, Message } from "@prisma/client";
import prisma from "@/lib/db";
import { logActivity } from "@/lib/activity-log";
import { blockingEntries, matchesRule, type RuleAction, type RuleCondition, type RuleMail } from "@/lib/mail-rules";
import { shouldAutoReply } from "@/lib/vacation";
import { moveMessages, queueForMessages, refreshFolderCounts, resolveRoleFolder } from "./move-messages";
import { sendEmail } from "./smtp-dispatcher";

/** The same person gets the auto-reply again after this long. */
const REPLY_AGAIN_MS = 4 * 86_400_000;

let sendAutoReply = sendEmail;
/** For tests: catches auto-replies instead of sending them. Returns the undo. */
export function setAutoReplySender(sender: typeof sendEmail): () => void {
  sendAutoReply = sender;
  return () => void (sendAutoReply = sendEmail);
}

const addresses = (json: string | null): string[] => {
  const list: unknown = JSON.parse(json || "[]");
  return Array.isArray(list) ? list.filter((a) => typeof a === "string") : [];
};

const ruleMail = (m: Message): RuleMail => ({
  fromAddress: m.fromAddress,
  fromName: m.fromName,
  recipients: [...addresses(m.toAddresses), ...addresses(m.ccAddresses)],
  subject: m.subject,
  body: m.bodyText,
  hasAttachments: m.hasAttachments,
});

/** Blocked senders, rules and the auto-reply for a message that just arrived in the inbox. */
export async function handleIncoming(
  account: MailAccount,
  message: Message,
  arrival: { arrivedAt: Date; headerLines: readonly { key: string; line: string }[] },
): Promise<Message> {
  try {
    const blocked = await prisma.blockedSender.findFirst({
      where: { userId: account.userId, email: { in: blockingEntries(message.fromAddress) } },
    });
    if (blocked) {
      if (arrival.arrivedAt < blocked.createdAt) return message;
      return await fileInto(message, await resolveRoleFolder(account.id, "spam"));
    }
    // A rule is for the mail after it; older mail that syncs late stays put.
    const rules = await prisma.mailRule.findMany({
      where: {
        userId: account.userId,
        enabled: true,
        createdAt: { lte: arrival.arrivedAt },
        OR: [{ accountId: null }, { accountId: account.id }],
      },
      orderBy: [{ position: "asc" }, { createdAt: "asc" }],
    });
    const inbox = message.folderId;
    let current = message;
    for (const rule of rules) {
      if (!ruleMatches(rule, current)) continue;
      current = await applyRule(rule, current);
      if (current.folderId !== inbox) break; // filed: later rules are about inbox mail
    }
    const spamOrTrash = ["\\Junk", "\\Trash"];
    const folder = await prisma.folder.findUnique({ where: { id: current.folderId }, select: { specialUse: true } });
    if (!spamOrTrash.includes(folder?.specialUse ?? "")) await answerVacation(account, message, arrival);
    return current;
  } catch (err) {
    // The mail itself is safe in the inbox; say what did not happen to it.
    await logActivity({
      userId: account.userId,
      accountId: account.id,
      category: "action",
      action: "incoming",
      status: "failure",
      message: `Rules could not run for "${message.subject ?? ""}"`,
      details: { error: err instanceof Error ? err.message : String(err) },
    });
    return (await prisma.message.findUnique({ where: { id: message.id } })) ?? message;
  }
}

async function fileInto(message: Message, target: Parameters<typeof moveMessages>[1]): Promise<Message> {
  const row = await prisma.message.findUniqueOrThrow({ where: { id: message.id }, include: { folder: true } });
  await moveMessages([row], target);
  await refreshFolderCounts([row.folderId, target.id]);
  return prisma.message.findUniqueOrThrow({ where: { id: message.id } });
}

export function ruleMatches(rule: MailRule, message: Message): boolean {
  const conditions = JSON.parse(rule.conditions) as RuleCondition[];
  return matchesRule({ match: rule.match === "any" ? "any" : "all", conditions }, ruleMail(message));
}

export async function applyRule(rule: MailRule, message: Message): Promise<Message> {
  const actions = JSON.parse(rule.actions) as RuleAction[];
  let current = message;
  const row = await prisma.message.findUniqueOrThrow({ where: { id: message.id }, include: { folder: true } });
  for (const { type } of actions) {
    if (type === "mark_read" && !current.isRead) {
      current = await prisma.message.update({ where: { id: message.id }, data: { isRead: true } });
      await queueForMessages([row], "mark-read");
    } else if (type === "star" && !current.isStarred) {
      current = await prisma.message.update({ where: { id: message.id }, data: { isStarred: true } });
      await queueForMessages([row], "star");
    }
  }
  const filing = actions.find((a) => a.type !== "mark_read" && a.type !== "star");
  if (!filing) return current;
  const target =
    filing.type === "move"
      ? await prisma.folder.findFirst({ where: { accountId: message.accountId, path: filing.folder } })
      : await resolveRoleFolder(message.accountId, filing.type as "archive" | "spam" | "trash");
  // The folder is gone, or this account never had it: the mail stays where it is.
  return target ? fileInto(current, target) : current;
}

async function answerVacation(
  account: MailAccount,
  message: Message,
  { arrivedAt, headerLines }: { arrivedAt: Date; headerLines: readonly { key: string; line: string }[] },
) {
  const now = new Date();
  // Read now: the sync that brought this mail may have started before the reply was switched on or off.
  const current = await prisma.mailAccount.findUnique({ where: { id: account.id } });
  if (!current?.vacationSince || !current.vacationMessage) return;
  if (arrivedAt < current.vacationSince || now < current.vacationSince) return;
  if (current.vacationUntil && now > current.vacationUntil) return;

  const own = await prisma.mailAccount.findMany({ where: { userId: account.userId }, select: { emailAddress: true } });
  const headers = new Map(headerLines.map(({ key, line }) => [key.toLowerCase(), line.slice(line.indexOf(":") + 1)]));
  const { recipients } = ruleMail(message);
  if (!shouldAutoReply({ fromAddress: message.fromAddress, recipients, headers, accountAddress: account.emailAddress, ownAddresses: own.map((a) => a.emailAddress) })) return;

  const key = { accountId: account.id, email: message.fromAddress.toLowerCase() };
  const last = await prisma.vacationReply.findUnique({ where: { accountId_email: key } });
  if (last && last.sentAt >= current.vacationSince && now.getTime() - last.sentAt.getTime() < REPLY_AGAIN_MS) return;
  // Noted before sending: one reply too few is better than one with every mail.
  await prisma.vacationReply.upsert({ where: { accountId_email: key }, create: key, update: { sentAt: now } });

  void sendAutoReply({
    accountId: account.id,
    to: [message.fromAddress],
    subject: current.vacationSubject || `Re: ${message.subject ?? ""}`,
    bodyText: current.vacationMessage,
    inReplyTo: message.messageId ?? undefined,
    references: message.messageId ?? undefined,
    headers: { "Auto-Submitted": "auto-replied", "X-Auto-Response-Suppress": "All" },
    origin: "vacation",
  }).catch((err) => console.error("Auto-reply failed:", err)); // sendEmail itself logs what the server said
}
