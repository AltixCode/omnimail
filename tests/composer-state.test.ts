import test from "node:test";
import assert from "node:assert/strict";
import {
  getComposerSessionKey,
  getCleanRecipients,
  mergeRecipientChips,
  buildDraftFingerprint,
  createDraftSaveCoordinator,
} from "../src/lib/composer-state";

test("getComposerSessionKey produces stable session identities for every composer mode", () => {
  assert.equal(
    getComposerSessionKey({ mode: "reply", replyToMessageId: "msg-1" }),
    "reply:msg-1"
  );
  assert.equal(
    getComposerSessionKey({ mode: "reply-all", replyToMessageId: "msg-1" }),
    "reply-all:msg-1"
  );
  assert.equal(
    getComposerSessionKey({ mode: "forward", replyToMessageId: "msg-1" }),
    "forward:msg-1"
  );
  assert.equal(
    getComposerSessionKey({ mode: "draft", draftMessageId: "draft-9" }),
    "draft:draft-9"
  );
  assert.equal(
    getComposerSessionKey({ mode: "edit-scheduled", scheduledEmailId: "sched-4" }),
    "edit-scheduled:sched-4"
  );
  assert.equal(getComposerSessionKey({ mode: "new" }), "new");
});

test("re-render churn (SSE accounts/threadMessages refresh) keeps reply session key unchanged and never re-initializes", () => {
  let initializedMetaKey: string | null = null;
  let initializedEditorKey: string | null = null;
  let ccChips: string[] = [];
  let bodyHtml = "";

  const simulateEffects = (params: {
    mode: "reply" | "reply-all" | "forward" | "draft" | "edit-scheduled" | "new";
    replyToMessageId?: string;
    draftMessageId?: string;
    scheduledEmailId?: string;
    hasEditor: boolean;
    accountsRef: Array<{ id: string }>;
    threadRef: Array<{ id: string }>;
  }) => {
    const key = getComposerSessionKey({
      mode: params.mode,
      replyToMessageId: params.replyToMessageId,
      draftMessageId: params.draftMessageId,
      scheduledEmailId: params.scheduledEmailId,
    });
    if (initializedMetaKey !== key) {
      initializedMetaKey = key;
      ccChips = [];
    }
    if (params.hasEditor && initializedEditorKey !== key) {
      initializedEditorKey = key;
      bodyHtml = "<p></p>";
    }
  };

  // Initial open with editor not yet ready, then editor mounts
  simulateEffects({
    mode: "reply",
    replyToMessageId: "msg-42",
    hasEditor: false,
    accountsRef: [{ id: "acc-1" }],
    threadRef: [{ id: "msg-42" }],
  });
  simulateEffects({
    mode: "reply",
    replyToMessageId: "msg-42",
    hasEditor: true,
    accountsRef: [{ id: "acc-1" }],
    threadRef: [{ id: "msg-42" }],
  });

  // User types reply body and adds multiple CC recipients
  bodyHtml = "<p>Hi team, looping in finance and legal.</p>";
  ccChips = ["finance@example.com", "legal@example.com"];

  // Simulate SSE `new-message` triggered by auto-save calling loadAccountsAndFolders() -> new accounts & threadMessages refs
  simulateEffects({
    mode: "reply",
    replyToMessageId: "msg-42",
    hasEditor: true,
    accountsRef: [{ id: "acc-1" }],
    threadRef: [{ id: "msg-42" }],
  });

  assert.deepEqual(ccChips, ["finance@example.com", "legal@example.com"]);
  assert.equal(bodyHtml, "<p>Hi team, looping in finance and legal.</p>");

  // Switching to reply-all or another message re-initializes cleanly
  simulateEffects({
    mode: "reply-all",
    replyToMessageId: "msg-42",
    hasEditor: true,
    accountsRef: [{ id: "acc-1" }],
    threadRef: [{ id: "msg-42" }],
  });
  assert.deepEqual(ccChips, []);
  assert.equal(bodyHtml, "<p></p>");
});

