import { NextRequest, NextResponse } from "next/server";
import { apiError } from "@/lib/api-error";
import { BadRequestError, NotFoundError, UpstreamError } from "@/lib/bad-request";
import prisma from "@/lib/db";
import { dropOccurrence, editEventIcs, eventTimes, newEventIcs, splitEventId, type EventFields } from "@/lib/event-ics";
import eventBus from "@/server/event-bus";
import caldavWorker from "@/server/caldav-worker";
import { getOrCreateDefaultUser } from "@/lib/user";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

/** The event a request names; `occurrence` is set for one date of a series. */
async function ownEvent(req: NextRequest, params: Params["params"]) {
  const user = await getOrCreateDefaultUser(req);
  const { id, occurrence } = splitEventId((await params).id);
  const event = await prisma.calendarEvent.findFirst({
    where: { id, calendar: { account: { userId: user.id } } },
    include: { calendar: { select: { id: true, name: true, color: true } } },
  });
  if (!event) throw new NotFoundError("Event not found");
  // A changed occurrence of a series is stored as "<uid>#<recurrence id>".
  const [uid = event.uid, recurrenceId = null] = event.uid.split("#");
  const rawIcs =
    event.rawIcs ??
    newEventIcs({ ...event, start: event.startDate, end: event.endDate, uid, organizer: null, attendees: [] });
  return { event, occurrence, uid, recurrenceId, rawIcs };
}

/** Saves the calendar file on its server, then with every row that was read from it. */
async function saveIcs(calendarId: string, uid: string, rawIcs: string) {
  const row = { uid, summary: "", startDate: new Date(), endDate: new Date(), rawIcs };
  const pushed = await caldavWorker.pushEventToRemote(calendarId, row);
  if (!pushed.success) throw new UpstreamError(pushed.error);
  await prisma.calendarEvent.updateMany({
    where: { calendarId, OR: [{ uid }, { uid: { startsWith: `${uid}#` } }] },
    data: { rawIcs },
  });
}

export async function GET(req: NextRequest, { params }: Params) {
  try {
    const { event } = await ownEvent(req, params);
    return NextResponse.json({ event });
  } catch (error) {
    return apiError(error);
  }
}

/** Deletes an event; `?scope=occurrence` leaves the rest of its series. */
export async function DELETE(req: NextRequest, { params }: Params) {
  try {
    const { event, occurrence, uid, recurrenceId, rawIcs } = await ownEvent(req, params);
    const { calendarId } = event;
    if (recurrenceId || (occurrence && req.nextUrl.searchParams.get("scope") === "occurrence")) {
      await saveIcs(calendarId, uid, dropOccurrence(rawIcs, recurrenceId ?? occurrence!));
      if (recurrenceId) await prisma.calendarEvent.delete({ where: { id: event.id } });
    } else {
      const removed = await caldavWorker.deleteRemoteEvent(calendarId, uid);
      if (!removed.success) throw new UpstreamError(removed.error);
      await prisma.calendarEvent.deleteMany({
        where: { calendarId, OR: [{ uid }, { uid: { startsWith: `${uid}#` } }] },
      });
    }
    eventBus.broadcast("calendar-updated", { deletedEventId: event.id, calendarId });
    return NextResponse.json({ success: true });
  } catch (error) {
    return apiError(error);
  }
}

const text = (value: unknown): string | null => (typeof value === "string" ? value.trim() || null : null);

/** Changes an event. For a series that means all of it, except its separately changed dates. */
export async function PATCH(req: NextRequest, { params }: Params) {
  try {
    const { event, uid, recurrenceId, rawIcs } = await ownEvent(req, params);
    const body = await req.json();
    const patch: Partial<EventFields> = {};
    if (body.summary !== undefined) {
      const summary = text(body.summary);
      if (!summary) throw new BadRequestError("Enter a title");
      patch.summary = summary;
    }
    if (body.description !== undefined) patch.description = text(body.description);
    if (body.location !== undefined) patch.location = text(body.location);
    if (body.startDate || body.endDate || body.isAllDay !== undefined) {
      patch.isAllDay = body.isAllDay === undefined ? event.isAllDay : Boolean(body.isAllDay);
      Object.assign(
        patch,
        eventTimes({
          startDate: body.startDate ?? event.startDate.toISOString(),
          endDate: body.endDate ?? event.endDate.toISOString(),
          isAllDay: patch.isAllDay,
        }),
      );
    }

    await saveIcs(event.calendarId, uid, editEventIcs(rawIcs, recurrenceId, patch));
    const { start, end, ...rest } = patch;
    const updated = await prisma.calendarEvent.update({
      where: { id: event.id },
      data: { ...rest, startDate: start, endDate: end },
      include: { calendar: true },
    });
    eventBus.broadcast("calendar-updated", { eventId: event.id, calendarId: event.calendarId });
    return NextResponse.json({ success: true, event: updated });
  } catch (error) {
    return apiError(error);
  }
}
