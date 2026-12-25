import { createDAVClient } from "tsdav";
import ICAL from "ical.js";
import prisma from "@/lib/db";
import { decryptSecret } from "@/lib/crypto";
import eventBus from "./event-bus";
import { CALENDAR_PALETTE } from "@/lib/calendar-colors";
import { icalTimeToUTC } from "@/lib/timezone";
import {
  IncomingCalendarEvent,
  isValidCalDavMultistatus,
  partitionCalendarEventChanges,
  shouldPruneCalendarEvents,
} from "@/lib/calendar-sync";
import { escapeHtml } from "@/lib/email-quote";
import { forCalendarServer, newEventIcs } from "@/lib/event-ics";

const REMOTE_TIMEOUT_MS = 20_000;
export const READ_ONLY_CALENDAR = "This calendar is a subscription, so its events cannot be changed here";

/** Published feeds (ICS, webcal, Outlook) can only be read. */
const isSubscribedFeed = (url: string) => url.endsWith(".ics") || url.includes(".ics?") || url.includes("/owa/calendar/");

export function isGoogleAccount(account: {
  emailAddress?: string | null;
  imapHost?: string | null;
  smtpHost?: string | null;
  caldavUrl?: string | null;
}): boolean {
  const emailLower = (account.emailAddress || "").toLowerCase();
  const imapLower = (account.imapHost || "").toLowerCase();
  const smtpLower = (account.smtpHost || "").toLowerCase();
  const calLower = (account.caldavUrl || "").toLowerCase();

  return (
    emailLower.endsWith("@gmail.com") ||
    emailLower.endsWith("@googlemail.com") ||
    imapLower.includes("gmail") ||
    imapLower.includes("google") ||
    smtpLower.includes("gmail") ||
    smtpLower.includes("google") ||
    calLower.includes("google.com")
  );
}

export function hasCalendarSupport(account: {
  emailAddress?: string | null;
  imapHost?: string | null;
  smtpHost?: string | null;
  caldavUrl?: string | null;
}): boolean {
  if (account.caldavUrl || isGoogleAccount(account)) {
    return true;
  }

  const emailLower = (account.emailAddress || "").toLowerCase();
  const imapLower = (account.imapHost || "").toLowerCase();

  return (
    emailLower.endsWith("@purelymail.com") ||
    emailLower.endsWith("@icloud.com") ||
    emailLower.endsWith("@me.com") ||
    emailLower.endsWith("@mac.com") ||
    emailLower.endsWith("@fastmail.com") ||
    emailLower.endsWith("@fastmail.fm") ||
    emailLower.endsWith("@yahoo.com") ||
    emailLower.endsWith("@ymail.com") ||
    emailLower.endsWith("@rocketmail.com") ||
    emailLower.endsWith("@aol.com") ||
    emailLower.endsWith("@zoho.com") ||
    emailLower.endsWith("@zoho.eu") ||
    emailLower.endsWith("@mailbox.org") ||
    emailLower.endsWith("@posteo.de") ||
    emailLower.endsWith("@posteo.net") ||
    emailLower.endsWith("@gmx.net") ||
    emailLower.endsWith("@gmx.de") ||
    emailLower.endsWith("@gmx.com") ||
    emailLower.endsWith("@web.de") ||
    imapLower.includes("purelymail") ||
    imapLower.includes("mail.me.com") ||
    imapLower.includes("fastmail") ||
    imapLower.includes("yahoo") ||
    imapLower.includes("aol") ||
    imapLower.includes("zoho") ||
    imapLower.includes("mailbox.org") ||
    imapLower.includes("posteo") ||
    imapLower.includes("gmx") ||
    imapLower.includes("web.de")
  );
}

type SyncResult = { success: boolean; eventCount: number; error?: string };

export class CaldavWorker {
  private syncingAccounts = new Map<string, Promise<SyncResult>>();
  private timers = new Map<string, ReturnType<typeof setInterval>>();
  private started = false;

  /**
   * Starts periodic CalDAV background sync for all active accounts with calendar sync enabled.
   * Safe to call multiple times; subsequent calls are no-ops.
   */
  async startPeriodicSync(): Promise<void> {
    if (this.started) return;
    this.started = true;

    try {
      const accounts = await prisma.mailAccount.findMany({
        where: {
          syncActive: true,
          calendarSyncActive: true,
        },
        select: {
          id: true,
          emailAddress: true,
          imapHost: true,
          smtpHost: true,
          caldavUrl: true,
          syncActive: true,
          calendarSyncActive: true,
          caldavSyncIntervalMinutes: true,
        },
      });

      const eligibleIds: string[] = [];
      for (const acc of accounts) {
        if (!hasCalendarSupport(acc)) continue;
        this.scheduleAccount(acc);
        eligibleIds.push(acc.id);
      }

      if (eligibleIds.length > 0) {
        const startupTimer = setTimeout(() => {
          Promise.allSettled(eligibleIds.map((id) => this.syncAccount(id))).catch(() => {});
        }, 5000);
        startupTimer.unref?.();
      }
    } catch (err) {
      this.started = false;
      console.error("Failed to start CalDAV periodic sync:", err);
    }
  }