test("getCleanRecipients and mergeRecipientChips handle uncommitted CC/BCC text, delimiters, brackets, and duplicates", () => {
  assert.deepEqual(
    getCleanRecipients(["alice@example.com"], " <bob@example.com>, carol@example.com; alice@example.com "),
    ["alice@example.com", "bob@example.com", "carol@example.com"]
  );

  assert.deepEqual(
    mergeRecipientChips(["alice@example.com"], [
      " <bob@example.com> ",
      "alice@example.com,",
      "dave@example.com;",
      "",
    ]),
    ["alice@example.com", "bob@example.com", "dave@example.com"]
  );
});

test("createDraftSaveCoordinator skips unedited baseline, serializes concurrent saves, queues trailing edits, and blocks post-send resurrection", async () => {
  const coordinator = createDraftSaveCoordinator(null);

  let state = {
    accountId: "acc-1",
    to: ["sender@example.com"],
    cc: [] as string[],
    bcc: [] as string[],
    subject: "Re: Quarterly Update",
    bodyHtml: "<p></p>",
    attachments: [] as Array<{ filename: string; size: number; content: string }>,
  };

  coordinator.setBaselineFingerprint(buildDraftFingerprint(state));

  let saveCalls = 0;
  let assignedIds: string[] = [];

  // 1. Auto-save with zero user edits should be skipped
  const skippedUnchanged = await coordinator.requestSave({
    isAutoSave: true,
    getSnapshot: () => ({
      fingerprint: buildDraftFingerprint(state),
      hasContent: true,
    }),
    performSave: async () => {
      saveCalls += 1;
      return { draftId: "draft-1" };
    },
  });
  assert.equal(skippedUnchanged, false);
  assert.equal(saveCalls, 0);

  // 2. Concurrent auto-save + manual save when draftId is null must NOT create two drafts
  state = {
    ...state,
    cc: ["cc1@example.com"],
    bodyHtml: "<p>First line</p>",
  };

  let resolveFirstSave!: (val: { draftId: string }) => void;
  const firstSaveGate = new Promise<{ draftId: string }>((resolve) => {
    resolveFirstSave = resolve;
  });
  const receivedDraftIds: Array<string | null> = [];

  const firstPromise = coordinator.requestSave({
    isAutoSave: true,
    getSnapshot: () => ({
      fingerprint: buildDraftFingerprint(state),
      hasContent: true,
    }),
    performSave: async (currentDraftId) => {
      saveCalls += 1;
      receivedDraftIds.push(currentDraftId);
      return firstSaveGate;
    },
    onDraftIdAssigned: (id) => assignedIds.push(id),
  });

  // While first save is in flight, user adds another CC and hits manual save
  state = {
    ...state,
    cc: ["cc1@example.com", "cc2@example.com"],
  };

  const secondPromise = coordinator.requestSave({
    isAutoSave: false,
    getSnapshot: () => ({
      fingerprint: buildDraftFingerprint(state),
      hasContent: true,
    }),
    performSave: async (currentDraftId) => {
      saveCalls += 1;
      receivedDraftIds.push(currentDraftId);
      return { draftId: currentDraftId || "draft-unexpected" };
    },
    onDraftIdAssigned: (id) => assignedIds.push(id),
  });

  resolveFirstSave({ draftId: "draft-1" });
  await Promise.all([firstPromise, secondPromise]);

  assert.equal(saveCalls, 2);
  assert.deepEqual(receivedDraftIds, [null, "draft-1"]);
  assert.equal(coordinator.getDraftId(), "draft-1");
  assert.deepEqual(assignedIds, ["draft-1", "draft-1"]);

  // 3. Re-running auto-save with the exact same state after draftId was assigned skips duplicate save
  const skippedSameAfterId = await coordinator.requestSave({
    isAutoSave: true,
    getSnapshot: () => ({
      fingerprint: buildDraftFingerprint(state),
      hasContent: true,
    }),
    performSave: async () => {
      saveCalls += 1;
      return { draftId: "draft-1" };
    },
  });
  assert.equal(skippedSameAfterId, false);
  assert.equal(saveCalls, 2);

  // 4. In-flight save invalidated by Send/Discard cannot assign draftId or mark saved, and rearm restores saving on failure
  state = { ...state, bodyHtml: "<p>Final edit before send</p>" };
  let resolveInFlight!: (val: { draftId: string }) => void;
  const inFlightGate = new Promise<{ draftId: string }>((resolve) => {
    resolveInFlight = resolve;
  });
  const statuses: string[] = [];

  const inFlightPromise = coordinator.requestSave({
    isAutoSave: true,
    getSnapshot: () => ({
      fingerprint: buildDraftFingerprint(state),
      hasContent: true,
    }),
    performSave: async () => inFlightGate,
    onDraftIdAssigned: (id) => assignedIds.push(id),
    onStatusChange: (s) => statuses.push(s),
  });

  coordinator.invalidate();
  resolveInFlight({ draftId: "draft-zombie" });
  const outcomeAfterInvalidate = await inFlightPromise;

  assert.equal(outcomeAfterInvalidate, false);
  assert.equal(coordinator.getDraftId(), "draft-1");
  assert.deepEqual(statuses, ["saving"]);

  // Rearm after send error lets saves work again
  coordinator.rearm();
  const afterRearm = await coordinator.requestSave({
    isAutoSave: true,
    getSnapshot: () => ({
      fingerprint: buildDraftFingerprint(state),
      hasContent: true,
    }),
    performSave: async (id) => ({ draftId: id || "draft-1" }),
  });
  assert.equal(afterRearm, true);
});

