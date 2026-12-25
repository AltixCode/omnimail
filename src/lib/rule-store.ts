import type { MailRule } from "@prisma/client";
import prisma from "./db";
import { NotFoundError } from "./bad-request";
import type { RuleInput } from "./mail-rules";

export type StoredRule = RuleInput & { id: string; enabled: boolean };

export const ruleJson = (rule: MailRule): StoredRule => ({
  id: rule.id,
  name: rule.name,
  accountId: rule.accountId,
  enabled: rule.enabled,
  match: rule.match === "any" ? "any" : "all",
  conditions: JSON.parse(rule.conditions),
  actions: JSON.parse(rule.actions),
});

export async function assertOwnAccount(userId: string, accountId: string | null) {
  if (accountId && !(await prisma.mailAccount.findFirst({ where: { id: accountId, userId }, select: { id: true } }))) {
    throw new NotFoundError("Account not found");
  }
}

export async function ownRule(userId: string, id: string): Promise<MailRule> {
  const rule = await prisma.mailRule.findFirst({ where: { id, userId } });
  if (!rule) throw new NotFoundError("Rule not found");
  return rule;
}
