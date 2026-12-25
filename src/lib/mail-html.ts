import DOMPurify from "isomorphic-dompurify";
import { cleanRedundantListMarkers } from "./paste-handler";

/**
 * Turns the HTML of a mail into the document shown in the sandboxed reader.
 *
 * Remote content is the sender's way to learn that a mail was opened, so it is
 * removed in every form it can take (img, srcset, CSS, backgrounds, …) and the
 * document's content security policy refuses whatever the rewriting missed.
 */

const REMOTE = String.raw`\s*(?:https?:)?\/\/`;
const REMOTE_URL = new RegExp(`^${REMOTE}`, "i");
const CSS_URL = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*?))\s*\)/gi;
const REMOTE_IMAGE_MARKUP = [
  new RegExp(String.raw`<(?:img|image|source|video|input)\b[^>]*?\b(?:src|srcset|poster|href)\s*=\s*["']?${REMOTE}`, "i"),
  new RegExp(String.raw`\bbackground\s*=\s*["']?${REMOTE}`, "i"),
  new RegExp(String.raw`url\(\s*["']?${REMOTE}`, "i"),
];

const BLOCKED_IMAGE =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='100' height='24' viewBox='0 0 100 24'%3E%3Crect width='100' height='24' fill='%23f1f5f9' rx='4'/%3E%3Ctext x='50' y='16' font-size='10' font-family='sans-serif' fill='%2364748b' text-anchor='middle'%3E[Image Blocked]%3C/text%3E%3C/svg%3E";

/** Whether the mail refers to pictures on another server. */
export function hasRemoteImages(html: string | null | undefined): boolean {
  return Boolean(html) && REMOTE_IMAGE_MARKUP.some((pattern) => pattern.test(html!));
}

export interface MailDocumentOptions {
  html?: string | null;
  text?: string | null;
  loadRemoteImages: boolean;
  /** Where the image proxy lives. The reader has no origin of its own. */
  origin: string;
  imageToken: string;
  /** Lets the reader's own script run, and nothing from the mail. */
  nonce: string;
  /** Adds a heading with these lines and opens the print dialog. */
  print?: { subject: string; lines: [label: string, value: string][] };
}

