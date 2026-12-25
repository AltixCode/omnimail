import assert from "node:assert/strict";
import test from "node:test";

import { buildMailDocument, hasRemoteImages } from "../src/lib/mail-html";

const opts = { loadRemoteImages: false, origin: "https://mail.test", imageToken: "tok", nonce: "n1" };
const body = (html: string, o: Partial<typeof opts> = {}) =>
  buildMailDocument({ html, ...opts, ...o }).match(/<div id="email-root">([\s\S]*?)<\/div>\s*<script/)![1];

const TRACKERS: Record<string, string> = {
  img: '<img src="https://t.example/p.gif">',
  "protocol-relative img": '<img src="//t.example/p.gif">',
  "uppercase scheme": '<img src=" HTTPS://t.example/p.gif">',
  srcset: '<img src="data:image/gif;base64,AA" srcset="https://t.example/p.gif 2x">',
  "picture source": '<picture><source srcset="https://t.example/p.gif"><img src="data:image/gif;base64,AA"></picture>',
  "background attribute": '<table background="https://t.example/p.gif"><tr><td>x</td></tr></table>',
  "inline css": "<p style=\"background:url('https://t.example/p.gif')\">x</p>",
  "style block": "<p>x</p><style>p{background-image:url(https://t.example/p.gif)}</style>",
  "css import": "<p>x</p><style>@import 'https://t.example/a.css';</style>",
  "video poster": '<video poster="https://t.example/p.gif"></video>',
};

for (const [name, html] of Object.entries(TRACKERS)) {
  test(`blocked mail never contacts the sender: ${name}`, () => {
    assert.doesNotMatch(body(html), /t\.example/i);
  });
}

test("loading images goes through the proxy with a token, never direct", () => {
  for (const html of [TRACKERS.img, TRACKERS["protocol-relative img"], TRACKERS["inline css"], TRACKERS["background attribute"]]) {
    const out = body(html, { loadRemoteImages: true });
    assert.match(out, /https:\/\/mail\.test\/api\/proxy\/image\?t=tok&(amp;)?url=https%3A%2F%2Ft\.example%2Fp\.gif/);
    assert.doesNotMatch(out, /["'( ](https?:)?\/\/t\.example/i);
  }
});

test("a content security policy backs the sanitiser", () => {
  const doc = buildMailDocument({ html: "<p>x</p>", ...opts });
  assert.match(doc, /default-src 'none'/);
  assert.match(doc, /script-src 'nonce-n1'/);
  assert.doesNotMatch(doc, /img-src[^;]*https?:(?!\/\/mail\.test)/);
});

test("refresh, script, form and handler markup is removed", () => {
  const out = body(
    '<meta http-equiv="refresh" content="0;url=https://evil.example"><script>x()</script><form action="https://evil.example"><input name="p"></form><a href="javascript:x()" onclick="x()">l</a><p>kept</p>',
  );
  assert.doesNotMatch(out, /evil\.example|<script|<form|<input|onclick|javascript:/i);
  assert.match(out, /kept/);
});

test("links open in a new tab without an opener", () => {
  assert.match(body('<a href="https://a.example">l</a>'), /target="_blank"/);
  assert.match(body('<a href="https://a.example">l</a>'), /noopener/);
});

test("the banner only has something to say when remote images exist", () => {
  for (const [name, html] of Object.entries(TRACKERS)) {
    if (name !== "css import") assert.equal(hasRemoteImages(html), true, name);
  }
  assert.equal(hasRemoteImages('<p>Hi <a href="https://a.example">link</a></p><img src="data:image/png;base64,AA">'), false);
  assert.equal(hasRemoteImages(null), false);
  assert.equal(hasRemoteImages(""), false);
});

test("plain text falls back to escaped text", () => {
  const doc = buildMailDocument({ html: "", text: "a <b> & c\nd", ...opts });
  assert.match(doc, /a &lt;b&gt; &amp; c/);
});

test("the print version carries an escaped heading and prints itself", () => {
  const doc = buildMailDocument({
    html: "<p>x</p>",
    ...opts,
    print: { subject: "A <b>", lines: [["From", '"Eve" <e@x.example>']] },
  });
  assert.match(doc, /<h1[^>]*>A &lt;b&gt;<\/h1>/);
  assert.match(doc, /&quot;Eve&quot; &lt;e@x\.example&gt;/);
  assert.match(doc, /window\.print\(\)/);
});
