const escape = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/** The account's plain-text signature as composer HTML, with the usual "-- " mark. */
export function signatureHtml(signature: string | null | undefined): string {
  if (!signature?.trim()) return "";
  const lines = ["-- ", ...signature.trimEnd().split(/\r?\n/)];
  // One paragraph, so the lines are not spread apart like separate paragraphs.
  return `<p>${lines.map(escape).join("<br>")}</p>`;
}

export function withSignature(bodyHtml: string, signature: string | null | undefined): string {
  const block = signatureHtml(signature);
  return block ? `${bodyHtml}<p><br></p>${block}` : bodyHtml;
}

export interface ForwardedAttachment {
  sourceAttachmentId: string;
  filename: string;
  contentType: string;
  size: number;
}

/** Real attachments of the original; images already shown inline in its body are not repeated. */
export function forwardedAttachments(
  attachments:
    | Array<{ id: string; filename: string; contentType: string; size: number; contentId?: string | null }>
    | undefined,
  bodyHtml: string | null | undefined,
): ForwardedAttachment[] {
  return (attachments ?? [])
    .filter((a) => !(a.contentId && bodyHtml?.includes(`cid:${a.contentId.replace(/^<|>$/g, "")}`)))
    .map((a) => ({
      sourceAttachmentId: a.id,
      filename: a.filename,
      contentType: a.contentType,
      size: a.size,
    }));
}

const plain = (html: string) =>
  html
    .replace(/<[^>]*>/g, " ")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&")
    .replace(/\s+/g, " ")
    .trim();

/** True when a reopened draft already holds the signature, so it is not added twice. */
export function containsSignature(bodyHtml: string, signature: string | null | undefined): boolean {
  if (!signature?.trim()) return false;
  return plain(bodyHtml).includes(`-- ${signature.replace(/\s+/g, " ").trim()}`);
}

/**
 * Typed or generated plain text as composer HTML. A blank line separates
 * paragraphs; the editor's paragraph margin is the visible space, so no empty
 * paragraph is added for it.
 */
export function plainTextToEditorHtml(text: string): string {
  const paragraphs = text
    .replace(/\r\n?/g, "\n")
    .replace(/^\s*\n/, "")
    .trimEnd()
    .split(/\n(?:[^\S\n]*\n)+/);
  return paragraphs.map((p) => `<p>${escape(p).replaceAll("\n", "<br>")}</p>`).join("");
}
