import test from "node:test";
import assert from "node:assert/strict";
import { signatureHtml, withSignature, forwardedAttachments, containsSignature, plainTextToEditorHtml } from "../src/lib/composer-extras";

test("a signature is escaped and separated from the body", () => {
  assert.equal(signatureHtml(""), "");
  assert.equal(signatureHtml(null), "");
  const html = signatureHtml("Best,\nAta <script>");
  assert.ok(html.includes("Best,"));
  assert.ok(html.includes("&lt;script&gt;"));
  assert.ok(!html.includes("<script>"));
});

test("the signature goes into an empty body once", () => {
  assert.equal(withSignature("<p></p>", null), "<p></p>");
  const once = withSignature("<p></p>", "Ata");
  assert.ok(once.startsWith("<p></p>"));
  assert.ok(once.includes("Ata"));
});

test("forwarding refers to the original attachments, skipping inline images", () => {
  assert.deepEqual(
    forwardedAttachments([
      { id: "a1", filename: "r.pdf", contentType: "application/pdf", size: 10 },
      { id: "a2", filename: "logo.png", contentType: "image/png", size: 5, contentId: "logo@x" },
    ], '<img src="cid:logo@x">'),
    [{ sourceAttachmentId: "a1", filename: "r.pdf", contentType: "application/pdf", size: 10 }],
  );
  assert.deepEqual(forwardedAttachments(undefined, ""), []);
});

test("a draft that already carries the signature is recognised", () => {
  assert.equal(containsSignature("<p>hi</p>" + signatureHtml("Best,\nAta"), "Best,\nAta"), true);
  assert.equal(containsSignature("<p>hi Ata</p>", "Best,\nAta"), false);
  assert.equal(containsSignature("<p>hi</p>", ""), false);
});

// A quick reply carried into the full composer: the editor already spaces its
// paragraphs, so a blank line must not become an extra empty paragraph.
test("a blank line starts a new paragraph without adding an empty one", () => {
  assert.equal(
    plainTextToEditorHtml("Dear Elena,\n\nThank you.\n\n\n\nPlease proceed."),
    "<p>Dear Elena,</p><p>Thank you.</p><p>Please proceed.</p>",
  );
});

test("single newlines stay inside the paragraph, and CRLF is the same", () => {
  assert.equal(plainTextToEditorHtml("Kind regards,\r\nAta"), "<p>Kind regards,<br>Ata</p>");
});

test("surrounding blank lines are dropped and markup is escaped", () => {
  assert.equal(plainTextToEditorHtml("\n\n a < b & c \n  \n"), "<p> a &lt; b &amp; c</p>");
  assert.equal(plainTextToEditorHtml("  \n "), "<p></p>");
});
