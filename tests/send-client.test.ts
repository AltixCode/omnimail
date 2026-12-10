import test from "node:test";
import assert from "node:assert/strict";
import { signatureHtml, withSignature, forwardedAttachments, containsSignature } from "../src/lib/composer-extras";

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
