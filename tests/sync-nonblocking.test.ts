import test from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import { NextRequest } from "next/server";
import prisma from "../src/lib/db";
import { createSessionToken, COOKIE_NAME } from "../src/lib/session-token";
import { encryptSecret } from "../src/lib/crypto";
import { imapWorkerPool } from "../src/server/imap-worker";
import { GET, POST } from "../src/app/api/sync/route";
import { createFixture } from "./helpers/fixtures";

/** A mail server that accepts the connection and then never says anything. */
async function silentServer() {
  const sockets = new Set<net.Socket>();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on("error", () => {});
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as net.AddressInfo;
  return {
    port,
    async close() {
      for (const s of sockets) s.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

async function hungAccount(tag: string) {
  const mail = await silentServer();
  const fx = await createFixture({ tag, imapHost: "127.0.0.1" });
  await prisma.mailAccount.update({
    where: { id: fx.account.id },
    data: { imapPort: mail.port, imapSecure: false, imapPassEnc: encryptSecret("x") },
  });
  const call = (url: string, init: { method?: string; body?: string } = {}) =>
    new NextRequest(url, {
      ...init,
      headers: { cookie: `${COOKIE_NAME}=${createSessionToken(fx.user.id)}` },
    });
  return { fx, mail, call };
}

test("manual sync answers within its wait budget while a mail server hangs", { timeout: 40_000 }, async () => {
  const { fx, mail, call } = await hungAccount("sync-budget");
  try {
    const started = Date.now();
    const res = await POST(
      call("http://localhost/api/sync", { method: "POST", body: JSON.stringify({ waitMs: 500, mailOnly: true }) }),
    );
    const elapsed = Date.now() - started;
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.ok(elapsed < 4_000, `answered after ${elapsed}ms`);
    assert.equal(body.pending, true);
    assert.equal(body.results.length, 1);
    assert.equal(body.results[0].pending, true);

    const status = await (await GET(call("http://localhost/api/sync"))).json();
    assert.equal(status.syncing, true);
    assert.equal(status.accounts[0].syncing, true);
  } finally {
    const running = imapWorkerPool.syncAccount(fx.account.id);
    await mail.close();
    await running;
    await imapWorkerPool.stopAccount(fx.account.id);
    await fx.cleanup();
  }
});

test("concurrent syncs of one account share a single run", { timeout: 40_000 }, async () => {
  const { fx, mail } = await hungAccount("sync-coalesce");
  try {
    const first = imapWorkerPool.syncAccount(fx.account.id);
    const second = imapWorkerPool.syncAccount(fx.account.id);
    assert.strictEqual(second, first);
    assert.equal(imapWorkerPool.isSyncing(fx.account.id), true);
    await mail.close();
    const result = await first;
    assert.equal(result.success, false);
    assert.equal(imapWorkerPool.isSyncing(fx.account.id), false);
  } finally {
    await mail.close();
    await imapWorkerPool.stopAccount(fx.account.id);
    await fx.cleanup();
  }
});

test("sync status needs a session", async () => {
  const res = await GET(new NextRequest("http://localhost/api/sync"));
  assert.equal(res.status, 401);
});
