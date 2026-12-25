/**
 * What a mail folder is for. The server's special-use flag decides; without
 * one, only a folder's exact name does. Matching fragments ("bin" in "Robin")
 * once sent mail to the wrong place and deleted it for good.
 */
export type FolderRole = "inbox" | "sent" | "drafts" | "trash" | "spam" | "archive";

export interface RoleFolder {
  name: string;
  path: string;
  specialUse: string | null;
}

export const ROLE_USE: Record<FolderRole, string> = {
  inbox: "\\Inbox",
  sent: "\\Sent",
  drafts: "\\Drafts",
  trash: "\\Trash",
  spam: "\\Junk",
  archive: "\\Archive",
};

export const ROLE_NAMES: Record<FolderRole, string[]> = {
  inbox: ["inbox"],
  sent: ["sent", "sent items", "sent mail", "sent messages", "gesendet", "gesendete elemente", "envoyés", "envoyes", "enviados", "inviata", "posta inviata", "verzonden"],
  drafts: ["drafts", "draft", "entwürfe", "entwurfe", "brouillons", "borradores", "bozze", "concepten"],
  trash: ["trash", "bin", "deleted", "deleted items", "deleted messages", "papierkorb", "gelöschte elemente", "corbeille", "papelera", "cestino", "prullenbak"],
  spam: ["spam", "junk", "junk email", "junk e-mail", "junk mail", "bulk mail", "spamverdacht", "courrier indésirable"],
  archive: ["archive", "archives", "archiv", "archivo", "archivio", "archief"],
};

const leaf = (f: RoleFolder) => (f.path.split(/[/.]/).pop() || f.path).trim();
const isNamed = (role: FolderRole, name: string) => ROLE_NAMES[role].includes(name.toLowerCase());
const isGmailAllMail = (f: RoleFolder) => f.specialUse === "\\All" && /^\[(gmail|google mail)\]/i.test(f.path);

export function folderRole(folder: RoleFolder | null | undefined): FolderRole | null {
  if (!folder) return null;
  if (isGmailAllMail(folder)) return "archive";
  for (const role of Object.keys(ROLE_USE) as FolderRole[]) if (folder.specialUse === ROLE_USE[role]) return role;
  if (folder.specialUse) return null;
  if (folder.path.toUpperCase() === "INBOX") return "inbox";
  for (const role of Object.keys(ROLE_NAMES) as FolderRole[]) {
    if (role !== "inbox" && (isNamed(role, leaf(folder)) || isNamed(role, folder.name.trim()))) return role;
  }
  return null;
}

/** The account's folder for a role, or null when it has none. */
export function pickFolder<T extends RoleFolder>(role: FolderRole, folders: T[]): T | null {
  // Gmail has no Archive folder: archived mail is mail that is only in All Mail.
  const allMail = role === "archive" ? folders.find(isGmailAllMail) : undefined;
  return (
    allMail ??
    folders.find((f) => f.specialUse === ROLE_USE[role]) ??
    folders.find((f) => folderRole(f) === role) ??
    null
  );
}
