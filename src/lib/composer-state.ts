export type ComposerMode =
  | "new"
  | "reply"
  | "reply-all"
  | "forward"
  | "edit-scheduled"
  | "draft";

export interface ComposerSessionKeyParams {
  mode: ComposerMode;
  replyToMessageId?: string | null;
  draftMessageId?: string | null;
  scheduledEmailId?: string | null;
}

/**
 * Computes a stable identity key for a composer session so initialization
 * effects run once per message/mode rather than re-running on prop reference churn.
 */
export function getComposerSessionKey({
  mode,
  replyToMessageId,
  draftMessageId,
  scheduledEmailId,
}: ComposerSessionKeyParams): string {
  if (mode === "edit-scheduled") {
    return `edit-scheduled:${scheduledEmailId ?? ""}`;
  }
  if (mode === "draft") {
    return `draft:${draftMessageId ?? ""}`;
  }
  if (mode === "reply" || mode === "reply-all" || mode === "forward") {
    return `${mode}:${replyToMessageId ?? ""}`;
  }
  return "new";
}

/**
 * Splits pending recipient text on commas/semicolons, strips enclosing angle brackets,
 * and merges unique entries onto existing chips while preserving order.
 */
export function getCleanRecipients(
  chips: string[],
  currentInput: string
): string[] {
  const list = [...chips];
  if (currentInput.trim()) {
    const parts = currentInput.split(/[,;]/);
    for (const part of parts) {
      const clean = part.trim().replace(/^<|>$/g, "").replace(/[,;]/g, "");
      if (clean && !list.includes(clean)) {
        list.push(clean);
      }
    }
  }
  return list;
}

/**
 * Merges incoming recipient addresses into existing chips without duplicates.
 */
export function mergeRecipientChips(
  existing: string[],
  incoming: string[]
): string[] {
  const next = [...existing];
  for (const raw of incoming) {
    const clean = raw.trim().replace(/^<|>$/g, "").replace(/[,;]/g, "");
    if (clean && !next.includes(clean)) {
      next.push(clean);
    }
  }
  return next;
}

export interface DraftFingerprintAttachment {
  sourceAttachmentId?: string;
  filename: string;
  size: number;
  content: string;
}

export interface DraftFingerprintState {
  accountId: string;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  bodyHtml: string;
  attachments: DraftFingerprintAttachment[];
}

/**
 * Builds a deterministic fingerprint for draft change detection so identical
 * composer snapshots are not redundantly re-saved.
 */
export function buildDraftFingerprint(state: DraftFingerprintState): string {
  return JSON.stringify({
    accountId: state.accountId,
    to: state.to,
    cc: state.cc,
    bcc: state.bcc,
    subject: state.subject,
    bodyHtml: state.bodyHtml,
    attachments: state.attachments.map(
      (att) => `${att.filename}:${att.size}:${att.content.length}:${att.sourceAttachmentId ?? ""}`
    ),
  });
}

export interface DraftSavePayload {
  draftId?: string;
  fingerprint: string;
}

export interface DraftSaveOutcome {
  draftId?: string | null;
}

export interface DraftSaveCoordinator {
  getDraftId: () => string | null;
  setDraftId: (id: string | null) => void;
  setBaselineFingerprint: (fingerprint: string | null) => void;
  getLastSavedFingerprint: () => string | null;
  isInvalidated: () => boolean;
  invalidate: () => void;
  rearm: () => void;
  reset: (initialDraftId?: string | null) => void;
  requestSave: (options: {
    isAutoSave: boolean;
    getSnapshot: () => { fingerprint: string; hasContent: boolean } | null;
    performSave: (currentDraftId: string | null) => Promise<DraftSaveOutcome>;
    onDraftIdAssigned?: (draftId: string) => void;
    onSkippedEmpty?: (isAutoSave: boolean) => void;
    onStatusChange?: (status: "saving" | "saved" | "error") => void;
  }) => Promise<boolean>;
}

/**
 * Serializes draft saves with single-flight locking, one trailing save queue,
 * fingerprint deduplication, and invalidation after send/schedule/discard.
 */
export function createDraftSaveCoordinator(
  initialDraftId: string | null = null
): DraftSaveCoordinator {
  let draftId: string | null = initialDraftId;
  let lastSavedFingerprint: string | null = null;
  let inFlight = false;
  let queuedRequest: {
    isAutoSave: boolean;
    getSnapshot: () => { fingerprint: string; hasContent: boolean } | null;
    performSave: (currentDraftId: string | null) => Promise<DraftSaveOutcome>;
    onDraftIdAssigned?: (draftId: string) => void;
    onSkippedEmpty?: (isAutoSave: boolean) => void;
    onStatusChange?: (status: "saving" | "saved" | "error") => void;
  } | null = null;
  let invalidated = false;
  let generation = 0;

  const runSave = async (request: NonNullable<typeof queuedRequest>): Promise<boolean> => {
    if (invalidated) return false;

    const snapshot = request.getSnapshot();
    if (!snapshot) return false;

    if (!snapshot.hasContent) {
      request.onSkippedEmpty?.(request.isAutoSave);
      return false;
    }

    if (
      request.isAutoSave &&
      lastSavedFingerprint !== null &&
      snapshot.fingerprint === lastSavedFingerprint
    ) {
      return false;
    }

    if (inFlight) {
      queuedRequest = request;
      return false;
    }

    inFlight = true;
    const runGeneration = generation;
    request.onStatusChange?.("saving");

    try {
      const outcome = await request.performSave(draftId);
      if (invalidated || generation !== runGeneration) {
        return false;
      }

      if (outcome.draftId) {
        draftId = outcome.draftId;
        request.onDraftIdAssigned?.(outcome.draftId);
      }
      lastSavedFingerprint = snapshot.fingerprint;
      request.onStatusChange?.("saved");
      return true;
    } catch {
      if (!invalidated && generation === runGeneration) {
        request.onStatusChange?.("error");
      }
      return false;
    } finally {
      inFlight = false;
      const next = queuedRequest;
      queuedRequest = null;
      if (next && !invalidated && generation === runGeneration) {
        await runSave(next);
      }
    }
  };

  return {
    getDraftId: () => draftId,
    setDraftId: (id) => {
      draftId = id;
    },
    setBaselineFingerprint: (fingerprint) => {
      lastSavedFingerprint = fingerprint;
    },
    getLastSavedFingerprint: () => lastSavedFingerprint,
    isInvalidated: () => invalidated,
    invalidate: () => {
      invalidated = true;
      queuedRequest = null;
      generation += 1;
    },
    rearm: () => {
      invalidated = false;
    },
    reset: (nextInitialDraftId = null) => {
      invalidated = false;
      queuedRequest = null;
      inFlight = false;
      draftId = nextInitialDraftId;
      lastSavedFingerprint = null;
      generation += 1;
    },
    requestSave: runSave,
  };
}