  private scheduleAccount(account: {
    id: string;
    syncActive: boolean;
    calendarSyncActive: boolean;
    caldavSyncIntervalMinutes: number;
    emailAddress?: string | null;
    imapHost?: string | null;
    smtpHost?: string | null;
    caldavUrl?: string | null;
  }): void {
    this.stopAccount(account.id);

    const intervalMin = account.caldavSyncIntervalMinutes ?? 15;
    if (
      !account.syncActive ||
      !account.calendarSyncActive ||
      intervalMin <= 0 ||
      !hasCalendarSupport(account)
    ) {
      return;
    }

    const intervalMs = Math.max(1, intervalMin) * 60 * 1000;
    const timer = setInterval(() => {
      this.syncAccount(account.id).catch((err) => {
        console.error(`Periodic CalDAV sync error for ${account.id}:`, err);
      });
    }, intervalMs);
    timer.unref?.();
    this.timers.set(account.id, timer);
  }

  async rescheduleAccount(accountId: string): Promise<void> {
    this.stopAccount(accountId);
    const account = await prisma.mailAccount.findUnique({
      where: { id: accountId },
      select: {
        id: true,
        emailAddress: true,
        imapHost: true,
        smtpHost: true,
        caldavUrl: true,
        syncActive: true,
        calendarSyncActive: true,
        caldavSyncIntervalMinutes: true,
      },
    });
    if (account) {
      this.scheduleAccount(account);
    }
  }

  stopAccount(accountId: string): void {
    const existing = this.timers.get(accountId);
    if (existing) {
      clearInterval(existing);
      this.timers.delete(accountId);
    }
  }

  private async persistCalendarEvents(
    calendarId: string,
    incomingEvents: IncomingCalendarEvent[],
    cancelledUids: string[]
  ): Promise<void> {
    if (cancelledUids.length > 0) {
      await prisma.calendarEvent.deleteMany({
        where: {
          calendarId,
          uid: { in: cancelledUids },
        },
      });
    }

    const existingEvents = await prisma.calendarEvent.findMany({
      where: { calendarId },
      select: {
        id: true,
        uid: true,
        summary: true,
        description: true,
        location: true,
        startDate: true,
        endDate: true,
        isAllDay: true,
        timezone: true,
        rrule: true,
        etag: true,
        rawIcs: true,
      },
    });

    const { toCreate, toUpdate } = partitionCalendarEventChanges(incomingEvents, existingEvents);

    const CREATE_CHUNK_SIZE = 200;
    for (let i = 0; i < toCreate.length; i += CREATE_CHUNK_SIZE) {
      const chunk = toCreate.slice(i, i + CREATE_CHUNK_SIZE);
      await prisma.calendarEvent.createMany({
        data: chunk.map((ev) => ({
          calendarId,
          uid: ev.uid,
          summary: ev.summary,
          description: ev.description,
          location: ev.location,
          startDate: ev.startDate,
          endDate: ev.endDate,
          isAllDay: ev.isAllDay,
          timezone: ev.timezone,
          rrule: ev.rrule,
          etag: ev.etag,
          rawIcs: ev.rawIcs,
        })),
        skipDuplicates: true,
      });
    }

    const UPDATE_CHUNK_SIZE = 50;
    for (let i = 0; i < toUpdate.length; i += UPDATE_CHUNK_SIZE) {
      const chunk = toUpdate.slice(i, i + UPDATE_CHUNK_SIZE);
      await prisma.$transaction(
        chunk.map((item) =>
          prisma.calendarEvent.update({
            where: { id: item.id },
            data: {
              summary: item.data.summary,
              description: item.data.description,
              location: item.data.location,
              startDate: item.data.startDate,
              endDate: item.data.endDate,
              isAllDay: item.data.isAllDay,
              timezone: item.data.timezone,
              rrule: item.data.rrule,
              etag: item.data.etag,
              rawIcs: item.data.rawIcs,
            },
          })
        )
      );
    }
  }

  isSyncing(accountId: string): boolean {
    return this.syncingAccounts.has(accountId);
  }

