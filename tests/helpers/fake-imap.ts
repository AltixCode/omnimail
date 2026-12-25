import { Readable } from "node:stream";

type Range = number[] | string;
const list = (range: Range) => (typeof range === "string" ? range.split(",").map(Number) : range);


interface FakeMail { messageId: string; flags: Set<string>; raw?: string; at?: Date }

/** An in-memory mail server with the part of the ImapFlow client the action queue uses. */
export class FakeImap {
  boxes = new Map<string, Map<number, FakeMail>>();
  next = new Map<string, number>();
  capabilities = new Map<string, boolean>();
  log: string[] = [];
  failMoves = 0;
  failSearch = "";
  uidValidity = BigInt(1);
  private selected = "";

  constructor(paths: string[], { uidplus = true } = {}) {
    for (const path of paths) this.addBox(path);
    if (uidplus) this.capabilities.set("UIDPLUS", true);
  }
  addBox(path: string) {
    this.boxes.set(path, new Map());
    this.next.set(path, 1);
  }
  /** A real message, as sync downloads it. */
  deliver(path: string, messageId: string, headers: Record<string, string> = {}, body = "Hello", at = new Date()): number {
    const all = { From: "Ann <ann@sender.test>", To: "me@example.test", Subject: messageId.slice(1, -1), Date: at.toUTCString(), "Message-ID": messageId, ...headers };
    const uid = this.put(path, messageId);
    const raw = `${Object.entries(all).map(([k, v]) => `${k}: ${v}`).join("\r\n")}\r\n\r\n${body}\r\n`;
    Object.assign(this.boxes.get(path)!.get(uid)!, { raw, at });
    return uid;
  }
  get mailbox() {
    return { path: this.selected, exists: this.boxes.get(this.selected)!.size, uidValidity: this.uidValidity };
  }
  async list() {
    const use: Record<string, string> = { INBOX: "\\Inbox", Archive: "\\Archive", Trash: "\\Trash", Spam: "\\Junk", Sent: "\\Sent", Drafts: "\\Drafts" };
    return [...this.boxes.keys()].map((path) => ({
      path, name: path.split("/").pop()!, delimiter: "/", flags: new Set<string>(), specialUse: use[path], parent: path.split("/").slice(0, -1), parentPath: path.split("/").slice(0, -1).join("/"),
    }));
  }
  async download(range: string) {
    const raw = this.boxes.get(this.selected)!.get(Number(range))?.raw;
    return raw === undefined ? {} : { content: Readable.from([Buffer.from(raw)]) };
  }
  async mailboxRename(from: string, to: string | string[]) {
    const newPath = Array.isArray(to) ? to.join("/") : to;
    for (const path of [...this.boxes.keys()]) {
      if (path !== from && !path.startsWith(`${from}/`)) continue;
      const moved = newPath + path.slice(from.length);
      this.boxes.set(moved, this.boxes.get(path)!);
      this.next.set(moved, this.next.get(path)!);
      this.boxes.delete(path);
    }
    return { path: from, newPath };
  }
  async mailboxDelete(path: string) {
    this.boxes.delete(path);
    return { path };
  }
  put(path: string, messageId: string): number {
    const uid = this.next.get(path)!;
    this.next.set(path, uid + 1);
    this.boxes.get(path)!.set(uid, { messageId, flags: new Set() });
    return uid;
  }
  find(messageId: string): string[] {
    return [...this.boxes].filter(([, m]) => [...m.values()].some((x) => x.messageId === messageId)).map(([p]) => p);
  }
  flags(messageId: string): string[] {
    for (const m of this.boxes.values()) for (const x of m.values()) if (x.messageId === messageId) return [...x.flags];
    return [];
  }

  on() {}
  close() {}
  async connect() {}
  async logout() {}
  async getMailboxLock(path: string) {
    if (!this.boxes.has(path)) throw new Error(`No such mailbox ${path}`);
    this.selected = path;
    return { release() {} };
  }
  async mailboxCreate(name: string | string[]) {
    const path = Array.isArray(name) ? name.join("/") : name;
    const created = !this.boxes.has(path);
    if (created) this.addBox(path);
    this.log.push(`create ${path}`);
    return { path, created };
  }
  onAppend: (() => Promise<unknown>) | null = null;
  async append(path: string, content: Buffer | string, flags: string[] = [], at = new Date()) {
    if (!this.boxes.has(path)) throw Object.assign(new Error("Command failed"), { responseText: "[TRYCREATE] no such mailbox" });
    const raw = content.toString();
    const uid = this.put(path, /^message-id:\s*(<[^>]+>)/im.exec(raw)?.[1] ?? "");
    Object.assign(this.boxes.get(path)!.get(uid)!, { raw, at, flags: new Set(flags) });
    await this.onAppend?.();
    return { path, ...(this.capabilities.has("UIDPLUS") ? { uid } : {}) };
  }
  async messageMove(given: Range, target: string) {
    const range = given === "1:*" ? [...this.boxes.get(this.selected)!.keys()] : given;
    this.log.push(`move ${this.selected} ${range} -> ${target}`);
    if (this.failMoves > 0) return this.failMoves--, false;
    if (!this.boxes.has(target)) return false; // like the real client: no throw
    const uidMap = new Map<number, number>();
    for (const uid of list(range)) {
      const m = this.boxes.get(this.selected)!.get(uid);
      if (!m) continue;
      this.boxes.get(this.selected)!.delete(uid);
      const to = this.put(target, m.messageId);
      this.boxes.get(target)!.set(to, m);
      uidMap.set(uid, to);
    }
    return { path: this.selected, destination: target, ...(this.capabilities.has("UIDPLUS") ? { uidMap } : {}) };
  }
  async messageDelete(range: Range) {
    this.log.push(`delete ${this.selected} ${range}`);
    for (const uid of list(range)) this.boxes.get(this.selected)!.delete(uid);
    return true;
  }
  async messageFlagsAdd(range: Range, flags: string[]) {
    for (const uid of list(range)) for (const f of flags) this.boxes.get(this.selected)!.get(uid)?.flags.add(f);
    return true;
  }
  async messageFlagsRemove(range: Range, flags: string[]) {
    for (const uid of list(range)) for (const f of flags) this.boxes.get(this.selected)!.get(uid)?.flags.delete(f);
    return true;
  }
  async fetchAll(range: Range) {
    return list(range).flatMap((uid) => {
      const m = this.boxes.get(this.selected)!.get(uid);
      return m ? [{ uid, envelope: { messageId: m.messageId }, internalDate: m.at }] : [];
    });
  }
  async search(query: { header?: Record<string, string>; all?: boolean; seen?: boolean; flagged?: boolean }) {
    const failed = Object.keys(query).includes(this.failSearch);
    if (failed) return false; // like the real client: no throw
    const wanted = query.header?.["message-id"];
    return [...this.boxes.get(this.selected)!]
      .filter(([, m]) => !wanted || m.messageId === wanted)
      .filter(([, m]) => !query.seen || m.flags.has("\\Seen"))
      .filter(([, m]) => !query.flagged || m.flags.has("\\Flagged"))
      .map(([uid]) => uid);
  }
}