const escapeText = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function sanitize(html: string, { loadRemoteImages, origin, imageToken }: MailDocumentOptions): string {
  const proxied = (raw: string) => {
    const url = raw.trim();
    const absolute = url.startsWith("//") ? `https:${url}` : url;
    return `${origin}/api/proxy/image?t=${encodeURIComponent(imageToken)}&url=${encodeURIComponent(absolute)}`;
  };
  const rewriteCss = (css: string) =>
    css
      .replace(/@import[^;]*(?:;|$)/gi, "")
      .replace(CSS_URL, (match, double, single, bare) => {
        const url = double ?? single ?? bare ?? "";
        if (!REMOTE_URL.test(url)) return match;
        return loadRemoteImages ? `url("${proxied(url)}")` : "none";
      });

  DOMPurify.removeAllHooks();
  DOMPurify.addHook("uponSanitizeElement", (node, data) => {
    if (data.tagName === "style" && node.textContent) node.textContent = rewriteCss(node.textContent);
  });
  DOMPurify.addHook("afterSanitizeAttributes", (node) => {
    const tag = node.tagName.toLowerCase();
    node.removeAttribute("srcset");
    if (tag === "img") {
      const src = node.getAttribute("src") ?? "";
      if (REMOTE_URL.test(src)) {
        node.setAttribute("src", loadRemoteImages ? proxied(src) : BLOCKED_IMAGE);
        if (!loadRemoteImages) node.setAttribute("title", "Remote image blocked for privacy.");
      }
    }
    const background = node.getAttribute("background");
    if (background && REMOTE_URL.test(background)) {
      if (loadRemoteImages) node.setAttribute("background", proxied(background));
      else node.removeAttribute("background");
    }
    const style = node.getAttribute("style");
    if (style && /url\(/i.test(style)) node.setAttribute("style", rewriteCss(style));
    if (tag === "a") {
      node.setAttribute("target", "_blank");
      node.setAttribute("rel", "noopener noreferrer");
    }
  });
  try {
    return DOMPurify.sanitize(html, {
      WHOLE_DOCUMENT: false,
      // Keeps a <style> that comes before any other content.
      FORCE_BODY: true,
      ADD_TAGS: ["style"],
      ADD_ATTR: ["target", "background"],
      FORBID_TAGS: [
        "script", "iframe", "object", "embed", "form", "input", "button", "select", "textarea", "base", "meta", "link",
        "video", "audio", "source", "track", "svg", "math",
      ],
    });
  } finally {
    DOMPurify.removeAllHooks();
  }
}

const READER_CSS = `
  :root { color-scheme: light; }
  body {
    margin: 0; padding: 16px; font: 14px/1.6 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
    color: #1e293b; background-color: #ffffff; overflow-wrap: anywhere;
  }
  p { margin-top: 0; margin-bottom: 0.85em; }
  p:last-child { margin-bottom: 0; }
  ul { list-style-type: disc !important; padding-left: 24px !important; margin: 0.5em 0 0.85em !important; }
  ol { list-style-type: decimal !important; padding-left: 24px !important; margin: 0.5em 0 0.85em !important; }
  li { margin-top: 0.25em; margin-bottom: 0.25em; }
  li > p { margin-top: 0; margin-bottom: 0.25em; }
  li > p:last-child { margin-bottom: 0; }
  img { max-width: 100% !important; height: auto !important; }
  table { max-width: 100% !important; }
  blockquote, .gmail_quote { border-left: 2px solid #cbd5e1 !important; padding-left: 10px !important; margin-left: 4px !important; color: #64748b !important; }
  .omnimail-quote-toggle {
    display: inline-flex; align-items: center; gap: 4px; background: #f1f5f9; border: 1px solid #cbd5e1; border-radius: 4px;
    padding: 4px 8px; font: 600 11px/1.4 inherit; color: #475569; cursor: pointer; margin: 8px 0; user-select: none;
  }
  .omnimail-quote-toggle:hover { background: #e2e8f0; color: #1e293b; border-color: #94a3b8; }
  a { color: #2563eb; text-decoration: underline; }
  pre, code { background-color: #f8fafc; border-radius: 4px; font-family: monospace; padding: 2px 4px; font-size: 13px; }
  @media print { .omnimail-quote-toggle { display: none; } body { padding: 0; } }
`;

const READER_SCRIPT = `
  function reportHeight() {
    window.parent.postMessage({ type: "resize-email-iframe", height: Math.ceil(document.body.getBoundingClientRect().height) }, "*");
  }
  document.querySelectorAll(".gmail_quote, blockquote").forEach(function (quote) {
    if (quote.parentElement.closest(".gmail_quote, blockquote")) return;
    quote.style.display = "none";
    var button = document.createElement("button");
    button.type = "button";
    button.className = "omnimail-quote-toggle";
    button.setAttribute("aria-expanded", "false");
    button.textContent = "··· Show quoted text";
    button.onclick = function () {
      var show = quote.style.display === "none";
      quote.style.display = show ? "block" : "none";
      button.setAttribute("aria-expanded", String(show));
      button.textContent = show ? "··· Hide quoted text" : "··· Show quoted text";
    };
    quote.parentNode.insertBefore(button, quote);
  });
  new ResizeObserver(reportHeight).observe(document.body);
  window.addEventListener("load", reportHeight);
`;

const PRINT_SCRIPT = `
  window.addEventListener("load", function () { window.print(); });
`;

function printHeading({ subject, lines }: NonNullable<MailDocumentOptions["print"]>): string {
  const rows = lines.map(([label, value]) => `<div><strong>${escapeText(label)}:</strong> ${escapeText(value)}</div>`);
  return `<header style="border-bottom:1px solid #94a3b8;margin-bottom:16px;padding-bottom:12px"><h1 style="font-size:18px;margin:0 0 8px">${escapeText(subject)}</h1>${rows.join("")}</header>`;
}

export function buildMailDocument(options: MailDocumentOptions): string {
  const { html, text, origin, nonce, print } = options;
  const content = html?.trim()
    ? sanitize(cleanRedundantListMarkers(html), options)
    : text
      ? `<div style="white-space: pre-wrap">${escapeText(text)}</div>`
      : `<p style="color:#64748b;font-style:italic">(This message has no content)</p>`;
  const policy = [
    "default-src 'none'",
    `img-src data: blob: ${origin}`,
    "style-src 'unsafe-inline'",
    "font-src data:",
    `script-src 'nonce-${nonce}'`,
    "base-uri 'none'",
    "form-action 'none'",
  ].join("; ");
  return `<!DOCTYPE html>
<html>
  <head>
    <meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="${policy}">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${escapeText(print?.subject ?? "Email")}</title>
    <style>${READER_CSS}</style>
  </head>
  <body>
    ${print ? printHeading(print) : ""}
    <div id="email-root">${content}</div>
    <script nonce="${nonce}">${print ? PRINT_SCRIPT : READER_SCRIPT}</script>
  </body>
</html>`;
}
