export const SHORTCUTS = [
  { key: "j", action: "next", label: "Next message" },
  { key: "k", action: "previous", label: "Previous message" },
  { key: "c", action: "compose", label: "Compose" },
  { key: "r", action: "reply", label: "Reply" },
  { key: "a", action: "reply-all", label: "Reply all" },
  { key: "f", action: "forward", label: "Forward" },
  { key: "e", action: "archive", label: "Archive" },
  { key: "#", action: "delete", label: "Delete" },
  { key: "s", action: "star", label: "Star or unstar" },
  { key: "u", action: "toggle-read", label: "Mark read or unread" },
  { key: "z", action: "undo", label: "Undo last action" },
  { key: "/", action: "search", label: "Search" },
  { key: "?", action: "help", label: "Show shortcuts" },
] as const;

export type ShortcutAction = (typeof SHORTCUTS)[number]["action"];

export function shortcutFor(event: {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  /** Focus is in a text field or editor. */
  typing: boolean;
}): ShortcutAction | null {
  if (event.typing || event.metaKey || event.ctrlKey || event.altKey) return null;
  return SHORTCUTS.find((s) => s.key === event.key)?.action ?? null;
}
