import { NextRequest, NextResponse } from "next/server";
import type { MailAccount } from "@prisma/client";
import prisma from "@/lib/db";
import { apiError } from "@/lib/api-error";
import { BadRequestError, NotFoundError } from "@/lib/bad-request";
import { getOrCreateDefaultUser } from "@/lib/user";

export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string }> };

async function ownAccount(req: NextRequest, { params }: Context): Promise<MailAccount> {
  const user = await getOrCreateDefaultUser(req);
  const account = await prisma.mailAccount.findFirst({ where: { id: (await params).id, userId: user.id } });
  if (!account) throw new NotFoundError("Account not found");
  return account;
}

const vacationJson = (a: MailAccount) => ({
  enabled: a.vacationSince !== null,
  subject: a.vacationSubject ?? "",
  message: a.vacationMessage ?? "",
  start: a.vacationSince,
  end: a.vacationUntil,
});

function parseDate(value: unknown, name: string): Date | null {
  if (value === null || value === undefined || value === "") return null;
  const date = new Date(String(value));
  if (Number.isNaN(date.getTime())) throw new BadRequestError(`The ${name} date is not valid`);
  return date;
}

export async function GET(req: NextRequest, ctx: Context) {
  try {
    return NextResponse.json(vacationJson(await ownAccount(req, ctx)));
  } catch (error) {
    return apiError(error);
  }
}

export async function PUT(req: NextRequest, ctx: Context) {
  try {
    const account = await ownAccount(req, ctx);
    const body = await req.json();
    const enabled = body?.enabled === true;
    const message = String(body?.message ?? "").trim().slice(0, 10_000);
    if (enabled && !message) throw new BadRequestError("Write the message to send");
    const now = new Date();
    const start = parseDate(body?.start, "start");
    const end = parseDate(body?.end, "end");
    if (enabled && end && end <= (start && start > now ? start : now)) throw new BadRequestError("The end date has to be later");
    // An edit keeps the start, so people who got the reply do not get it again.
    const since = start && start > now ? start : (account.vacationSince && account.vacationSince <= now ? account.vacationSince : now);
    const updated = await prisma.mailAccount.update({
      where: { id: account.id },
      data: {
        vacationSince: enabled ? since : null,
        vacationUntil: end,
        vacationSubject: String(body?.subject ?? "").trim().replace(/\s+/g, " ").slice(0, 200) || null,
        vacationMessage: message || null,
      },
    });
    return NextResponse.json(vacationJson(updated));
  } catch (error) {
    return apiError(error);
  }
}
