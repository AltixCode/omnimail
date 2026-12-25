import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { fetchRemoteImage, isBlockedAddress, ImageProxyError } from "../src/server/image-proxy";
import { createImageToken, verifyImageToken } from "../src/lib/image-token";
import { verifySessionToken } from "../src/lib/session-token";

test("private, loopback, link-local and metadata addresses are blocked", () => {
  for (const ip of [
    "127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254", "0.0.0.0",
    "100.64.0.1", "::1", "::", "fe80::1", "fc00::1", "fd12::1", "::ffff:127.0.0.1", "::ffff:10.0.0.1", "224.0.0.1",
  ]) {
    assert.equal(isBlockedAddress(ip), true, ip);
  }
});

test("public addresses are allowed, including the public part of 172/8", () => {
  for (const ip of ["1.1.1.1", "172.217.16.14", "172.32.0.1", "2606:4700:4700::1111"]) {
    assert.equal(isBlockedAddress(ip), false, ip);
  }
});

async function serve(handler: http.RequestListener) {
  const server = http.createServer(handler);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}`, close: () => server.close() };
}
const rejects = (p: Promise<unknown>, status: number) =>
  assert.rejects(p, (e: unknown) => e instanceof ImageProxyError && e.status === status);

test("a name that resolves to loopback is refused at connect time", async () => {
  await rejects(fetchRemoteImage("http://localhost/x.png"), 403);
  await rejects(fetchRemoteImage("http://[::1]/x.png"), 403);
  await rejects(fetchRemoteImage("http://2130706433/x.png"), 403); // 127.0.0.1 as a number
});

test("odd ports and protocols are refused", async () => {
  await rejects(fetchRemoteImage("http://example.com:5432/"), 400);
  await rejects(fetchRemoteImage("file:///etc/passwd"), 400);
  await rejects(fetchRemoteImage("not a url"), 400);
});

const local = { allowAddress: () => true, allowPort: () => true };

test("only images come back, never a page the browser would run", async () => {
  const s = await serve((req, res) => {
    if (req.url === "/ok") return void res.writeHead(200, { "content-type": "image/png" }).end("PNG");
    res.writeHead(200, { "content-type": "text/html" }).end("<script>alert(1)</script>");
  });
  try {
    const img = await fetchRemoteImage(`${s.url}/ok`, local);
    assert.equal(img.contentType, "image/png");
    assert.equal(img.body.toString(), "PNG");
    await rejects(fetchRemoteImage(`${s.url}/page`, local), 415);
  } finally {
    s.close();
  }
});

test("a redirect to a private address is refused", async () => {
  const s = await serve((_req, res) => void res.writeHead(302, { location: "http://169.254.169.254/latest" }).end());
  try {
    await rejects(
      fetchRemoteImage(s.url, { ...local, allowAddress: (ip) => ip === "127.0.0.1" }),
      403,
    );
  } finally {
    s.close();
  }
});

test("an endless redirect and an oversized body stop", async () => {
  const s = await serve((req, res) => {
    if (req.url === "/big") {
      res.writeHead(200, { "content-type": "image/png" });
      return void res.end(Buffer.alloc(2048));
    }
    res.writeHead(302, { location: "/again" }).end();
  });
  try {
    await rejects(fetchRemoteImage(`${s.url}/loop`, local), 502);
    await rejects(fetchRemoteImage(`${s.url}/big`, { ...local, maxBytes: 1024 }), 413);
  } finally {
    s.close();
  }
});

test("image tokens expire, resist tampering and are not sessions", () => {
  const now = Date.now();
  const token = createImageToken(now);
  assert.equal(verifyImageToken(token, now), true);
  assert.equal(verifyImageToken(token, now + 8 * 24 * 3600_000), false);
  assert.equal(verifyImageToken(`${token}0`, now), false);
  assert.equal(verifyImageToken("", now), false);
  assert.equal(verifyImageToken(null, now), false);
  assert.equal(verifySessionToken(token), null);
});
