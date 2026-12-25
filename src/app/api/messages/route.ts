import { NextRequest, NextResponse } from "next/server";
import { apiError } from "@/lib/api-error";
import prisma from "@/lib/db";
import { Prisma } from "@prisma/client";
import { literal, parseSearchQuery } from "@/lib/search-query";
import { getOrCreateDefaultUser } from "@/lib/user";
import scheduledEmailWorker from "@/server/scheduled-worker";
import { messageAccountScope } from "@/lib/account-scope";
import { viewFilter } from "@/lib/mail-views";

export const dynamic = "force-dynamic";

/** The number asked for, within 1…max; the fallback when it is not a number. */
const wholeNumber = (value: string | null, fallback: number, max: number) =>
  Math.min(max, Math.max(1, Number.parseInt(value ?? "", 10) || fallback));

export async function GET(req: NextRequest) {
  try {
    const user = await getOrCreateDefaultUser(req);
    const { searchParams } = new URL(req.url);
    const accountId = searchParams.get("accountId") || undefined;
    const folderId = searchParams.get("folderId") || undefined;
    const view = searchParams.get("view") || "inbox"; // inbox, starred, sent, archive, trash, all
    const unreadOnly = searchParams.get("unreadOnly") === "true";
    const starredOnly = searchParams.get("starredOnly") === "true";
    const hasAttachments = searchParams.get("hasAttachments") === "true";
    const query = searchParams.get("query")?.trim() || undefined;
    const page = wholeNumber(searchParams.get("page"), 1, 1_000_000);
    const limit = wholeNumber(searchParams.get("limit"), 50, 1000);
    const skip = (page - 1) * limit;

    // Unified views leave out accounts with sync disabled; an explicitly
    // chosen account (even a disabled one) shows what is stored for it.
    const where: Prisma.MessageWhereInput = messageAccountScope(user.id, accountId, {
      explicitFolder: Boolean(folderId && folderId !== "scheduled"),
    });
    const andConditions: Prisma.MessageWhereInput[] = [];

    // Parse query string if present (supports Gmail operators: from:, to:, subject:, larger:, etc.)
    const parsed = query ? parseSearchQuery(query) : null;
    const effectiveView = parsed?.inView || view;

    if (effectiveView === "scheduled" || folderId === "scheduled") {
      const scheduledMessages = await scheduledEmailWorker.getScheduledMessagesForUser(
        user.id,
        accountId,
      );
      let filtered = scheduledMessages;
      if (query) {
        const q = query.toLowerCase();
        filtered = filtered.filter(
          (m) =>
            m.subject?.toLowerCase().includes(q) ||
            m.toAddresses.toLowerCase().includes(q) ||
            m.snippet?.toLowerCase().includes(q) ||
            m.bodyText?.toLowerCase().includes(q),
        );
      }
      if (hasAttachments || parsed?.hasAttachment) {
        filtered = filtered.filter((m) => m.hasAttachments);
      }
      const totalCount = filtered.length;
      const paginated = filtered.slice(skip, skip + limit);
      return NextResponse.json({
        messages: paginated,
        pagination: {
          total: totalCount,
          page,
          limit,
          totalPages: Math.ceil(totalCount / limit) || 1,
        },
      });
    }

    if (folderId) {
      where.folderId = folderId;
    } else {
      // Kept inside AND so a view's own OR never collides with search clauses.
      andConditions.push(viewFilter(effectiveView));
    }

    if (unreadOnly || parsed?.isRead === false) {
      where.isRead = false;
    } else if (parsed?.isRead === true) {
      where.isRead = true;
    }

    if (starredOnly || parsed?.isStarred === true) {
      where.isStarred = true;
    }

    if (hasAttachments || parsed?.hasAttachment) {
      where.hasAttachments = true;
    }

    if (parsed) {
      // from:
      if (parsed.from) {
        andConditions.push({
          OR: [
            { fromAddress: { contains: literal(parsed.from), mode: "insensitive" } },
            { fromName: { contains: literal(parsed.from), mode: "insensitive" } },
          ],
        });
      }

      // to:
      if (parsed.to) {
        andConditions.push({
          toAddresses: { contains: literal(parsed.to), mode: "insensitive" },
        });
      }

      // subject:
      if (parsed.subject) {
        andConditions.push({
          subject: { contains: literal(parsed.subject), mode: "insensitive" },
        });
      }

      // body: / content:
      if (parsed.body) {
        andConditions.push({
          OR: [
            { bodyText: { contains: literal(parsed.body), mode: "insensitive" } },
            { snippet: { contains: literal(parsed.body), mode: "insensitive" } },
            { bodyHtml: { contains: literal(parsed.body), mode: "insensitive" } },
          ],
        });
      }

      // has:invite / has:calendar
      if (parsed.hasInvite) {
        andConditions.push({
          attachments: {
            some: {
              OR: [
                { contentType: { contains: "calendar", mode: "insensitive" } },
                { filename: { endsWith: ".ics", mode: "insensitive" } },
              ],
            },
          },
        });
      }

      // filename: or attachment size filters
      const attachmentFilter: Prisma.AttachmentWhereInput = {};
      let hasAttachmentFilter = false;

      if (parsed.filename) {
        attachmentFilter.filename = {
          contains: literal(parsed.filename),
          mode: "insensitive",
        };
        hasAttachmentFilter = true;
      }

      if (parsed.minSize !== undefined || parsed.maxSize !== undefined) {
        const sizeFilter: Prisma.IntFilter = {};
        if (parsed.minSize !== undefined) sizeFilter.gte = parsed.minSize;
        if (parsed.maxSize !== undefined) sizeFilter.lte = parsed.maxSize;
        attachmentFilter.size = sizeFilter;
        hasAttachmentFilter = true;
      }

      if (hasAttachmentFilter) {
        andConditions.push({
          attachments: {
            some: attachmentFilter,
          },
        });
      }

      // Date range: after: / before:
      if (parsed.afterDate || parsed.beforeDate) {
        const dateFilter: Prisma.DateTimeFilter = {};
        if (parsed.afterDate) dateFilter.gte = parsed.afterDate;
        if (parsed.beforeDate) dateFilter.lte = parsed.beforeDate;
        andConditions.push({ date: dateFilter });
      }

      // Exclude words: -term
      for (const ex of parsed.excludeWords) {
        andConditions.push({
          NOT: [
            { subject: { contains: literal(ex), mode: "insensitive" } },
            { snippet: { contains: literal(ex), mode: "insensitive" } },
            { bodyText: { contains: literal(ex), mode: "insensitive" } },
            { fromName: { contains: literal(ex), mode: "insensitive" } },
            { fromAddress: { contains: literal(ex), mode: "insensitive" } },
            {
              attachments: {
                some: { filename: { contains: literal(ex), mode: "insensitive" } },
              },
            },
          ],
        });
      }

      // Free text words: must match anywhere (subject, body, snippet, sender, recipient, attachments)
      const matchesAnywhere = (text: string): Prisma.MessageWhereInput[] => {
        const contains = { contains: literal(text), mode: "insensitive" as const };
        return [
          { subject: contains },
          { snippet: contains },
          { bodyText: contains },
          { fromAddress: contains },
          { fromName: contains },
          { toAddresses: contains },
          { ccAddresses: contains },
          { attachments: { some: { filename: contains } } },
        ];
      };
      for (const words of [...parsed.freeWords.map((word) => [word]), ...parsed.anyWords]) {
        andConditions.push({ OR: words.flatMap(matchesAnywhere) });
      }
    }

    if (andConditions.length > 0) {
      where.AND = andConditions;
    }

    const [messages, totalCount] = await Promise.all([
      prisma.message.findMany({
        where,
        select: {
          id: true,
          accountId: true,
          folderId: true,
          uid: true,
          messageId: true,
          threadId: true,
          fromAddress: true,
          fromName: true,
          toAddresses: true,
          subject: true,
          date: true,
          snippet: true,
          isRead: true,
          isStarred: true,
          hasAttachments: true,
          snoozedUntil: true,
          account: {
            select: {
              label: true,
              emailAddress: true,
            },
          },
          folder: {
            select: {
              name: true,
              specialUse: true,
            },
          },
          attachments: {
            where: {
              OR: [
                { contentType: { contains: "calendar", mode: "insensitive" } },
                { filename: { contains: ".ics", mode: "insensitive" } },
                {
                  contentType: {
                    contains: "application/ics",
                    mode: "insensitive",
                  },
                },
              ],
            },
            select: { id: true },
          },
        },
        orderBy: { date: "desc" },
        skip,
        take: limit,
      }),
      prisma.message.count({ where }),
    ]);

    const mappedMessages = messages.map((m: any) => ({
      ...m,
      hasCalendarInvite: Boolean(m.attachments && m.attachments.length > 0),
      attachments: undefined,
    }));

    return NextResponse.json({
      messages: mappedMessages,
      pagination: {
        total: totalCount,
        page,
        limit,
        totalPages: Math.ceil(totalCount / limit),
      },
    });
  } catch (error) {
    return apiError(error);
  }
}
