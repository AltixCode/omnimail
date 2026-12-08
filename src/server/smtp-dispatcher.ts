import nodemailer, { type SendMailOptions } from "nodemailer";
import MailComposer from "nodemailer/lib/mail-composer";
import prisma from "@/lib/db";
import { decryptSecret } from "@/lib/crypto";
import { logActivity } from "@/lib/activity-log";
import { createImapClient, normalizePassword } from "./imap-client";
import { classifySendError, type SendErrorInfo } from "./send-guard";
import { storeSentCopy, type SentCopyResult } from "./sent-copy";

export interface SendMailParams {
  accountId: string;
  to: string[];
  cc?: string[];
  bcc?: string[];
  subject: string;
  bodyText?: string;
  bodyHtml?: string;
  inReplyTo?: string;
  references?: string;
  threadId?: string;
  attachments?: Array<{
    filename: string;
    content: string; // base64
    contentType: string;
  }>;
  icalEvent?: {
    method?: string;
    content: string;
    filename?: string;
  };
  /** Groups every log row of this send; also the client's idempotency key. */
  correlationId?: string;
  /** Where the send came from, for the log ("composer", "quick-reply", "scheduled", "mobile", …). */
  origin?: string;
}

export type SendEmailResult =
  | { success: true; messageId: string; sentCopy: SentCopyResult; correlationId: string; error?: undefined }
  | {
      success: false;
      error: string;
      retryable: boolean;
      errorCode: SendErrorInfo["code"];
      correlationId: string;
    };

function domainOf(address: string): string {
  const at = address.lastIndexOf("@");
  const d = at >= 0 ? address.slice(at + 1).trim() : "";
  return /^[a-z0-9.-]+$/i.test(d) ? d : "omnimail.local";
}

export async function sendEmail(params: SendMailParams): Promise<SendEmailResult> {
  const correlationId = params.correlationId || crypto.randomUUID();
  const account = await prisma.mailAccount.findUnique({ where: { id: params.accountId } });
  if (!account) {
    return { success: false, error: "Account not found", retryable: false, errorCode: "config", correlationId };
  }

  const log = (action: string, status: "started" | "success" | "failure" | "info", message: string, details?: unknown) =>
    logActivity({ userId: account.userId, accountId: account.id, category: "send", action, status, message, details, correlationId });

  const recipients = {
    to: params.to,
    cc: params.cc ?? [],
    bcc: params.bcc ?? [],
  };
  const summary = {
    subject: params.subject,
    to: recipients.to,
    cc: recipients.cc,
    bccCount: recipients.bcc.length,
    attachments: params.attachments?.length ?? 0,
    origin: params.origin ?? "unknown",
  };

  const password = normalizePassword(account.smtpHost, decryptSecret(account.smtpPassEnc));
  if (!password) {
    const error = "The stored SMTP password for this account is missing or could not be decrypted. Re-enter it in Settings.";
    await log("smtp", "failure", error, summary);
    return { success: false, error, retryable: false, errorCode: "config", correlationId };
  }

  const messageId = `<${crypto.randomUUID()}@${domainOf(account.emailAddress)}>`;
  const date = new Date();
  const fromHeader = account.label ? `"${account.label.replace(/"/g, "'")}" <${account.emailAddress}>` : account.emailAddress;

  const mailOptions: SendMailOptions = {
    from: fromHeader,
    to: recipients.to.join(", "),
    cc: recipients.cc.length > 0 ? recipients.cc.join(", ") : undefined,
    bcc: recipients.bcc.length > 0 ? recipients.bcc.join(", ") : undefined,
    subject: params.subject,
    messageId,
    date,
    text: params.bodyText,
    html: params.bodyHtml || (params.bodyText ? `<p>${params.bodyText.replace(/\n/g, "<br>")}</p>` : undefined),
    inReplyTo: params.inReplyTo,
    references: params.references,
    icalEvent: params.icalEvent
      ? {
          filename: params.icalEvent.filename || "invite.ics",
          method: params.icalEvent.method || "REQUEST",
          content: params.icalEvent.content,
        }
      : undefined,
    attachments: params.attachments?.map((att) => ({
      filename: att.filename,
      content: Buffer.from(att.content, "base64"),
      contentType: att.contentType,
    })),
  };

  await log("smtp", "started", `Sending "${params.subject}" via ${account.smtpHost}`, summary);

  const transporter = nodemailer.createTransport({
    host: account.smtpHost,
    port: account.smtpPort,
    secure: account.smtpSecure,
    auth: { user: account.smtpUser, pass: password },
    tls: { rejectUnauthorized: false }, // enterprise / self-signed certs
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 30000,
  });

  let info: { messageId?: string; accepted?: unknown[]; rejected?: unknown[]; response?: string };
  try {
    info = await transporter.sendMail(mailOptions);
  } catch (err) {
    const c = classifySendError(err);
    await log("smtp", "failure", c.message, { ...summary, code: c.code, retryable: c.retryable });
    return { success: false, error: c.message, retryable: c.retryable, errorCode: c.code, correlationId };
  } finally {
    transporter.close();
  }

  const rejected = (info.rejected ?? []).map(String);
  await log("smtp", "success", `Accepted by ${account.smtpHost}`, {
    messageId,
    accepted: (info.accepted ?? []).map(String),
    rejected,
    response: info.response,
  });
  if (rejected.length > 0) {
    await log("smtp", "info", `The server refused ${rejected.length} recipient(s): ${rejected.join(", ")}`, { rejected });
  }

  // The exact message that was sent, Bcc kept, for the Sent folder.
  let raw: Buffer;
  try {
    const node = new MailComposer(mailOptions).compile();
    (node as unknown as { keepBcc: boolean }).keepBcc = true;
    raw = await node.build();
  } catch (err) {
    raw = Buffer.alloc(0);
    await log("sent-copy-append", "failure", "Could not rebuild the message for the Sent folder", {
      error: err instanceof Error ? err.message : String(err),
    });
  }

  const sentCopy = await storeSentCopy({
    account,
    raw,
    correlationId,
    message: {
      messageId,
      to: recipients.to,
      cc: recipients.cc,
      bcc: recipients.bcc,
      subject: params.subject,
      bodyText: params.bodyText,
      bodyHtml: params.bodyHtml,
      date,
      threadId: params.threadId || params.inReplyTo || null,
      attachments: params.attachments,
    },
    appendToServer: raw.length > 0 ? (path, mime) => appendViaImap(account, path, mime, date) : undefined,
  });

  return { success: true, messageId, sentCopy, correlationId };
}

async function appendViaImap(
  account: Parameters<typeof createImapClient>[0],
  path: string,
  raw: Buffer,
  date: Date,
): Promise<{ uid?: number } | false> {
  const client = createImapClient(account, { connectionTimeout: 15000, greetingTimeout: 15000, socketTimeout: 60000 });
  await client.connect();
  try {
    try {
      const res = await client.append(path, raw, ["\\Seen"], date);
      return res ? { uid: res.uid } : false;
    } catch (err) {
      // The folder exists only locally so far; create it on the server once.
      const e = err as { responseText?: string; message?: string };
      if (/TRYCREATE|nonexistent|does not exist|not exist/i.test(String(e?.responseText || e?.message || err))) {
        await client.mailboxCreate(path).catch(() => {});
        const res = await client.append(path, raw, ["\\Seen"], date);
        return res ? { uid: res.uid } : false;
      }
      throw err;
    }
  } finally {
    await client.logout().catch(() => client.close());
  }
}
