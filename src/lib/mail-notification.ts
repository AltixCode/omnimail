/**
 * What a new-mail notification says. Used by the server for phone pushes and by
 * the browser for desktop notifications, so it must stay free of server imports.
 */
import type { Preferences } from "./preferences";

const PREVIEW_LIMIT = 180;
const SKIPPED_FOLDERS = new Set(["\\Junk", "\\Trash", "\\Sent", "\\Drafts", "\\Archive", "\\All"]);
const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

function textFromHtml(html: string): string {
  return html
    .replace(/<(style|script|head|title)\b[\s\S]*?<\/\1\s*>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/&#(\d+);/g, (_m, code) => (Number(code) <= 0x10ffff ? String.fromCodePoint(Number(code)) : " "))
    .replace(/&([a-z]+);/gi, (m, name) => ENTITIES[name.toLowerCase()] ?? m);
}

export function previewText(
  bodyText: string | null | undefined,
  bodyHtml: string | null | undefined,
  limit = PREVIEW_LIMIT,
): string {
  const source = bodyText?.trim() ? bodyText : textFromHtml((bodyHtml || "").slice(0, 100_000));
  const text = source
    .slice(0, 5000)
    // Everything from the quoted original on is old news.
    .split(/^(?:On\b[^\n]{0,200}\bwrote:|-{2,}\s*(?:Original|Forwarded) message\s*-{2,})\s*$/im)[0]
    .replace(/^\s*>.*$/gm, " ")
    .replace(/<?https?:\/\/\S+/g, " ")
    // Marketing mail pads its preheader with invisible characters.
    .replace(/[­͏؜᠎​-‏⁠-⁤﻿]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return text.length > limit ? `${text.slice(0, limit - 1).trimEnd()}…` : text;
}

export function shouldNotifyFolder(specialUse: string | null | undefined, path: string): boolean {
  if (specialUse) return !SKIPPED_FOLDERS.has(specialUse);
  return !/(spam|junk|trash|deleted|sent|draft)/i.test(path);
}

export interface NotifiableMail {
  messageId: string;
  accountId: string;
  folderId: string;
  accountEmail: string;
  fromName: string | null;
  fromAddress: string;
  subject: string | null;
  bodyText: string | null;
  bodyHtml: string | null;
  hasAttachments: boolean;
}

export interface MailPush {
  title: string;
  subtitle?: string;
  body: string;
  badge: number;
  sound: "default" | null;
  channelId: string;
  categoryId: string;
  threadId: string;
  collapseId?: string;
  tag?: string;
  data: { type: "new_email"; messageId: string; accountId: string; folderId: string };
}

export function buildMailPush(
  mail: NotifiableMail,
  prefs: Pick<Preferences, "notificationPreview" | "notificationSound" | "notificationAction">,
  platform: string,
  unread: number,
): MailPush {
  const android = platform === "android";
  const sender = mail.fromName?.trim() || mail.fromAddress || "Unknown sender";
  const subject = mail.subject?.trim() || "(No subject)";
  const text = previewText(mail.bodyText, mail.bodyHtml);
  const preview = mail.hasAttachments ? `📎 ${text || "Attachment"}` : text;

  let content: Pick<MailPush, "title" | "subtitle" | "body">;
  if (prefs.notificationPreview === "none") {
    content = { title: "New email", body: "Open OmniMail to read it." };
  } else if (prefs.notificationPreview === "subject") {
    content = { title: sender, body: subject, ...(android ? { subtitle: mail.accountEmail } : {}) };
  } else if (android) {
    // Android expands the body, and shows the subtitle next to the app name.
    content = { title: sender, subtitle: mail.accountEmail, body: preview ? `${subject}\n${preview}` : subject };
  } else {
    content = { title: sender, subtitle: subject, body: preview || mail.accountEmail };
  }

  return {
    ...content,
    badge: unread,
    sound: prefs.notificationSound ? "default" : null,
    channelId: prefs.notificationSound ? "default" : "mail_silent",
    categoryId: prefs.notificationAction === "trash" ? "email_actions_trash" : "email_actions",
    threadId: mail.accountId,
    // `tag` replaces a shown notification on Android; `collapseId` does on iOS.
    ...(android ? { tag: mail.messageId } : { collapseId: mail.messageId }),
    data: {
      type: "new_email",
      messageId: mail.messageId,
      accountId: mail.accountId,
      folderId: mail.folderId,
    },
  };
}
