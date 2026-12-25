import { NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/db";
import { apiError } from "@/lib/api-error";
import { ownRule } from "@/lib/rule-store";
import { getOrCreateDefaultUser } from "@/lib/user";
import { applyRule, ruleMatches } from "@/server/incoming-mail";

/** Applies a rule once to the mail that is in the inbox now. */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await getOrCreateDefaultUser(req);
    const rule = await ownRule(user.id, (await params).id);
    const inbox = await prisma.message.findMany({
      where: {
        account: { userId: user.id, ...(rule.accountId ? { id: rule.accountId } : {}) },
        folder: { OR: [{ specialUse: "\\Inbox" }, { path: "INBOX" }] },
      },
    });
    const matching = inbox.filter((message) => ruleMatches(rule, message));
    for (const message of matching) await applyRule(rule, message);
    return NextResponse.json({ matched: matching.length });
  } catch (error) {
    return apiError(error);
  }
}
