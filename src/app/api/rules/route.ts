import { NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/db";
import { apiError } from "@/lib/api-error";
import { BadRequestError } from "@/lib/bad-request";
import { parseRule } from "@/lib/mail-rules";
import { assertOwnAccount, ruleJson } from "@/lib/rule-store";
import { getOrCreateDefaultUser } from "@/lib/user";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const user = await getOrCreateDefaultUser(req);
    const rules = await prisma.mailRule.findMany({ where: { userId: user.id }, orderBy: [{ position: "asc" }, { createdAt: "asc" }] });
    return NextResponse.json({ rules: rules.map(ruleJson) });
  } catch (error) {
    return apiError(error);
  }
}

export async function POST(req: NextRequest) {
  try {
    const user = await getOrCreateDefaultUser(req);
    const rule = parseRule(await req.json());
    await assertOwnAccount(user.id, rule.accountId);
    const count = await prisma.mailRule.count({ where: { userId: user.id } });
    if (count >= 200) throw new BadRequestError("There can be 200 rules at most");
    const created = await prisma.mailRule.create({
      data: { ...rule, userId: user.id, position: count, conditions: JSON.stringify(rule.conditions), actions: JSON.stringify(rule.actions) },
    });
    return NextResponse.json({ rule: ruleJson(created) }, { status: 201 });
  } catch (error) {
    return apiError(error);
  }
}
