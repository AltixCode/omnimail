/** Whether an automatic reply may answer this mail (RFC 3834): people only, and only when they wrote to us. */
export function shouldAutoReply(mail: {
  fromAddress: string;
  recipients: string[];
  /** Header values by lower-case name. */
  headers: Map<string, string>;
  accountAddress: string;
  /** All of the user's addresses: two of their accounts must not answer each other. */
  ownAddresses: string[];
}): boolean {
  const from = mail.fromAddress.trim().toLowerCase();
  const header = (name: string) => mail.headers.get(name)?.trim().toLowerCase() ?? "";
  if (!/^[^\s@]+@[^\s@]+$/.test(from)) return false;
  if (mail.ownAddresses.some((own) => own.toLowerCase() === from)) return false;
  if (/^(mailer-daemon|postmaster|bounces?|.*no-?_?reply|.*do-?not-?reply|notifications?|owner-.*|.*-request|.*\+bounces?)@/.test(from)) return false;
  if (header("return-path") === "<>") return false;
  if (header("auto-submitted") && header("auto-submitted") !== "no") return false;
  if (/^(bulk|junk|list)$/.test(header("precedence"))) return false;
  if (header("x-auto-response-suppress") && header("x-auto-response-suppress") !== "none") return false;
  if (["list-id", "list-unsubscribe", "list-post", "x-autoreply", "x-autorespond"].some((name) => mail.headers.has(name))) return false;
  return mail.recipients.some((to) => to.trim().toLowerCase() === mail.accountAddress.toLowerCase());
}