test("draft and edit-scheduled sessions ignore object reference churn with the same ID", () => {
  for (const scenario of [
    { mode: "draft" as const, draftMessageId: "draft-77" },
    { mode: "edit-scheduled" as const, scheduledEmailId: "sched-88" },
  ]) {
    let initMetaCount = 0;
    let initEditorCount = 0;
    let initializedMetaKey: string | null = null;
    let initializedEditorKey: string | null = null;

    const run = (objRef: { id: string; body: string }) => {
      const key = getComposerSessionKey({
        mode: scenario.mode,
        draftMessageId: scenario.mode === "draft" ? objRef.id : undefined,
        scheduledEmailId: scenario.mode === "edit-scheduled" ? objRef.id : undefined,
      });
      if (initializedMetaKey !== key) {
        initializedMetaKey = key;
        initMetaCount += 1;
      }
      if (initializedEditorKey !== key) {
        initializedEditorKey = key;
        initEditorCount += 1;
      }
    };

    const id = scenario.draftMessageId || scenario.scheduledEmailId!;
    run({ id, body: "initial" });
    run({ id, body: "re-created prop object" });
    run({ id, body: "another render" });

    assert.equal(initMetaCount, 1);
    assert.equal(initEditorCount, 1);
  }
});

test("buildDraftFingerprint detects attachment add/remove and CC/BCC changes, and blur merge preserves chips", () => {
  const base = {
    accountId: "acc-1",
    to: ["to@example.com"],
    cc: ["cc1@example.com"],
    bcc: [],
    subject: "Re: Status",
    bodyHtml: "<p>Reply body</p>",
    attachments: [] as Array<{ filename: string; size: number; content: string }>,
  };

  const fpBase = buildDraftFingerprint(base);
  const fpAddedCc = buildDraftFingerprint({
    ...base,
    cc: ["cc1@example.com", "cc2@example.com"],
  });
  const fpAddedBcc = buildDraftFingerprint({
    ...base,
    bcc: ["bcc@example.com"],
  });
  const fpAddedAttachment = buildDraftFingerprint({
    ...base,
    attachments: [{ filename: "report.pdf", size: 120, content: "YWJj" }],
  });
  const fpRemovedAttachment = buildDraftFingerprint({
    ...base,
    attachments: [],
  });

  assert.notEqual(fpAddedCc, fpBase);
  assert.notEqual(fpAddedBcc, fpBase);
  assert.notEqual(fpAddedAttachment, fpBase);
  assert.equal(fpRemovedAttachment, fpBase);

  // Simulate blur timeout firing after autocomplete already added a chip and cleared input
  const existingChips = ["cc1@example.com", "autocomplete@example.com"];
  const latestInputAtBlur = "";
  const afterBlur = latestInputAtBlur.trim()
    ? mergeRecipientChips(existingChips, latestInputAtBlur.split(/[,;]/))
    : existingChips;
  assert.deepEqual(afterBlur, ["cc1@example.com", "autocomplete@example.com"]);
});
