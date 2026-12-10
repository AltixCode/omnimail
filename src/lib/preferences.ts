/**
 * User settings shared by the web and mobile apps. Stored as JSON on the user;
 * every read goes through the sanitiser, so bad or old data can never reach the UI.
 */

export const SWIPE_ACTIONS = ["archive", "trash", "read", "star", "spam", "snooze", "none"] as const;
export type SwipeAction = (typeof SWIPE_ACTIONS)[number];

export const UNDO_SEND_CHOICES = [0, 5, 10, 20, 30] as const;
export const MAX_TEMPLATES = 30;
const MAX_TEMPLATE_BODY = 20_000;

export interface MailTemplate {
  id: string;
  name: string;
  body: string;
}

export interface Preferences {
  theme: "system" | "light" | "dark";
  density: "comfortable" | "compact";
  previewLines: 0 | 1 | 2;
  swipeLeft: SwipeAction;
  swipeRight: SwipeAction;
  confirmDelete: boolean;
  undoSendSeconds: (typeof UNDO_SEND_CHOICES)[number];
  markReadOnOpen: boolean;
  remoteImages: "ask" | "always";
  defaultReplyAll: boolean;
  defaultAccountId: string | null;
  keyboardShortcuts: boolean;
  templates: MailTemplate[];
  notifications: boolean;
  /** "full" shows sender, subject and a preview; "none" shows no mail content. */
  notificationPreview: "full" | "subject" | "none";
  notificationSound: boolean;
  /** The one-tap button next to "Mark as read" and "Reply". */
  notificationAction: "archive" | "trash";
  mutedAccountIds: string[];
}

export const DEFAULT_PREFERENCES: Preferences = {
  theme: "system",
  density: "comfortable",
  previewLines: 2,
  swipeLeft: "archive",
  swipeRight: "trash",
  confirmDelete: false,
  undoSendSeconds: 5,
  markReadOnOpen: true,
  remoteImages: "ask",
  defaultReplyAll: false,
  defaultAccountId: null,
  keyboardShortcuts: true,
  templates: [],
  notifications: true,
  notificationPreview: "full",
  notificationSound: true,
  notificationAction: "archive",
  mutedAccountIds: [],
};

const oneOf =
  <const T>(...choices: T[]) =>
  (value: unknown): value is T =>
    choices.includes(value as T);

const isBoolean = (value: unknown): value is boolean => typeof value === "boolean";

const VALID: { [K in Exclude<keyof Preferences, "templates" | "mutedAccountIds">]: (v: unknown) => v is Preferences[K] } = {
  theme: oneOf("system", "light", "dark"),
  density: oneOf("comfortable", "compact"),
  previewLines: oneOf(0, 1, 2),
  swipeLeft: oneOf(...SWIPE_ACTIONS),
  swipeRight: oneOf(...SWIPE_ACTIONS),
  confirmDelete: isBoolean,
  undoSendSeconds: oneOf(...UNDO_SEND_CHOICES),
  markReadOnOpen: isBoolean,
  remoteImages: oneOf("ask", "always"),
  defaultReplyAll: isBoolean,
  defaultAccountId: (v): v is string | null => v === null || (typeof v === "string" && v.length <= 100),
  keyboardShortcuts: isBoolean,
  notifications: isBoolean,
  notificationPreview: oneOf("full", "subject", "none"),
  notificationSound: isBoolean,
  notificationAction: oneOf("archive", "trash"),
};

function cleanTemplates(value: unknown[]): MailTemplate[] {
  const out: MailTemplate[] = [];
  for (const entry of value) {
    const { id, name, body } = (entry ?? {}) as Record<string, unknown>;
    if (typeof id !== "string" || !id || typeof name !== "string" || !name.trim() || typeof body !== "string") {
      continue;
    }
    out.push({ id: id.slice(0, 100), name: name.trim().slice(0, 100), body: body.slice(0, MAX_TEMPLATE_BODY) });
    if (out.length === MAX_TEMPLATES) break;
  }
  return out;
}

export function mergePreferences(current: Preferences, patch: unknown): Preferences {
  const next: Preferences = { ...current };
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) return next;
  const input = patch as Record<string, unknown>;
  for (const key of Object.keys(VALID) as (keyof typeof VALID)[]) {
    const value = input[key];
    if (value !== undefined && VALID[key](value)) Object.assign(next, { [key]: value });
  }
  if (Array.isArray(input.templates)) next.templates = cleanTemplates(input.templates);
  if (Array.isArray(input.mutedAccountIds)) {
    const ids = input.mutedAccountIds.filter(
      (id): id is string => typeof id === "string" && id.length > 0 && id.length <= 100,
    );
    next.mutedAccountIds = [...new Set(ids)].slice(0, 100);
  }
  return next;
}

export function parsePreferences(stored: string | null | undefined): Preferences {
  try {
    return mergePreferences(DEFAULT_PREFERENCES, JSON.parse(stored || "{}"));
  } catch {
    return { ...DEFAULT_PREFERENCES };
  }
}
