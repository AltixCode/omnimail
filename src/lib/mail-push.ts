import prisma from "@/lib/db";
import { buildMailPush, shouldNotifyFolder, type NotifiableMail } from "./mail-notification";
import { parsePreferences } from "./preferences";
import { sendPushNotificationToUser } from "./push-notifications";

/** Pushes one newly arrived message to the user's devices, if their settings allow it. */
export async function notifyNewMail(
  userId: string,
  mail: NotifiableMail,
  folder: { specialUse: string | null; path: string },
) {
  if (!shouldNotifyFolder(folder.specialUse, folder.path)) return;
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { preferences: true } });
  const prefs = parsePreferences(user?.preferences);
  if (!prefs.notifications || prefs.mutedAccountIds.includes(mail.accountId)) return;

  const unread = await prisma.message.count({
    where: {
      isRead: false,
      account: { userId, id: { notIn: prefs.mutedAccountIds } },
      folder: { OR: [{ specialUse: "\\Inbox" }, { path: "INBOX" }] },
    },
  });
  await sendPushNotificationToUser(userId, (platform) => buildMailPush(mail, prefs, platform, unread));
}
