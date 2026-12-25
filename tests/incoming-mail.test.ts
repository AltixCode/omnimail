import assert from "node:assert/strict";
import test from "node:test";
import prisma from "../src/lib/db";
import { matchesRule, parseRule, type RuleMail } from "../src/lib/mail-rules";
import { shouldAutoReply } from "../src/lib/vacation";
import { setAutoReplySender } from "../src/server/incoming-mail";
import type { SendMailParams } from "../src/server/smtp-dispatcher";
import * as rulesRoute from "../src/app/api/rules/route";
import * as ruleRoute from "../src/app/api/rules/[id]/route";
import * as runRoute from "../src/app/api/rules/[id]/run/route";
import * as blockedRoute from "../src/app/api/blocked-senders/route";
import * as vacationRoute from "../src/app/api/accounts/[id]/vacation/route";
import { fakeAccount } from "./helpers/fake-account";

const mail: RuleMail = { fromAddress: "news@shop.test", fromName: "The Shop", recipients: ["me@x.test"], subject: "Weekly DEALS", body: "50% off", hasAttachments: false };

test("rule conditions: any/all, is, does not contain, case-insensitive", () => {
  const rule = (match: string, ...conditions: unknown[]) =>
    parseRule({ name: "r", match, conditions, actions: [{ type: "star" }] });
  const c = (field: string, op: string, value: string) => ({ field, op, value });
  assert.equal(matchesRule(rule("all", c("subject", "contains", "deals"), c("from", "contains", "shop.test")), mail), true);
  assert.equal(matchesRule(rule("all", c("subject", "contains", "deals"), c("from", "is", "shop.test")), mail), false);
  assert.equal(matchesRule(rule("any", c("subject", "contains", "zzz"), c("from", "is", "NEWS@shop.test")), mail), true);
  assert.equal(matchesRule(rule("all", c("subject", "not_contains", "deals")), mail), false);
  assert.equal(matchesRule(rule("all", c("attachment", "is", "yes")), mail), false);
});

test("bad rules are refused with a reason", () => {
  const ok = { name: "r", match: "all", conditions: [{ field: "from", op: "contains", value: "a" }], actions: [{ type: "star" }] };
  assert.throws(() => parseRule({ ...ok, conditions: [] }), /condition/i);
  assert.throws(() => parseRule({ ...ok, conditions: [{ field: "from", op: "contains", value: " " }] }), /value/i); // would match everything
  assert.throws(() => parseRule({ ...ok, actions: [] }), /action/i);
  assert.throws(() => parseRule({ ...ok, actions: [{ type: "forward", to: "x" }] }), /action/i);
  assert.throws(() => parseRule({ ...ok, actions: [{ type: "move" }] }), /folder/i);
  assert.throws(() => parseRule(null), /rule/i);
});

const post = async (t: Awaited<ReturnType<typeof fakeAccount>>, body: unknown) => {
  const res = await rulesRoute.POST(t.request("/api/rules", "POST", body));
  return { status: res.status, body: await res.json() };
};

test("a rule files new mail on the server, leaves older mail alone, and can be run by hand", async () => {
  const t = await fakeAccount("rules");
  try {
    t.server.addBox("Shopping");
    t.server.deliver("INBOX", "<old-deal@x>", { Subject: "Deals of last month" }, "x", new Date(Date.now() - 86_400_000));
    await t.sync();
    const { status, body } = await post(t, {
      name: "Deals", match: "all",
      conditions: [{ field: "subject", op: "contains", value: "deals" }],
      actions: [{ type: "move", folder: "Shopping" }, { type: "mark_read" }],
    });
    assert.equal(status, 201);
    t.server.deliver("INBOX", "<deal@x>", { Subject: "Deals today" }, "x", new Date(Date.now() + 1000));
    t.server.deliver("INBOX", "<other@x>", { Subject: "Hello" }, "x", new Date(Date.now() + 1000));
    await t.sync();
    await t.settle();
    assert.deepEqual(t.server.find("<deal@x>"), ["Shopping"]);
    assert.deepEqual(t.server.flags("<deal@x>"), ["\\Seen"]);
    assert.deepEqual(t.server.find("<other@x>"), ["INBOX"]);
    assert.deepEqual(t.server.find("<old-deal@x>"), ["INBOX"]);

    const run = await runRoute.POST(t.request(`/api/rules/${body.rule.id}/run`, "POST"), { params: Promise.resolve({ id: body.rule.id }) });
    assert.deepEqual(await run.json(), { matched: 1 });
    await t.settle();
    assert.deepEqual(t.server.find("<old-deal@x>"), ["Shopping"]);
  } finally {
    await t.done();
  }
});

