"use client";

import React, { useState, useEffect, useMemo, useRef } from "react";
import {
  format,
  addMonths,
  subMonths,
  startOfWeek,
  endOfWeek,
  startOfMonth,
  endOfMonth,
  eachDayOfInterval,
  isSameMonth,
  isToday,
  startOfDay,
  addDays,
  subDays,
  parseISO,
} from "date-fns";
import { shouldOpenCalendarNotification } from "@/lib/notification-navigation";
import {
  ChevronLeft,
  ChevronRight,
  Plus,
  Calendar as CalendarIcon,
  Clock,
  MapPin,
  RefreshCw,
  Trash2,
  X,
  Loader2,
  Video,
  ExternalLink,
  Users,
  Link2,
  Upload,
  Repeat,
  Check,
  CheckCircle2,
  AlertCircle,
  FileText,
  Mail,
  FileUp,
} from "lucide-react";
import { CALENDAR_PALETTE } from "@/lib/calendar-colors";
import { formatTimeDual } from "@/lib/timezone";
import { eventEnd, eventStart, occursOn } from "@/lib/event-dates";
import { apiJson, postJson, runAction } from "@/lib/client-actions";

interface CalendarItem {
  id: string;
  name: string;
  color: string;
  accountId: string;
  account?: {
    label: string;
    emailAddress: string;
  };
}

interface CalendarEventItem {
  id: string;
  calendarId: string;
  uid: string;
  summary: string;
  description?: string | null;
  location?: string | null;
  startDate: string;
  endDate: string;
  isAllDay: boolean;
  timezone?: string | null;
  rrule?: string | null;
  rawIcs?: string | null;
  calendar?: {
    id: string;
    name: string;
    color: string;
  };
}

interface CalendarViewProps {
  onRefreshTrigger?: () => void;
  initialDate?: Date | null;
  initialEventId?: string | null;
  onInitialEventOpened?: () => void;
  initialViewMode?: "month" | "week" | "day" | "agenda";
  onViewModeChange?: (mode: "month" | "week" | "day" | "agenda") => void;
  onEventSelected?: (eventId: string | null) => void;
}

/** A moment as the date and time inputs write it, in the person's own time zone. */
const inputTime = (date: Date) => format(date, "yyyy-MM-dd'T'HH:mm");
const invitesGuests = (event: CalendarEventItem) => /^ATTENDEE/m.test(event.rawIcs ?? "");
const nextHour = () => {
  const at = new Date();
  at.setHours(at.getHours() + 1, 0, 0, 0);
  return at;
};
/** Half a year on either side, so that paging through months keeps finding events. */
const rangeAround = (date: Date) => ({ start: startOfMonth(subMonths(date, 3)), end: endOfMonth(addMonths(date, 6)) });

