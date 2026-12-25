import { NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/db";
import { apiError } from "@/lib/api-error";
import { BadRequestError } from "@/lib/bad-request";
import { blockedEntry } from "@/lib/mail-rules";
import { getOrCreateDefaultUser } from "@/lib/user";

export const dynamic = "force-dynamic";

async function entryFrom(req: NextRequest): Promise<string> {
  const email = blockedEntry((await req.json())?.email);
  if (!email) throw new BadRequestError("Enter an email address, or @domain for everyone there");
  return email;
}

export async function GET(req: NextRequest) {
  try {
    const user = await getOrCreateDefaultUser(req);
    const senders = await prisma.blockedSender.findMany({ where: { userId: user.id }, orderBy: { email: "asc" }, select: { email: true, createdAt: true } });
    return NextResponse.json({ senders });
  } catch (error) {
    return apiError(error);
  }
}

export async function POST(req: NextRequest) {
  try {
    const user = await getOrCreateDefaultUser(req);
    const email = await entryFrom(req);
    const own = await prisma.mailAccount.findMany({ where: { userId: user.id }, select: { emailAddress: true } });
    if (own.some((a) => a.emailAddress.toLowerCase() === email)) throw new BadRequestError("This is your own address");
    const where = { userId_email: { userId: user.id, email } };
    await prisma.blockedSender.upsert({ where, update: {}, create: { userId: user.id, email } });
    await prisma.trustedSender.deleteMany({ where: { userId: user.id, email } });
    return NextResponse.json({ email }, { status: 201 });
  } catch (error) {
    return apiError(error);
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const user = await getOrCreateDefaultUser(req);
    await prisma.blockedSender.deleteMany({ where: { userId: user.id, email: await entryFrom(req) } });
    return NextResponse.json({ success: true });
  } catch (error) {
    return apiError(error);
  }
}
