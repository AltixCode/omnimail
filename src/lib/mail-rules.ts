import { BadRequestError } from "./bad-request";

/** Rules for new inbox mail. Free of server imports: the settings screen uses the lists too. */
export const RULE_FIELDS = ["from", "to", "subject", "body", "attachment"] as const;
export const RULE_OPS = ["contains", "not_contains", "is"] as const;
export const RULE_ACTIONS = ["move", "archive", "spam", "trash", "mark_read", "star"] as const;

export interface RuleCondition {
  field: (typeof RULE_FIELDS)[number];
  op: (typeof RULE_OPS)[number];
  value: string;
}
export interface RuleAction {
  type: (typeof RULE_ACTIONS)[number];
  /** Folder path, for "move". */
  folder?: string;
}
export interface RuleInput {
  name: string;
  accountId: string | null;
  match: "all" | "any";
  conditions: RuleCondition[];
  actions: RuleAction[];
}
export interface RuleMail {
  fromAddress: string;
  fromName: string | null;
  recipients: string[];
  subject: string | null;
  body: string | null;
  hasAttachments: boolean;
}

const oneOf = <const T extends readonly string[]>(list: T, value: unknown): value is T[number] =>
  typeof value === "string" && list.includes(value);

export function parseRule(input: unknown): RuleInput {
  if (!input || typeof input !== "object") throw new BadRequestError("The rule is missing");
  const { name, accountId, match, conditions, actions } = input as Record<string, unknown>;
  const cleanName = typeof name === "string" ? name.trim().slice(0, 100) : "";
  if (!cleanName) throw new BadRequestError("Give the rule a name");
  if (!Array.isArray(conditions) || conditions.length === 0 || conditions.length > 20) {
    throw new BadRequestError("Add at least one condition (20 at most)");
  }
  if (!Array.isArray(actions) || actions.length === 0 || actions.length > RULE_ACTIONS.length) {
    throw new BadRequestError("Choose at least one action");
  }
  const cleanActions = (actions as Partial<RuleAction>[]).map((a): RuleAction => {
    if (!oneOf(RULE_ACTIONS, a?.type)) throw new BadRequestError("Unknown action");
    if (a.type !== "move") return { type: a.type };
    if (typeof a.folder !== "string" || !a.folder) throw new BadRequestError("Choose the folder to move to");
    return { type: "move", folder: a.folder };
  });
  if (cleanActions.filter((a) => a.type !== "mark_read" && a.type !== "star").length > 1) {
    throw new BadRequestError("A rule can file mail in one action only: one folder, Archive, Spam or Trash");
  }
  return {
    name: cleanName,
    accountId: typeof accountId === "string" && accountId ? accountId : null,
    match: match === "any" ? "any" : "all",
    conditions: (conditions as Partial<RuleCondition>[]).map((c) => {
      if (!oneOf(RULE_FIELDS, c?.field)) throw new BadRequestError("Unknown condition");
      if (c.field === "attachment") return { field: "attachment", op: "is", value: c.value === "no" ? "no" : "yes" };
      if (!oneOf(RULE_OPS, c.op)) throw new BadRequestError("Unknown condition");
      const value = typeof c.value === "string" ? c.value.trim().slice(0, 500) : "";
      if (!value) throw new BadRequestError("Every condition needs a value");
      return { field: c.field, op: c.op, value };
    }),
    actions: cleanActions,
  };
}

function valuesOf(field: RuleCondition["field"], mail: RuleMail): string[] {
  if (field === "from") return [mail.fromAddress, mail.fromName ?? ""];
  if (field === "to") return mail.recipients;
  return [(field === "subject" ? mail.subject : mail.body) ?? ""];
}

function matchesCondition(c: RuleCondition, mail: RuleMail): boolean {
  if (c.field === "attachment") return mail.hasAttachments === (c.value === "yes");
  const wanted = c.value.toLowerCase();
  const values = valuesOf(c.field, mail).map((v) => v.trim().toLowerCase());
  if (c.op === "is") return values.includes(wanted);
  const found = values.some((v) => v.includes(wanted));
  return c.op === "contains" ? found : !found;
}

export function matchesRule(rule: Pick<RuleInput, "match" | "conditions">, mail: RuleMail): boolean {
  const test = (c: RuleCondition) => matchesCondition(c, mail);
  return rule.match === "any" ? rule.conditions.some(test) : rule.conditions.every(test);
}

/** "Ann <ann@x.test>", "ann@x.test" or "@x.test", as it is stored; null when it is none of these. */
export function blockedEntry(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const text = (input.match(/<([^>]+)>/)?.[1] ?? input).trim().toLowerCase();
  return /^[^\s@<>]*@[^\s@<>]+\.[^\s@<>.]+$/.test(text) && text.length <= 254 ? text : null;
}

/** Entries that block this address: itself, its domain and the domains above that. */
export function blockingEntries(address: string): string[] {
  const email = address.trim().toLowerCase();
  const labels = (email.split("@").pop() ?? "").split(".");
  return [email, ...labels.slice(0, -1).map((_, i) => `@${labels.slice(i).join(".")}`)];
}
