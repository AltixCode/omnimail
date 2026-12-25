import { NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/db";
import { apiError } from "@/lib/api-error";
import { parseRule } from "@/lib/mail-rules";
import { assertOwnAccount, ownRule, ruleJson } from "@/lib/rule-store";
import { getOrCreateDefaultUser } from "@/lib/user";

type Context = { params: Promise<{ id: string }> };

/** Changes a rule: `enabled` alone, or the whole rule. */
export async function PATCH(req: NextRequest, { params }: Context) {
  try {
    const user = await getOrCreateDefaultUser(req);
    const rule = await ownRule(user.id, (await params).id);
    const body = await req.json();
    const enabled = typeof body?.enabled === "boolean" ? { enabled: body.enabled } : {};
    let changes = {};
    if (body?.conditions !== undefined || body?.actions !== undefined || body?.name !== undefined) {
      const next = parseRule({ ...ruleJson(rule), ...body });
      await assertOwnAccount(user.id, next.accountId);
      changes = { ...next, conditions: JSON.stringify(next.conditions), actions: JSON.stringify(next.actions) };
    }
    const updated = await prisma.mailRule.update({ where: { id: rule.id }, data: { ...changes, ...enabled } });
    return NextResponse.json({ rule: ruleJson(updated) });
  } catch (error) {
    return apiError(error);
  }
}

export async function DELETE(req: NextRequest, { params }: Context) {
  try {
    const user = await getOrCreateDefaultUser(req);
    const rule = await ownRule(user.id, (await params).id);
    await prisma.mailRule.delete({ where: { id: rule.id } });
    return NextResponse.json({ success: true });
  } catch (error) {
    return apiError(error);
  }
}
