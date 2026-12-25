import assert from "node:assert/strict";
import test from "node:test";
import prisma from "../src/lib/db";
import * as foldersRoute from "../src/app/api/folders/route";
import * as folderRoute from "../src/app/api/folders/[id]/route";
import * as sourceRoute from "../src/app/api/messages/[id]/source/route";
import { fakeAccount } from "./helpers/fake-account";

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

test("create, nest, rename and delete a folder on the server", async () => {
  const t = await fakeAccount("folders");
  try {
    const create = async (body: object) => {
      const res = await foldersRoute.POST(t.request("/api/folders", "POST", { accountId: t.fx.account.id, ...body }));
      return { status: res.status, ...(await res.json()) };
    };
    const work = await create({ name: "  Work " });
    assert.equal(work.status, 201);
    assert.ok(t.server.boxes.has("Work"));
    const sub = await create({ name: "2026", parentId: work.folder.id });
    assert.equal(sub.folder.path, "Work/2026");
    assert.equal((await create({ name: "Work" })).status, 400);
    assert.equal((await create({ name: "" })).status, 400);
    assert.equal((await create({ name: "a/b" })).status, 400);

    t.server.deliver("Work/2026", "<a@x>");
    await t.sync();
    const patch = (id: string, name: string) => folderRoute.PATCH(t.request("/x", "PATCH", { name }), ctx(id));
    assert.equal((await patch(work.folder.id, "Job")).status, 200);
    assert.ok(t.server.boxes.has("Job/2026") && !t.server.boxes.has("Work"));
    assert.equal((await prisma.folder.findUnique({ where: { id: sub.folder.id } }))?.path, "Job/2026");
    assert.equal(await prisma.message.count({ where: { folderId: sub.folder.id } }), 1);

    const del = (id: string) => folderRoute.DELETE(t.request("/x", "DELETE"), ctx(id));
    assert.equal((await del(work.folder.id)).status, 400); // has a subfolder
    // Mail that was never synced must survive too.
    t.server.deliver("Job/2026", "<unsynced@x>");
    assert.equal((await del(sub.folder.id)).status, 200);
    assert.ok(!t.server.boxes.has("Job/2026"));
    assert.deepEqual([t.server.find("<a@x>"), t.server.find("<unsynced@x>")], [["Trash"], ["Trash"]]);
    const inbox = t.fx.folders[0]!.id;
    assert.equal((await del(inbox)).status, 400);
    assert.equal((await patch(inbox, "x")).status, 400);
  } finally {
    await t.done();
  }
});

test("another user's folders and messages are out of reach", async () => {
  const t = await fakeAccount("folders-a");
  const other = await fakeAccount("folders-b");
  try {
    t.server.deliver("INBOX", "<a@x>");
    await t.sync();
    const m = await prisma.message.findFirstOrThrow({ where: { accountId: t.fx.account.id } });
    const id = t.fx.folders[1]!.id;
    assert.equal((await foldersRoute.POST(other.request("/x", "POST", { accountId: t.fx.account.id, name: "n" }))).status, 404);
    assert.equal((await folderRoute.PATCH(other.request("/x", "PATCH", { name: "n" }), ctx(id))).status, 404);
    assert.equal((await folderRoute.DELETE(other.request("/x", "DELETE"), ctx(id))).status, 404);
    assert.equal((await sourceRoute.GET(other.request("/x"), ctx(m.id))).status, 404);
  } finally {
    await t.done();
    await other.done();
  }
});

test("the original message can be read and downloaded", async () => {
  const t = await fakeAccount("source");
  try {
    t.server.deliver("INBOX", "<a@x>", { Subject: "Bill / März <1>" });
    await t.sync();
    const m = await prisma.message.findFirstOrThrow({ where: { accountId: t.fx.account.id } });
    const res = await sourceRoute.GET(t.request("/x"), ctx(m.id));
    assert.match(await res.text(), /^From: Ann/);
    assert.match(res.headers.get("content-type")!, /^text\/plain/);
    assert.equal(res.headers.get("x-content-type-options"), "nosniff");
    const file = await sourceRoute.GET(t.request("/x?download=1"), ctx(m.id));
    assert.match(file.headers.get("content-disposition")!, /^attachment; filename=".*\.eml"/);
    await prisma.message.update({ where: { id: m.id }, data: { uid: -3 } });
    assert.equal((await sourceRoute.GET(t.request("/x"), ctx(m.id))).status, 409);
  } finally {
    await t.done();
  }
});