export function CalendarView({
  onRefreshTrigger,
  initialDate,
  initialEventId,
  onInitialEventOpened,
  initialViewMode,
  onViewModeChange,
  onEventSelected,
}: CalendarViewProps) {
  const [currentDate, setCurrentDate] = useState<Date>(initialDate || new Date());
  const [viewMode, setViewMode] = useState<"month" | "week" | "day" | "agenda">(
    initialViewMode || "month",
  );
  const [calendars, setCalendars] = useState<CalendarItem[]>([]);
  const [events, setEvents] = useState<CalendarEventItem[]>([]);
  const consumedInitialEventIdRef = useRef<string | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [isSyncing, setIsSyncing] = useState<boolean>(false);
  const [selectedEvent, setSelectedEvent] = useState<CalendarEventItem | null>(null);
  const [isCreateModalOpen, setIsCreateModalOpen] = useState<boolean>(false);

  const [selectedCalendarIds, setSelectedCalendarIds] = useState<string[]>([]);

  // Form state for creating event
  const [newEventSummary, setNewEventSummary] = useState<string>("");
  const [newEventCalendarId, setNewEventCalendarId] = useState<string>("");
  const [newEventStartDate, setNewEventStartDate] = useState<string>(
    () => inputTime(nextHour())
  );
  const [newEventEndDate, setNewEventEndDate] = useState<string>(
    () => inputTime(new Date(nextHour().getTime() + 3600000))
  );
  /** Set while the form changes an existing event instead of making one. */
  const [editing, setEditing] = useState<CalendarEventItem | null>(null);
  const [newEventIsAllDay, setNewEventIsAllDay] = useState<boolean>(false);
  const [newEventLocation, setNewEventLocation] = useState<string>("");
  const [newEventDescription, setNewEventDescription] = useState<string>("");
  const [newEventGuests, setNewEventGuests] = useState<string[]>([]);
  const [guestInputText, setGuestInputText] = useState<string>("");
  const [newEventSendInvites, setNewEventSendInvites] = useState<boolean>(true);
  const [newEventMeetingLink, setNewEventMeetingLink] = useState<string>("");
  const [newEventRrule, setNewEventRrule] = useState<string>("");
  const [isSaving, setIsSaving] = useState<boolean>(false);

  // Import Calendar (.ics) state
  const [isImportModalOpen, setIsImportModalOpen] = useState<boolean>(false);
  const [importCalendarId, setImportCalendarId] = useState<string>("");
  const [importFile, setImportFile] = useState<File | null>(null);
  const [importFileContent, setImportFileContent] = useState<string>("");
  const [isImporting, setIsImporting] = useState<boolean>(false);
  const [importStatus, setImportStatus] = useState<{
    success: boolean;
    message: string;
  } | null>(null);

  const displayEvents = useMemo(() => {
    if (selectedCalendarIds.length === 0) return events;
    return events.filter((ev) => selectedCalendarIds.includes(ev.calendarId));
  }, [events, selectedCalendarIds]);

  const calendarColorMap = useMemo(() => {
    const map: Record<string, string> = {};
    const used = new Set<string>();

    calendars.forEach((cal, idx) => {
      let color = cal.color;
      if (!color || color === "#3b82f6" || used.has(color)) {
        for (const candidate of CALENDAR_PALETTE) {
          if (!used.has(candidate)) {
            color = candidate;
            break;
          }
        }
        if (!color || used.has(color)) {
          color = CALENDAR_PALETTE[idx % CALENDAR_PALETTE.length];
        }
      }
      used.add(color);
      map[cal.id] = color;
    });

    return map;
  }, [calendars]);

  const getCalColor = (calId?: string, fallback?: string): string => {
    if (calId && calendarColorMap[calId]) return calendarColorMap[calId];
    return fallback && fallback !== "#3b82f6" ? fallback : CALENDAR_PALETTE[0];
  };

  const loadedRange = useRef(rangeAround(currentDate));
  const fetchCalendarData = async (quiet = false) => {
    const { start, end } = loadedRange.current;
    try {
      if (!quiet) setIsLoading(true);
      const res = await fetch(`/api/calendar?start=${start.toISOString()}&end=${end.toISOString()}`);
      if (res.ok) {
        const data = await res.json();
        const incomingCals = data.calendars || [];
        setCalendars(incomingCals);
        setEvents(data.events || []);
        if (incomingCals.length > 0) {
          setNewEventCalendarId((prev) => {
            if (prev && incomingCals.some((c: any) => c.id === prev)) {
              return prev;
            }
            return incomingCals[0].id;
          });
          setImportCalendarId((prev) => {
            if (prev && incomingCals.some((c: any) => c.id === prev)) {
              return prev;
            }
            return incomingCals[0].id;
          });
        }
      }
    } catch (err) {
      console.error("Failed to load calendars:", err);
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    fetchCalendarData();
  }, []);

  useEffect(() => {
    const { start, end } = loadedRange.current;
    if (subMonths(currentDate, 1) >= start && addMonths(currentDate, 1) <= end) return;
    loadedRange.current = rangeAround(currentDate);
    fetchCalendarData(true);
  }, [currentDate]);

  useEffect(() => {
    if (initialViewMode && initialViewMode !== viewMode) {
      setViewMode(initialViewMode);
    }
  }, [initialViewMode]);

  const handleViewModeChange = (mode: "month" | "week" | "day" | "agenda") => {
    setViewMode(mode);
    onViewModeChange?.(mode);
  };

  const handleSelectEvent = (ev: CalendarEventItem) => {
    setSelectedEvent(ev);
    onEventSelected?.(ev.id);
  };

  const handleCloseEvent = () => {
    setSelectedEvent(null);
    onEventSelected?.(null);
  };

  useEffect(() => {
    if (initialDate) {
      setCurrentDate(initialDate);
    }
  }, [initialDate]);

  useEffect(() => {
    if (!initialEventId) {
      consumedInitialEventIdRef.current = null;
      return;
    }
    if (
      !shouldOpenCalendarNotification(
        initialEventId,
        consumedInitialEventIdRef.current,
      )
    ) {
      return;
    }
    const event = events.find((candidate) => candidate.id === initialEventId);
    if (event) {
      consumedInitialEventIdRef.current = initialEventId;
      setSelectedEvent(event);
      onEventSelected?.(event.id);
      setCurrentDate(eventStart(event));
      onInitialEventOpened?.();
      return;
    }

    // Direct load for event if not present in current events list
    fetch(`/api/calendar/${initialEventId}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data?.event) {
          consumedInitialEventIdRef.current = initialEventId;
          setSelectedEvent(data.event);
          onEventSelected?.(data.event.id);
          setCurrentDate(eventStart(data.event));
          onInitialEventOpened?.();
        }
      })
      .catch((err) => console.warn("Failed to load direct event:", err));
  }, [events, initialEventId, onInitialEventOpened, onEventSelected]);

  const handleSync = async () => {
    setIsSyncing(true);
    try {
      await fetch("/api/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ calendarOnly: true }),
      });
      await fetchCalendarData();
      onRefreshTrigger?.();
    } catch (err) {
      console.error("Error syncing calendars:", err);
    } finally {
      setIsSyncing(false);
    }
  };

  const handleAddGuest = (emailToAdd?: string) => {
    const raw = (emailToAdd !== undefined ? emailToAdd : guestInputText)
      .trim()
      .toLowerCase();
    if (!raw) return;
    const parts = raw.split(/[,;\s]+/).filter((p) => p.includes("@"));
    if (parts.length === 0) return;

    setNewEventGuests((prev) => {
      const set = new Set(prev);
      parts.forEach((p) => set.add(p));
      return Array.from(set);
    });
    setGuestInputText("");
  };

  const handleRemoveGuest = (emailToRemove: string) => {
    setNewEventGuests((prev) => prev.filter((g) => g !== emailToRemove));
  };

  const openNewEvent = (start: Date) => {
    if (editing) {
      // Leave nothing of the edited event behind in the new one.
      setEditing(null);
      setNewEventSummary("");
      setNewEventLocation("");
      setNewEventDescription("");
    }
    setNewEventIsAllDay(false);
    setNewEventStartDate(inputTime(start));
    setNewEventEndDate(inputTime(new Date(start.getTime() + 3600000)));
    setIsCreateModalOpen(true);
  };

  const openEditEvent = async (shown: CalendarEventItem) => {
    // One date of a series is a copy; the form changes the event behind it.
    const event = shown.rrule
      ? (await runAction({
          label: "Open event",
          success: null,
          run: () => apiJson<{ event: CalendarEventItem }>(`/api/calendar/${shown.id}`),
        }))?.event
      : shown;
    if (!event) return;
    const start = eventStart(event);
    const end = event.isAllDay ? eventEnd(event) : parseISO(event.endDate);
    setEditing(event);
    setNewEventSummary(event.summary);
    setNewEventLocation(event.location ?? "");
    setNewEventDescription(event.description ?? "");
    setNewEventIsAllDay(event.isAllDay);
    // Whole days get usual hours, in case the event is switched to a timed one.
    setNewEventStartDate(event.isAllDay ? format(start, "yyyy-MM-dd'T'09:00") : inputTime(start));
    setNewEventEndDate(event.isAllDay ? format(end, "yyyy-MM-dd'T'10:00") : inputTime(end));
    handleCloseEvent();
    setIsCreateModalOpen(true);
  };

  /** The end keeps its distance when the start moves. */
  const changeStart = (value: string) => {
    if (!value) return;
    const next = newEventIsAllDay ? `${value}${newEventStartDate.slice(10)}` : value;
    const length = new Date(newEventEndDate).getTime() - new Date(newEventStartDate).getTime();
    setNewEventStartDate(next);
    setNewEventEndDate(inputTime(new Date(new Date(next).getTime() + Math.max(length, 0))));
  };
  const changeEnd = (value: string) => {
    if (value) setNewEventEndDate(newEventIsAllDay ? `${value}${newEventEndDate.slice(10)}` : value);
  };

  const handleCreateEvent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newEventSummary.trim()) return;

    const finalGuests = [...newEventGuests];
    if (guestInputText.trim() && guestInputText.includes("@")) {
      const email = guestInputText.trim().toLowerCase();
      if (!finalGuests.includes(email)) {
        finalGuests.push(email);
      }
    }

    const times = newEventIsAllDay
      ? { startDate: newEventStartDate.slice(0, 10), endDate: newEventEndDate.slice(0, 10) }
      : { startDate: new Date(newEventStartDate).toISOString(), endDate: new Date(newEventEndDate).toISOString() };
    const details = {
      summary: newEventSummary,
      ...times,
      isAllDay: newEventIsAllDay,
      location: newEventLocation,
      description: newEventDescription,
    };
    setIsSaving(true);
    const saved = await runAction({
      label: "Save event",
      success: editing ? "Event changed" : "Event added",
      retryDelaysMs: [],
      run: () =>
        editing
          ? postJson(`/api/calendar/${editing.id}`, details, { method: "PATCH" })
          : postJson("/api/calendar", {
              ...details,
              calendarId: newEventCalendarId,
              guests: finalGuests,
              meetingLink: newEventMeetingLink || undefined,
              sendInvites: newEventSendInvites,
              rrule: newEventRrule || undefined,
            }),
    });
    setIsSaving(false);
    if (saved === undefined) return;
    setIsCreateModalOpen(false);
    setEditing(null);
    setNewEventSummary("");
    setNewEventLocation("");
    setNewEventDescription("");
    setNewEventMeetingLink("");
    setNewEventGuests([]);
    setGuestInputText("");
    setNewEventRrule("");
    await fetchCalendarData(true);
  };

  const handleFileSelect = (file: File) => {
    setImportFile(file);
    setImportStatus(null);
    const reader = new FileReader();
    reader.onload = (e) => {
      const text = e.target?.result as string;
      setImportFileContent(text || "");
    };
    reader.readAsText(file);
  };

  const handleImportSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!importFileContent.trim()) return;

    setIsImporting(true);
    setImportStatus(null);
    try {
      const res = await fetch("/api/calendar/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          calendarId: importCalendarId || newEventCalendarId || calendars[0]?.id,
          icsContent: importFileContent,
        }),
      });

      const data = await res.json();
      if (res.ok && data.success) {
        setImportStatus({
          success: true,
          message: `Successfully imported ${data.count} event(s)!`,
        });
        await fetchCalendarData();
        setTimeout(() => {
          setIsImportModalOpen(false);
          setImportFile(null);
          setImportFileContent("");
          setImportStatus(null);
        }, 1400);
      } else {
        setImportStatus({
          success: false,
          message: data.error || "Failed to import calendar file",
        });
      }
    } catch (err: any) {
      setImportStatus({
        success: false,
        message: err.message || "Failed to import calendar file",
      });
    } finally {
      setIsImporting(false);
    }
  };

  const handleDeleteEvent = async (event: CalendarEventItem, scope: "all" | "occurrence") => {
    const question =
      scope === "occurrence"
        ? `Delete "${event.summary}" on ${format(eventStart(event), "PPP")}? The other dates stay.`
        : event.rrule
          ? `Delete every date of "${event.summary}"?`
          : `Delete "${event.summary}"?`;
    if (!confirm(question)) return;
    const done = await runAction({
      label: "Delete event",
      success: "Event deleted",
      retryDelaysMs: [],
      run: () => apiJson(`/api/calendar/${event.id}?scope=${scope}`, { method: "DELETE" }),
    });
    if (done === undefined) return;
    handleCloseEvent();
    await fetchCalendarData(true);
  };

  // Month navigation days
  const monthDays = useMemo(() => {
    const monthStart = startOfMonth(currentDate);
    const monthEnd = endOfMonth(monthStart);
    const startDate = startOfWeek(monthStart, { weekStartsOn: 1 });
    const endDate = endOfWeek(monthEnd, { weekStartsOn: 1 });
    return eachDayOfInterval({ start: startDate, end: endDate });
  }, [currentDate]);

  // Week navigation days
  const weekDays = useMemo(() => {
    const start = startOfWeek(currentDate, { weekStartsOn: 1 });
    const end = endOfWeek(currentDate, { weekStartsOn: 1 });
    return eachDayOfInterval({ start, end });
  }, [currentDate]);

  const prevPeriod = () => {
    if (viewMode === "month") setCurrentDate(subMonths(currentDate, 1));
    else if (viewMode === "week") setCurrentDate(subDays(currentDate, 7));
    else setCurrentDate(subDays(currentDate, 1));
  };

  const nextPeriod = () => {
    if (viewMode === "month") setCurrentDate(addMonths(currentDate, 1));
    else if (viewMode === "week") setCurrentDate(addDays(currentDate, 7));
    else setCurrentDate(addDays(currentDate, 1));
  };

  return (
    <div className="flex flex-col h-full bg-slate-50 text-slate-800">
      {/* Calendar Top Navigation Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 md:px-6 py-3 bg-white border-b border-slate-200">
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-1">
            <button
              onClick={prevPeriod}
              className="p-1.5 rounded hover:bg-slate-100 text-slate-600 transition-colors"
              title="Previous"
            >
              <ChevronLeft className="w-5 h-5" />
            </button>
            <button
              onClick={nextPeriod}
              className="p-1.5 rounded hover:bg-slate-100 text-slate-600 transition-colors"
              title="Next"
            >
              <ChevronRight className="w-5 h-5" />
            </button>
          </div>

          <h2 className="text-lg font-bold text-slate-900 tracking-tight md:min-w-[200px]">
            {format(currentDate, viewMode === "month" ? "MMMM yyyy" : "MMM d, yyyy")}
          </h2>

          <button
            onClick={() => setCurrentDate(new Date())}
            className="px-2.5 py-1 text-xs font-medium text-slate-600 border border-slate-300 rounded hover:bg-slate-50 transition-colors"
          >
            Today
          </button>
        </div>

        {/* View Switcher & Action buttons */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center bg-slate-100 p-0.5 rounded-lg border border-slate-200 text-xs font-medium">
            <button
              onClick={() => handleViewModeChange("month")}
              className={`px-3 py-1 rounded-md transition-colors ${
                viewMode === "month" ? "bg-white text-slate-900 shadow-sm" : "text-slate-600 hover:text-slate-900"
              }`}
            >
              Month
            </button>
            <button
              onClick={() => handleViewModeChange("week")}
              className={`px-3 py-1 rounded-md transition-colors ${
                viewMode === "week" ? "bg-white text-slate-900 shadow-sm" : "text-slate-600 hover:text-slate-900"
              }`}
            >
              Week
            </button>
            <button
              onClick={() => handleViewModeChange("day")}
              className={`px-3 py-1 rounded-md transition-colors ${
                viewMode === "day" ? "bg-white text-slate-900 shadow-sm" : "text-slate-600 hover:text-slate-900"
              }`}
            >
              Day
            </button>
            <button
              onClick={() => handleViewModeChange("agenda")}
              className={`px-3 py-1 rounded-md transition-colors ${
                viewMode === "agenda" ? "bg-white text-slate-900 shadow-sm" : "text-slate-600 hover:text-slate-900"
              }`}
            >
              Agenda
            </button>
          </div>

          <button
            onClick={handleSync}
            disabled={isSyncing}
            className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors"
            title="Sync CalDAV"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isSyncing ? "animate-spin text-blue-600" : ""}`} />
            <span>Sync</span>
          </button>

          <button
            onClick={() => {
              setImportStatus(null);
              setIsImportModalOpen(true);
            }}
            className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors shadow-2xs"
            title="Import .ics or .ical file"
          >
            <Upload className="w-3.5 h-3.5 text-slate-600" />
            <span>Import .ics</span>
          </button>

          <button
            onClick={() => openNewEvent(nextHour())}
            className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors shadow-sm"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>New Event</span>
          </button>
        </div>
      </div>

      {/* Calendar Filter Pills Bar */}
      {calendars.length > 0 && (
        <div className="px-6 py-2 bg-slate-50/70 border-b border-slate-200 flex items-center gap-1.5 overflow-x-auto text-xs shrink-0">
          <span className="text-slate-400 font-medium text-[11px] shrink-0 mr-1">Calendars:</span>
          {calendars.map((cal) => {
            const isSelected = selectedCalendarIds.length === 0 || selectedCalendarIds.includes(cal.id);
            const accountLabel = cal.account?.label || cal.account?.emailAddress || "Account";
            const isSame = cal.name === accountLabel || cal.name === cal.account?.emailAddress;
            const label = isSame ? accountLabel : `${accountLabel} (${cal.name})`;

            return (
              <button
                key={cal.id}
                type="button"
                onClick={() => {
                  setSelectedCalendarIds((prev) => {
                    if (prev.length === 0) {
                      return [cal.id];
                    }
                    if (prev.includes(cal.id)) {
                      const next = prev.filter((id) => id !== cal.id);
                      return next;
                    } else {
                      return [...prev, cal.id];
                    }
                  });
                }}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium border transition-all ${
                  isSelected
                    ? "bg-white border-slate-300 text-slate-800 shadow-2xs"
                    : "bg-slate-100/70 border-transparent text-slate-400 opacity-60 hover:opacity-100"
                }`}
                title={`Filter events for ${label}`}
              >
                <span
                  className="w-2 h-2 rounded-full shrink-0"
                  style={{ backgroundColor: getCalColor(cal.id, cal.color) }}
                />
                <span className="truncate max-w-[220px]">{label}</span>
              </button>
            );
          })}
          {selectedCalendarIds.length > 0 && (
            <button
              type="button"
              onClick={() => setSelectedCalendarIds([])}
              className="text-[11px] text-blue-600 hover:text-blue-800 font-medium ml-2 shrink-0 cursor-pointer"
            >
              Reset filter
            </button>
          )}
        </div>
      )}

      {/* Main View Area */}
      <div className="flex-1 overflow-auto p-4">
        {isLoading ? (
          <div className="flex flex-col items-center justify-center h-full text-slate-400 gap-2">
            <Loader2 className="w-6 h-6 animate-spin text-blue-600" />
            <span className="text-xs">Loading calendar events...</span>
          </div>
        ) : viewMode === "month" ? (
          /* MONTH GRID */
          <div className="flex flex-col h-full bg-white rounded-xl border border-slate-200 overflow-hidden shadow-sm">
            {/* Weekday names */}
            <div className="grid grid-cols-7 border-b border-slate-200 bg-slate-50 text-center py-2 text-xs font-semibold text-slate-500 uppercase tracking-wider">
              <div>Mon</div>
              <div>Tue</div>
              <div>Wed</div>
              <div>Thu</div>
              <div>Fri</div>
              <div>Sat</div>
              <div>Sun</div>
            </div>

            {/* Month Day Cells */}
            <div className="grid grid-cols-7 flex-1 auto-rows-fr">
              {monthDays.map((day, idx) => {
                const dayEvents = displayEvents.filter((ev) => occursOn(ev, day));
                const inCurrentMonth = isSameMonth(day, currentDate);
                const currentDay = isToday(day);

                return (
                  <div
                    key={idx}
                    onClick={() => {
                      openNewEvent(new Date(day.getFullYear(), day.getMonth(), day.getDate(), 9));
                    }}
                    className={`min-h-[90px] p-1.5 border-b border-r border-slate-100 flex flex-col cursor-pointer transition-colors hover:bg-slate-50/80 ${
                      !inCurrentMonth ? "bg-slate-50/50 text-slate-400" : "bg-white text-slate-800"
                    }`}
                  >
                    <div className="flex items-center justify-between mb-1">
                      <span
                        className={`text-xs font-semibold w-6 h-6 flex items-center justify-center rounded-full ${
                          currentDay
                            ? "bg-blue-600 text-white shadow-sm"
                            : inCurrentMonth
                            ? "text-slate-800"
                            : "text-slate-400"
                        }`}
                      >
                        {format(day, "d")}
                      </span>
                      {dayEvents.length > 0 && (
                        <span className="text-[10px] text-slate-400 font-medium">
                          {dayEvents.length}
                        </span>
                      )}
                    </div>

                    <div className="flex flex-col gap-1 overflow-y-auto max-h-[85px] no-scrollbar">
                      {dayEvents.slice(0, 3).map((ev) => {
                        const calColor = getCalColor(ev.calendarId || ev.calendar?.id, ev.calendar?.color);
                        return (
                          <div
                            key={ev.id}
                            onClick={(e) => {
                              e.stopPropagation();
                              handleSelectEvent(ev);
                            }}
                            style={{ borderLeftColor: calColor }}
                            className="px-1.5 py-0.5 text-[11px] rounded bg-slate-100 hover:bg-slate-200 border-l-[3px] truncate font-medium text-slate-700 shadow-2xs"
                          >
                            <span className="font-semibold text-slate-900 mr-1">
                              {ev.isAllDay ? "All Day" : format(parseISO(ev.startDate), "HH:mm")}
                            </span>
                            {ev.summary}
                          </div>
                        );
                      })}
                      {dayEvents.length > 3 && (
                        <span className="text-[10px] text-slate-400 font-medium px-1">
                          +{dayEvents.length - 3} more
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        ) : viewMode === "week" ? (
          /* WEEK VIEW */
          <div className="flex flex-col h-full bg-white rounded-xl border border-slate-200 overflow-hidden shadow-sm">
            <div className="grid grid-cols-7 border-b border-slate-200 bg-slate-50 py-2.5 text-center">
              {weekDays.map((day, idx) => (
                <div key={idx} className="flex flex-col items-center">
                  <span className="text-xs uppercase text-slate-500 font-semibold">
                    {format(day, "EEE")}
                  </span>
                  <span
                    className={`text-sm font-bold mt-0.5 w-7 h-7 flex items-center justify-center rounded-full ${
                      isToday(day) ? "bg-blue-600 text-white" : "text-slate-800"
                    }`}
                  >
                    {format(day, "d")}
                  </span>
                </div>
              ))}
            </div>

            <div className="grid grid-cols-7 flex-1 divide-x divide-slate-100 p-2 overflow-y-auto">
              {weekDays.map((day, idx) => {
                const dayEvents = displayEvents.filter((ev) => occursOn(ev, day));
                return (
                  <div key={idx} className="flex flex-col gap-1.5 min-h-[300px] px-1">
                    {dayEvents.map((ev) => (
                      <div
                        key={ev.id}
                        onClick={() => handleSelectEvent(ev)}
                        style={{ borderLeftColor: getCalColor(ev.calendarId || ev.calendar?.id, ev.calendar?.color) }}
                        className="p-2 text-xs rounded bg-slate-50 hover:bg-slate-100 border border-slate-200 border-l-4 cursor-pointer shadow-xs transition-shadow"
                      >
                        {(() => {
                          const timeInfo = formatTimeDual(
                            ev.startDate,
                            ev.endDate,
                            ev.timezone,
                            undefined,
                            ev.isAllDay
                          );
                          return (
                            <div className="text-[10px] font-bold text-slate-500">
                              <div>{timeInfo.localDisplay}</div>
                              {timeInfo.hasDifferentTimezone && timeInfo.originalDisplay && (
                                <div className="text-[9px] text-indigo-600 font-medium truncate mt-0.5" title={timeInfo.originalDisplay}>
                                  {timeInfo.originalDisplay}
                                </div>
                              )}
                            </div>
                          );
                        })()}
                        <div className="font-semibold text-slate-900 mt-0.5">{ev.summary}</div>
                        {ev.location && (
                          <div className="text-[10px] text-slate-500 flex items-center gap-1 mt-1 truncate">
                            <MapPin className="w-3 h-3 text-slate-400 shrink-0" />
                            <span>{ev.location}</span>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                );
              })}
            </div>
          </div>
        ) : viewMode === "day" ? (
          /* DAY VIEW */
          <div className="bg-white rounded-xl border border-slate-200 p-6 max-w-3xl mx-auto shadow-sm">
            <div className="flex items-center justify-between pb-4 border-b border-slate-100 mb-4">
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  {format(currentDate, "EEEE, MMMM d, yyyy")}
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  {isToday(currentDate) ? "Today's schedule" : "Scheduled events"}
                </p>
              </div>
              {isToday(currentDate) && (
                <span className="px-2.5 py-1 text-xs font-semibold text-blue-700 bg-blue-50 border border-blue-200 rounded-full">
                  Today
                </span>
              )}
            </div>

            {(() => {
              const dayEvents = displayEvents.filter((ev) => occursOn(ev, currentDate));
              if (dayEvents.length === 0) {
                return (
                  <div className="py-16 text-center text-slate-400 text-xs">
                    No events scheduled for this day. Click &quot;New Event&quot; to create one.
                  </div>
                );
              }
              return (
                <div className="space-y-3">
                  {dayEvents.map((ev) => (
                    <div
                      key={ev.id}
                      onClick={() => handleSelectEvent(ev)}
                      style={{ borderLeftColor: getCalColor(ev.calendarId || ev.calendar?.id, ev.calendar?.color) }}
                      className="p-4 rounded-lg bg-slate-50/70 hover:bg-slate-100/80 border border-slate-200 border-l-4 cursor-pointer transition-all shadow-2xs"
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex-1 min-w-0">
                          {(() => {
                            const timeInfo = formatTimeDual(
                              ev.startDate,
                              ev.endDate,
                              ev.timezone,
                              undefined,
                              ev.isAllDay
                            );
                            return (
                              <div className="flex items-center gap-2 text-xs font-semibold text-slate-700 mb-1 flex-wrap">
                                <Clock className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                                <span>{timeInfo.localDisplay}</span>
                                {timeInfo.userTzAbbr && (
                                  <span className="text-[10px] text-slate-400 font-normal">
                                    ({timeInfo.userTzAbbr})
                                  </span>
                                )}
                                {timeInfo.hasDifferentTimezone && timeInfo.originalDisplay && (
                                  <span className="text-[11px] text-indigo-700 bg-indigo-50 border border-indigo-200/80 px-2 py-0.5 rounded-md font-medium">
                                    {timeInfo.originalDisplay}
                                  </span>
                                )}
                              </div>
                            );
                          })()}
                          <h4 className="text-sm font-bold text-slate-900">{ev.summary}</h4>
                          {ev.location && (
                            <div className="flex items-center gap-1.5 text-xs text-slate-500 mt-1.5 truncate">
                              <MapPin className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                              <span>{ev.location}</span>
                            </div>
                          )}
                          {ev.description && (
                            <p className="text-xs text-slate-600 mt-2 line-clamp-2">
                              {ev.description.replace(/<[^>]*>?/gm, "")}
                            </p>
                          )}
                        </div>
                        <span className="text-[11px] font-medium text-slate-500 px-2 py-1 bg-white border border-slate-200 rounded shrink-0">
                          {ev.calendar?.name || "Calendar"}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              );
            })()}
          </div>
        ) : (
          /* AGENDA VIEW */
          <div className="bg-white rounded-xl border border-slate-200 p-6 max-w-3xl mx-auto shadow-sm">
            <div className="flex items-center justify-between pb-4 border-b border-slate-100 mb-4">
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  Upcoming Agenda
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Events from {format(currentDate, "MMMM d, yyyy")}
                </p>
              </div>
            </div>
            {(() => {
              const agendaEvents = displayEvents.filter((ev) => eventEnd(ev) >= startOfDay(currentDate));
              if (agendaEvents.length === 0) {
                return (
                  <div className="py-16 text-center text-slate-400 text-xs">
                    No upcoming events found.
                  </div>
                );
              }
              return (
                <div className="divide-y divide-slate-100">
                  {agendaEvents.map((ev) => (
                    <div
                      key={ev.id}
                      onClick={() => handleSelectEvent(ev)}
                      className="py-3.5 px-3 flex items-start justify-between hover:bg-slate-50/80 rounded-lg cursor-pointer transition-colors"
                    >
                      <div className="flex items-start gap-3">
                        <div
                          className="w-3 h-3 rounded-full mt-1 shrink-0"
                          style={{ backgroundColor: getCalColor(ev.calendarId || ev.calendar?.id, ev.calendar?.color) }}
                        />
                        <div>
                          <h4 className="text-sm font-semibold text-slate-900">{ev.summary}</h4>
                          {(() => {
                            const timeInfo = formatTimeDual(
                              ev.startDate,
                              ev.endDate,
                              ev.timezone,
                              undefined,
                              ev.isAllDay
                            );
                            return (
                              <div className="flex items-center gap-2 text-xs text-slate-500 mt-1 flex-wrap">
                                <span className="flex items-center gap-1 font-medium text-slate-700">
                                  <Clock className="w-3.5 h-3.5 text-slate-400" />
                                  {format(eventStart(ev), "EEE, MMM d")} · {timeInfo.localDisplay}
                                </span>
                                {timeInfo.userTzAbbr && (
                                  <span className="text-[10px] text-slate-400">
                                    ({timeInfo.userTzAbbr})
                                  </span>
                                )}
                                {timeInfo.hasDifferentTimezone && timeInfo.originalDisplay && (
                                  <span className="text-[10px] text-indigo-700 bg-indigo-50 border border-indigo-200/80 px-1.5 py-0.5 rounded font-medium">
                                    {timeInfo.originalDisplay}
                                  </span>
                                )}
                              </div>
                            );
                          })()}
                          {ev.location && (
                            <div className="flex items-center gap-1 text-xs text-slate-500 mt-1 truncate">
                              <MapPin className="w-3.5 h-3.5 text-slate-400" />
                              <span>{ev.location}</span>
                            </div>
                          )}
                          {ev.description && (
                            <p className="text-xs text-slate-600 mt-1.5 line-clamp-2">
                              {ev.description.replace(/<[^>]*>?/gm, "")}
                            </p>
                          )}
                        </div>
                      </div>
                      <span className="text-[11px] font-medium text-slate-500 px-2 py-1 bg-slate-100 rounded shrink-0">
                        {ev.calendar?.name || "Calendar"}
                      </span>
                    </div>
                  ))}
                </div>
              );
            })()}
          </div>
        )}
      </div>

      {/* EVENT DETAIL MODAL */}
      {selectedEvent && (() => {
        const combined = `${selectedEvent.location || ""} ${selectedEvent.description || ""} ${selectedEvent.summary || ""}`;
        let meeting: { type: string; url: string; color: string } | null = null;
        const meetMatch = combined.match(/https:\/\/meet\.google\.com\/[a-z0-9-]+/i);
        if (meetMatch) {
          meeting = { type: "Google Meet", url: meetMatch[0], color: "bg-emerald-600 hover:bg-emerald-700 text-white" };
        } else {
          const zoomMatch =
            combined.match(/https:\/\/(?:[a-zA-Z0-9-]+\.)?zoom\.us\/(?:j|my)\/[a-zA-Z0-9?=_&.-]+/i) ||
            combined.match(/https:\/\/(?:[a-zA-Z0-9-]+\.)?zoom\.us\/[a-zA-Z0-9?=_&.-]+/i);
          if (zoomMatch) {
            meeting = { type: "Zoom", url: zoomMatch[0], color: "bg-blue-600 hover:bg-blue-700 text-white" };
          } else {
            const teamsMatch = combined.match(/https:\/\/teams\.microsoft\.com\/l\/meetup-join\/[^\s"'>]+/i);
            if (teamsMatch) {
              meeting = { type: "Microsoft Teams", url: teamsMatch[0], color: "bg-indigo-600 hover:bg-indigo-700 text-white" };
            } else {
              const webexMatch = combined.match(/https:\/\/[a-zA-Z0-9-]+\.webex\.com\/[^\s"'>]+/i);
              if (webexMatch) {
                meeting = { type: "Webex", url: webexMatch[0], color: "bg-teal-600 hover:bg-teal-700 text-white" };
              }
            }
          }
        }

        // Extract attendee emails mentioned in description or location
        const emailMatches = Array.from(new Set(combined.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g) || []));

        const renderWithLinks = (text: string) => {
          if (!text) return null;
          const urlRegex = /(https?:\/\/[^\s<]+[^<.,:;"')\]\s])/g;
          const parts = text.split(urlRegex);
          return parts.map((part, index) => {
            if (part.match(urlRegex)) {
              return (
                <a
                  key={index}
                  href={part}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-blue-600 hover:underline break-all inline-flex items-center gap-0.5 font-medium"
                >
                  {part}
                  <ExternalLink className="w-2.5 h-2.5 inline shrink-0 opacity-70" />
                </a>
              );
            }
            return <span key={index}>{part}</span>;
          });
        };

        return (
          <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
            <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 max-w-lg w-full p-6 overflow-hidden animate-in fade-in-50 zoom-in-95 max-h-[90vh] flex flex-col">
              {/* Header */}
              <div className="flex items-start justify-between pb-3 border-b border-slate-100 shrink-0">
                <div className="flex items-center gap-2">
                  <div
                    className="w-3.5 h-3.5 rounded-full ring-2 ring-white shadow-xs"
                    style={{ backgroundColor: getCalColor(selectedEvent.calendarId || selectedEvent.calendar?.id, selectedEvent.calendar?.color) }}
                  />
                  <span className="text-xs font-semibold text-slate-700">
                    {selectedEvent.calendar?.name || "Calendar"}
                  </span>
                </div>
                <button
                  onClick={handleCloseEvent}
                  className="p-1 text-slate-400 hover:text-slate-600 rounded-lg hover:bg-slate-100 transition-colors"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {/* Scrollable Content */}
              <div className="overflow-y-auto py-4 space-y-4 text-xs text-slate-600 flex-1 pr-1">
                <div>
                  <h3 className="text-lg font-bold text-slate-900 leading-snug">
                    {selectedEvent.summary}
                  </h3>
                  <div className="flex items-start gap-2.5 mt-2.5 text-slate-600">
                    <Clock className="w-4 h-4 text-slate-400 shrink-0 mt-0.5" />
                    <div>
                      <div className="font-semibold text-slate-900 text-sm">
                        {selectedEvent.isAllDay
                          ? `All Day · ${format(eventStart(selectedEvent), "PPPP")}${
                              occursOn(selectedEvent, addDays(eventStart(selectedEvent), 1)) ? ` – ${format(eventEnd(selectedEvent), "PPPP")}` : ""
                            }`
                          : `${format(parseISO(selectedEvent.startDate), "PPPP · HH:mm")} - ${format(
                              parseISO(selectedEvent.endDate),
                              occursOn(selectedEvent, addDays(eventStart(selectedEvent), 1)) ? "PPPP · HH:mm" : "HH:mm"
                            )}`}
                      </div>
                      {(() => {
                        const modalDual = formatTimeDual(
                          selectedEvent.startDate,
                          selectedEvent.endDate,
                          selectedEvent.timezone,
                          undefined,
                          selectedEvent.isAllDay
                        );
                        return (
                          <div className="flex flex-col gap-1 mt-1 text-xs">
                            <span className="text-slate-500">
                              Your device timezone: <strong className="text-slate-700">{modalDual.userTzAbbr || "Local"}</strong>
                            </span>
                            {modalDual.hasDifferentTimezone && modalDual.originalDisplay && (
                              <div className="text-xs text-indigo-700 font-medium flex items-center gap-1.5 bg-indigo-50/90 border border-indigo-200 px-2 py-1 rounded-md mt-0.5">
                                <span>Event scheduled in:</span>
                                <strong className="text-indigo-900">{modalDual.originalDisplay}</strong>
                              </div>
                            )}
                          </div>
                        );
                      })()}
                    </div>
                  </div>
                </div>

                {/* Prominent Video Meeting Button */}
                {meeting && (
                  <div className="pt-1">
                    <a
                      href={meeting.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className={`flex items-center justify-center gap-2.5 w-full py-2.5 px-4 rounded-xl font-semibold text-xs transition-all shadow-sm ${meeting.color}`}
                    >
                      <Video className="w-4 h-4" />
                      <span>Join with {meeting.type}</span>
                      <ExternalLink className="w-3.5 h-3.5 opacity-80" />
                    </a>
                    <div className="mt-1 text-[11px] text-slate-400 text-center truncate">
                      {meeting.url}
                    </div>
                  </div>
                )}

                {/* Location */}
                {selectedEvent.location && (
                  <div className="flex items-start gap-2.5 p-2.5 bg-slate-50 rounded-xl border border-slate-100">
                    <MapPin className="w-4 h-4 text-slate-500 shrink-0 mt-0.5" />
                    <div className="break-words font-medium text-slate-800">
                      {renderWithLinks(selectedEvent.location)}
                    </div>
                  </div>
                )}

                {/* Attendees */}
                {emailMatches.length > 0 && (
                  <div className="p-3 bg-slate-50 rounded-xl border border-slate-100 space-y-2">
                    <div className="flex items-center gap-1.5 font-semibold text-slate-700 text-[11px]">
                      <Users className="w-3.5 h-3.5 text-slate-500" />
                      <span>Participants / Attendees ({emailMatches.length})</span>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {emailMatches.map((email, idx) => (
                        <span
                          key={idx}
                          className="px-2 py-0.5 bg-white border border-slate-200 rounded-md text-[11px] text-slate-700 shadow-2xs font-mono"
                        >
                          {email}
                        </span>
                      ))}
                    </div>
                  </div>
                )}

                {/* Description with full clickable links */}
                {selectedEvent.description && (
                  <div className="pt-2 border-t border-slate-100 space-y-1.5">
                    <span className="font-semibold text-slate-700 text-[11px]">Description</span>
                    <div className="p-3 bg-slate-50 rounded-xl border border-slate-100 text-slate-700 whitespace-pre-wrap leading-relaxed text-xs">
                      {renderWithLinks(selectedEvent.description)}
                    </div>
                  </div>
                )}
              </div>

              {/* Footer */}
              <div className="flex items-center justify-between pt-3 border-t border-slate-100 shrink-0">
                <div className="flex flex-wrap gap-1">
                  {(selectedEvent.rrule
                    ? ([["occurrence", "Delete this date"], ["all", "Delete all dates"]] as const)
                    : ([["all", "Delete"]] as const)
                  ).map(([scope, label]) => (
                    <button
                      key={scope}
                      onClick={() => handleDeleteEvent(selectedEvent, scope)}
                      className="flex items-center gap-1.5 text-xs text-red-600 hover:text-red-700 font-medium px-2 py-1.5 rounded-lg hover:bg-red-50 transition-colors"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>{label}</span>
                    </button>
                  ))}
                </div>
                <button
                  onClick={() => void openEditEvent(selectedEvent)}
                  className="ml-auto mr-2 px-4 py-1.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors"
                >
                  Edit
                </button>

                <button
                  onClick={handleCloseEvent}
                  className="px-4 py-1.5 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors"
                >
                  Done
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* CREATE EVENT MODAL (GMAIL PARITY) */}
      {isCreateModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/40 backdrop-blur-xs flex items-center justify-center p-4">
          <form
            onSubmit={handleCreateEvent}
            className="bg-white rounded-xl shadow-2xl border border-slate-200 max-w-lg w-full max-h-[90vh] flex flex-col overflow-hidden animate-in fade-in-50 zoom-in-95"
          >
            {/* Header */}
            <div className="flex items-center justify-between px-5 py-3.5 border-b border-slate-100 bg-slate-50/50">
              <div className="flex items-center gap-2">
                <div className="w-7 h-7 rounded-lg bg-blue-600/10 text-blue-600 flex items-center justify-center font-bold">
                  <CalendarIcon className="w-4 h-4" />
                </div>
                <h3 className="text-sm font-bold text-slate-900">
                  {editing ? "Edit Event" : "Create New Event"}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setIsCreateModalOpen(false)}
                className="p-1 text-slate-400 hover:text-slate-600 rounded-lg hover:bg-slate-100 transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Scrollable Form Body */}
            <div className="p-5 overflow-y-auto space-y-4 text-xs flex-1">
              {/* Title */}
              <div>
                <input
                  type="text"
                  required
                  value={newEventSummary}
                  onChange={(e) => setNewEventSummary(e.target.value)}
                  placeholder="Add title and event name *"
                  className="w-full px-3 py-2 border-b-2 border-slate-200 text-base font-bold text-slate-900 placeholder-slate-400 focus:outline-none focus:border-blue-600 bg-transparent transition-colors"
                />
              </div>

              {editing && (editing.rrule || invitesGuests(editing)) && (
                <p className="text-xs text-pretty text-slate-600 bg-slate-50 border border-slate-200 rounded-lg p-2.5">
                  {editing.rrule ? "Changes apply to every date of this repeating event. " : ""}
                  {invitesGuests(editing) ? "Guests are not told about changes." : ""}
                </p>
              )}

              {/* Calendar Account */}
              {!editing && calendars.length > 0 && (
                <div>
                  <label className="block text-slate-600 font-semibold mb-1">
                    Calendar Account *
                  </label>
                  <select
                    value={newEventCalendarId}
                    onChange={(e) => setNewEventCalendarId(e.target.value)}
                    className="w-full px-3 py-1.5 border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white font-medium"
                  >
                    {calendars.map((cal) => {
                      const accountLabel =
                        cal.account?.label ||
                        cal.account?.emailAddress ||
                        "Account";
                      const isSame =
                        cal.name === accountLabel ||
                        cal.name === cal.account?.emailAddress;
                      const label = isSame
                        ? accountLabel
                        : `${accountLabel} (${cal.name})`;

                      return (
                        <option key={cal.id} value={cal.id}>
                          {label}
                        </option>
                      );
                    })}
                  </select>
                </div>
              )}

              {/* Date & Time Grid */}
              <div className="space-y-2 bg-slate-50/70 p-3 rounded-xl border border-slate-200/80">
                <div className="grid sm:grid-cols-2 gap-2.5">
                  <div>
                    <label className="block text-slate-600 font-semibold mb-1">
                      Start *
                    </label>
                    <input
                      type={newEventIsAllDay ? "date" : "datetime-local"}
                      required
                      value={
                        newEventIsAllDay
                          ? newEventStartDate.slice(0, 10)
                          : newEventStartDate
                      }
                      onChange={(e) => changeStart(e.target.value)}
                      className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-600 font-semibold mb-1">
                      End *
                    </label>
                    <input
                      type={newEventIsAllDay ? "date" : "datetime-local"}
                      required
                      value={
                        newEventIsAllDay
                          ? newEventEndDate.slice(0, 10)
                          : newEventEndDate
                      }
                      min={newEventIsAllDay ? newEventStartDate.slice(0, 10) : newEventStartDate}
                      onChange={(e) => changeEnd(e.target.value)}
                      className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white"
                    />
                  </div>
                </div>

                <div className="flex items-center justify-between pt-1">
                  <label className="flex items-center gap-2 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      id="allDayCheckbox"
                      checked={newEventIsAllDay}
                      onChange={(e) => setNewEventIsAllDay(e.target.checked)}
                      className="rounded text-blue-600 focus:ring-blue-500 w-3.5 h-3.5"
                    />
                    <span className="text-slate-700 font-medium text-xs">
                      All-day event
                    </span>
                  </label>

                  {/* Recurrence Dropdown */}
                  <div hidden={Boolean(editing)} className="flex items-center gap-1.5 [&[hidden]]:hidden">
                    <Repeat className="w-3.5 h-3.5 text-slate-500" />
                    <select
                      value={newEventRrule}
                      onChange={(e) => setNewEventRrule(e.target.value)}
                      className="px-2 py-1 bg-white border border-slate-300 rounded-lg text-[11px] text-slate-700 font-medium focus:outline-none focus:ring-2 focus:ring-blue-500"
                    >
                      <option value="">Does not repeat</option>
                      <option value="FREQ=DAILY">Daily</option>
                      <option value="FREQ=WEEKLY">
                        Weekly on{" "}
                        {(() => {
                          try {
                            return format(new Date(newEventStartDate), "EEEE");
                          } catch {
                            return "same day";
                          }
                        })()}
                      </option>
                      <option value="FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR">
                        Every weekday (Mon–Fri)
                      </option>
                      <option value="FREQ=MONTHLY">Monthly</option>
                    </select>
                  </div>
                </div>
              </div>

              {/* Guests / Attendees */}
              <div hidden={Boolean(editing)} className="space-y-1.5">
                <label className="flex items-center justify-between text-slate-600 font-semibold">
                  <span className="flex items-center gap-1.5">
                    <Users className="w-3.5 h-3.5 text-slate-500" />
                    <span>Guests / Attendees</span>
                  </span>
                  {newEventGuests.length > 0 && (
                    <span className="text-[11px] font-normal text-slate-400">
                      {newEventGuests.length} guest{newEventGuests.length > 1 ? "s" : ""}
                    </span>
                  )}
                </label>

                <div className="flex gap-1.5">
                  <div className="relative flex-1">
                    <Mail className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2.5 pointer-events-none" />
                    <input
                      type="text"
                      value={guestInputText}
                      onChange={(e) => setGuestInputText(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === ",") {
                          e.preventDefault();
                          handleAddGuest();
                        }
                      }}
                      placeholder="Add guest email (e.g. colleague@example.com)..."
                      className="w-full pl-8 pr-3 py-1.5 border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => handleAddGuest()}
                    className="px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold rounded-lg transition-colors shrink-0"
                  >
                    Add
                  </button>
                </div>

                {newEventGuests.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    {newEventGuests.map((email) => (
                      <span
                        key={email}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-blue-50 text-blue-700 border border-blue-200 text-[11px] font-medium"
                      >
                        <span>{email}</span>
                        <button
                          type="button"
                          onClick={() => handleRemoveGuest(email)}
                          className="hover:text-blue-900 p-0.5 rounded-full hover:bg-blue-100"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </span>
                    ))}
                  </div>
                )}

                {newEventGuests.length > 0 && (
                  <label className="flex items-center gap-2 pt-1 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={newEventSendInvites}
                      onChange={(e) => setNewEventSendInvites(e.target.checked)}
                      className="rounded text-blue-600 focus:ring-blue-500 w-3.5 h-3.5"
                    />
                    <span className="text-[11px] text-slate-600">
                      Send email invitations with calendar RSVP to guests
                    </span>
                  </label>
                )}
              </div>

              {/* Video Conferencing */}
              <div hidden={Boolean(editing)} className="space-y-1.5">
                <label className="flex items-center justify-between text-slate-600 font-semibold">
                  <span className="flex items-center gap-1.5">
                    <Video className="w-3.5 h-3.5 text-blue-600" />
                    <span>Video Conferencing</span>
                  </span>
                  {!newEventMeetingLink && (
                    <a
                      href="https://meet.google.com/new"
                      target="_blank"
                      rel="noreferrer"
                      title="Google makes a new meeting. Copy its link into the field."
                      className="text-[11px] font-semibold text-blue-600 hover:text-blue-700 hover:underline inline-flex items-center gap-1"
                    >
                      <Plus className="w-3 h-3" aria-hidden="true" /> Create in Google Meet
                    </a>
                  )}
                </label>
                <div className="relative">
                  <Video className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2.5 pointer-events-none" />
                  <input
                    type="text"
                    value={newEventMeetingLink}
                    onChange={(e) => setNewEventMeetingLink(e.target.value)}
                    placeholder="Paste a Meet, Zoom or Teams link"
                    className="w-full pl-8 pr-3 py-1.5 border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>
              </div>

              {/* Location */}
              <div>
                <label className="block text-slate-600 font-semibold mb-1">
                  Location
                </label>
                <div className="relative">
                  <MapPin className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2.5 pointer-events-none" />
                  <input
                    type="text"
                    value={newEventLocation}
                    onChange={(e) => setNewEventLocation(e.target.value)}
                    placeholder="Conference room, office, or address"
                    className="w-full pl-8 pr-3 py-1.5 border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>
              </div>

              {/* Description */}
              <div>
                <label className="block text-slate-600 font-semibold mb-1">
                  Description / Notes
                </label>
                <textarea
                  rows={3}
                  value={newEventDescription}
                  onChange={(e) => setNewEventDescription(e.target.value)}
                  placeholder="Agenda, notes, dial-in info..."
                  className="w-full px-3 py-1.5 border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500 resize-none leading-relaxed"
                />
              </div>
            </div>

            {/* Modal Actions */}
            <div className="flex items-center justify-between px-5 py-3 border-t border-slate-100 bg-slate-50/50">
              <button
                type="button"
                onClick={() => setIsCreateModalOpen(false)}
                className="px-3.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-200/60 rounded-lg transition-colors"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={isSaving}
                className="flex items-center gap-1.5 px-4 py-1.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors shadow-sm disabled:opacity-50"
              >
                {isSaving ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Check className="w-3.5 h-3.5" />
                )}
                <span>
                  {!editing && newEventGuests.length > 0 && newEventSendInvites
                    ? "Save & Send Invites"
                    : "Save Event"}
                </span>
              </button>
            </div>
          </form>
        </div>
      )}

      {/* IMPORT CALENDAR FILE (.ICS) MODAL */}
      {isImportModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/40 backdrop-blur-xs flex items-center justify-center p-4">
          <form
            onSubmit={handleImportSubmit}
            className="bg-white rounded-xl shadow-2xl border border-slate-200 max-w-md w-full overflow-hidden animate-in fade-in-50 zoom-in-95"
          >
            {/* Header */}
            <div className="flex items-center justify-between px-5 py-3.5 border-b border-slate-100 bg-slate-50/50">
              <div className="flex items-center gap-2">
                <div className="w-7 h-7 rounded-lg bg-blue-600/10 text-blue-600 flex items-center justify-center font-bold">
                  <Upload className="w-4 h-4" />
                </div>
                <h3 className="text-sm font-bold text-slate-900">
                  Import Calendar (.ics)
                </h3>
              </div>
              <button
                type="button"
                onClick={() => {
                  setIsImportModalOpen(false);
                  setImportFile(null);
                  setImportFileContent("");
                  setImportStatus(null);
                }}
                className="p-1 text-slate-400 hover:text-slate-600 rounded-lg hover:bg-slate-100 transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Body */}
            <div className="p-5 space-y-4 text-xs">
              {/* Target Calendar Selector */}
              <div>
                <label className="block text-slate-700 font-semibold mb-1">
                  Import into Calendar / Account *
                </label>
                <select
                  value={importCalendarId}
                  onChange={(e) => setImportCalendarId(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white font-medium"
                >
                  {calendars.map((cal) => {
                    const accountLabel =
                      cal.account?.label ||
                      cal.account?.emailAddress ||
                      "Account";
                    const isSame =
                      cal.name === accountLabel ||
                      cal.name === cal.account?.emailAddress;
                    const label = isSame
                      ? accountLabel
                      : `${accountLabel} (${cal.name})`;

                    return (
                      <option key={cal.id} value={cal.id}>
                        {label}
                      </option>
                    );
                  })}
                </select>
                <p className="text-[11px] text-slate-400 mt-1">
                  Events will be added to this calendar and pushed to its remote CalDAV endpoint.
                </p>
              </div>

              {/* File Dropzone */}
              <div>
                <label className="block text-slate-700 font-semibold mb-1">
                  Select .ics or .ical File *
                </label>
                <div
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => {
                    e.preventDefault();
                    if (e.dataTransfer.files && e.dataTransfer.files[0]) {
                      handleFileSelect(e.dataTransfer.files[0]);
                    }
                  }}
                  className={`border-2 border-dashed rounded-xl p-5 text-center transition-colors cursor-pointer ${
                    importFile
                      ? "border-blue-500 bg-blue-50/30"
                      : "border-slate-300 hover:border-blue-400 hover:bg-slate-50"
                  }`}
                  onClick={() => {
                    const input = document.getElementById(
                      "calendar-file-upload-input"
                    );
                    input?.click();
                  }}
                >
                  <input
                    id="calendar-file-upload-input"
                    type="file"
                    accept=".ics,.ical,text/calendar"
                    className="hidden"
                    onChange={(e) => {
                      if (e.target.files && e.target.files[0]) {
                        handleFileSelect(e.target.files[0]);
                      }
                    }}
                  />
                  {importFile ? (
                    <div className="space-y-1">
                      <div className="w-8 h-8 rounded-full bg-blue-100 text-blue-600 flex items-center justify-center mx-auto">
                        <FileText className="w-4 h-4" />
                      </div>
                      <p className="font-bold text-slate-800 text-xs truncate max-w-xs mx-auto">
                        {importFile.name}
                      </p>
                      <p className="text-[11px] text-slate-400">
                        {(importFile.size / 1024).toFixed(1)} KB · Click to choose different file
                      </p>
                    </div>
                  ) : (
                    <div className="space-y-1">
                      <div className="w-8 h-8 rounded-full bg-slate-100 text-slate-500 flex items-center justify-center mx-auto">
                        <FileUp className="w-4 h-4" />
                      </div>
                      <p className="font-semibold text-slate-700 text-xs">
                        Drag and drop your .ics file here
                      </p>
                      <p className="text-[11px] text-slate-400">
                        or click to browse from your computer
                      </p>
                    </div>
                  )}
                </div>
              </div>

              {/* Status Banner */}
              {importStatus && (
                <div
                  className={`p-2.5 rounded-lg flex items-start gap-2 text-xs font-medium ${
                    importStatus.success
                      ? "bg-emerald-50 text-emerald-800 border border-emerald-200"
                      : "bg-red-50 text-red-800 border border-red-200"
                  }`}
                >
                  {importStatus.success ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                  ) : (
                    <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                  )}
                  <span>{importStatus.message}</span>
                </div>
              )}
            </div>

            {/* Footer */}
            <div className="flex items-center justify-between px-5 py-3 border-t border-slate-100 bg-slate-50/50">
              <button
                type="button"
                onClick={() => {
                  setIsImportModalOpen(false);
                  setImportFile(null);
                  setImportFileContent("");
                  setImportStatus(null);
                }}
                className="px-3.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-200/60 rounded-lg transition-colors"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={!importFileContent || isImporting}
                className="flex items-center gap-1.5 px-4 py-1.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors shadow-sm disabled:opacity-50"
              >
                {isImporting ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Upload className="w-3.5 h-3.5" />
                )}
                <span>{isImporting ? "Importing..." : "Import Events"}</span>
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}

export default CalendarView;
