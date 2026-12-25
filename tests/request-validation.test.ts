import assert from "node:assert/strict";
import test from "node:test";
import prisma from "../src/lib/db";
import { parseSearchQuery } from "../src/lib/search-query";
import * as messagesRoute from "../src/app/api/messages/route";
import * as calendarRoute from "../src/app/api/calendar/route";
import * as aiRoute from "../src/app/api/ai/assist/route";
import * as batchRoute from "../src/app/api/messages/batch/route";
import { fakeAccount } from "./helpers/fake-account";

test("odd parameters give an answer or a clear refusal, never a crash", async () => {
  const t = await fakeAccount("validate");
  try {
    for (const query of ["page=abc&limit=x", "page=-1&limit=0", "page=99999999999999999999"]) {
      assert.equal((await messagesRoute.GET(t.request(`/api/messages?${query}`))).status, 200, query);
    }
    assert.equal((await calendarRoute.GET(t.request("/api/calendar?start=garbage&end=x"))).status, 400);
    assert.equal((await aiRoute.POST(t.request("/api/ai/assist", "POST", {}))).status, 400);
    const broken = new Request("http://localhost/api/messages/batch", { method: "POST", headers: t.request("/").headers, body: "{" });
    const res = await batchRoute.POST(broken as never);
    assert.equal(res.status, 400);
    assert.doesNotMatch(await res.text(), /src\/|prisma|position/i);
  } finally {
    await t.done();
  }
});

test("search: % and _ are ordinary characters, OR offers a choice, apostrophes do not start a phrase", async () => {
  const t = await fakeAccount("search");
  try {
    let uid = 1;
    const inbox = t.fx.folders[0]!.id;
    for (const subject of ["50% off", "50 percent", "snake_case", "snakeXcase", "invoice May", "receipt May", "don't panic"]) {
      await prisma.message.create({
        data: { accountId: t.fx.account.id, folderId: inbox, uid: uid++, fromAddress: "a@b.test", toAddresses: "[]", subject, date: new Date() },
      });
    }
    const find = async (query: string) => {
      const res = await messagesRoute.GET(t.request(`/api/messages?view=all&query=${encodeURIComponent(query)}`));
      return (await res.json()).messages.map((m: { subject: string }) => m.subject).sort();
    };
    assert.deepEqual(await find("50%"), ["50% off"]);
    assert.deepEqual(await find("snake_case"), ["snake_case"]);
    assert.deepEqual(await find("invoice OR receipt"), ["invoice May", "receipt May"]);
    assert.deepEqual(await find("panic don't"), ["don't panic"]);
    assert.deepEqual(await find("OR"), []);
  } finally {
    await t.done();
  }
  assert.deepEqual(parseSearchQuery('from:ann a OR "b c" OR d x').anyWords, [["a", "b c", "d"]]);
});

test("a folder that only sounds like a system folder is not one", async () => {
  const t = await fakeAccount("views", [
    { name: "INBOX", path: "INBOX", specialUse: "\\Inbox" },
    { name: "Trashy novels", path: "Trashy novels" },
    { name: "Trash", path: "INBOX.Trash" },
    { name: "All Mail", path: "[Gmail]/All Mail", specialUse: "\\All" },
  ]);
  try {
    for (const [i, folder] of t.fx.folders.entries()) {
      await prisma.message.create({
        data: { accountId: t.fx.account.id, folderId: folder.id, uid: i + 1, fromAddress: "a@b.test", toAddresses: "[]", subject: folder.path, date: new Date() },
      });
    }
    const view = async (name: string) =>
      (await (await messagesRoute.GET(t.request(`/api/messages?view=${name}`))).json()).messages.map((m: { subject: string }) => m.subject);
    assert.deepEqual(await view("trash"), ["INBOX.Trash"]);
    assert.deepEqual(await view("archive"), ["[Gmail]/All Mail"]);
  } finally {
    await t.done();
  }
});