  /**
   * Syncs calendars and events for an account with CalDAV configured (deduplicated per account)
   */
  async syncAccount(accountId: string): Promise<SyncResult> {
    const existing = this.syncingAccounts.get(accountId);
    if (existing) {
      return existing;
    }

    const task = this.runSyncAccount(accountId).finally(() => {
      this.syncingAccounts.delete(accountId);
    });
    this.syncingAccounts.set(accountId, task);
    return task;
  }

  private async runSyncAccount(accountId: string): Promise<SyncResult> {
    try {
      const account = await prisma.mailAccount.findUnique({
        where: { id: accountId },
      });

      if (!account || !account.syncActive || !account.calendarSyncActive) {
        return { success: false, eventCount: 0, error: "Account or calendar sync disabled" };
      }

      if (isGoogleAccount(account)) {
        return await this.syncGoogleDirectCalDav(account);
      }

      const emailLower = account.emailAddress.toLowerCase();
      const imapHostLower = (account.imapHost || "").toLowerCase();

      let serverUrl = account.caldavUrl ? account.caldavUrl.trim() : "";

      // 1. Purelymail
      if (serverUrl.includes("mail.purelymail.com")) {
        serverUrl = "https://purelymail.com/dav/";
        await prisma.mailAccount.update({
          where: { id: account.id },
          data: { caldavUrl: serverUrl },
        }).catch(() => {});
      } else if (!serverUrl && (emailLower.endsWith("@purelymail.com") || imapHostLower.includes("purelymail"))) {
        serverUrl = "https://purelymail.com/dav/";
        await prisma.mailAccount.update({
          where: { id: account.id },
          data: { caldavUrl: serverUrl },
        }).catch(() => {});
      }

      // 2. Apple iCloud
      else if (!serverUrl && (emailLower.endsWith("@icloud.com") || emailLower.endsWith("@me.com") || emailLower.endsWith("@mac.com") || imapHostLower.includes("mail.me.com"))) {
        serverUrl = "https://caldav.icloud.com/";
        await prisma.mailAccount.update({
          where: { id: account.id },
          data: { caldavUrl: serverUrl },
        }).catch(() => {});
      }

      // 3. Fastmail
      else if (!serverUrl && (emailLower.endsWith("@fastmail.com") || emailLower.endsWith("@fastmail.fm") || imapHostLower.includes("fastmail"))) {
        serverUrl = "https://caldav.fastmail.com/dav/";
        await prisma.mailAccount.update({
          where: { id: account.id },
          data: { caldavUrl: serverUrl },
        }).catch(() => {});
      }

      // 4. Yahoo Mail & AOL
      else if (!serverUrl && (emailLower.endsWith("@yahoo.com") || emailLower.endsWith("@ymail.com") || emailLower.endsWith("@rocketmail.com") || emailLower.endsWith("@aol.com") || imapHostLower.includes("yahoo") || imapHostLower.includes("aol"))) {
        serverUrl = "https://caldav.calendar.yahoo.com/";
        await prisma.mailAccount.update({
          where: { id: account.id },
          data: { caldavUrl: serverUrl },
        }).catch(() => {});
      }

      // 5. Zoho Calendar
      else if (!serverUrl && (emailLower.endsWith("@zoho.com") || emailLower.endsWith("@zoho.eu") || imapHostLower.includes("zoho"))) {
        serverUrl = emailLower.endsWith(".eu") || imapHostLower.includes(".eu")
          ? "https://calendar.zoho.eu/"
          : "https://calendar.zoho.com/";
        await prisma.mailAccount.update({
          where: { id: account.id },
          data: { caldavUrl: serverUrl },
        }).catch(() => {});
      }

      // 6. Mailbox.org
      else if (!serverUrl && (emailLower.endsWith("@mailbox.org") || imapHostLower.includes("mailbox.org"))) {
        serverUrl = "https://dav.mailbox.org/caldav/";
        await prisma.mailAccount.update({
          where: { id: account.id },
          data: { caldavUrl: serverUrl },
        }).catch(() => {});
      }

      // 7. Posteo
      else if (!serverUrl && (emailLower.endsWith("@posteo.de") || emailLower.endsWith("@posteo.net") || imapHostLower.includes("posteo"))) {
        serverUrl = "https://posteo.de:8443/";
        await prisma.mailAccount.update({
          where: { id: account.id },
          data: { caldavUrl: serverUrl },
        }).catch(() => {});
      }

      // 8. GMX & Web.de
      else if (!serverUrl && (emailLower.endsWith("@gmx.net") || emailLower.endsWith("@gmx.de") || emailLower.endsWith("@gmx.com") || imapHostLower.includes("gmx"))) {
        const username = account.caldavUser || account.imapUser || account.emailAddress;
        serverUrl = `https://caldav.gmx.net/begenda/dav/users/${encodeURIComponent(username)}/`;
        await prisma.mailAccount.update({
          where: { id: account.id },
          data: { caldavUrl: serverUrl },
        }).catch(() => {});
      } else if (!serverUrl && (emailLower.endsWith("@web.de") || imapHostLower.includes("web.de"))) {
        const username = account.caldavUser || account.imapUser || account.emailAddress;
        serverUrl = `https://caldav.web.de/begenda/dav/users/${encodeURIComponent(username)}/`;
        await prisma.mailAccount.update({
          where: { id: account.id },
          data: { caldavUrl: serverUrl },
        }).catch(() => {});
      }

      // Normalize incomplete GMX / Web.de URLs if user entered without username
      if (serverUrl.endsWith("/begenda/dav/users/") || serverUrl.endsWith("/begenda/dav/users")) {
        const username = account.caldavUser || account.imapUser || account.emailAddress;
        serverUrl = `${serverUrl.replace(/\/+$/, "")}/${encodeURIComponent(username)}/`;
      }

      if (!serverUrl) {
        return { success: false, eventCount: 0, error: "Calendar sync not configured for this account" };
      }

      const normalizedUrl = serverUrl.replace(/^webcal:\/\//i, "https://");
      const isIcsFeed =
        normalizedUrl.endsWith(".ics") ||
        normalizedUrl.includes("/basic.ics") ||
        normalizedUrl.includes(".ics?") ||
        normalizedUrl.includes("calendar.google.com/calendar/ical/") ||
        normalizedUrl.includes("outlook.office365.com/owa/calendar/") ||
        normalizedUrl.includes("outlook.live.com/owa/calendar/") ||
        normalizedUrl.includes("calendar.proton.me/api/calendar/");

      if (isIcsFeed) {
        return await this.syncIcsFeed(account, normalizedUrl);
      }

      const calUser = account.caldavUser || account.imapUser || account.emailAddress;
      const calPassEnc = account.caldavPassEnc || account.imapPassEnc;

      if (!calUser || !calPassEnc) {
        return { success: false, eventCount: 0, error: "CalDAV credentials not configured for this account" };
      }

      const password = decryptSecret(calPassEnc);

      const client = await createDAVClient({
        serverUrl: normalizedUrl,
        credentials: {
          username: calUser,
          password: password,
        },
        authMethod: "Basic",
        defaultAccountType: "caldav",
      });

      // 1. Fetch Calendars
      const remoteCalendars = await client.fetchCalendars();
      let totalSyncedEvents = 0;

      for (const remoteCal of remoteCalendars) {
        const rawName = typeof remoteCal.displayName === "string" ? remoteCal.displayName.trim() : "";
        const calendarName =
          rawName && rawName.toLowerCase() !== "default"
            ? rawName
            : (account.label || account.emailAddress);
        const calendarUrl = remoteCal.url;
        const remoteColor = (remoteCal as any).calendarColor;

        let dbCalendar = await prisma.calendar.findFirst({
          where: { accountId: account.id, caldavUrl: calendarUrl },
        });

        if (!dbCalendar) {
          // Check if an existing placeholder/default calendar for this account exists
          dbCalendar = await prisma.calendar.findFirst({
            where: { accountId: account.id, caldavUrl: "" },
          });
        }

        const color = remoteColor || dbCalendar?.color || CALENDAR_PALETTE[0];

        if (dbCalendar) {
          dbCalendar = await prisma.calendar.update({
            where: { id: dbCalendar.id },
            data: {
              name: calendarName,
              ...(remoteColor ? { color: remoteColor } : {}),
              caldavUrl: calendarUrl,
            },
          });
        } else {
          dbCalendar = await prisma.calendar.create({
            data: {
              accountId: account.id,
              name: calendarName,
              color,
              caldavUrl: calendarUrl,
            },
          });
        }

        // 2. Fetch events in window: -60 days to +365 days
        const now = new Date();
        const timeRange = {
          start: new Date(now.getTime() - 60 * 24 * 60 * 60 * 1000).toISOString(),
          end: new Date(now.getTime() + 365 * 24 * 60 * 60 * 1000).toISOString(),
        };

        const calendarObjects = await client.fetchCalendarObjects({
          calendar: remoteCal,
          timeRange,
        });

        const activeUids = new Set<string>();
        const incomingEvents: IncomingCalendarEvent[] = [];
        const cancelledUids: string[] = [];
        let parseErrors = 0;

        for (const calObj of calendarObjects) {
          if (!calObj.data) continue;

          try {
            const jcalData = ICAL.parse(calObj.data);
            const comp = new ICAL.Component(jcalData);
            const vevents = comp.getAllSubcomponents("vevent");

            for (const vevent of vevents) {
              const event = new ICAL.Event(vevent);
              const status = (vevent.getFirstPropertyValue("status")?.toString() || "").toUpperCase();
              const recurrenceId = vevent.getFirstPropertyValue("recurrence-id")?.toString();
              const baseUid = event.uid || calObj.url;
              const uid = recurrenceId ? `${baseUid}#${recurrenceId}` : baseUid;

              if (status === "CANCELLED") {
                cancelledUids.push(uid);
                continue;
              }

              activeUids.add(uid);
              const summary = event.summary || "(No Title)";
              const description = event.description || null;
              const location = event.location || null;
              const dtstartProp = vevent.getFirstProperty("dtstart");
              const tzid = dtstartProp?.getParameter("tzid") || ((event.startDate as any)?.timezone || null) || null;
              const { date: startDate, timezone: originalTz } = icalTimeToUTC(event.startDate, tzid);
              const { date: endDate } = icalTimeToUTC(event.endDate, tzid);
              const isAllDay = Boolean(event.startDate && event.startDate.isDate);
              const rrule = vevent.getFirstPropertyValue("rrule")?.toString() || null;

              incomingEvents.push({
                uid,
                summary,
                description,
                location,
                startDate,
                endDate,
                isAllDay,
                timezone: originalTz,
                rrule,
                etag: calObj.etag || null,
                rawIcs: calObj.data,
              });

              totalSyncedEvents++;
            }
          } catch (parseErr) {
            parseErrors++;
            console.error("Error parsing ICS object:", parseErr);
          }
        }

        await this.persistCalendarEvents(dbCalendar.id, incomingEvents, cancelledUids);

        // Prune remote-deleted events within the sync window (and deleted recurring masters),
        // including when all events were deleted (activeUids.size === 0).
        if (shouldPruneCalendarEvents({ parseErrors, activeUidCount: activeUids.size })) {
          await prisma.calendarEvent.deleteMany({
            where: {
              calendarId: dbCalendar.id,
              OR: [
                {
                  startDate: {
                    gte: new Date(timeRange.start),
                    lte: new Date(timeRange.end),
                  },
                },
                {
                  rrule: { not: null },
                },
              ],
              ...(activeUids.size > 0 ? { uid: { notIn: Array.from(activeUids) } } : {}),
            },
          });
        }
      }

      eventBus.broadcast("calendar-updated", { accountId, count: totalSyncedEvents });
      return { success: true, eventCount: totalSyncedEvents };
    } catch (err: any) {
      console.error(`CalDAV sync error for account ${accountId}:`, err);
      return { success: false, eventCount: 0, error: err?.message || String(err) };
    }
  }

  /**
   * Syncs calendar events from an iCal / ICS feed URL (such as Google Calendar Secret Address or webcal subscription)
   */
  async syncIcsFeed(account: any, icsUrl: string): Promise<SyncResult> {
    try {
      const res = await fetch(icsUrl, {
        cache: "no-store",
        headers: {
          "User-Agent": "OmniMail/1.0 (CalDAV/iCal Sync)",
          "Accept": "text/calendar, application/calendar+xml, text/plain, */*",
        },
      });

      if (!res.ok) {
        return {
          success: false,
          eventCount: 0,
          error: `Failed to fetch calendar feed: HTTP ${res.status} ${res.statusText}`,
        };
      }

      const icsData = await res.text();
      const jcalData = ICAL.parse(icsData);
      const comp = new ICAL.Component(jcalData);

      const calNameProp = comp.getFirstProperty("x-wr-calname");
      const calendarName =
        (calNameProp ? String(calNameProp.getFirstValue()) : null) ||
        `${account.label || account.emailAddress} Calendar`;

      let dbCalendar = await prisma.calendar.findFirst({
        where: { accountId: account.id, caldavUrl: account.caldavUrl },
      });

      if (!dbCalendar) {
        dbCalendar = await prisma.calendar.create({
          data: {
            accountId: account.id,
            name: calendarName,
            color: "#3b82f6",
            caldavUrl: account.caldavUrl,
          },
        });
      } else {
        await prisma.calendar.update({
          where: { id: dbCalendar.id },
          data: { name: calendarName },
        });
      }

      const vevents = comp.getAllSubcomponents("vevent");
      let totalSyncedEvents = 0;
      const activeUids = new Set<string>();
      const incomingEvents: IncomingCalendarEvent[] = [];
      const cancelledUids: string[] = [];
      let parseErrors = 0;

      for (const vevent of vevents) {
        try {
          const event = new ICAL.Event(vevent);
          const status = (vevent.getFirstPropertyValue("status")?.toString() || "").toUpperCase();
          const uid = event.uid || `event-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

          if (status === "CANCELLED") {
            cancelledUids.push(uid);
            continue;
          }

          activeUids.add(uid);
          const summary = event.summary || "(No Title)";
          const description = event.description || null;
          const location = event.location || null;
          const dtstartProp = vevent.getFirstProperty("dtstart");
          const tzid = dtstartProp?.getParameter("tzid") || ((event.startDate as any)?.timezone || null) || null;
          const { date: startDate, timezone: originalTz } = icalTimeToUTC(event.startDate, tzid);
          const { date: endDate } = icalTimeToUTC(event.endDate, tzid);
          const isAllDay = Boolean(event.startDate && event.startDate.isDate);
          const rrule = vevent.getFirstPropertyValue("rrule")?.toString() || null;

          incomingEvents.push({
            uid,
            summary,
            description,
            location,
            startDate,
            endDate,
            isAllDay,
            timezone: originalTz,
            rrule,
            etag: null,
            rawIcs: vevent.toString(),
          });
          totalSyncedEvents++;
        } catch (itemErr) {
          parseErrors++;
          console.error("Error parsing vevent in ICS feed:", itemErr);
        }
      }

      await this.persistCalendarEvents(dbCalendar.id, incomingEvents, cancelledUids);

      // Prune remote-deleted events from this feed, including when feed has 0 events
      if (shouldPruneCalendarEvents({ parseErrors, activeUidCount: activeUids.size })) {
        await prisma.calendarEvent.deleteMany({
          where: {
            calendarId: dbCalendar.id,
            ...(activeUids.size > 0 ? { uid: { notIn: Array.from(activeUids) } } : {}),
          },
        });
      }

      eventBus.broadcast("calendar-updated", { accountId: account.id, count: totalSyncedEvents });
      return { success: true, eventCount: totalSyncedEvents };
    } catch (err: any) {
      console.error(`iCal feed sync error for account ${account.id}:`, err);
      return { success: false, eventCount: 0, error: err?.message || String(err) };
    }
  }

  /**
   * Directly syncs Google Calendar via CalDAV REPORT query using Basic Auth (App Password)
   */
  async syncGoogleDirectCalDav(
    account: any,
    endpointUrl?: string,
    calUser?: string,
    calPass?: string
  ): Promise<SyncResult> {
    try {
      const username = calUser || account.caldavUser || account.imapUser || account.emailAddress;
      const rawEnc = calPass || account.caldavPassEnc || account.imapPassEnc;
      if (!rawEnc) {
        return { success: false, eventCount: 0, error: "No password available for Google Calendar sync" };
      }
      const password = calPass ? rawEnc : decryptSecret(rawEnc);
      const url =
        endpointUrl ||
        account.caldavUrl ||
        `https://www.google.com/calendar/dav/${encodeURIComponent(username)}/events/`;

      const auth = Buffer.from(`${username}:${password}`).toString("base64");

      // CalDAV REPORT query requesting all VEVENT objects with their properties & raw ics data
      const queryXml = `<?xml version="1.0" encoding="utf-8" ?>
<c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
  <d:prop>
    <d:getetag />
    <c:calendar-data />
  </d:prop>
  <c:filter>
    <c:comp-filter name="VCALENDAR">
      <c:comp-filter name="VEVENT" />
    </c:comp-filter>
  </c:filter>
</c:calendar-query>`;

      const res = await fetch(url, {
        method: "REPORT",
        cache: "no-store",
        headers: {
          Authorization: `Basic ${auth}`,
          "Content-Type": "application/xml; charset=utf-8",
          Depth: "1",
        },
        body: queryXml,
      });

      if (!res.ok) {
        return {
          success: false,
          eventCount: 0,
          error: `Google CalDAV REPORT failed: HTTP ${res.status} ${res.statusText}`,
        };
      }

      const text = await res.text();
      if (!isValidCalDavMultistatus(text)) {
        return {
          success: false,
          eventCount: 0,
          error: "Invalid CalDAV multistatus response",
        };
      }

      // Find or create local Calendar representation
      const calendarName = `${account.label || account.emailAddress} (Google)`;
      let dbCalendar = await prisma.calendar.findFirst({
        where: {
          accountId: account.id,
          OR: [
            { caldavUrl: url },
            { caldavUrl: "" },
          ],
        },
      });

      if (!dbCalendar) {
        dbCalendar = await prisma.calendar.create({
          data: {
            accountId: account.id,
            name: calendarName,
            color: "#4285f4",
            caldavUrl: url,
          },
        });
      } else {
        dbCalendar = await prisma.calendar.update({
          where: { id: dbCalendar.id },
          data: { caldavUrl: url, name: calendarName },
        });
      }

      await prisma.mailAccount.update({
        where: { id: account.id },
        data: { caldavUrl: url },
      }).catch(() => {});

      // Extract all calendar-data chunks
      const regex = /<[^:>]*:?calendar-data[^>]*>([\s\S]*?)<\/[^:>]*:?calendar-data>/gi;
      let match;
      let totalSyncedEvents = 0;
      const activeUids = new Set<string>();
      const incomingEvents: IncomingCalendarEvent[] = [];
      const cancelledUids: string[] = [];
      let parseErrors = 0;

      const unescapeXml = (str: string) =>
        str
          .replace(/&amp;/g, "&")
          .replace(/&lt;/g, "<")
          .replace(/&gt;/g, ">")
          .replace(/&quot;/g, '"')
          .replace(/&#39;/g, "'");

      while ((match = regex.exec(text)) !== null) {
        const rawIcs = unescapeXml(match[1].trim());
        try {
          const jcalData = ICAL.parse(rawIcs);
          const comp = new ICAL.Component(jcalData);
          const vevents = comp.getAllSubcomponents("vevent");

          for (const vevent of vevents) {
            const event = new ICAL.Event(vevent);
            const status = (vevent.getFirstPropertyValue("status")?.toString() || "").toUpperCase();
            const recurrenceId = vevent.getFirstPropertyValue("recurrence-id")?.toString();
            const baseUid = event.uid || `google-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
            const uid = recurrenceId ? `${baseUid}#${recurrenceId}` : baseUid;

            if (status === "CANCELLED") {
              cancelledUids.push(uid);
              continue;
            }

            activeUids.add(uid);
            const summary = event.summary || "(No Title)";
            const description = event.description || null;
            const location = event.location || null;
            const dtstartProp = vevent.getFirstProperty("dtstart");
            const tzid = dtstartProp?.getParameter("tzid") || ((event.startDate as any)?.timezone || null) || null;
            const { date: startDate, timezone: originalTz } = icalTimeToUTC(event.startDate, tzid);
            const { date: endDate } = icalTimeToUTC(event.endDate, tzid);
            const isAllDay = Boolean(event.startDate && event.startDate.isDate);
            const rrule = vevent.getFirstPropertyValue("rrule")?.toString() || null;

            incomingEvents.push({
              uid,
              summary,
              description,
              location,
              startDate,
              endDate,
              isAllDay,
              timezone: originalTz,
              rrule,
              etag: null,
              rawIcs: vevent.toString(),
            });

            totalSyncedEvents++;
          }
        } catch (itemErr) {
          parseErrors++;
          console.error("Error parsing Google CalDAV entry:", itemErr);
        }
      }

      await this.persistCalendarEvents(dbCalendar.id, incomingEvents, cancelledUids);

      // Prune remote-deleted, split-out, or cancelled events (including when all events were deleted)
      if (shouldPruneCalendarEvents({ parseErrors, activeUidCount: activeUids.size })) {
        await prisma.calendarEvent.deleteMany({
          where: {
            calendarId: dbCalendar.id,
            ...(activeUids.size > 0 ? { uid: { notIn: Array.from(activeUids) } } : {}),
          },
        });
      }

      eventBus.broadcast("calendar-updated", { accountId: account.id, count: totalSyncedEvents });
      return { success: true, eventCount: totalSyncedEvents };
    } catch (err: any) {
      console.error(`Google CalDAV direct sync error:`, err);
      return { success: false, eventCount: 0, error: err?.message || String(err) };
    }
  }

  /**
   * Where a calendar's events live on its server: null for a calendar kept
   * only here, `readOnly` for a subscribed feed.
   */
  private async remoteOf(calendarId: string) {
    const calendar = await prisma.calendar.findUnique({ where: { id: calendarId }, include: { account: true } });
    if (!calendar?.caldavUrl) return null;
    if (isSubscribedFeed(calendar.caldavUrl)) return { missingLogin: false as const, readOnly: true as const };
    const { account } = calendar;
    const username = account.caldavUser || account.imapUser || account.emailAddress;
    const passEnc = account.caldavPassEnc || account.imapPassEnc;
    if (!username || !passEnc) return { missingLogin: true as const };
    return {
      missingLogin: false as const,
      readOnly: false as const,
      account,
      baseUrl: calendar.caldavUrl.endsWith("/") ? calendar.caldavUrl : `${calendar.caldavUrl}/`,
      authorization: `Basic ${Buffer.from(`${username}:${decryptSecret(passEnc)}`).toString("base64")}`,
    };
  }

  /** Events made in another app may be stored under any file name, so ask for it. */
  private async eventUrl(baseUrl: string, authorization: string, uid: string): Promise<string> {
    const fallback = `${baseUrl}${encodeURIComponent(uid)}.ics`;
    const res = await fetch(baseUrl, {
      method: "REPORT",
      headers: { Authorization: authorization, "Content-Type": "application/xml; charset=utf-8", Depth: "1" },
      body: `<?xml version="1.0" encoding="utf-8"?><c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><d:getetag/></d:prop><c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VEVENT"><c:prop-filter name="UID"><c:text-match collation="i;octet">${escapeHtml(uid)}</c:text-match></c:prop-filter></c:comp-filter></c:comp-filter></c:filter></c:calendar-query>`,
      signal: AbortSignal.timeout(REMOTE_TIMEOUT_MS),
    }).catch(() => null);
    if (!res?.ok) return fallback;
    const hrefs = [...(await res.text()).matchAll(/<(?:[\w-]+:)?href[^>]*>([^<]+)</gi)]
      .map((m) => m[1]!.trim().replaceAll("&amp;", "&"))
      .filter((href) => !href.endsWith("/"));
    // Text matching finds longer ids too; only a single answer is certain.
    if (hrefs.length !== 1) return fallback;
    const url = new URL(hrefs[0]!, baseUrl);
    return url.origin === new URL(baseUrl).origin ? url.href : fallback;
  }

  /** Writes an event to its calendar server. Calendars kept only here need nothing. */
  async pushEventToRemote(
    calendarId: string,
    event: {
      uid: string;
      summary: string;
      description?: string | null;
      location?: string | null;
      startDate: Date;
      endDate: Date;
      isAllDay?: boolean;
      rrule?: string | null;
      rawIcs?: string | null;
      organizer?: string | null;
      attendees?: string[] | null;
    },
  ): Promise<{ success: boolean; error?: string }> {
    try {
      const remote = await this.remoteOf(calendarId);
      if (!remote) return { success: true };
      if (remote.missingLogin) return { success: false, error: "Add the calendar password in the account settings first" };
      if (remote.readOnly) return { success: false, error: READ_ONLY_CALENDAR };
      const organizer = event.organizer || remote.account.emailAddress;
      const ics = event.rawIcs?.startsWith("BEGIN:VCALENDAR")
        ? event.rawIcs
        : newEventIcs({
            uid: event.uid,
            summary: event.summary,
            description: event.description ?? null,
            location: event.location ?? null,
            start: new Date(event.startDate),
            end: new Date(event.endDate),
            isAllDay: Boolean(event.isAllDay),
            rrule: event.rrule ?? null,
            organizer: organizer ? { name: remote.account.label || organizer, email: organizer } : null,
            attendees: event.attendees ?? [],
          });
      const res = await fetch(await this.eventUrl(remote.baseUrl, remote.authorization, event.uid), {
        method: "PUT",
        headers: { Authorization: remote.authorization, "Content-Type": "text/calendar; charset=utf-8" },
        body: forCalendarServer(ics),
        signal: AbortSignal.timeout(REMOTE_TIMEOUT_MS),
      });
      if (!res.ok) {
        console.warn(`Remote CalDAV PUT warning (${res.status}):`, await res.text().catch(() => ""));
        return { success: false, error: `The calendar server refused the change (HTTP ${res.status})` };
      }
      return { success: true };
    } catch (err) {
      console.error("Error pushing event to remote CalDAV:", err);
      return { success: false, error: "The calendar server could not be reached" };
    }
  }

  /** Deletes an event from its calendar server. One that is already gone counts as deleted. */
  async deleteRemoteEvent(calendarId: string, uid: string): Promise<{ success: boolean; error?: string }> {
    try {
      const remote = await this.remoteOf(calendarId);
      if (!remote) return { success: true };
      if (remote.missingLogin) return { success: false, error: "Add the calendar password in the account settings first" };
      if (remote.readOnly) return { success: false, error: READ_ONLY_CALENDAR };
      const res = await fetch(await this.eventUrl(remote.baseUrl, remote.authorization, uid), {
        method: "DELETE",
        headers: { Authorization: remote.authorization },
        signal: AbortSignal.timeout(REMOTE_TIMEOUT_MS),
      });
      if (!res.ok && res.status !== 404) {
        return { success: false, error: `The calendar server refused to delete it (HTTP ${res.status})` };
      }
      return { success: true };
    } catch (err) {
      console.error("Error deleting remote CalDAV event:", err);
      return { success: false, error: "The calendar server could not be reached" };
    }
  }
}

const globalForCaldav = globalThis as unknown as {
  __omnimailCaldavWorker: CaldavWorker | undefined;
};

export const caldavWorker =
  globalForCaldav.__omnimailCaldavWorker ?? new CaldavWorker();

globalForCaldav.__omnimailCaldavWorker = caldavWorker;

export default caldavWorker;