test("rules belong to their owner and can be paused, reordered and deleted", async () => {
  const t = await fakeAccount("rules-owner");
  const other = await fakeAccount("rules-other");
  try {
    const { body } = await post(t, { name: "S", match: "all", conditions: [{ field: "from", op: "contains", value: "ann" }], actions: [{ type: "star" }] });
    const ctx = { params: Promise.resolve({ id: body.rule.id }) };
    assert.equal((await ruleRoute.PATCH(other.request("/x", "PATCH", { enabled: false }), ctx)).status, 404);
    assert.equal((await ruleRoute.DELETE(other.request("/x", "DELETE"), ctx)).status, 404);
    assert.equal((await ruleRoute.PATCH(t.request("/x", "PATCH", { enabled: false }), ctx)).status, 200);
    t.server.deliver("INBOX", "<a@x>", {}, "x", new Date(Date.now() + 1000));
    await t.sync();
    assert.equal((await prisma.message.findFirst({ where: { accountId: t.fx.account.id } }))?.isStarred, false);
    assert.equal((await ruleRoute.DELETE(t.request("/x", "DELETE"), ctx)).status, 200);
    assert.deepEqual((await (await rulesRoute.GET(t.request("/api/rules"))).json()).rules, []);
    assert.equal((await post(t, { name: "x" })).status, 400);
  } finally {
    await t.done();
    await other.done();
  }
});

test("mail from a blocked sender or domain goes to spam", async () => {
  const t = await fakeAccount("blocked");
  try {
    const block = (email: string) => blockedRoute.POST(t.request("/api/blocked-senders", "POST", { email }));
    assert.equal((await block("Ann <ANN@sender.test>")).status, 201);
    assert.equal((await block("@spam.test")).status, 201);
    assert.equal((await block("nonsense")).status, 400);
    assert.equal((await block(t.fx.account.emailAddress)).status, 400); // own address
    t.server.deliver("INBOX", "<a@x>");
    t.server.deliver("INBOX", "<b@x>", { From: "z@mail.spam.test" });
    t.server.deliver("INBOX", "<c@x>", { From: "z@notspam.test" });
    await t.sync();
    await t.settle();
    assert.deepEqual([t.server.find("<a@x>"), t.server.find("<b@x>"), t.server.find("<c@x>")], [["Spam"], ["Spam"], ["INBOX"]]);
    const { senders } = await (await blockedRoute.GET(t.request("/api/blocked-senders"))).json();
    assert.equal(senders.length, 2);
    assert.equal((await blockedRoute.DELETE(t.request("/api/blocked-senders", "DELETE", { email: "@spam.test" }))).status, 200);
  } finally {
    await t.done();
  }
});

test("an auto-reply never answers machines, lists, itself or mail not addressed to the account", () => {
  const me = "me@x.test";
  const ask = (headers: Record<string, string>, from = "ann@y.test", to = [me]) =>
    shouldAutoReply({ fromAddress: from, recipients: to, headers: new Map(Object.entries(headers)), ownAddresses: [me, "second@x.test"], accountAddress: me });
  assert.equal(ask({}), true);
  assert.equal(ask({ "auto-submitted": "no" }), true);
  assert.equal(ask({ "auto-submitted": "auto-replied" }), false);
  assert.equal(ask({ precedence: "bulk" }), false);
  assert.equal(ask({ "list-id": "<x>" }), false);
  assert.equal(ask({ "list-unsubscribe": "<x>" }), false);
  assert.equal(ask({ "x-auto-response-suppress": "All" }), false);
  assert.equal(ask({ "return-path": "<>" }), false);
  assert.equal(ask({}, "no-reply@y.test"), false);
  assert.equal(ask({}, "MAILER-DAEMON@y.test"), false);
  assert.equal(ask({}, "second@x.test"), false);
  assert.equal(ask({}, "ann@y.test", ["team@x.test"]), false);
});

test("the vacation reply goes out once per sender, only while it is on", async () => {
  const t = await fakeAccount("vacation");
  const sent: SendMailParams[] = [];
  const restore = setAutoReplySender(async (params) => {
    sent.push(params);
    return { success: true } as never;
  });
  try {
    const put = (body: unknown) =>
      vacationRoute.PUT(t.request("/x", "PUT", body), { params: Promise.resolve({ id: t.fx.account.id }) });
    assert.equal((await put({ enabled: true, subject: "Away", message: " " })).status, 400);
    assert.equal((await put({ enabled: true, subject: "Away", message: "Back Monday", start: null, end: "2020-01-01T00:00:00Z" })).status, 400);
    const to = t.fx.account.emailAddress;
    t.server.deliver("INBOX", "<before@x>", { To: to, From: "early@y.test" }, "x", new Date(Date.now() - 60_000));
    assert.equal((await put({ enabled: true, subject: "Away", message: "Back Monday" })).status, 200);
    const later = () => new Date(Date.now() + 1000);
    t.server.deliver("INBOX", "<1@x>", { To: to }, "x", later());
    t.server.deliver("INBOX", "<2@x>", { To: to }, "x", later());
    t.server.deliver("INBOX", "<3@x>", { To: to, From: "bot@y.test", Precedence: "bulk" }, "x", later());
    await t.sync();
    assert.equal(sent.length, 1);
    assert.deepEqual([sent[0]!.to, sent[0]!.subject, sent[0]!.inReplyTo], [["ann@sender.test"], "Away", "<1@x>"]);
    assert.equal(sent[0]!.headers?.["Auto-Submitted"], "auto-replied");
    await put({ enabled: false, subject: "Away", message: "Back Monday" });
    t.server.deliver("INBOX", "<4@x>", { To: to, From: "bob@y.test" }, "x", later());
    await t.sync();
    assert.equal(sent.length, 1);
  } finally {
    restore();
    await t.done();
  }
});
