import test from "node:test";
import assert from "node:assert/strict";
import { threadRootId, threadLinkIds, connectedThread } from "../src/lib/thread";

const headers = (refs: string) =>
  JSON.stringify([{ key: "references", line: `References: ${refs}` }]);
const mail = (id: string, threadId: string | null, rawHeaders: string | null = null) => ({
  id,
  messageId: `<${id}@x>`,
  threadId,
  rawHeaders,
});

test("a new mail is filed under the conversation root, not its direct parent", () => {
  assert.equal(threadRootId({ references: ["<a@x>", "<b@x>"], inReplyTo: "<b@x>", messageId: "<c@x>" }), "<a@x>");
  assert.equal(threadRootId({ references: "<a@x>", inReplyTo: "<a@x>", messageId: "<b@x>" }), "<a@x>");
  assert.equal(threadRootId({ inReplyTo: "<b@x>", messageId: "<c@x>" }), "<b@x>");
  assert.equal(threadRootId({ messageId: "<a@x>" }), "<a@x>");
  assert.equal(threadRootId({}), null);
});

test("link ids come from message id, thread id and the References header", () => {
  assert.deepEqual(
    threadLinkIds(mail("c", "<b@x>", headers("<a@x>\r\n <b@x>"))).sort(),
    ["<a@x>", "<b@x>", "<c@x>"],
  );
  assert.deepEqual(threadLinkIds(mail("a", null, "not json")), ["<a@x>"]);
});

test("a reply to a reply stays in the thread even when stored under its parent", () => {
  const pool = [mail("a", "<a@x>"), mail("b", "<a@x>"), mail("c", "<b@x>"), mail("d", "<c@x>"), mail("z", "<z@x>")];
  for (const seed of [pool[0], pool[3]]) {
    assert.deepEqual(connectedThread(seed, pool).map((m) => m.id).sort(), ["a", "b", "c", "d"]);
  }
});

test("a missing middle mail is bridged by References", () => {
  const pool = [mail("a", "<a@x>"), mail("c", "<gone@x>", headers("<a@x> <gone@x>"))];
  assert.equal(connectedThread(pool[0], pool).length, 2);
});
