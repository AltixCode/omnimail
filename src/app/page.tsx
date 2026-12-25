"use client";

import { usePreferences } from "@/hooks/usePreferences";
import { shortcutFor, type ShortcutAction } from "@/lib/shortcuts";
import { folderRole, type FolderRole } from "@/lib/folder-roles";
import type { RuleInput } from "@/lib/mail-rules";
import { getToasts, type ToastAction } from "@/lib/toast";
import { MessageMoreMenu } from "@/components/mail/MessageMoreMenu";
import { SourceDialog, downloadOriginal } from "@/components/mail/SourceDialog";
import { FolderDialog, type FolderTask } from "@/components/mail/FolderDialog";
import { ruleForSender } from "@/components/settings/RulesPanel";
import { SnoozeMenu } from "@/components/mail/SnoozeMenu";
import { ShortcutsDialog } from "@/components/mail/ShortcutsDialog";
import { AlarmClock } from "lucide-react";
import React, {
  useState,
  useEffect,
  useLayoutEffect,
  useCallback,
  useMemo,
  useRef,
} from "react";
import { format, isToday, isYesterday, parseISO } from "date-fns";
import {
  Mail,
  Inbox,
  Star,
  Send,
  Archive,
  Trash2,
  Calendar,
  Calendar as CalendarIcon,
  Search,
  Plus,
  Settings,
  RefreshCw,
  Paperclip,
  Check,
  CheckCheck,
  ChevronRight,
  ChevronDown,
  ChevronLeft,
  EllipsisVertical,
  PenLine,
  Bell,
  BellOff,
  Reply,
  ReplyAll,
  Forward,
  Eye,
  Shield,
  ShieldCheck,
  ShieldAlert,
  Loader2,
  Folder as FolderIcon,
  Circle,
  Menu,
  Download,
  AlertCircle,
  Filter,
  Clock,
  LogOut,
  X,
  CheckSquare,
  Square,
  MinusSquare,
  MailOpen,
  SlidersHorizontal,
  Tag,
  FileText,
  Layers,
  FolderInput,
  Copy,
  Languages,
  Sparkles,
  Wand2,
  RotateCcw,
} from "lucide-react";

import { MailRenderer, printMail } from "@/components/mail/MailRenderer";
import { hasRemoteImages } from "@/lib/mail-html";
import { MailComposer } from "@/components/mail/MailComposer";
import { ResizableComposerModal } from "@/components/mail/ResizableComposerModal";
import { CalendarView } from "@/components/calendar/CalendarView";
import { TodayAgendaSidebar } from "@/components/calendar/TodayAgendaSidebar";
import { CalendarInviteBanner } from "@/components/mail/CalendarInviteBanner";
import { AdvancedSearchModal } from "@/components/mail/AdvancedSearchModal";
import { AccountModal } from "@/components/accounts/AccountModal";
import { AuthScreen } from "@/components/auth/AuthScreen";
import { useLiveStream, playChime } from "@/hooks/useLiveStream";
import { ErrorBoundary } from "@/components/common/ErrorBoundary";
import {
  buildQuotedHtml,
  buildQuotedPlaintext,
  escapeHtml,
} from "@/lib/email-quote";
import { resolveReplyRecipients } from "@/lib/email-reply";
import { apiJson, postJson, runAction } from "@/lib/client-actions";
import { heldSends, sendWithFeedback } from "@/lib/send-client";
import { toast } from "@/lib/toast";
import {
  buildNotificationUrl,
  parseNotificationTarget,
  type NotificationTarget,
} from "@/lib/notification-navigation";
import {
  buildAppUrl,
  parseAppUrl,
  type AppRoute,
  type MailView,
  type CalendarViewMode,
} from "@/lib/app-navigation";
import {
  captureScrollAnchor,
  computeScrollAdjustment,
  type ScrollAnchorSnapshot,
} from "@/lib/scroll-anchor";

const useIsomorphicLayoutEffect =
  typeof window !== "undefined" ? useLayoutEffect : useEffect;

interface Account {
  id: string;
  label: string;
  emailAddress: string;
  imapHost: string;
  imapPort: number;
  imapSecure: boolean;
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
  caldavUrl?: string | null;
  syncActive: boolean;
  calendarSyncActive?: boolean;
  syncStatus?: string | null;
  lastSyncAt?: string | null;
  folders?: FolderItem[];
}

interface FolderItem {
  id: string;
  accountId: string;
  name: string;
  path: string;
  specialUse?: string | null;
  unreadCount: number;
  totalCount: number;
}

interface MessageListItem {
  id: string;
  snoozedUntil?: string | null;
  accountId: string;
  folderId: string;
  uid: number;
  messageId?: string | null;
  threadId?: string | null;
  fromAddress: string;
  fromName?: string | null;
  toAddresses: string;
  subject?: string | null;
  date: string;
  snippet?: string | null;
  isRead: boolean;
  isStarred: boolean;
  hasAttachments: boolean;
  hasCalendarInvite?: boolean;
  account: {
    label: string;
    emailAddress: string;
  };
  folder: {
    name: string;
    specialUse?: string | null;
  };
}

interface FullMessage extends MessageListItem {
  unsubscribe?: { url?: string; mailto?: string } | null;
  ccAddresses?: string | null;
  bccAddresses?: string | null;
  replyTo?: string | null;
  bodyText?: string | null;
  bodyHtml?: string | null;
  calendarInvite?: any;
  userRsvpStatus?: "accepted" | "tentative" | "declined" | null;
  calendarEventId?: string | null;
  folder: {
    id?: string;
    name: string;
    path?: string;
    specialUse?: string | null;
  };
  attachments?: Array<{
    id: string;
    filename: string;
    contentType: string;
    size: number;
    contentId?: string | null;
    dataBase64?: string | null;
  }>;
}

const SYSTEM_FOLDERS: [FolderRole, string, typeof Inbox][] = [
  ["inbox", "Inbox", Inbox],
  ["sent", "Sent", Send],
  ["drafts", "Drafts", FileText],
  ["archive", "Archive", Archive],
  ["spam", "Spam", ShieldAlert],
  ["trash", "Trash", Trash2],
];

const roleOf = (f: { name?: string | null; path?: string | null; specialUse?: string | null } | null | undefined) =>
  f ? folderRole({ name: f.name ?? "", path: f.path ?? f.name ?? "", specialUse: f.specialUse ?? null }) : null;
/** Gmail's "[Gmail]" only groups folders and never holds mail. */
const holdsMail = (f: FolderItem) => !/^\[(gmail|google mail)\]$/i.test(f.path);
const isStarredFolder = (f: FolderItem) => f.specialUse === "\\Flagged";

function splitAccountFolders(folders: FolderItem[]) {
  const valid = folders.filter(holdsMail);
  const systemFolders: Array<{ folder: FolderItem; displayName: string; Icon: typeof Inbox }> = [];
  for (const [role, displayName, Icon] of SYSTEM_FOLDERS) {
    const folder = valid.find((f) => roleOf(f) === role);
    if (folder) systemFolders.push({ folder, displayName, Icon });
  }
  const starred = valid.find(isStarredFolder);
  if (starred) systemFolders.splice(1, 0, { folder: starred, displayName: "Starred", Icon: Star });
  const systemIds = new Set(systemFolders.map(({ folder }) => folder.id));
  return { systemFolders, userLabels: valid.filter((f) => !systemIds.has(f.id)) };
}

function parseAddressesForDisplay(raw: string | null | undefined): string[] {
  if (!raw || typeof raw !== "string") return [];
  const trimmed = raw.trim();
  if (!trimmed) return [];

  try {
    const parsed = JSON.parse(trimmed);
    if (Array.isArray(parsed)) {
      return parsed
        .map((item) => {
          if (typeof item === "string") return item.trim();
          if (item && typeof item === "object") {
            if (item.name && item.address) return `${item.name} <${item.address}>`;
            return item.address || item.name || "";
          }
          return "";
        })
        .filter(Boolean);
    }
  } catch {}

  return trimmed
    .split(/[,;]/)
    .map((s) => s.trim().replace(/^<|>$/g, ""))
    .filter(Boolean);
}

function MoveToMenu({
  onSelect,
  customFolders,
  onClose,
  align = "right",
}: {
  onSelect: (
    dest: "inbox" | "archive" | "spam" | "trash" | { folderId: string },
  ) => void;
  customFolders: Array<{ id: string; name: string; accountLabel?: string }>;
  onClose: () => void;
  align?: "left" | "right";
}) {
  return (
    <>
      <div
        className="fixed inset-0 z-40"
        onClick={(e) => {
          e.stopPropagation();
          onClose();
        }}
      />
      <div
        className={`absolute z-50 top-full mt-1.5 ${
          align === "right" ? "right-0" : "left-0"
        } w-56 bg-slate-900 border border-slate-700/80 rounded-xl shadow-2xl py-1 text-slate-200 text-xs backdrop-blur-md animate-in fade-in-50 zoom-in-95 max-h-[360px] overflow-y-auto`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-3 py-1.5 text-[10px] font-bold text-slate-400 uppercase tracking-wider">
          Move To
        </div>
        <button
          type="button"
          onClick={() => {
            onSelect("inbox");
            onClose();
          }}
          className="w-full px-3 py-1.5 text-left hover:bg-slate-800 flex items-center gap-2 transition-colors cursor-pointer"
        >
          <Inbox className="w-3.5 h-3.5 text-blue-400" />
          <span>Inbox</span>
        </button>
        <button
          type="button"
          onClick={() => {
            onSelect("archive");
            onClose();
          }}
          className="w-full px-3 py-1.5 text-left hover:bg-slate-800 flex items-center gap-2 transition-colors cursor-pointer"
        >
          <Archive className="w-3.5 h-3.5 text-purple-400" />
          <span>Archive</span>
        </button>
        <button
          type="button"
          onClick={() => {
            onSelect("spam");
            onClose();
          }}
          className="w-full px-3 py-1.5 text-left hover:bg-slate-800 flex items-center gap-2 transition-colors cursor-pointer"
        >
          <ShieldAlert className="w-3.5 h-3.5 text-amber-400" />
          <span>Spam</span>
        </button>
        <button
          type="button"
          onClick={() => {
            onSelect("trash");
            onClose();
          }}
          className="w-full px-3 py-1.5 text-left hover:bg-slate-800 flex items-center gap-2 transition-colors cursor-pointer"
        >
          <Trash2 className="w-3.5 h-3.5 text-rose-400" />
          <span>Trash</span>
        </button>

        {customFolders.length > 0 && (
          <>
            <div className="px-3 pt-2 pb-1 text-[10px] font-bold text-slate-400 uppercase tracking-wider border-t border-slate-800 mt-1">
              Labels & Folders
            </div>
            {customFolders.map((cf) => (
              <button
                key={cf.id}
                type="button"
                onClick={() => {
                  onSelect({ folderId: cf.id });
                  onClose();
                }}
                className="w-full px-3 py-1.5 text-left hover:bg-slate-800 flex items-center justify-between gap-2 transition-colors truncate cursor-pointer"
                title={`${cf.name} (${cf.accountLabel})`}
              >
                <div className="flex items-center gap-1.5 truncate">
                  <Tag className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                  <span className="truncate">{cf.name}</span>
                </div>
                {cf.accountLabel && (
                  <span className="text-[10px] text-slate-500 shrink-0 truncate max-w-[70px]">
                    {cf.accountLabel}
                  </span>
                )}
              </button>
            ))}
          </>
        )}
      </div>
    </>
  );
}

function FolderMenu({ folder, onTask }: { folder: FolderItem; onTask: (task: FolderTask) => void }) {
  const id = `folder-menu-${folder.id}`;
  const items: [string, FolderTask][] = [
    ["Rename…", { mode: "rename", folder }],
    ["New folder inside…", { mode: "create", accountId: folder.accountId, parent: folder }],
    ["Delete…", { mode: "delete", folder }],
  ];
  return (
    <>
      <button
        type="button"
        popoverTarget={id}
        style={{ anchorName: `--${id}` } as React.CSSProperties}
        className="folder-menu-button"
        aria-label={`Options for folder ${folder.name}`}
      >
        <EllipsisVertical className="size-3.5" aria-hidden="true" />
      </button>
      <div
        id={id}
        popover="auto"
        style={{ positionAnchor: `--${id}` } as React.CSSProperties}
        className="anchored-menu w-48 rounded-xl border border-slate-700 bg-slate-900 p-1.5 text-sm text-slate-200 shadow-xl"
      >
        {items.map(([label, task]) => (
          <button
            key={label}
            type="button"
            popoverTarget={id}
            popoverTargetAction="hide"
            onClick={() => onTask(task)}
            className="block w-full rounded-lg px-3 py-2 text-left hover:bg-slate-800"
          >
            {label}
          </button>
        ))}
      </div>
    </>
  );
}

export default function OmniMailApp() {
  // Navigation & View Mode
  const [currentTab, setCurrentTab] = useState<"mail" | "calendar">("mail");
  const [calendarViewMode, setCalendarViewMode] =
    useState<CalendarViewMode>("month");
  const [calendarInitialDate, setCalendarInitialDate] = useState<Date | null>(
    null,
  );
  const [calendarInitialEventId, setCalendarInitialEventId] = useState<
    string | null
  >(null);
  const [currentView, setCurrentView] = useState<MailView>("inbox");
  const [isAgendaSidebarOpen, setIsAgendaSidebarOpen] = useState<boolean>(
    () => {
      if (typeof window !== "undefined") {
        const stored = localStorage.getItem("omnimail_agenda_sidebar_open");
        if (stored !== null) return stored === "true";
      }
      return true;
    },
  );
  const [selectedAccountId, setSelectedAccountId] = useState<string | null>(
    null,
  ); // null = All Inboxes / Unified
  const [selectedFolderId, setSelectedFolderId] = useState<string | null>(null);

  // Filter & Search
  const [filterMode, setFilterMode] = useState<
    "all" | "unread" | "starred" | "attachments"
  >("all");
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [debouncedSearch, setDebouncedSearch] = useState<string>("");
  const [isAdvancedSearchOpen, setIsAdvancedSearchOpen] =
    useState<boolean>(false);

  // Data
  const [accounts, setAccounts] = useState<Account[]>([]);
  const activeAccounts = useMemo(
    () => accounts.filter((a) => a.syncActive !== false),
    [accounts],
  );
  const [isLoadingAccounts, setIsLoadingAccounts] = useState<boolean>(true);
  const [folders, setFolders] = useState<FolderItem[]>([]);
  const [unifiedCounts, setUnifiedCounts] = useState<{
    inboxUnread: number;
    starred: number;
    drafts?: number;
    scheduled?: number;
    spamUnread?: number;
    spamCount?: number;
  }>({
    inboxUnread: 0,
    starred: 0,
    drafts: 0,
    scheduled: 0,
    spamUnread: 0,
    spamCount: 0,
  });
  const [messages, setMessages] = useState<MessageListItem[]>([]);
  const messagesRef = useRef<MessageListItem[]>([]);
  messagesRef.current = messages;

  // Endless Scrolling & Pagination State
  const [currentPage, setCurrentPage] = useState<number>(1);
  const currentPageRef = useRef<number>(1);
  currentPageRef.current = currentPage;

  const [hasMore, setHasMore] = useState<boolean>(true);
  const hasMoreRef = useRef<boolean>(true);
  hasMoreRef.current = hasMore;

  const [isLoadingMore, setIsLoadingMore] = useState<boolean>(false);
  const isLoadingMoreRef = useRef<boolean>(false);

  const [totalMessagesCount, setTotalMessagesCount] = useState<number | null>(
    null,
  );
  const messagesContainerRef = useRef<HTMLDivElement | null>(null);
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const pendingScrollAnchorRef = useRef<ScrollAnchorSnapshot | null>(null);
  const loadMessagesSeqRef = useRef<number>(0);
  const viewGenerationRef = useRef<number>(0);

  const captureMessagesScrollAnchor = useCallback(() => {
    const snapshot = captureScrollAnchor(messagesContainerRef.current);
    if (snapshot) {
      pendingScrollAnchorRef.current = snapshot;
    }
  }, []);

  useIsomorphicLayoutEffect(() => {
    const snapshot = pendingScrollAnchorRef.current;
    if (!snapshot) return;
    pendingScrollAnchorRef.current = null;
    const container = messagesContainerRef.current;
    if (!container) return;
    const delta = computeScrollAdjustment(container, snapshot);
    if (delta && delta !== 0) {
      container.scrollTop += delta;
    }
  }, [messages]);

  const [selectedMessageId, setSelectedMessageId] = useState<string | null>(
    null,
  );
  const selectedMessageIdRef = useRef<string | null>(null);
  selectedMessageIdRef.current = selectedMessageId;

  const newMessageDebounceTimerRef = useRef<NodeJS.Timeout | null>(null);
  const [fullMessage, setFullMessage] = useState<FullMessage | null>(null);
  const [threadMessages, setThreadMessages] = useState<FullMessage[]>([]);
  const [expandedMessageIds, setExpandedMessageIds] = useState<Set<string>>(
    new Set(),
  );

  // Navigation & URL Sync
  const isSyncingFromUrlRef = useRef(false);

  const navigateTo = useCallback((route: AppRoute, replace = false) => {
    if (typeof window === "undefined" || isSyncingFromUrlRef.current) return;
    const targetUrl = buildAppUrl(route);
    const currentUrl = `${window.location.pathname}${window.location.search}`;
    if (targetUrl !== currentUrl) {
      if (replace) {
        window.history.replaceState(null, "", targetUrl);
      } else {
        window.history.pushState(null, "", targetUrl);
      }
    }
  }, []);

  const syncFromLocation = useCallback(() => {
    if (typeof window === "undefined") return;
    isSyncingFromUrlRef.current = true;

    const route = parseAppUrl(window.location.pathname, window.location.search);

    if (route.tab === "calendar") {
      setCurrentTab("calendar");
      if (route.calendarViewMode) {
        setCalendarViewMode(route.calendarViewMode);
      }
      if (route.calendarEventId !== undefined) {
        setCalendarInitialEventId(route.calendarEventId);
      }
      if (route.calendarDate) {
        setCalendarInitialDate(route.calendarDate);
      }
      if (route.accountId !== undefined) {
        setSelectedAccountId(route.accountId);
      }
    } else {
      setCurrentTab("mail");
      if (route.mailView) {
        setCurrentView(route.mailView);
      }
      if (route.folderId !== undefined) {
        setSelectedFolderId(route.folderId);
      }
      if (route.messageId !== undefined) {
        setSelectedMessageId(route.messageId);
        if (!route.messageId) {
          setFullMessage(null);
          setThreadMessages([]);
        }
      }
      if (route.accountId !== undefined) {
        setSelectedAccountId(route.accountId);
      }
      if (route.filterMode) {
        setFilterMode(route.filterMode);
      }
      if (route.searchQuery !== undefined) {
        setSearchQuery(route.searchQuery);
        setDebouncedSearch(route.searchQuery);
      }
    }

    setTimeout(() => {
      isSyncingFromUrlRef.current = false;
    }, 50);
  }, []);

  useEffect(() => {
    syncFromLocation();
    window.addEventListener("popstate", syncFromLocation);
    return () => window.removeEventListener("popstate", syncFromLocation);
  }, [syncFromLocation]);

  const handleNavigateTab = useCallback(
    (tab: "mail" | "calendar") => {
      setCurrentTab(tab);
      if (tab === "calendar") {
        navigateTo({
          tab: "calendar",
          calendarViewMode,
          calendarEventId: calendarInitialEventId,
          calendarDate: calendarInitialDate,
          accountId: selectedAccountId,
        });
      } else {
        navigateTo({
          tab: "mail",
          mailView: currentView,
          folderId: selectedFolderId,
          messageId: selectedMessageId,
          accountId: selectedAccountId,
          filterMode: filterMode !== "all" ? filterMode : undefined,
          searchQuery: searchQuery || undefined,
        });
      }
    },
    [
      calendarViewMode,
      calendarInitialEventId,
      calendarInitialDate,
      currentView,
      selectedFolderId,
      selectedMessageId,
      selectedAccountId,
      filterMode,
      searchQuery,
      navigateTo,
    ],
  );

  const handleNavigateFolder = useCallback(
    (view: MailView, folderId?: string | null) => {
      setCurrentTab("mail");
      setCurrentView(view);
      setSelectedFolderId(folderId || null);
      setSelectedMessageId(null);
      setFullMessage(null);
      setThreadMessages([]);
      navigateTo({
        tab: "mail",
        mailView: view,
        folderId: folderId || null,
        accountId: selectedAccountId,
        filterMode: filterMode !== "all" ? filterMode : undefined,
        searchQuery: searchQuery || undefined,
      });
    },
    [selectedAccountId, filterMode, searchQuery, navigateTo],
  );

  const handleSelectMessage = useCallback(
    (msgId: string) => {
      setSelectedMessageId(msgId);
      navigateTo({
        tab: "mail",
        messageId: msgId,
        accountId: selectedAccountId,
      });
    },
    [selectedAccountId, navigateTo],
  );

  const handleClearSelectedMessage = useCallback(() => {
    setSelectedMessageId(null);
    setFullMessage(null);
    setThreadMessages([]);
    navigateTo({
      tab: "mail",
      mailView: currentView,
      folderId: selectedFolderId,
      accountId: selectedAccountId,
      filterMode: filterMode !== "all" ? filterMode : undefined,
      searchQuery: searchQuery || undefined,
    });
  }, [
    currentView,
    selectedFolderId,
    selectedAccountId,
    filterMode,
    searchQuery,
    navigateTo,
  ]);

  const handleCalendarViewModeChange = useCallback(
    (mode: CalendarViewMode) => {
      setCalendarViewMode(mode);
      navigateTo({
        tab: "calendar",
        calendarViewMode: mode,
        calendarDate: calendarInitialDate,
        accountId: selectedAccountId,
      });
    },
    [calendarInitialDate, selectedAccountId, navigateTo],
  );

  const handleCalendarEventSelected = useCallback(
    (eventId: string | null) => {
      setCalendarInitialEventId(eventId);
      navigateTo({
        tab: "calendar",
        calendarViewMode,
        calendarEventId: eventId,
        calendarDate: calendarInitialDate,
        accountId: selectedAccountId,
      });
    },
    [calendarViewMode, calendarInitialDate, selectedAccountId, navigateTo],
  );

  const openNotificationTarget = useCallback(
    (target: NotificationTarget) => {
      if (target.type === "email") {
        setCurrentTab("mail");
        setFilterMode("all");
        setSearchQuery("");
        setSelectedMessageId(target.messageId);
        setFullMessage(null);
        setThreadMessages([]);
        if (target.accountId) setSelectedAccountId(target.accountId);
        if (target.folderId) {
          setSelectedFolderId(target.folderId);
          setCurrentView("folder");
        }
        navigateTo({
          tab: "mail",
          messageId: target.messageId,
          accountId: target.accountId,
        });
        return;
      }

      setCurrentTab("calendar");
      setCalendarInitialEventId(target.eventId);
      let sDate: Date | null = null;
      if (target.startDate) {
        const date = new Date(target.startDate);
        if (!Number.isNaN(date.getTime())) {
          sDate = date;
          setCalendarInitialDate(date);
        }
      }
      navigateTo({
        tab: "calendar",
        calendarEventId: target.eventId,
        calendarDate: sDate,
      });
    },
    [navigateTo],
  );

  const handleCalendarInitialEventOpened = useCallback(() => {
    setCalendarInitialEventId(null);
  }, []);

  // Optimistic preview message so switching emails never flashes or unmounts the reading pane
  const activeSummaryMessage = useMemo(() => {
    return messages.find((m) => m.id === selectedMessageId) || null;
  }, [messages, selectedMessageId]);

  const activeDisplayMessage: FullMessage | null = useMemo(() => {
    if (!selectedMessageId) return null;
    if (fullMessage && fullMessage.id === selectedMessageId) {
      return fullMessage;
    }
    if (activeSummaryMessage) {
      return {
        ...activeSummaryMessage,
        bodyHtml: null,
        bodyText: activeSummaryMessage.snippet || "",
        attachments: [],
      } as FullMessage;
    }
    // selectedMessageId isn't in the list yet and fullMessage is for a
    // different message (e.g. still loaded from before the current
    // selection) — don't surface it, or Reply/Quick Reply/"Open in full
    // composer" will target the wrong email.
    return null;
  }, [selectedMessageId, fullMessage, activeSummaryMessage]);

  const displayThreadMessages: FullMessage[] = useMemo(() => {
    if (
      fullMessage &&
      fullMessage.id === selectedMessageId &&
      threadMessages.length > 0
    ) {
      return threadMessages;
    }
    if (activeDisplayMessage) {
      return [activeDisplayMessage];
    }
    return [];
  }, [fullMessage, selectedMessageId, threadMessages, activeDisplayMessage]);

  const userEmails = useMemo(() => {
    const list: string[] = [];
    accounts.forEach((a) => {
      if (a.emailAddress) list.push(a.emailAddress);
    });
    if (activeDisplayMessage?.account?.emailAddress) {
      list.push(activeDisplayMessage.account.emailAddress);
    }
    return list;
  }, [accounts, activeDisplayMessage]);

  const quickReplyTargetMsg = useMemo(() => {
    if (displayThreadMessages.length > 0) {
      return displayThreadMessages[displayThreadMessages.length - 1];
    }
    return activeDisplayMessage;
  }, [displayThreadMessages, activeDisplayMessage]);

  const quickReplyRecipients = useMemo(() => {
    if (!quickReplyTargetMsg) return null;
    return resolveReplyRecipients({
      targetMessage: quickReplyTargetMsg,
      threadMessages: displayThreadMessages,
      userEmails,
    });
  }, [quickReplyTargetMsg, displayThreadMessages, userEmails]);

  // States
  const [isLoadingMessages, setIsLoadingMessages] = useState<boolean>(true);
  const [isLoadingDetail, setIsLoadingDetail] = useState<boolean>(false);
  const [isSyncing, setIsSyncing] = useState<boolean>(false);
  const [loadRemoteImages, setLoadRemoteImages] = useState<boolean>(false);

  // Multi-selection & Batch Action State
  const [selectedMessageIds, setSelectedMessageIds] = useState<Set<string>>(
    new Set(),
  );
  const [lastSelectedMessageIndex, setLastSelectedMessageIndex] = useState<
    number | null
  >(null);
  const [isBatchProcessing, setIsBatchProcessing] = useState<boolean>(false);
  const [isSelectionDropdownOpen, setIsSelectionDropdownOpen] =
    useState<boolean>(false);

  // Context Menu & Move States
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    message: MessageListItem;
  } | null>(null);
  const [contextMenuFolderSubmenuOpen, setContextMenuFolderSubmenuOpen] =
    useState<boolean>(false);
  const [isBatchMoveOpen, setIsBatchMoveOpen] = useState<boolean>(false);
  const [isDetailMoveOpen, setIsDetailMoveOpen] = useState<boolean>(false);

  // Drag & Drop State
  const [draggedMessageIds, setDraggedMessageIds] = useState<string[]>([]);
  const [dragOverFolderKey, setDragOverFolderKey] = useState<string | null>(
    null,
  );

  // Translation States
  const [translatingMessageIds, setTranslatingMessageIds] = useState<Set<string>>(new Set());
  const [translations, setTranslations] = useState<Record<string, {
    subject: string;
    bodyHtml: string | null;
    bodyText: string | null;
    detectedLanguage: string;
    isAlreadyEnglish: boolean;
  }>>({});
  const [showTranslated, setShowTranslated] = useState<Record<string, boolean>>({});
  const [translationErrors, setTranslationErrors] = useState<Record<string, string>>({});

  const handleTranslateEmail = useCallback(async (messageId: string) => {
    // If already translated, toggle between original and translated
    if (translations[messageId]) {
      setShowTranslated((prev) => ({
        ...prev,
        [messageId]: !prev[messageId],
      }));
      return;
    }

    setTranslatingMessageIds((prev) => new Set(prev).add(messageId));
    setTranslationErrors((prev) => {
      const next = { ...prev };
      delete next[messageId];
      return next;
    });

    try {
      const res = await fetch(`/api/messages/${encodeURIComponent(messageId)}/translate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ targetLanguage: "English" }),
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => null);
        throw new Error(errData?.error || `Translation failed with status ${res.status}`);
      }

      const data = await res.json();
      if (data.translated) {
        setTranslations((prev) => ({
          ...prev,
          [messageId]: data.translated,
        }));
        setShowTranslated((prev) => ({
          ...prev,
          [messageId]: true,
        }));
      }
    } catch (err: any) {
      console.error("Translation error:", err);
      setTranslationErrors((prev) => ({
        ...prev,
        [messageId]: err.message || "Failed to translate email",
      }));
    } finally {
      setTranslatingMessageIds((prev) => {
        const next = new Set(prev);
        next.delete(messageId);
        return next;
      });
    }
  }, [translations]);


  useEffect(() => {
    const handleCloseMenu = () => {
      setContextMenu(null);
      setContextMenuFolderSubmenuOpen(false);
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setContextMenu(null);
        setContextMenuFolderSubmenuOpen(false);
        setIsBatchMoveOpen(false);
        setIsDetailMoveOpen(false);
        setIsNavOpen(false);
      }
    };
    window.addEventListener("click", handleCloseMenu);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("click", handleCloseMenu);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, []);

  // Composer State
  const [isComposerOpen, setIsComposerOpen] = useState<boolean>(false);
  const [composerMode, setComposerMode] = useState<
    "new" | "reply" | "reply-all" | "forward" | "edit-scheduled" | "draft"
  >("new");
  const [composerInitialBody, setComposerInitialBody] = useState<string>("");
  const [composerScheduledEmail, setComposerScheduledEmail] = useState<any>(null);
  const [composerDraftMessage, setComposerDraftMessage] = useState<any>(null);
  const [composerTargetMessage, setComposerTargetMessage] = useState<FullMessage | null>(null);

  const handleOpenDraft = useCallback(async (msgId: string) => {
    try {
      const res = await fetch(`/api/messages/${msgId}`);
      if (res.ok) {
        const data = await res.json();
        if (data?.message) {
          setComposerScheduledEmail(null);
          setComposerInitialBody("");
          setComposerDraftMessage(data.message);
          setComposerMode("draft");
          setIsComposerOpen(true);
        }
      }
    } catch (err) {
      console.error("Failed to open draft:", err);
    }
  }, []);

  const [folderTask, setFolderTask] = useState<FolderTask | null>(null);
  const [sourceMessageId, setSourceMessageId] = useState<string | null>(null);
  const [ruleDraft, setRuleDraft] = useState<RuleInput | null>(null);
  /** The sidebar as a drawer, on screens too narrow to keep it open. */
  const [isNavOpen, setIsNavOpen] = useState(false);
  useEffect(() => setIsNavOpen(false), [currentTab, currentView, selectedFolderId, selectedMessageId]);

  // Account Modal
  const [isAccountModalOpen, setIsAccountModalOpen] = useState<boolean>(false);
  const [accountModalTab, setAccountModalTab] = useState<
    "list" | "add" | "notifications" | "sync" | "images" | "timezone" | "backup" | "ai" | "account" | "preferences" | "rules" | "vacation"
  >("list");

  // Trusted Senders (Remote Images automatic loading)
  const [trustedSenders, setTrustedSenders] = useState<Set<string>>(new Set());

  const loadTrustedSenders = useCallback(async () => {
    try {
      const res = await fetch("/api/settings/trusted-senders");
      if (res.ok) {
        const data = await res.json();
        const sendersList: Array<{ email: string }> = data.senders || [];
        setTrustedSenders(
          new Set(sendersList.map((s) => s.email.toLowerCase())),
        );
      }
    } catch (err) {
      console.error("Error loading trusted senders:", err);
    }
  }, []);


  const handleAlwaysLoadFromSender = async (email: string) => {
    try {
      const res = await fetch("/api/settings/trusted-senders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });
      if (res.ok) {
        setTrustedSenders((prev) => new Set(prev).add(email.toLowerCase()));
        setLoadRemoteImages(true);
      }
    } catch (err) {
      console.error("Error adding trusted sender:", err);
    }
  };

  const handleRemoveTrustedSender = async (email: string) => {
    try {
      const res = await fetch(
        `/api/settings/trusted-senders?email=${encodeURIComponent(email)}`,
        {
          method: "DELETE",
        },
      );
      if (res.ok) {
        setTrustedSenders((prev) => {
          const next = new Set(prev);
          next.delete(email.toLowerCase());
          return next;
        });
        setLoadRemoteImages(false);
      }
    } catch (err) {
      console.error("Error removing trusted sender:", err);
    }
  };

  const cleanSenderEmail = useMemo(() => {
    if (!activeDisplayMessage?.fromAddress) return "";
    let email = activeDisplayMessage.fromAddress.trim().toLowerCase();
    const match = email.match(/<([^>]+)>/);
    if (match && match[1]) email = match[1].trim().toLowerCase();
    return email;
  }, [activeDisplayMessage?.fromAddress]);

  const isSenderTrusted = useMemo(() => {
    if (!cleanSenderEmail || trustedSenders.size === 0) return false;
    if (trustedSenders.has(cleanSenderEmail)) return true;
    const atIndex = cleanSenderEmail.indexOf("@");
    if (atIndex !== -1) {
      const domain = cleanSenderEmail.slice(atIndex); // e.g. "@github.com"
      if (trustedSenders.has(domain)) return true;
    }
    return false;
  }, [cleanSenderEmail, trustedSenders]);

  const threadHasRemoteImages = useMemo(
    () => [activeDisplayMessage, ...threadMessages].some((m) => hasRemoteImages(m?.bodyHtml)),
    [activeDisplayMessage, threadMessages],
  );

  const [notifBannerDismissed, setNotifBannerDismissed] = useState<boolean>(
    () => {
      if (typeof window !== "undefined") {
        return (
          sessionStorage.getItem("omnimail_notif_banner_dismissed") === "true"
        );
      }
      return false;
    },
  );

  // Quick reply input
  const [quickReplyText, setQuickReplyText] = useState<string>("");
  const [isSendingQuickReply, setIsSendingQuickReply] =
    useState<boolean>(false);
  const [isQuickReplyRephrasing, setIsQuickReplyRephrasing] =
    useState<boolean>(false);
  const [showQuickReplyAiPrompt, setShowQuickReplyAiPrompt] =
    useState<boolean>(false);
  const [quickReplyAiInstruction, setQuickReplyAiInstruction] =
    useState<string>("");
  const [isQuickReplyAiDrafting, setIsQuickReplyAiDrafting] =
    useState<boolean>(false);
  const [quickReplyUndoText, setQuickReplyUndoText] =
    useState<string | null>(null);

  // Expandable account folders in sidebar
  const [expandedAccounts, setExpandedAccounts] = useState<
    Record<string, boolean>
  >({});

  // Authentication State
  const [authChecked, setAuthChecked] = useState<boolean>(false);
  const [currentUser, setCurrentUser] = useState<{
    id: string;
    email: string;
    name?: string | null;
  } | null>(null);
  const { preferences, updatePreferences } = usePreferences(Boolean(currentUser));
  // For effects that must read the latest settings without re-running on change.
  const preferencesRef = useRef(preferences);
  preferencesRef.current = preferences;
  const [isShortcutHelpOpen, setIsShortcutHelpOpen] = useState(false);
  const [setupRequired, setSetupRequired] = useState<boolean>(false);
  // Opens the image proxy for the mail reader, which cannot send the session cookie.
  const [imageToken, setImageToken] = useState("");
  const [oidcEnabled, setOidcEnabled] = useState<boolean>(false);

  const checkAuth = useCallback(async () => {
    try {
      const res = await fetch("/api/auth/me");
      if (res.ok) {
        const data = await res.json();
        setSetupRequired(Boolean(data.setupRequired));
        setOidcEnabled(Boolean(data.oidcEnabled));
        if (data.authenticated && data.user) {
          setImageToken(data.imageToken ?? "");
          setCurrentUser(data.user);
        } else {
          setCurrentUser(null);
        }
      }
    } catch (err) {
      console.error("Error checking auth:", err);
    } finally {
      setAuthChecked(true);
    }
  }, []);

  useEffect(() => {
    checkAuth();
  }, [checkAuth]);

  useEffect(() => {
    if (currentUser) loadTrustedSenders();
  }, [currentUser, loadTrustedSenders]);

  const handleLogout = async () => {
    await fetch("/api/auth/logout", { method: "POST" });
    // Mail, accounts and search live in state: start the next session clean.
    window.location.reload();
  };

  // Debounce search
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(searchQuery);
    }, 300);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  const handleToggleSearchToken = (token: string) => {
    setSearchQuery((prev) => {
      const parts = prev.trim().split(/\s+/).filter(Boolean);
      const exists = parts.some((p) => p.toLowerCase() === token.toLowerCase());
      if (exists) {
        return parts
          .filter((p) => p.toLowerCase() !== token.toLowerCase())
          .join(" ");
      } else {
        return parts.length > 0 ? `${parts.join(" ")} ${token}` : token;
      }
    });
  };

  // Load Accounts & Folders (with in-flight deduplication & trailing coalesce to prevent N+1 API spikes)
  const inFlightAccountsAndFoldersPromiseRef = useRef<Promise<void> | null>(null);
  const needsTrailingAccountsAndFoldersRef = useRef<boolean>(false);

  const loadAccountsAndFolders = useCallback(async () => {
    if (inFlightAccountsAndFoldersPromiseRef.current) {
      needsTrailingAccountsAndFoldersRef.current = true;
      return inFlightAccountsAndFoldersPromiseRef.current;
    }

    const fetchTask = (async () => {
      try {
        const [accRes, foldRes] = await Promise.all([
          fetch("/api/accounts"),
          fetch("/api/folders"),
        ]);

        if (accRes.ok) {
          const accData = await accRes.json();
          setAccounts(accData.accounts || []);
        }

        if (foldRes.ok) {
          const foldData = await foldRes.json();
          if (foldData.accounts) {
            const allFolds = foldData.accounts.flatMap(
              (a: any) => a.folders || [],
            );
            setFolders(allFolds);
          }
          if (foldData.unifiedCounts) {
            setUnifiedCounts(foldData.unifiedCounts);
          }
        }
      } catch (err) {
        console.error("Error loading accounts/folders:", err);
      } finally {
        setIsLoadingAccounts(false);
        inFlightAccountsAndFoldersPromiseRef.current = null;
        if (needsTrailingAccountsAndFoldersRef.current) {
          needsTrailingAccountsAndFoldersRef.current = false;
          loadAccountsAndFolders();
        }
      }
    })();

    inFlightAccountsAndFoldersPromiseRef.current = fetchTask;
    return fetchTask;
  }, []);

  useEffect(() => {
    if (currentUser) loadAccountsAndFolders();
  }, [currentUser, loadAccountsAndFolders]);

  useEffect(() => {
    if (!selectedAccountId) return;
    const selected = accounts.find((a) => a.id === selectedAccountId);
    if (selected && selected.syncActive === false) {
      setSelectedAccountId(null);
      setSelectedFolderId(null);
      setCurrentView("inbox");
    }
  }, [accounts, selectedAccountId]);

  // Load Messages (Initial page or refreshed view)
  const loadMessages = useCallback(
    async (silent: boolean = false, reset: boolean = !silent) => {
      const requestSeq = ++loadMessagesSeqRef.current;
      if (reset) {
        viewGenerationRef.current += 1;
      }
      if (!silent) setIsLoadingMessages(true);
      try {
        const pageToFetch = 1;
        const loadedPages = Math.max(
          1,
          currentPageRef.current,
          Math.ceil((messagesRef.current.length || 50) / 50),
        );
        const limitToFetch = reset ? 50 : Math.min(1000, loadedPages * 50);

        const params = new URLSearchParams();
        if (selectedAccountId) params.append("accountId", selectedAccountId);
        if (selectedFolderId) {
          params.append("folderId", selectedFolderId);
        } else {
          params.append("view", currentView);
        }

        if (filterMode === "unread") params.append("unreadOnly", "true");
        if (filterMode === "starred") params.append("starredOnly", "true");
        if (filterMode === "attachments")
          params.append("hasAttachments", "true");
        if (debouncedSearch) params.append("query", debouncedSearch);
        params.append("page", String(pageToFetch));
        params.append("limit", String(limitToFetch));

        const res = await fetch(`/api/messages?${params.toString()}`);
        if (res.ok) {
          const data = await res.json();
          if (requestSeq !== loadMessagesSeqRef.current) return;
          const incoming = data.messages || [];

          if (reset) {
            pendingScrollAnchorRef.current = null;
          } else {
            captureMessagesScrollAnchor();
          }
          setMessages(incoming);

          const total = data.pagination?.total ?? incoming.length;
          const totalPages = data.pagination?.totalPages ?? 1;
          setTotalMessagesCount(total);

          if (reset) {
            setCurrentPage(1);
            currentPageRef.current = 1;
            const moreAvailable = 1 < totalPages && incoming.length > 0;
            setHasMore(moreAvailable);
            hasMoreRef.current = moreAvailable;
            if (messagesContainerRef.current) {
              messagesContainerRef.current.scrollTop = 0;
            }
          } else {
            // Silent refresh preserving current depth
            const pagesCovered = Math.max(1, Math.ceil(incoming.length / 50));
            setCurrentPage(pagesCovered);
            currentPageRef.current = pagesCovered;
            const moreAvailable = incoming.length < total;
            setHasMore(moreAvailable);
            hasMoreRef.current = moreAvailable;
          }

          // Fill the reading pane; on a phone that would hide the list instead.
          const hasReadingPane = window.matchMedia("(width >= 48rem)").matches;
          if (hasReadingPane && incoming.length > 0 && !selectedMessageIdRef.current) {
            setSelectedMessageId(incoming[0].id);
          }
        }
      } catch (err) {
        console.error("Error loading messages:", err);
      } finally {
        if (!silent && requestSeq === loadMessagesSeqRef.current) {
          setIsLoadingMessages(false);
        }
      }
    },
    [
      selectedAccountId,
      selectedFolderId,
      currentView,
      filterMode,
      debouncedSearch,
      captureMessagesScrollAnchor,
    ],
  );

  useEffect(() => {
    if (currentUser) loadMessages(false, true);
  }, [currentUser, loadMessages]);

  // Load More Messages (Endless Scrolling)
  const loadMoreMessages = useCallback(async () => {
    if (isLoadingMoreRef.current || isLoadingMessages || !hasMoreRef.current) {
      return;
    }

    const viewGen = viewGenerationRef.current;
    isLoadingMoreRef.current = true;
    setIsLoadingMore(true);

    try {
      const nextPage = currentPageRef.current + 1;
      const params = new URLSearchParams();
      if (selectedAccountId) params.append("accountId", selectedAccountId);
      if (selectedFolderId) {
        params.append("folderId", selectedFolderId);
      } else {
        params.append("view", currentView);
      }

      if (filterMode === "unread") params.append("unreadOnly", "true");
      if (filterMode === "starred") params.append("starredOnly", "true");
      if (filterMode === "attachments") params.append("hasAttachments", "true");
      if (debouncedSearch) params.append("query", debouncedSearch);
      params.append("page", String(nextPage));
      params.append("limit", "50");

      const res = await fetch(`/api/messages?${params.toString()}`);
      if (res.ok) {
        const data = await res.json();
        if (viewGen !== viewGenerationRef.current) return;
        const incoming = data.messages || [];

        if (incoming.length > 0) {
          const existingIds = new Set(messagesRef.current.map((m) => m.id));
          const fresh = incoming.filter((m: any) => !existingIds.has(m.id));
          if (fresh.length > 0) {
            // Invalidate any older in-flight silent refresh with a smaller limit
            loadMessagesSeqRef.current += 1;
            captureMessagesScrollAnchor();
            setMessages((prev) => {
              const ids = new Set(prev.map((m) => m.id));
              const toAdd = fresh.filter((m: any) => !ids.has(m.id));
              return toAdd.length === 0 ? prev : [...prev, ...toAdd];
            });
          }
          setCurrentPage(nextPage);
          currentPageRef.current = nextPage;
        }

        const totalPages = data.pagination?.totalPages ?? nextPage;
        const moreAvailable = nextPage < totalPages && incoming.length > 0;
        setHasMore(moreAvailable);
        hasMoreRef.current = moreAvailable;
        if (data.pagination?.total !== undefined) {
          setTotalMessagesCount(data.pagination.total);
        }
      }
    } catch (err) {
      console.error("Error loading more messages:", err);
    } finally {
      setIsLoadingMore(false);
      isLoadingMoreRef.current = false;
    }
  }, [
    selectedAccountId,
    selectedFolderId,
    currentView,
    filterMode,
    debouncedSearch,
    isLoadingMessages,
    captureMessagesScrollAnchor,
  ]);

  // Handle Scroll on Message List Container for Endless Scroll
  const handleMessageListScroll = (e: React.UIEvent<HTMLDivElement>) => {
    const { scrollTop, scrollHeight, clientHeight } = e.currentTarget;
    if (scrollHeight - scrollTop - clientHeight < 600) {
      if (
        hasMoreRef.current &&
        !isLoadingMoreRef.current &&
        !isLoadingMessages
      ) {
        loadMoreMessages();
      }
    }
  };

  const hasLoadedMessages = messages.length > 0;

  // IntersectionObserver for bottom sentinel
  useEffect(() => {
    const sentinel = sentinelRef.current;
    const container = messagesContainerRef.current;
    if (!sentinel || !container || !hasLoadedMessages) return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (
          entries[0].isIntersecting &&
          hasMoreRef.current &&
          !isLoadingMoreRef.current &&
          !isLoadingMessages
        ) {
          loadMoreMessages();
        }
      },
      { root: container, rootMargin: "600px", threshold: 0 },
    );

    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [loadMoreMessages, isLoadingMessages, hasLoadedMessages]);

  // Load Full Message Detail
  useEffect(() => {
    if (!selectedMessageId) {
      setFullMessage(null);
      setThreadMessages([]);
      setExpandedMessageIds(new Set());
      return;
    }

    let isSubscribed = true;
    setIsLoadingDetail(true);

    const activeMsg = messages.find((m) => m.id === selectedMessageId);
    let senderEmail = activeMsg?.fromAddress?.trim().toLowerCase() || "";
    const mMatch = senderEmail.match(/<([^>]+)>/);
    if (mMatch && mMatch[1]) senderEmail = mMatch[1].trim().toLowerCase();
    const isAutoTrusted = Boolean(
      senderEmail &&
      (trustedSenders.has(senderEmail) ||
        (senderEmail.includes("@") &&
          trustedSenders.has(senderEmail.slice(senderEmail.indexOf("@"))))),
    );
    setLoadRemoteImages(preferencesRef.current.remoteImages === "always" || isAutoTrusted);

    fetch(`/api/messages/${selectedMessageId}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!isSubscribed) return;
        if (data?.message) {
          setFullMessage(data.message);
          const threadList: FullMessage[] =
            data.thread && Array.isArray(data.thread) && data.thread.length > 0
              ? data.thread
              : [data.message];
          setThreadMessages(threadList);
          // By default expand the latest message in the thread
          setExpandedMessageIds(
            new Set([threadList[threadList.length - 1].id]),
          );

          // Location-independent support: ensure the message exists in the message list
          // so direct URLs to emails (e.g. moved to trash/spam from another client) render cleanly
          if (!messagesRef.current.some((m) => m.id === data.message.id)) {
            captureMessagesScrollAnchor();
          }
          setMessages((prev) => {
            const exists = prev.some((m) => m.id === data.message.id);
            if (exists) return prev;
            const item: MessageListItem = {
              id: data.message.id,
              accountId: data.message.accountId,
              folderId: data.message.folderId,
              uid: data.message.uid,
              messageId: data.message.messageId,
              threadId: data.message.threadId,
              fromAddress: data.message.fromAddress,
              fromName: data.message.fromName,
              toAddresses: data.message.toAddresses,
              subject: data.message.subject,
              date:
                typeof data.message.date === "string"
                  ? data.message.date
                  : new Date(data.message.date).toISOString(),
              snippet: data.message.snippet,
              isRead: data.message.isRead,
              isStarred: data.message.isStarred,
              hasAttachments: Boolean(
                data.message.attachments && data.message.attachments.length > 0,
              ),
              hasCalendarInvite: Boolean(data.message.hasCalendarInvite),
              account: {
                label: data.message.account?.label || "",
                emailAddress: data.message.account?.emailAddress || "",
              },
              folder: {
                name: data.message.folder?.name || "Folder",
                specialUse: data.message.folder?.specialUse || null,
              },
            };
            return [item, ...prev];
          });

          // Mark as read if not already
          if (!data.message.isRead && preferencesRef.current.markReadOnOpen) {
            fetch(`/api/messages/${selectedMessageId}`, {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ isRead: true }),
            });
            // Update in local message list
            setMessages((prev) =>
              prev.map((m) =>
                m.id === selectedMessageId ? { ...m, isRead: true } : m,
              ),
            );
          }
        }
      })
      .catch((err) => console.error("Error loading full message:", err))
      .finally(() => {
        if (isSubscribed) setIsLoadingDetail(false);
      });

    return () => {
      isSubscribed = false;
    };
  }, [selectedMessageId, trustedSenders]);

  useEffect(() => {
    if (isSenderTrusted) {
      setLoadRemoteImages(true);
    }
  }, [isSenderTrusted]);

  const sseRefreshDebounceTimerRef = useRef<NodeJS.Timeout | null>(null);
  const debouncedRefreshAccountsAndFolders = useCallback(() => {
    if (sseRefreshDebounceTimerRef.current) {
      clearTimeout(sseRefreshDebounceTimerRef.current);
    }
    sseRefreshDebounceTimerRef.current = setTimeout(() => {
      loadAccountsAndFolders();
    }, 300);
  }, [loadAccountsAndFolders]);

  // Real-Time Live Stream SSE Integration
  const { isConnected, notificationPermission, requestNotificationPermission } =
    useLiveStream({
      enabled: Boolean(currentUser),
      onAccountsChanged: () => {
        loadAccountsAndFolders();
        loadMessages(true, false);
      },
      onScheduledUpdated: (data) => {
        const held = heldSends.get(String(data?.id || ""));
        if (held && data?.action !== "retrying" && data?.action !== "created") {
          heldSends.delete(String(data?.id));
        }
        if (data?.action === "sent") {
          toast.success(held ? "Message sent" : "Scheduled message sent", {
            id: held,
            description: data.subject ? `"${data.subject}" · saved to Sent` : "Saved to Sent",
          });
        } else if (data?.action === "retrying") {
          toast.warning("Scheduled message delayed", {
            description: `${data.error || "Temporary error"}. OmniMail will retry automatically.`,
          });
        } else if (data?.action === "failed") {
          const cleanId = String(data.id || "");
          toast.error(held ? "Message not sent" : "Scheduled message failed", {
            id: held,
            description: data.error || "The mail server refused it.",
            action: cleanId
              ? {
                  label: "Retry",
                  onClick: () =>
                    void runAction({
                      label: "Send now",
                      loading: "Sending…",
                      success: "Message sent",
                      run: () =>
                        apiJson(`/api/messages/scheduled/${cleanId}/send-now`, { method: "POST" }),
                    }).then(() => loadMessages(true, false)),
                }
              : undefined,
          });
        }
        loadAccountsAndFolders();
      },
      onNewMessage: (data) => {
        // Coalesce rapid backfill or batch events to prevent UI thrashing
        if (newMessageDebounceTimerRef.current) {
          clearTimeout(newMessageDebounceTimerRef.current);
        }
        newMessageDebounceTimerRef.current = setTimeout(() => {
          loadAccountsAndFolders();
          loadMessages(true, false);
        }, 300);
      },
      onMessageUpdated: (data) => {
        setMessages((prev) =>
          prev.map((m) =>
            m.id === data.id
              ? {
                  ...m,
                  isRead: data.isRead !== undefined ? data.isRead : m.isRead,
                  isStarred:
                    data.isStarred !== undefined ? data.isStarred : m.isStarred,
                }
              : m,
          ),
        );
        if (fullMessage?.id === data.id) {
          setFullMessage((prev) =>
            prev
              ? {
                  ...prev,
                  isRead: data.isRead !== undefined ? data.isRead : prev.isRead,
                  isStarred:
                    data.isStarred !== undefined
                      ? data.isStarred
                      : prev.isStarred,
                }
              : null,
          );
        }
      },
      onMessageDeleted: (data) => {
        captureMessagesScrollAnchor();
        setMessages((prev) => prev.filter((m) => m.id !== data.id));
        if (selectedMessageId === data.id) {
          setSelectedMessageId(null);
          setFullMessage(null);
        }
        debouncedRefreshAccountsAndFolders();
      },
      onFolderUpdated: () => {
        debouncedRefreshAccountsAndFolders();
      },
      onSyncStatus: (data) => {
        if (data?.status === "syncing") {
          setIsSyncing(true);
        } else {
          setIsSyncing(false);
          debouncedRefreshAccountsAndFolders();
        }
      },
      onNotificationClick: openNotificationTarget,
      preferences,
    });

  useEffect(() => {
    return () => {
      if (newMessageDebounceTimerRef.current) {
        clearTimeout(newMessageDebounceTimerRef.current);
      }
      if (sseRefreshDebounceTimerRef.current) {
        clearTimeout(sseRefreshDebounceTimerRef.current);
      }
    };
  }, []);

  // Upcoming Calendar Reminders (10-30 minutes before event)
  useEffect(() => {
    if (!currentUser) return;
    const remindedEvents = new Set<string>();

    const checkUpcomingReminders = async () => {
      try {
        const now = Date.now();
        const start = new Date(now).toISOString();
        const end = new Date(now + 45 * 60 * 1000).toISOString();
        const res = await fetch(
          `/api/calendar?start=${encodeURIComponent(start)}&end=${encodeURIComponent(end)}`,
        );
        if (!res.ok) return;
        const data = await res.json();
        const upcomingList: any[] = data.events || [];

        for (const ev of upcomingList) {
          if (ev.isAllDay) continue;
          const startTime = new Date(ev.startDate).getTime();
          const diffMinutes = Math.round((startTime - now) / 60000);

          if (diffMinutes > 0 && diffMinutes <= 30) {
            const bucket =
              diffMinutes <= 10 ? "10m" : diffMinutes <= 20 ? "20m" : "30m";
            const reminderKey = `${ev.id}-${bucket}`;

            if (!remindedEvents.has(reminderKey)) {
              remindedEvents.add(reminderKey);

              playChime();

              if (
                typeof window !== "undefined" &&
                "Notification" in window &&
                Notification.permission === "granted"
              ) {
                const target: NotificationTarget = {
                  type: "calendar",
                  eventId: ev.id,
                  startDate: ev.startDate,
                };
                const notifUrl = buildNotificationUrl(
                  target,
                  window.location.href,
                );
                const notif = new Notification(
                  `Upcoming Meeting in ${diffMinutes}m: ${ev.summary}`,
                  {
                    body: `${ev.location ? `📍 ${ev.location}\n` : ""}${ev.description ? ev.description.slice(0, 100) : "Event starting soon"}`,
                    icon: "/icon.svg",
                    tag: `calendar-${ev.id}-${bucket}`,
                    data: {
                      ...target,
                      notifUrl,
                      url: notifUrl,
                    },
                  },
                );
                notif.onclick = () => {
                  window.history.pushState({}, "", notifUrl);
                  openNotificationTarget(target);
                  window.focus();
                  notif.close();
                };
              }
            }
          }
        }
      } catch (err) {
        // Silently catch reminder check error
      }
    };

    checkUpcomingReminders();
    const timer = setInterval(checkUpcomingReminders, 60000);
    return () => clearInterval(timer);
  }, [currentUser, openNotificationTarget]);

  // Dynamic Browser Tab Title with unread counter
  useEffect(() => {
    const unread = unifiedCounts.inboxUnread;
    if (unread > 0) {
      document.title = `(${unread}) OmniMail — Unified Webmail & CalDAV Client`;
    } else {
      document.title = "OmniMail — Unified Webmail & CalDAV Client";
    }
  }, [unifiedCounts.inboxUnread]);

  // Manual Refresh / Sync
  const handleTriggerSync = async () => {
    setIsSyncing(true);
    try {
      await runAction({
        label: "Sync",
        loading: "Syncing mail…",
        run: () =>
          postJson<{ pending?: boolean; results?: Array<{ label: string; mail?: { success?: boolean; error?: string; newCount?: number } | null }> }>(
            "/api/sync",
            { accountId: selectedAccountId || undefined },
          ),
        success: (data) => {
          const failed = (data.results || []).filter((r) => r.mail && r.mail.success === false);
          if (failed.length > 0) {
            toast.warning(`Sync finished with ${failed.length} account error(s)`, {
              description: failed.map((f) => `${f.label}: ${f.mail?.error || "failed"}`).join(" · "),
              action: { label: "Retry", onClick: () => void handleTriggerSync() },
            });
            return null;
          }
          if (data.pending) return "Still syncing. New mail appears as it arrives.";
          const fresh = (data.results || []).reduce((n, r) => n + (r.mail?.newCount || 0), 0);
          return fresh > 0 ? `Synced · ${fresh} new message${fresh === 1 ? "" : "s"}` : "Mail is up to date";
        },
      });
      await Promise.all([loadAccountsAndFolders(), loadMessages(true, false)]);
    } finally {
      setIsSyncing(false);
    }
  };

  const patchMessage = (msgId: string, body: Record<string, unknown>) =>
    apiJson(`/api/messages/${msgId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

  const accountOfMessage = (msgId: string) =>
    messages.find((m) => m.id === msgId)?.accountId ?? null;

  // Toggle Star on Message
  const handleToggleStar = async (
    msgId: string,
    currentVal: boolean,
    e?: React.MouseEvent,
  ) => {
    e?.stopPropagation();
    const newVal = !currentVal;
    const apply = (val: boolean) => {
      setMessages((prev) =>
        prev.map((m) => (m.id === msgId ? { ...m, isStarred: val } : m)),
      );
      setFullMessage((prev) =>
        prev && prev.id === msgId ? { ...prev, isStarred: val } : prev,
      );
    };

    apply(newVal); // optimistic
    const ok = await runAction({
      label: newVal ? "Star" : "Unstar",
      run: () => patchMessage(msgId, { isStarred: newVal }),
      success: newVal ? "Starred" : "Star removed",
      accountId: accountOfMessage(msgId),
    });
    if (ok === undefined) apply(currentVal); // revert on final failure
  };

  // Toggle Read / Unread
  const handleToggleRead = async (msgId: string, currentVal: boolean) => {
    const newVal = !currentVal;
    const apply = (val: boolean) => {
      setMessages((prev) =>
        prev.map((m) => (m.id === msgId ? { ...m, isRead: val } : m)),
      );
      setFullMessage((prev) =>
        prev && prev.id === msgId ? { ...prev, isRead: val } : prev,
      );
    };
    apply(newVal);
    const ok = await runAction({
      label: newVal ? "Mark as read" : "Mark as unread",
      run: () => patchMessage(msgId, { isRead: newVal }),
      success: newVal ? "Marked as read" : "Marked as unread",
      accountId: accountOfMessage(msgId),
    });
    if (ok === undefined) apply(currentVal);
    loadAccountsAndFolders();
  };

  const undoAction = (run: () => Promise<unknown>): ToastAction => ({
    label: "Undo",
    onClick: () => {
      void runAction({ label: "Undo", success: "Undone", run }).then(() => {
        loadMessages(true, false);
        loadAccountsAndFolders();
      });
    },
  });

  /** Puts messages back in the folders they are in now. */
  const undoMove = (ids: string[]): ToastAction | undefined => {
    const known = [...messages, ...threadMessages, ...(fullMessage ? [fullMessage] : [])];
    const origins = Map.groupBy(ids, (id) => known.find((m) => m.id === id)?.folderId);
    if (origins.has(undefined)) return undefined;
    return undoAction(() =>
      Promise.all(
        [...origins].map(([folderId, messageIds]) =>
          postJson("/api/messages/batch", { action: "move", folderId, messageIds }),
        ),
      ),
    );
  };

  const isInTrash = (msgId: string) => {
    const known = messages.find((m) => m.id === msgId) ?? (fullMessage?.id === msgId ? fullMessage : null);
    const folder = folders.find((f) => f.id === known?.folderId);
    return currentView === "trash" || roleOf(folder) === "trash";
  };

  const removeFromListAfter = async (
    msgId: string,
    label: string,
    success: string,
    run: () => Promise<unknown>,
    undo: ToastAction | undefined = undoMove([msgId]),
  ) => {
    const accountId = accountOfMessage(msgId);
    const ok = await runAction({ label, run, success, accountId, successAction: undo });
    if (ok !== undefined) dropFromList(msgId);
  };

  const dropFromList = (msgId: string) => {
    captureMessagesScrollAnchor();
    setMessages((prev) => prev.filter((m) => m.id !== msgId));
    if (selectedMessageId === msgId) {
      handleClearSelectedMessage();
    }
    loadAccountsAndFolders();
  };

  const removeWithoutUndo = async (msgId: string, label: string, success: string, run: () => Promise<unknown>) => {
    const ok = await runAction({ label, run, success, accountId: accountOfMessage(msgId) });
    if (ok !== undefined) dropFromList(msgId);
  };

  // Move Message to Trash / Delete
  const handleDeleteMessage = (msgId: string) => {
    const remove = () => apiJson(`/api/messages/${msgId}`, { method: "DELETE" });
    if (isInTrash(msgId)) {
      if (!window.confirm("Delete this message for good? This cannot be undone.")) return;
      return removeWithoutUndo(msgId, "Delete", "Deleted", remove);
    }
    if (preferencesRef.current.confirmDelete && !window.confirm("Delete this message?")) return;
    return removeFromListAfter(msgId, "Delete", "Moved to Trash", remove);
  };

  const handleSnoozeMessage = (msgId: string, until: Date | null) =>
    removeFromListAfter(
      msgId,
      until ? "Snooze" : "Unsnooze",
      until ? `Snoozed until ${format(until, "EEE d MMM, HH:mm")}` : "Back in the Inbox",
      () =>
        postJson("/api/messages/batch", {
          messageIds: [msgId],
          action: until ? "snooze" : "unsnooze",
          until: until?.toISOString(),
        }),
      undoAction(() =>
        until
          ? postJson("/api/messages/batch", { messageIds: [msgId], action: "unsnooze" })
          : postJson("/api/messages/batch", {
              messageIds: [msgId],
              action: "snooze",
              until: messages.find((m) => m.id === msgId)?.snoozedUntil,
            }),
      ),
    );

  const handleBlockSender = async (address: string) => {
    if (!window.confirm(`Block ${address}? New mail from this address goes straight to Spam.`)) return;
    await runAction({
      label: "Block sender",
      success: `${address} is blocked`,
      successAction: undoAction(() => postJson("/api/blocked-senders", { email: address }, { method: "DELETE" })),
      run: () => postJson("/api/blocked-senders", { email: address }),
    });
  };

  const handlePrintMessage = (msg: FullMessage) =>
    printMail({
      html: msg.bodyHtml,
      text: msg.bodyText,
      loadRemoteImages,
      imageToken,
      print: {
        subject: msg.subject || "(No Subject)",
        lines: [
          ["From", msg.fromName ? `${msg.fromName} <${msg.fromAddress}>` : msg.fromAddress],
          ["To", parseAddressesForDisplay(msg.toAddresses).join(", ")],
          ["Date", format(parseISO(msg.date), "PPPP p")],
        ],
      },
    });

  const openRules = (draft: RuleInput | null) => {
    setRuleDraft(draft);
    setAccountModalTab("rules");
    setIsAccountModalOpen(true);
  };

  const handleViewAction = async (action: "mark-read" | "delete") => {
    const view = currentView === "drafts" || currentView === "sent" ? "all" : currentView;
    const name = view === "spam" ? "Spam" : "Trash";
    if (action === "delete" && !window.confirm(`Permanently delete everything in ${name}?`)) return;
    const done = await runAction({
      label: action === "delete" ? `Empty ${name}` : "Mark all as read",
      success: action === "delete" ? `${name} emptied` : "All marked as read",
      run: () =>
        postJson("/api/messages/batch", { action, view, accountId: selectedAccountId || undefined }),
    });
    if (done === undefined) return;
    loadMessages(true, false);
    loadAccountsAndFolders();
  };

  // Archive Single Message
  const handleArchiveMessage = (msgId: string) =>
    removeFromListAfter(msgId, "Archive", "Archived", () =>
      postJson("/api/messages/batch", { messageIds: [msgId], action: "archive" }),
    );

  // Move Single Message to Spam
  const handleSpamMessage = (msgId: string) =>
    removeFromListAfter(msgId, "Move to Spam", "Moved to Spam", () =>
      postJson("/api/messages/batch", { messageIds: [msgId], action: "spam" }),
    );

  // Mark Single Message as Not Spam (move back to Inbox)
  const handleNotSpamMessage = (msgId: string) =>
    removeFromListAfter(msgId, "Not spam", "Moved to Inbox", () =>
      postJson("/api/messages/batch", { messageIds: [msgId], action: "inbox" }),
    );

  // Reset multi-selection when view or search query changes
  useEffect(() => {
    setSelectedMessageIds(new Set());
    setLastSelectedMessageIndex(null);
    setIsSelectionDropdownOpen(false);
  }, [
    selectedAccountId,
    selectedFolderId,
    currentView,
    filterMode,
    debouncedSearch,
  ]);

  // Multi-selection Handlers
  const handleToggleSelectMessage = (
    id: string,
    index: number,
    shiftKey: boolean,
    e?: React.MouseEvent,
  ) => {
    e?.stopPropagation();

    if (shiftKey && lastSelectedMessageIndex !== null) {
      const startIndex = Math.min(lastSelectedMessageIndex, index);
      const endIndex = Math.max(lastSelectedMessageIndex, index);
      const rangeIds = messages
        .slice(startIndex, endIndex + 1)
        .map((m) => m.id);

      setSelectedMessageIds((prev) => {
        const next = new Set(prev);
        rangeIds.forEach((msgId) => next.add(msgId));
        return next;
      });
    } else {
      setSelectedMessageIds((prev) => {
        const next = new Set(prev);
        // If nothing is batch-selected yet but a message is currently open for
        // reading, treat it as implicitly selected so it isn't dropped from the
        // selection when the user Cmd/Ctrl-clicks a second message.
        if (next.size === 0 && selectedMessageId && selectedMessageId !== id) {
          next.add(selectedMessageId);
        }
        if (next.has(id)) {
          next.delete(id);
        } else {
          next.add(id);
        }
        return next;
      });
      setLastSelectedMessageIndex(index);
    }
  };

  const handleSelectAll = () => {
    setSelectedMessageIds(new Set(messages.map((m) => m.id)));
    setIsSelectionDropdownOpen(false);
  };

  const handleDeselectAll = () => {
    setSelectedMessageIds(new Set());
    setLastSelectedMessageIndex(null);
    setIsSelectionDropdownOpen(false);
  };

  // Keyboard shortcuts: Cmd/Ctrl + A to select all, Escape to deselect all
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const activeTag = document.activeElement?.tagName.toLowerCase();
      const isEditable =
        document.activeElement?.getAttribute("contenteditable") === "true";
      if (activeTag === "input" || activeTag === "textarea" || isEditable) {
        return;
      }

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "a") {
        if (messages.length > 0) {
          e.preventDefault();
          setSelectedMessageIds(new Set(messages.map((m) => m.id)));
        }
      } else if (e.key === "Escape") {
        if (selectedMessageIds.size > 0) {
          setSelectedMessageIds(new Set());
          setLastSelectedMessageIndex(null);
        }
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [messages, selectedMessageIds]);

  // Single-key shortcuts (Gmail-style), read through a ref so the listener is bound once.
  const shortcutHandlers = useRef<(action: ShortcutAction) => void>(() => {});
  shortcutHandlers.current = (action) => {
    if (currentTab !== "mail") return;
    if (action === "help") return setIsShortcutHelpOpen(true);
    if (action === "undo") {
      const last = getToasts().findLast((t) => t.action?.label === "Undo");
      if (!last) return;
      toast.dismiss(last.id);
      return last.action?.onClick();
    }
    if (action === "compose") {
      setComposerMode("new");
      setComposerDraftMessage(null);
      setComposerScheduledEmail(null);
      setComposerInitialBody("");
      return setIsComposerOpen(true);
    }
    if (action === "search") {
      document.querySelector<HTMLInputElement>("input[data-mail-search]")?.focus();
      return;
    }
    const index = messages.findIndex((m) => m.id === selectedMessageId);
    if (action === "next" || action === "previous") {
      const next = messages[index === -1 ? 0 : index + (action === "next" ? 1 : -1)];
      if (next) handleSelectMessage(next.id);
      return;
    }
    const current = messages[index];
    if (!current || currentView === "scheduled") return;
    if (action === "archive") return void handleArchiveMessage(current.id);
    if (action === "delete") return void handleDeleteMessage(current.id);
    if (action === "star") return void handleToggleStar(current.id, current.isStarred);
    if (action === "toggle-read") return void handleToggleRead(current.id, current.isRead);
    // reply, reply-all, forward
    setComposerTargetMessage(quickReplyTargetMsg);
    setComposerInitialBody("");
    setComposerMode(action);
    setIsComposerOpen(true);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!preferencesRef.current.keyboardShortcuts || e.defaultPrevented) return;
      const target = document.activeElement as HTMLElement | null;
      const typing =
        Boolean(target?.isContentEditable) ||
        ["INPUT", "TEXTAREA", "SELECT"].includes(target?.tagName ?? "") ||
        Boolean(document.querySelector("dialog[open], [data-modal]"));
      const action = shortcutFor({ key: e.key, metaKey: e.metaKey, ctrlKey: e.ctrlKey, altKey: e.altKey, typing });
      if (!action) return;
      e.preventDefault();
      shortcutHandlers.current(action);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const handleSelectByFilter = (
    type: "all" | "none" | "read" | "unread" | "starred",
  ) => {
    setIsSelectionDropdownOpen(false);
    if (type === "none") {
      setSelectedMessageIds(new Set());
      setLastSelectedMessageIndex(null);
      return;
    }
    if (type === "all") {
      setSelectedMessageIds(new Set(messages.map((m) => m.id)));
      return;
    }
    if (type === "read") {
      setSelectedMessageIds(
        new Set(messages.filter((m) => m.isRead).map((m) => m.id)),
      );
      return;
    }
    if (type === "unread") {
      setSelectedMessageIds(
        new Set(messages.filter((m) => !m.isRead).map((m) => m.id)),
      );
      return;
    }
    if (type === "starred") {
      setSelectedMessageIds(
        new Set(messages.filter((m) => m.isStarred).map((m) => m.id)),
      );
      return;
    }
  };

  const handleBatchAction = async (
    action:
      | "mark-read"
      | "mark-unread"
      | "star"
      | "unstar"
      | "trash"
      | "archive"
      | "inbox"
      | "spam"
      | "delete",
  ) => {
    if (selectedMessageIds.size === 0 || isBatchProcessing) return;

    if (action === "delete") {
      const ok = window.confirm(
        `Are you sure you want to permanently delete ${selectedMessageIds.size} message(s)? This action cannot be undone.`,
      );
      if (!ok) return;
    }

    const idsToProcess = Array.from(selectedMessageIds);
    const undo =
      action === "trash" || action === "archive" || action === "inbox" || action === "spam"
        ? undoMove(idsToProcess)
        : undefined;
    setIsBatchProcessing(true);

    // Optimistic UI updates
    if (action === "mark-read") {
      setMessages((prev) =>
        prev.map((m) =>
          selectedMessageIds.has(m.id) ? { ...m, isRead: true } : m,
        ),
      );
    } else if (action === "mark-unread") {
      setMessages((prev) =>
        prev.map((m) =>
          selectedMessageIds.has(m.id) ? { ...m, isRead: false } : m,
        ),
      );
    } else if (action === "star") {
      setMessages((prev) =>
        prev.map((m) =>
          selectedMessageIds.has(m.id) ? { ...m, isStarred: true } : m,
        ),
      );
    } else if (action === "unstar") {
      setMessages((prev) =>
        prev.map((m) =>
          selectedMessageIds.has(m.id) ? { ...m, isStarred: false } : m,
        ),
      );
    } else if (
      action === "trash" ||
      action === "archive" ||
      action === "delete" ||
      (action === "inbox" && currentView !== "inbox") ||
      (action === "spam" && currentView !== "spam")
    ) {
      captureMessagesScrollAnchor();
      setMessages((prev) => prev.filter((m) => !selectedMessageIds.has(m.id)));
      if (selectedMessageId && selectedMessageIds.has(selectedMessageId)) {
        handleClearSelectedMessage();
      }
    }

    const n = idsToProcess.length;
    const noun = `${n} message${n === 1 ? "" : "s"}`;
    const labels: Record<typeof action, [string, string]> = {
      "mark-read": [`Mark ${noun} as read`, `Marked ${noun} as read`],
      "mark-unread": [`Mark ${noun} as unread`, `Marked ${noun} as unread`],
      star: [`Star ${noun}`, `Starred ${noun}`],
      unstar: [`Unstar ${noun}`, `Removed star from ${noun}`],
      trash: [`Move ${noun} to Trash`, `Moved ${noun} to Trash`],
      archive: [`Archive ${noun}`, `Archived ${noun}`],
      inbox: [`Move ${noun} to Inbox`, `Moved ${noun} to Inbox`],
      spam: [`Move ${noun} to Spam`, `Moved ${noun} to Spam`],
      delete: [`Delete ${noun} permanently`, `Deleted ${noun}`],
    };
    try {
      const ok = await runAction({
        label: labels[action][0],
        success: labels[action][1],
        successAction: undo,
        loading: n > 20 ? `${labels[action][0]}…` : undefined,
        run: () =>
          postJson("/api/messages/batch", {
            messageIds: idsToProcess,
            action,
            // Only this button, behind its confirmation, removes mail for good.
            permanent: action === "delete" || undefined,
          }),
      });
      if (ok !== undefined) {
        setSelectedMessageIds(new Set());
        setLastSelectedMessageIndex(null);
      }
      // Reload either way: on failure this restores the optimistic changes.
      await Promise.all([loadMessages(true, false), loadAccountsAndFolders()]);
    } finally {
      setIsBatchProcessing(false);
    }
  };

  const customFolderTargets = useMemo(() => {
    return folders
      .filter((f) => holdsMail(f) && !isStarredFolder(f) && roleOf(f) === null)
      .map((f) => {
        const acc = accounts.find((a) => a.id === f.accountId);
        const cleanName = f.name.replace(/^\[Gmail\]\/?/i, "").trim();
        return {
          id: f.id,
          name: cleanName,
          accountLabel: acc?.label || acc?.emailAddress || "",
        };
      });
  }, [folders, accounts]);

  const handleMoveMessages = async (
    ids: string[],
    destination:
      | "inbox"
      | "archive"
      | "spam"
      | "trash"
      | { folderId: string; folderName?: string },
  ) => {
    if (ids.length === 0 || isBatchProcessing) return;
    const idsSet = new Set(ids);
    const undo = undoMove(ids);
    setIsBatchProcessing(true);

    // Optimistic UI updates
    captureMessagesScrollAnchor();
    setMessages((prev) => prev.filter((m) => !idsSet.has(m.id)));
    if (selectedMessageId && idsSet.has(selectedMessageId)) {
      handleClearSelectedMessage();
    }
    setSelectedMessageIds((prev) => {
      const next = new Set(prev);
      ids.forEach((id) => next.delete(id));
      return next;
    });

    const payload =
      typeof destination === "string"
        ? { messageIds: ids, action: destination }
        : {
            messageIds: ids,
            action: "move",
            folderId: destination.folderId,
          };
    const where =
      typeof destination === "string"
        ? destination === "inbox"
          ? "Inbox"
          : destination === "archive"
            ? "Archive"
            : destination === "spam"
              ? "Spam"
              : "Trash"
        : destination.folderName || "folder";
    const noun = `${ids.length} message${ids.length === 1 ? "" : "s"}`;
    try {
      await runAction({
        label: `Move ${noun} to ${where}`,
        success: `Moved ${noun} to ${where}`,
        successAction: undo,
        run: () => postJson("/api/messages/batch", payload),
      });
      // Reload either way: on failure this brings the messages back.
      await Promise.all([loadMessages(true, false), loadAccountsAndFolders()]);
    } finally {
      setIsBatchProcessing(false);
    }
  };

  const handleMessageContextMenu = (
    e: React.MouseEvent,
    msg: MessageListItem,
  ) => {
    e.preventDefault();
    e.stopPropagation();
    if (!selectedMessageIds.has(msg.id)) {
      setSelectedMessageIds(new Set([msg.id]));
    }
    const menuWidth = 220;
    const menuHeight = 340;
    const x = Math.min(e.clientX, window.innerWidth - menuWidth - 10);
    const y = Math.min(e.clientY, window.innerHeight - menuHeight - 10);
    setContextMenu({ x, y, message: msg });
    setContextMenuFolderSubmenuOpen(false);
  };

  // Quick Reply AI handlers
  const handleQuickReplyRephrase = async () => {
    if (!quickReplyText.trim() || !activeDisplayMessage) return;
    const targetMsg = quickReplyTargetMsg || activeDisplayMessage;
    setIsQuickReplyRephrasing(true);
    setQuickReplyUndoText(quickReplyText);
    try {
      const res = await fetch("/api/ai/assist", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "rephrase",
          text: quickReplyText,
          messageId: targetMsg.id,
          subject: targetMsg.subject,
          recipient: quickReplyRecipients?.toAddress || targetMsg.fromAddress,
          threadMessages: displayThreadMessages.map((m) => ({
            id: m.id,
            from: m.fromName ? `${m.fromName} <${m.fromAddress}>` : m.fromAddress,
            to: m.toAddresses,
            date: m.date,
            subject: m.subject,
            body: m.bodyText || m.bodyHtml,
          })),
        }),
      });
      if (res.ok) {
        const data = await res.json();
        if (data.text) {
          setQuickReplyText(data.text);
        }
      }
    } catch (e) {
      console.error("Quick reply rephrase failed:", e);
    } finally {
      setIsQuickReplyRephrasing(false);
    }
  };

  const handleQuickReplyDraft = async () => {
    if (!activeDisplayMessage) return;
    const targetMsg = quickReplyTargetMsg || activeDisplayMessage;
    setIsQuickReplyAiDrafting(true);
    setQuickReplyUndoText(quickReplyText);
    try {
      const res = await fetch("/api/ai/assist", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "draft",
          text: quickReplyText,
          instruction: quickReplyAiInstruction || "Draft a helpful, professional reply based on the thread context.",
          messageId: targetMsg.id,
          subject: targetMsg.subject,
          recipient: quickReplyRecipients?.toAddress || targetMsg.fromAddress,
          threadMessages: displayThreadMessages.map((m) => ({
            id: m.id,
            from: m.fromName ? `${m.fromName} <${m.fromAddress}>` : m.fromAddress,
            to: m.toAddresses,
            date: m.date,
            subject: m.subject,
            body: m.bodyText || m.bodyHtml,
          })),
        }),
      });
      if (res.ok) {
        const data = await res.json();
        if (data.text) {
          setQuickReplyText(data.text);
          setShowQuickReplyAiPrompt(false);
          setQuickReplyAiInstruction("");
        }
      }
    } catch (e) {
      console.error("Quick reply draft failed:", e);
    } finally {
      setIsQuickReplyAiDrafting(false);
    }
  };

  // Quick Reply handler
  const handleSendQuickReply = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!quickReplyText.trim() || !activeDisplayMessage) return;

    // Use the latest message in the thread as the quote target
    const targetMsg =
      displayThreadMessages.length > 0
        ? displayThreadMessages[displayThreadMessages.length - 1]
        : activeDisplayMessage;

    const recipientAddress =
      quickReplyRecipients?.toAddress || targetMsg.fromAddress;

    setIsSendingQuickReply(true);
    try {
      const quotedHtml = buildQuotedHtml(targetMsg);
      const quotedText = buildQuotedPlaintext(targetMsg);
      const bodyHtml = `<div>${escapeHtml(quickReplyText).replace(/\n/g, "<br>")}</div><br>${quotedHtml}`;
      const bodyText = `${quickReplyText}${quotedText}`;

      const sent = await sendWithFeedback(
        {
          accountId: targetMsg.accountId,
          to: [recipientAddress],
          subject: targetMsg.subject?.toLowerCase().startsWith("re:")
            ? targetMsg.subject
            : `Re: ${targetMsg.subject || ""}`,
          bodyHtml,
          bodyText,
          inReplyTo: targetMsg.messageId || undefined,
          references: targetMsg.messageId || targetMsg.threadId || undefined,
          threadId: targetMsg.threadId || targetMsg.messageId || undefined,
        },
        { label: "Send reply" },
      );

      if (sent) {
        setQuickReplyText("");
        if (selectedMessageId) {
          fetch(`/api/messages/${selectedMessageId}`)
            .then((r) => (r.ok ? r.json() : null))
            .then((d) => {
              if (d?.thread) {
                setThreadMessages(d.thread);
                setExpandedMessageIds((prev) => {
                  const next = new Set(prev);
                  next.add(d.thread[d.thread.length - 1].id);
                  return next;
                });
              }
            });
        }
        loadMessages(true, false);
        loadAccountsAndFolders();
      }
      // On failure the reply text stays in the box and the toast offers Retry.
    } finally {
      setIsSendingQuickReply(false);
    }
  };

  const formatMessageDate = (dateStr: string) => {
    try {
      const d = parseISO(dateStr);
      if (isToday(d)) return format(d, "HH:mm");
      if (isYesterday(d)) return "Yesterday";
      return format(d, "MMM d");
    } catch {
      return dateStr;
    }
  };

  const toggleAgendaSidebar = () => {
    setIsAgendaSidebarOpen((prev) => {
      const next = !prev;
      if (typeof window !== "undefined") {
        localStorage.setItem("omnimail_agenda_sidebar_open", String(next));
      }
      return next;
    });
  };

  const toggleAccountExpand = (accId: string) => {
    setExpandedAccounts((prev) => ({ ...prev, [accId]: !prev[accId] }));
  };

  const openNewMessage = () => {
    setComposerInitialBody("");
    setComposerScheduledEmail(null);
    setComposerDraftMessage(null);
    setComposerMode("new");
    setIsComposerOpen(true);
  };
  const openFolder = folders.find((f) => f.id === selectedFolderId);
  const viewTitle =
    currentTab === "calendar"
      ? "Calendar"
      : openFolder
        ? (SYSTEM_FOLDERS.find(([role]) => role === roleOf(openFolder))?.[1] ?? openFolder.name.replace(/^\[Gmail\]\/?/i, ""))
        : currentView === "inbox" ? "All Inboxes" : currentView.charAt(0).toUpperCase() + currentView.slice(1);

  if (!authChecked) {
    return (
      <div className="min-h-screen w-screen bg-slate-950 flex flex-col items-center justify-center text-slate-400 gap-3 select-none">
        <Loader2 className="w-8 h-8 animate-spin text-blue-500" />
        <span className="text-xs font-medium tracking-wide">
          Starting OmniMail...
        </span>
      </div>
    );
  }

  if (!currentUser) {
    return <AuthScreen isSetup={setupRequired} oidcEnabled={oidcEnabled} onSuccess={() => window.location.reload()} />;
  }

  return (
    <ErrorBoundary>
      <div className="app-shell flex h-dvh w-screen overflow-hidden bg-slate-900 text-slate-100 select-none">
        {/* ========================================================================= */}
        {/* 1. LEFT PANE / SIDEBAR NAVIGATION */}
        {/* ========================================================================= */}
        <header className="app-topbar">
          <button type="button" className="app-topbar-button" aria-label="Open menu" aria-expanded={isNavOpen} onClick={() => setIsNavOpen(true)}>
            <Menu className="size-5" aria-hidden="true" />
          </button>
          <span className="flex-1 truncate text-sm font-semibold text-white">{viewTitle}</span>
          <button type="button" className="app-topbar-button" aria-label="New message" onClick={openNewMessage}>
            <PenLine className="size-5" aria-hidden="true" />
          </button>
        </header>
        {isNavOpen && <div className="app-scrim" onClick={() => setIsNavOpen(false)} />}
        <aside data-open={isNavOpen || undefined} aria-label="Mailboxes" className="app-nav w-64 bg-slate-900 border-r border-slate-800 flex flex-col shrink-0">
          {/* Top App Title & Real-time Live Status */}
          <div className="flex items-center justify-between px-4 py-3.5 border-b border-slate-800">
            <div className="flex items-center gap-2.5">
              <div className="w-7 h-7 rounded-lg bg-blue-600 flex items-center justify-center text-white shadow-sm font-bold text-xs tracking-wider">
                OM
              </div>
              <div>
                <h1 className="text-sm font-bold text-white tracking-tight flex items-center gap-1.5">
                  OmniMail
                </h1>
                <div className="flex items-center gap-1.5 text-[10px] text-slate-400">
                  <span
                    className={`w-1.5 h-1.5 rounded-full ${
                      isConnected
                        ? "bg-emerald-500 animate-pulse"
                        : "bg-amber-500"
                    }`}
                  />
                  <span>{isConnected ? "Live Stream" : "Connecting..."}</span>
                </div>
              </div>
            </div>

            <div className="flex items-center gap-1">
              <button
                onClick={() => {
                  setAccountModalTab("notifications");
                  setIsAccountModalOpen(true);
                }}
                className={`p-1.5 rounded transition-colors ${
                  notificationPermission === "granted"
                    ? "text-emerald-400 hover:bg-slate-800"
                    : "text-amber-400 hover:bg-slate-800"
                }`}
                title={
                  notificationPermission === "granted"
                    ? "Desktop notifications active (Click to manage)"
                    : "Enable desktop notifications (Click to configure)"
                }
              >
                {notificationPermission === "granted" ? (
                  <Bell className="w-4 h-4" />
                ) : (
                  <BellOff className="w-4 h-4" />
                )}
              </button>

              <button
                onClick={() => {
                  setAccountModalTab("preferences");
                  setIsAccountModalOpen(true);
                }}
                className="p-1.5 rounded hover:bg-slate-800 text-slate-400 hover:text-white transition-colors"
                title="Settings & Accounts"
              >
                <Settings className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Compose Button */}
          <div className="p-3">
            <button
              onClick={() => {
                setComposerInitialBody("");
                setComposerScheduledEmail(null);
                setComposerDraftMessage(null);
                setComposerMode("new");
                setIsComposerOpen(true);
              }}
              className="w-full flex items-center justify-center gap-2 py-2 px-4 bg-blue-600 hover:bg-blue-500 text-white rounded-lg text-xs font-semibold shadow-md transition-all active:scale-[0.98]"
            >
              <Plus className="w-4 h-4" />
              <span>New Message</span>
            </button>
          </div>

          {/* Navigation Views */}
          <div className="flex-1 overflow-y-auto px-2 space-y-5 text-xs">
            {/* Main Views */}
            <div className="space-y-0.5">
              <button
                onClick={() => {
                  setSelectedAccountId(null);
                  handleNavigateFolder("inbox");
                }}
                onDragOver={(e) => {
                  e.preventDefault();
                  e.dataTransfer.dropEffect = "move";
                  setDragOverFolderKey("inbox");
                }}
                onDragLeave={(e) => {
                  if (e.currentTarget.contains(e.relatedTarget as Node)) return;
                  setDragOverFolderKey(null);
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragOverFolderKey(null);
                  let ids = draggedMessageIds;
                  try {
                    const raw =
                      e.dataTransfer.getData("application/json") ||
                      e.dataTransfer.getData("text/plain");
                    if (raw) ids = JSON.parse(raw);
                  } catch {}
                  if (ids && ids.length > 0) {
                    handleMoveMessages(ids, "inbox");
                  }
                }}
                className={`w-full flex items-center justify-between px-3 py-2 rounded-lg font-medium transition-all ${
                  dragOverFolderKey === "inbox"
                    ? "ring-2 ring-blue-500 bg-blue-600/30 text-white font-semibold scale-[1.02]"
                    : currentTab === "mail" &&
                      currentView === "inbox" &&
                      !selectedFolderId &&
                      !selectedAccountId
                    ? "bg-slate-800 text-white shadow-xs"
                    : "text-slate-400 hover:text-slate-200 hover:bg-slate-800/50"
                }`}
              >
                <div className="flex items-center gap-2.5">
                  <Inbox className="w-4 h-4 text-blue-400" />
                  <span>All Inboxes</span>
                </div>
                {unifiedCounts.inboxUnread > 0 && (
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-blue-600 text-white">
                    {unifiedCounts.inboxUnread}
                  </span>
                )}
              </button>

              <button
                onClick={() => {
                  setSelectedAccountId(null);
                  handleNavigateFolder("starred");
                }}
                className={`w-full flex items-center justify-between px-3 py-2 rounded-lg font-medium transition-colors ${
                  currentTab === "mail" &&
                  currentView === "starred" &&
                  !selectedFolderId &&
                  !selectedAccountId
                    ? "bg-slate-800 text-white"
                    : "text-slate-400 hover:text-slate-200 hover:bg-slate-800/50"
                }`}
              >
                <div className="flex items-center gap-2.5">
                  <Star className="w-4 h-4 text-amber-400" />
                  <span>Starred</span>
                </div>
                {unifiedCounts.starred > 0 && (
                  <span className="text-[11px] text-slate-400">
                    {unifiedCounts.starred}
                  </span>
                )}
              </button>

              <button
                onClick={() => {
                  setSelectedAccountId(null);
                  handleNavigateFolder("sent");
                }}
                className={`w-full flex items-center justify-between px-3 py-2 rounded-lg font-medium transition-colors ${
                  currentTab === "mail" &&
                  currentView === "sent" &&
                  !selectedFolderId &&
                  !selectedAccountId
                    ? "bg-slate-800 text-white"
                    : "text-slate-400 hover:text-slate-200 hover:bg-slate-800/50"
                }`}
              >
                <div className="flex items-center gap-2.5">
                  <Send className="w-4 h-4 text-emerald-400" />
                  <span>Sent</span>
                </div>
              </button>

              <button
                onClick={() => {
                  setSelectedAccountId(null);
                  handleNavigateFolder("drafts");
                }}
                className={`w-full flex items-center justify-between px-3 py-2 rounded-lg font-medium transition-colors ${
                  currentTab === "mail" &&
                  currentView === "drafts" &&
                  !selectedFolderId &&
                  !selectedAccountId
                    ? "bg-slate-800 text-white"
                    : "text-slate-400 hover:text-slate-200 hover:bg-slate-800/50"
                }`}
              >
                <div className="flex items-center gap-2.5">
                  <FileText className="w-4 h-4 text-amber-400" />
                  <span>Drafts</span>
                </div>
                {(unifiedCounts.drafts ?? 0) > 0 && (
                  <span className="text-[11px] text-slate-400">
                    {unifiedCounts.drafts}
                  </span>
                )}
              </button>

              <button
                onClick={() => {
                  setSelectedAccountId(null);
                  handleNavigateFolder("scheduled");
                }}
                className={`w-full flex items-center justify-between px-3 py-2 rounded-lg font-medium transition-colors ${
                  currentTab === "mail" &&
                  currentView === "scheduled" &&
                  !selectedFolderId &&
                  !selectedAccountId
                    ? "bg-slate-800 text-white"
                    : "text-slate-400 hover:text-slate-200 hover:bg-slate-800/50"
                }`}
              >
                <div className="flex items-center gap-2.5">
                  <Clock className="w-4 h-4 text-sky-400" />
                  <span>Scheduled</span>
                </div>
                {(unifiedCounts.scheduled ?? 0) > 0 && (
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-sky-600 text-white">
                    {unifiedCounts.scheduled}
                  </span>
                )}
              </button>

              <button
                onClick={() => {
                  setSelectedAccountId(null);
                  handleNavigateFolder("snoozed");
                }}
                className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg font-medium transition-colors ${
                  currentTab === "mail" && currentView === "snoozed" && !selectedFolderId && !selectedAccountId
                    ? "bg-slate-800 text-white"
                    : "text-slate-400 hover:text-slate-200 hover:bg-slate-800/50"
                }`}
              >
                <AlarmClock className="w-4 h-4 text-amber-400" />
                <span>Snoozed</span>
              </button>

              <button
                onClick={() => {
                  setSelectedAccountId(null);
                  handleNavigateFolder("archive");
                }}
                onDragOver={(e) => {
                  e.preventDefault();
                  e.dataTransfer.dropEffect = "move";
                  setDragOverFolderKey("archive");
                }}
                onDragLeave={(e) => {
                  if (e.currentTarget.contains(e.relatedTarget as Node)) return;
                  setDragOverFolderKey(null);
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragOverFolderKey(null);
                  let ids = draggedMessageIds;
                  try {
                    const raw =
                      e.dataTransfer.getData("application/json") ||
                      e.dataTransfer.getData("text/plain");
                    if (raw) ids = JSON.parse(raw);
                  } catch {}
                  if (ids && ids.length > 0) {
                    handleMoveMessages(ids, "archive");
                  }
                }}
                className={`w-full flex items-center justify-between px-3 py-2 rounded-lg font-medium transition-all ${
                  dragOverFolderKey === "archive"
                    ? "ring-2 ring-purple-500 bg-purple-600/30 text-white font-semibold scale-[1.02]"
                    : currentTab === "mail" &&
                      currentView === "archive" &&
                      !selectedFolderId &&
                      !selectedAccountId
                    ? "bg-slate-800 text-white"
                    : "text-slate-400 hover:text-slate-200 hover:bg-slate-800/50"
                }`}
              >
                <div className="flex items-center gap-2.5">
                  <Archive className="w-4 h-4 text-purple-400" />
                  <span>Archive</span>
                </div>
              </button>

              <button
                onClick={() => {
                  setSelectedAccountId(null);
                  handleNavigateFolder("spam");
                }}
                onDragOver={(e) => {
                  e.preventDefault();
                  e.dataTransfer.dropEffect = "move";
                  setDragOverFolderKey("spam");
                }}
                onDragLeave={(e) => {
                  if (e.currentTarget.contains(e.relatedTarget as Node)) return;
                  setDragOverFolderKey(null);
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragOverFolderKey(null);
                  let ids = draggedMessageIds;
                  try {
                    const raw =
                      e.dataTransfer.getData("application/json") ||
                      e.dataTransfer.getData("text/plain");
                    if (raw) ids = JSON.parse(raw);
                  } catch {}
                  if (ids && ids.length > 0) {
                    handleMoveMessages(ids, "spam");
                  }
                }}
                className={`w-full flex items-center justify-between px-3 py-2 rounded-lg font-medium transition-all ${
                  dragOverFolderKey === "spam"
                    ? "ring-2 ring-amber-500 bg-amber-600/30 text-white font-semibold scale-[1.02]"
                    : currentTab === "mail" &&
                      currentView === "spam" &&
                      !selectedFolderId &&
                      !selectedAccountId
                    ? "bg-slate-800 text-white"
                    : "text-slate-400 hover:text-slate-200 hover:bg-slate-800/50"
                }`}
              >
                <div className="flex items-center gap-2.5">
                  <ShieldAlert className="w-4 h-4 text-amber-500" />
                  <span>Spam</span>
                </div>
                {((unifiedCounts.spamUnread ?? 0) > 0 || (unifiedCounts.spamCount ?? 0) > 0) && (
                  <span className="text-[11px] text-slate-400 font-medium">
                    {unifiedCounts.spamUnread ?? unifiedCounts.spamCount}
                  </span>
                )}
              </button>

              <button
                onClick={() => {
                  setSelectedAccountId(null);
                  handleNavigateFolder("trash");
                }}
                onDragOver={(e) => {
                  e.preventDefault();
                  e.dataTransfer.dropEffect = "move";
                  setDragOverFolderKey("trash");
                }}
                onDragLeave={(e) => {
                  if (e.currentTarget.contains(e.relatedTarget as Node)) return;
                  setDragOverFolderKey(null);
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragOverFolderKey(null);
                  let ids = draggedMessageIds;
                  try {
                    const raw =
                      e.dataTransfer.getData("application/json") ||
                      e.dataTransfer.getData("text/plain");
                    if (raw) ids = JSON.parse(raw);
                  } catch {}
                  if (ids && ids.length > 0) {
                    handleMoveMessages(ids, "trash");
                  }
                }}
                className={`w-full flex items-center justify-between px-3 py-2 rounded-lg font-medium transition-all ${
                  dragOverFolderKey === "trash"
                    ? "ring-2 ring-rose-500 bg-rose-600/30 text-white font-semibold scale-[1.02]"
                    : currentTab === "mail" &&
                      currentView === "trash" &&
                      !selectedFolderId &&
                      !selectedAccountId
                    ? "bg-slate-800 text-white"
                    : "text-slate-400 hover:text-slate-200 hover:bg-slate-800/50"
                }`}
              >
                <div className="flex items-center gap-2.5">
                  <Trash2 className="w-4 h-4 text-rose-400" />
                  <span>Trash</span>
                </div>
              </button>
            </div>

            {/* Calendar App Switcher */}
            <div>
              <div className="px-3 pb-1 text-[10px] font-bold text-slate-500 uppercase tracking-wider">
                Apps
              </div>
              <button
                onClick={() => handleNavigateTab("calendar")}
                className={`w-full flex items-center justify-between px-3 py-2 rounded-lg font-medium transition-colors ${
                  currentTab === "calendar"
                    ? "bg-slate-800 text-white"
                    : "text-slate-400 hover:text-slate-200 hover:bg-slate-800/50"
                }`}
              >
                <div className="flex items-center gap-2.5">
                  <CalendarIcon className="w-4 h-4 text-sky-400" />
                  <span>Calendar & CalDAV</span>
                </div>
              </button>
            </div>

            {/* Accounts & Folders Tree */}
            <div className="space-y-1">
              <div className="flex items-center justify-between px-3 pb-1 text-[10px] font-bold text-slate-500 uppercase tracking-wider">
                <span>Mail Accounts</span>
                <button
                  onClick={() => setIsAccountModalOpen(true)}
                  className="hover:text-white"
                  title="Add Account"
                >
                  <Plus className="w-3 h-3" />
                </button>
              </div>

              {accounts.length === 0 && !isLoadingAccounts && (
                <div className="mx-2 p-2.5 rounded-lg bg-slate-800/40 border border-dashed border-slate-700/60 text-center">
                  <p className="text-[11px] text-slate-400">
                    No accounts connected
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      setAccountModalTab("add");
                      setIsAccountModalOpen(true);
                    }}
                    className="mt-1 inline-flex items-center gap-1 text-[10px] font-semibold text-blue-400 hover:text-blue-300"
                  >
                    <Plus className="w-3 h-3" /> Connect Account
                  </button>
                </div>
              )}

              {activeAccounts.map((acc) => {
                const accFolders = folders.filter(
                  (f) => f.accountId === acc.id,
                );
                const isExpanded = expandedAccounts[acc.id] ?? true;

                return (
                  <div key={acc.id} className="space-y-0.5">
                    <div
                      onClick={() => toggleAccountExpand(acc.id)}
                      className="flex items-center justify-between px-2 py-1.5 rounded hover:bg-slate-800/50 cursor-pointer text-slate-300 font-medium min-w-0"
                    >
                      <div className="flex items-center gap-1.5 min-w-0 flex-1">
                        {isExpanded ? (
                          <ChevronDown className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                        ) : (
                          <ChevronRight className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                        )}
                        <span className="truncate" title={acc.label}>
                          {acc.label}
                        </span>
                      </div>
                      {acc.syncStatus === "syncing" && (
                        <RefreshCw className="w-3 h-3 animate-spin text-blue-400 shrink-0 ml-1" />
                      )}
                    </div>

                    {isExpanded &&
                      (() => {
                        const { systemFolders, userLabels } =
                          splitAccountFolders(accFolders);
                        return (
                          <div className="pl-4 space-y-1.5 border-l border-slate-800 ml-3 mt-1">
                            {/* 1. Actual System Inboxes / Mailboxes */}
                            <div className="space-y-0.5">
                              {systemFolders.map(
                                ({ folder: f, displayName, Icon }) => {
                                  const isSelected = selectedFolderId === f.id;
                                  const isDragOver = dragOverFolderKey === f.id;
                                  return (
                                    <button
                                      key={f.id}
                                      onClick={() => {
                                        setSelectedAccountId(acc.id);
                                        handleNavigateFolder("folder", f.id);
                                      }}
                                      onDragOver={(e) => {
                                        e.preventDefault();
                                        e.dataTransfer.dropEffect = "move";
                                        setDragOverFolderKey(f.id);
                                      }}
                                      onDragLeave={(e) => {
                                        if (e.currentTarget.contains(e.relatedTarget as Node)) return;
                                        setDragOverFolderKey(null);
                                      }}
                                      onDrop={(e) => {
                                        e.preventDefault();
                                        setDragOverFolderKey(null);
                                        let ids = draggedMessageIds;
                                        try {
                                          const raw =
                                            e.dataTransfer.getData("application/json") ||
                                            e.dataTransfer.getData("text/plain");
                                          if (raw) ids = JSON.parse(raw);
                                        } catch {}
                                        if (ids && ids.length > 0) {
                                          handleMoveMessages(ids, { folderId: f.id });
                                        }
                                      }}
                                      className={`w-full flex items-center justify-between px-2 py-1 rounded text-[11px] transition-all ${
                                        isDragOver
                                          ? "ring-2 ring-blue-500 bg-blue-600/30 text-white font-semibold scale-[1.02]"
                                          : isSelected
                                          ? "bg-slate-800 text-white font-semibold"
                                          : "text-slate-400 hover:text-slate-200 hover:bg-slate-800/30"
                                      }`}
                                    >
                                      <div className="flex items-center gap-1.5 truncate">
                                        <Icon className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                                        <span className="truncate">
                                          {displayName}
                                        </span>
                                      </div>
                                      {f.unreadCount > 0 && (
                                        <span className="px-1.5 py-0.2 rounded-full text-[9px] font-bold bg-blue-600 text-white">
                                          {f.unreadCount}
                                        </span>
                                      )}
                                    </button>
                                  );
                                },
                              )}
                            </div>

                            {/* 2. User-Created Labels / Custom Folders */}
                            {(
                              <div className="pt-2 border-t border-slate-800/70 space-y-0.5">
                                <div className="px-2 py-0.5 flex items-center justify-between text-[10px] font-bold text-slate-500 uppercase tracking-wider select-none">
                                  <span className="flex items-center gap-1.5 text-slate-400">
                                    <Tag className="w-3 h-3 text-slate-400" />
                                    <span>Folders</span>
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() => setFolderTask({ mode: "create", accountId: acc.id })}
                                    className="grid size-6 place-items-center rounded text-slate-400 hover:bg-slate-800 hover:text-white"
                                    title="New folder"
                                    aria-label={`New folder in ${acc.label}`}
                                  >
                                    <Plus className="size-3.5" />
                                  </button>
                                </div>

                                {userLabels.map((f) => {
                                  const isSelected = selectedFolderId === f.id;
                                  const isDragOver = dragOverFolderKey === f.id;
                                  const cleanName = f.name
                                    .replace(/^\[Gmail\]\/?/i, "")
                                    .trim();
                                  const isNested =
                                    cleanName.includes("/") ||
                                    f.path.includes("/");
                                  const parts = cleanName
                                    .split("/")
                                    .map((p) => p.trim());
                                  const leafName = parts[parts.length - 1];

                                  return (
                                    <div key={f.id} className="folder-row">
                                    <button
                                      onClick={() => {
                                        setSelectedAccountId(acc.id);
                                        handleNavigateFolder("folder", f.id);
                                      }}
                                      onDragOver={(e) => {
                                        e.preventDefault();
                                        e.dataTransfer.dropEffect = "move";
                                        setDragOverFolderKey(f.id);
                                      }}
                                      onDragLeave={(e) => {
                                        if (e.currentTarget.contains(e.relatedTarget as Node)) return;
                                        setDragOverFolderKey(null);
                                      }}
                                      onDrop={(e) => {
                                        e.preventDefault();
                                        setDragOverFolderKey(null);
                                        let ids = draggedMessageIds;
                                        try {
                                          const raw =
                                            e.dataTransfer.getData("application/json") ||
                                            e.dataTransfer.getData("text/plain");
                                          if (raw) ids = JSON.parse(raw);
                                        } catch {}
                                        if (ids && ids.length > 0) {
                                          handleMoveMessages(ids, { folderId: f.id });
                                        }
                                      }}
                                      className={`w-full flex items-center justify-between px-2 py-1 rounded text-[11px] transition-all ${
                                        isNested ? "pl-3.5" : ""
                                      } ${
                                        isDragOver
                                          ? "ring-2 ring-blue-500 bg-blue-600/30 text-white font-semibold scale-[1.02]"
                                          : isSelected
                                          ? "bg-slate-800 text-white font-semibold"
                                          : "text-slate-400 hover:text-slate-200 hover:bg-slate-800/30"
                                      }`}
                                      title={cleanName}
                                    >
                                      <div className="flex items-center gap-1.5 truncate">
                                        <Tag className="w-3 h-3 text-slate-500 shrink-0" />
                                        <span className="truncate">
                                          {cleanName}
                                        </span>
                                      </div>
                                      {f.unreadCount > 0 && (
                                        <span className="px-1.5 py-0.2 rounded-full text-[9px] font-bold bg-blue-600 text-white">
                                          {f.unreadCount}
                                        </span>
                                      )}
                                    </button>
                                    <FolderMenu folder={f} onTask={setFolderTask} />
                                    </div>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        );
                      })()}
                  </div>
                );
              })}
            </div>
          </div>

          {/* Bottom User Bar */}
          <div className="p-3 border-t border-slate-800 flex items-center justify-between text-xs text-slate-400">
            <div className="flex items-center gap-2.5 truncate">
              <div className="w-7 h-7 rounded-full bg-blue-600/30 border border-blue-500/40 flex items-center justify-center font-bold text-blue-400 text-xs shrink-0">
                {currentUser?.name?.[0]?.toUpperCase() ||
                  currentUser?.email?.[0]?.toUpperCase() ||
                  "A"}
              </div>
              <div className="truncate">
                <div className="text-slate-200 font-semibold truncate text-[11px] leading-tight">
                  {currentUser?.name || currentUser?.email}
                </div>
                <div className="text-[10px] text-slate-500 truncate leading-tight">
                  {activeAccounts.length}{" "}
                  {activeAccounts.length === 1 ? "account" : "accounts"}
                </div>
              </div>
            </div>

            <div className="flex items-center gap-1 shrink-0">
              <button
                onClick={handleTriggerSync}
                disabled={isSyncing}
                className="p-1.5 rounded hover:bg-slate-800 hover:text-white transition-colors"
                title="Trigger full sync"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${isSyncing ? "animate-spin text-blue-400" : ""}`}
                />
              </button>
              <button
                onClick={handleLogout}
                className="p-1.5 rounded hover:bg-slate-800 text-slate-400 hover:text-rose-400 transition-colors"
                title="Sign out"
              >
                <LogOut className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </aside>

        {/* ========================================================================= */}
        {/* 2. CALENDAR VIEW OR EMAIL SPLIT PANE */}
        {/* ========================================================================= */}
        {currentTab === "calendar" ? (
          <main className="app-main flex-1 min-w-0 h-full overflow-hidden bg-white text-slate-800">
            <CalendarView
              onRefreshTrigger={loadAccountsAndFolders}
              initialDate={calendarInitialDate}
              initialViewMode={calendarViewMode}
              initialEventId={calendarInitialEventId}
              onViewModeChange={handleCalendarViewModeChange}
              onEventSelected={handleCalendarEventSelected}
              onInitialEventOpened={handleCalendarInitialEventOpened}
            />
          </main>
        ) : !isLoadingAccounts && accounts.length === 0 ? (
          <main className="flex-1 flex flex-col h-full overflow-y-auto bg-slate-50 text-slate-800 p-6 md:p-12 items-center justify-center">
            <div className="max-w-2xl w-full flex flex-col items-center text-center animate-in fade-in-50 zoom-in-95">
              {/* Hero Icon */}
              <div className="w-16 h-16 rounded-2xl bg-blue-600/10 border border-blue-600/20 flex items-center justify-center text-blue-600 shadow-sm mb-6">
                <Mail className="w-8 h-8" />
              </div>

              {/* Badge */}
              <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-blue-100 text-blue-800 text-xs font-semibold mb-3">
                <Layers className="w-3.5 h-3.5" />
                <span>Unified Email Aggregator</span>
              </div>

              {/* Title */}
              <h2 className="text-2xl md:text-3xl font-bold text-slate-900 tracking-tight">
                Hey! Your OmniMail is empty
              </h2>
              <p className="text-sm text-slate-600 mt-2 max-w-lg">
                Add your first email account to start aggregating your messages,
                folders, and calendars into one seamless view.
              </p>

              {/* Aggregator Clarity Callout Box */}
              <div className="w-full mt-6 p-5 rounded-2xl bg-white border border-blue-200 shadow-sm text-left flex items-start gap-4">
                <div className="p-2.5 rounded-xl bg-blue-50 text-blue-600 shrink-0 mt-0.5">
                  <ShieldCheck className="w-6 h-6" />
                </div>
                <div className="space-y-1.5">
                  <h4 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                    <span>
                      OmniMail is an Email Aggregator, Not an Email Host
                    </span>
                    <span className="text-[10px] font-semibold text-blue-700 bg-blue-50 border border-blue-200 px-2 py-0.5 rounded-full">
                      Client Only
                    </span>
                  </h4>
                  <p className="text-xs text-slate-600 leading-relaxed">
                    Unlike Gmail or Fastmail, OmniMail does not provide or host
                    new{" "}
                    <code className="text-blue-700 font-mono text-[11px] bg-blue-50 px-1 py-0.5 rounded">
                      @omnimail
                    </code>{" "}
                    email addresses. Instead, OmniMail securely connects
                    directly to your existing email accounts (via standard IMAP
                    &amp; SMTP) and calendars (via CalDAV) so you can read,
                    send, search, and manage all your accounts from one fast,
                    unified interface.
                  </p>
                </div>
              </div>

              {/* Quick Provider Connect Cards */}
              <div className="w-full mt-8">
                <div className="text-[11px] font-bold text-slate-400 uppercase tracking-wider text-left mb-3">
                  Connect your existing mailbox
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  {[
                    {
                      id: "fastmail",
                      name: "Fastmail",
                      subtitle: "Mail + CalDAV",
                    },
                    { id: "gmail", name: "Gmail", subtitle: "App Password" },
                    {
                      id: "icloud",
                      name: "iCloud",
                      subtitle: "Apple Mail & DAV",
                    },
                    { id: "outlook", name: "Outlook", subtitle: "Office 365" },
                  ].map((item) => (
                    <button
                      key={item.id}
                      onClick={() => {
                        setAccountModalTab("add");
                        setIsAccountModalOpen(true);
                      }}
                      className="p-3.5 rounded-xl bg-white border border-slate-200 hover:border-blue-500 hover:shadow-md text-left transition-all group cursor-pointer"
                    >
                      <div className="text-xs font-bold text-slate-900 group-hover:text-blue-600 flex items-center justify-between">
                        <span>{item.name}</span>
                        <ChevronRight className="w-3.5 h-3.5 text-slate-400 group-hover:text-blue-600 group-hover:translate-x-0.5 transition-all" />
                      </div>
                      <div className="text-[10px] text-slate-500 mt-1">
                        {item.subtitle}
                      </div>
                    </button>
                  ))}
                </div>
              </div>

              {/* Main Action Button */}
              <div className="mt-8 flex flex-col sm:flex-row items-center gap-3">
                <button
                  onClick={() => {
                    setAccountModalTab("add");
                    setIsAccountModalOpen(true);
                  }}
                  className="w-full sm:w-auto px-6 py-3 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-semibold text-xs shadow-lg shadow-blue-600/25 transition-all flex items-center justify-center gap-2 active:scale-95 cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                  <span>Connect Your First Mail Account</span>
                </button>
              </div>
            </div>
          </main>
        ) : (
          <main data-reading={selectedMessageId ? true : undefined} className="app-main app-panes flex-1 min-w-0 flex h-full overflow-hidden bg-slate-50 text-slate-800">
            {/* ===================================================================== */}
            {/* MIDDLE PANE: MESSAGE LIST */}
            {/* ===================================================================== */}
            <div className="app-list w-96 border-r border-slate-200 bg-white flex flex-col shrink-0">
              {/* Desktop Notification Enable Banner */}
              {notificationPermission === "default" &&
                !notifBannerDismissed && (
                  <div className="bg-gradient-to-r from-blue-700 via-indigo-600 to-blue-600 text-white p-3 text-xs flex items-center justify-between border-b border-blue-800 shadow-xs animate-in fade-in-50">
                    <div className="flex items-center gap-2 pr-2 min-w-0">
                      <Bell className="w-4 h-4 shrink-0 text-blue-200 animate-bounce" />
                      <span className="font-medium text-[11px] leading-snug">
                        Enable desktop alerts for instant notifications when new
                        emails arrive.
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        onClick={async () => {
                          const granted = await requestNotificationPermission();
                          if (!granted) {
                            setAccountModalTab("notifications");
                            setIsAccountModalOpen(true);
                          }
                        }}
                        className="px-2.5 py-1 bg-white text-blue-700 font-bold rounded text-[11px] hover:bg-blue-50 transition-colors shadow-2xs"
                      >
                        Enable
                      </button>
                      <button
                        onClick={() => {
                          setNotifBannerDismissed(true);
                          sessionStorage.setItem(
                            "omnimail_notif_banner_dismissed",
                            "true",
                          );
                        }}
                        className="p-1 text-blue-200 hover:text-white rounded transition-colors"
                        title="Dismiss"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                )}

              {/* Search Header */}
              <div className="p-3 border-b border-slate-200 space-y-2">
                <div className="relative flex items-center">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5 pointer-events-none" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    data-mail-search
                    placeholder="Search in mail (e.g. from:amy larger:5M)..."
                    className="w-full pl-9 pr-16 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-900 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:bg-white transition-all"
                  />
                  <div className="absolute right-1.5 flex items-center gap-0.5">
                    {searchQuery && (
                      <button
                        type="button"
                        onClick={() => setSearchQuery("")}
                        className="p-1 text-slate-400 hover:text-slate-600 rounded transition-colors"
                        title="Clear search"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setIsAdvancedSearchOpen(true)}
                      className={`p-1 rounded transition-colors ${
                        isAdvancedSearchOpen ||
                        (searchQuery &&
                          (searchQuery.includes(":") ||
                            searchQuery.includes("-")))
                          ? "text-blue-600 bg-blue-50 hover:bg-blue-100"
                          : "text-slate-400 hover:text-slate-600 hover:bg-slate-100"
                      }`}
                      title="Show advanced search options"
                    >
                      <SlidersHorizontal className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {/* Account/Folder Filter Pill */}
                {(selectedAccountId || selectedFolderId) && (
                  <div className="flex items-center justify-between px-2.5 py-1 bg-blue-50/80 border border-blue-200/90 rounded-lg text-[11px] text-blue-900 shadow-2xs">
                    <div className="flex items-center gap-1.5 min-w-0 flex-1">
                      <span className="text-blue-500 font-semibold text-[10px] uppercase tracking-wider shrink-0">
                        Viewing:
                      </span>
                      <span
                        className="font-bold text-blue-950 truncate"
                        title={
                          accounts.find((a) => a.id === selectedAccountId)
                            ?.label || "Account"
                        }
                      >
                        {accounts.find((a) => a.id === selectedAccountId)
                          ?.label ||
                          accounts.find((a) => a.id === selectedAccountId)
                            ?.emailAddress ||
                          "Account"}
                      </span>
                      {selectedFolderId && (
                        <>
                          <span className="text-blue-400 shrink-0">/</span>
                          <span className="text-blue-800 font-medium truncate">
                            {folders
                              .find((f) => f.id === selectedFolderId)
                              ?.name.replace(/^\[Gmail\]\/?/i, "") || "Folder"}
                          </span>
                        </>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedAccountId(null);
                        handleNavigateFolder("inbox");
                      }}
                      className="ml-2 px-1.5 py-0.5 text-[10px] font-bold text-blue-700 hover:text-blue-900 hover:bg-blue-100 rounded transition-colors flex items-center gap-1 shrink-0"
                      title="Return to All Inboxes"
                    >
                      <span>All Inboxes</span>
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                )}

                {/* Quick filter chips */}
                <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 no-scrollbar text-[11px]">
                  <button
                    type="button"
                    onClick={() => handleToggleSearchToken("has:attachment")}
                    className={`px-2 py-0.5 rounded-full border transition-all shrink-0 flex items-center gap-1 font-medium ${
                      searchQuery.toLowerCase().includes("has:attachment")
                        ? "bg-blue-50 border-blue-300 text-blue-700 font-semibold"
                        : "bg-white border-slate-200 text-slate-600 hover:bg-slate-50"
                    }`}
                  >
                    <Paperclip className="w-3 h-3" />
                    <span>Has attachment</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleToggleSearchToken("has:invite")}
                    className={`px-2 py-0.5 rounded-full border transition-all shrink-0 flex items-center gap-1 font-medium ${
                      searchQuery.toLowerCase().includes("has:invite")
                        ? "bg-blue-50 border-blue-300 text-blue-700 font-semibold"
                        : "bg-white border-slate-200 text-slate-600 hover:bg-slate-50"
                    }`}
                  >
                    <Calendar className="w-3 h-3 text-blue-600" />
                    <span>Invite</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleToggleSearchToken("is:unread")}
                    className={`px-2 py-0.5 rounded-full border transition-all shrink-0 flex items-center gap-1 font-medium ${
                      searchQuery.toLowerCase().includes("is:unread")
                        ? "bg-blue-50 border-blue-300 text-blue-700 font-semibold"
                        : "bg-white border-slate-200 text-slate-600 hover:bg-slate-50"
                    }`}
                  >
                    <span>Unread</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleToggleSearchToken("is:starred")}
                    className={`px-2 py-0.5 rounded-full border transition-all shrink-0 flex items-center gap-1 font-medium ${
                      searchQuery.toLowerCase().includes("is:starred")
                        ? "bg-amber-50 border-amber-300 text-amber-800 font-semibold"
                        : "bg-white border-slate-200 text-slate-600 hover:bg-slate-50"
                    }`}
                  >
                    <Star className="w-3 h-3 text-amber-500 fill-amber-500" />
                    <span>Starred</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleToggleSearchToken("larger:5M")}
                    className={`px-2 py-0.5 rounded-full border transition-all shrink-0 font-medium ${
                      searchQuery.toLowerCase().includes("larger:5m")
                        ? "bg-blue-50 border-blue-300 text-blue-700 font-semibold"
                        : "bg-white border-slate-200 text-slate-600 hover:bg-slate-50"
                    }`}
                  >
                    &gt; 5MB
                  </button>
                  <button
                    type="button"
                    onClick={() => handleToggleSearchToken("newer_than:7d")}
                    className={`px-2 py-0.5 rounded-full border transition-all shrink-0 font-medium ${
                      searchQuery.toLowerCase().includes("newer_than:7d")
                        ? "bg-blue-50 border-blue-300 text-blue-700 font-semibold"
                        : "bg-white border-slate-200 text-slate-600 hover:bg-slate-50"
                    }`}
                  >
                    Past 7d
                  </button>
                </div>

                {/* Filter tabs & Batch Action Toolbar */}
                {selectedMessageIds.size > 0 ? (
                  <div className="bg-slate-900 text-white px-2.5 py-1.5 rounded-lg flex items-center justify-between shadow-xs">
                    <div className="flex items-center gap-2">
                      {/* Checkbox dropdown button */}
                      <div className="relative">
                        <div className="flex items-center bg-slate-800 rounded p-0.5 text-blue-400">
                          <button
                            type="button"
                            onClick={handleDeselectAll}
                            className="p-1 hover:text-white transition-colors"
                            title="Deselect all"
                          >
                            {selectedMessageIds.size === messages.length &&
                            messages.length > 0 ? (
                              <CheckSquare className="w-3.5 h-3.5" />
                            ) : (
                              <MinusSquare className="w-3.5 h-3.5" />
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setIsSelectionDropdownOpen((p) => !p)
                            }
                            className="p-1 hover:text-white transition-colors border-l border-slate-700"
                            title="Selection menu"
                          >
                            <ChevronDown className="w-3 h-3 text-slate-400" />
                          </button>
                        </div>

                        {isSelectionDropdownOpen && (
                          <>
                            <div
                              className="fixed inset-0 z-20"
                              onClick={() => setIsSelectionDropdownOpen(false)}
                            />
                            <div className="absolute left-0 mt-1 w-32 bg-white text-slate-800 border border-slate-200 rounded-lg shadow-xl z-30 py-1 text-[11px] font-medium animate-in fade-in-50">
                              <button
                                type="button"
                                onClick={() => handleSelectByFilter("all")}
                                className="w-full text-left px-3 py-1.5 hover:bg-slate-100 flex items-center justify-between"
                              >
                                <span>All</span>
                                <span className="text-[10px] text-slate-400">
                                  {messages.length}
                                </span>
                              </button>
                              <button
                                type="button"
                                onClick={() => handleSelectByFilter("none")}
                                className="w-full text-left px-3 py-1.5 hover:bg-slate-100"
                              >
                                None
                              </button>
                              <button
                                type="button"
                                onClick={() => handleSelectByFilter("read")}
                                className="w-full text-left px-3 py-1.5 hover:bg-slate-100 flex items-center justify-between"
                              >
                                <span>Read</span>
                                <span className="text-[10px] text-slate-400">
                                  {messages.filter((m) => m.isRead).length}
                                </span>
                              </button>
                              <button
                                type="button"
                                onClick={() => handleSelectByFilter("unread")}
                                className="w-full text-left px-3 py-1.5 hover:bg-slate-100 flex items-center justify-between"
                              >
                                <span>Unread</span>
                                <span className="text-[10px] text-slate-400">
                                  {messages.filter((m) => !m.isRead).length}
                                </span>
                              </button>
                              <button
                                type="button"
                                onClick={() => handleSelectByFilter("starred")}
                                className="w-full text-left px-3 py-1.5 hover:bg-slate-100 flex items-center justify-between"
                              >
                                <span>Starred</span>
                                <span className="text-[10px] text-slate-400">
                                  {messages.filter((m) => m.isStarred).length}
                                </span>
                              </button>
                            </div>
                          </>
                        )}
                      </div>

                      <span className="text-[11px] font-semibold text-slate-200 whitespace-nowrap">
                        {selectedMessageIds.size} selected
                      </span>
                    </div>

                    {/* Batch Action Buttons */}
                    <div className="flex items-center gap-0.5">
                      <button
                        type="button"
                        onClick={() => handleBatchAction("mark-read")}
                        disabled={isBatchProcessing}
                        className="p-1 hover:bg-slate-800 text-slate-300 hover:text-white rounded transition-colors disabled:opacity-50"
                        title="Mark as read"
                      >
                        <MailOpen className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleBatchAction("mark-unread")}
                        disabled={isBatchProcessing}
                        className="p-1 hover:bg-slate-800 text-slate-300 hover:text-white rounded transition-colors disabled:opacity-50"
                        title="Mark as unread"
                      >
                        <Mail className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleBatchAction("star")}
                        disabled={isBatchProcessing}
                        className="p-1 hover:bg-slate-800 text-slate-300 hover:text-amber-400 rounded transition-colors disabled:opacity-50"
                        title="Star selected"
                      >
                        <Star className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleBatchAction("archive")}
                        disabled={isBatchProcessing}
                        className="p-1 hover:bg-slate-800 text-slate-300 hover:text-purple-400 rounded transition-colors disabled:opacity-50"
                        title="Archive selected"
                      >
                        <Archive className="w-3.5 h-3.5" />
                      </button>
                      {currentView === "spam" ? (
                        <button
                          type="button"
                          onClick={() => handleBatchAction("inbox")}
                          disabled={isBatchProcessing}
                          className="px-2 py-0.5 bg-emerald-600 hover:bg-emerald-700 text-white font-semibold rounded text-[11px] flex items-center gap-1 transition-colors disabled:opacity-50"
                          title="Not spam (move to Inbox and mark as ham)"
                        >
                          <Inbox className="w-3 h-3" />
                          <span>Not Spam</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => handleBatchAction("spam")}
                          disabled={isBatchProcessing}
                          className="p-1 hover:bg-slate-800 text-amber-400 hover:text-amber-300 rounded transition-colors disabled:opacity-50"
                          title="Report spam"
                        >
                          <ShieldAlert className="w-3.5 h-3.5" />
                        </button>
                      )}
                      {/* Move to folder dropdown */}
                      <div className="relative">
                        <button
                          type="button"
                          onClick={() => setIsBatchMoveOpen(!isBatchMoveOpen)}
                          disabled={isBatchProcessing}
                          className="px-1.5 py-0.5 bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white rounded text-[11px] font-medium flex items-center gap-1 transition-colors disabled:opacity-50"
                          title="Move to folder"
                        >
                          <FolderInput className="w-3 h-3 text-blue-400" />
                          <span>Move</span>
                          <ChevronDown className="w-2.5 h-2.5 text-slate-400" />
                        </button>
                        {isBatchMoveOpen && (
                          <MoveToMenu
                            onSelect={(dest) =>
                              handleMoveMessages(
                                Array.from(selectedMessageIds),
                                dest,
                              )
                            }
                            customFolders={customFolderTargets}
                            onClose={() => setIsBatchMoveOpen(false)}
                            align="right"
                          />
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => handleBatchAction("trash")}
                        disabled={isBatchProcessing}
                        className="p-1 hover:bg-slate-800 text-slate-300 hover:text-rose-400 rounded transition-colors disabled:opacity-50"
                        title="Move to Trash"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleBatchAction("delete")}
                        disabled={isBatchProcessing}
                        className="p-1 hover:bg-rose-950 text-rose-300 hover:text-rose-200 rounded transition-colors disabled:opacity-50"
                        title="Permanently Delete"
                      >
                        <AlertCircle className="w-3.5 h-3.5" />
                      </button>
                      <div className="w-[1px] h-3 bg-slate-700 mx-0.5" />
                      <button
                        type="button"
                        onClick={handleDeselectAll}
                        className="p-1 hover:bg-slate-800 text-slate-400 hover:text-white rounded transition-colors"
                        title="Clear selection"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-1.5">
                      {/* Master Select Dropdown */}
                      <div className="relative">
                        <div className="flex items-center bg-slate-100 rounded-lg p-0.5 text-slate-600">
                          <button
                            type="button"
                            onClick={() => {
                              if (messages.length > 0) {
                                handleSelectAll();
                              }
                            }}
                            className="p-1 hover:text-blue-600 transition-colors"
                            title="Select all"
                          >
                            <Square className="w-3.5 h-3.5 text-slate-400 hover:text-slate-600" />
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setIsSelectionDropdownOpen((p) => !p)
                            }
                            className="p-1 hover:text-blue-600 transition-colors border-l border-slate-200"
                            title="Selection menu"
                          >
                            <ChevronDown className="w-3 h-3 text-slate-400" />
                          </button>
                        </div>

                        {isSelectionDropdownOpen && (
                          <>
                            <div
                              className="fixed inset-0 z-20"
                              onClick={() => setIsSelectionDropdownOpen(false)}
                            />
                            <div className="absolute left-0 mt-1 w-32 bg-white text-slate-800 border border-slate-200 rounded-lg shadow-xl z-30 py-1 text-[11px] font-medium animate-in fade-in-50">
                              <button
                                type="button"
                                onClick={() => handleSelectByFilter("all")}
                                className="w-full text-left px-3 py-1.5 hover:bg-slate-50 flex items-center justify-between"
                              >
                                <span>All</span>
                                <span className="text-[10px] text-slate-400">
                                  {messages.length}
                                </span>
                              </button>
                              <button
                                type="button"
                                onClick={() => handleSelectByFilter("none")}
                                className="w-full text-left px-3 py-1.5 hover:bg-slate-50"
                              >
                                None
                              </button>
                              <button
                                type="button"
                                onClick={() => handleSelectByFilter("read")}
                                className="w-full text-left px-3 py-1.5 hover:bg-slate-50 flex items-center justify-between"
                              >
                                <span>Read</span>
                                <span className="text-[10px] text-slate-400">
                                  {messages.filter((m) => m.isRead).length}
                                </span>
                              </button>
                              <button
                                type="button"
                                onClick={() => handleSelectByFilter("unread")}
                                className="w-full text-left px-3 py-1.5 hover:bg-slate-50 flex items-center justify-between"
                              >
                                <span>Unread</span>
                                <span className="text-[10px] text-slate-400">
                                  {messages.filter((m) => !m.isRead).length}
                                </span>
                              </button>
                              <button
                                type="button"
                                onClick={() => handleSelectByFilter("starred")}
                                className="w-full text-left px-3 py-1.5 hover:bg-slate-50 flex items-center justify-between"
                              >
                                <span>Starred</span>
                                <span className="text-[10px] text-slate-400">
                                  {messages.filter((m) => m.isStarred).length}
                                </span>
                              </button>
                            </div>
                          </>
                        )}
                      </div>

                      {/* Filter tabs */}
                      <div className="flex items-center gap-0.5 bg-slate-100 p-0.5 rounded-lg text-[11px] font-medium">
                        <button
                          onClick={() => setFilterMode("all")}
                          className={`px-2 py-1 rounded-md transition-colors ${
                            filterMode === "all"
                              ? "bg-white text-slate-900 shadow-xs font-semibold"
                              : "text-slate-500 hover:text-slate-800"
                          }`}
                        >
                          All
                        </button>
                        <button
                          onClick={() => setFilterMode("unread")}
                          className={`px-2 py-1 rounded-md transition-colors ${
                            filterMode === "unread"
                              ? "bg-white text-slate-900 shadow-xs font-semibold"
                              : "text-slate-500 hover:text-slate-800"
                          }`}
                        >
                          Unread
                        </button>
                        <button
                          onClick={() => setFilterMode("starred")}
                          className={`px-2 py-1 rounded-md transition-colors ${
                            filterMode === "starred"
                              ? "bg-white text-slate-900 shadow-xs font-semibold"
                              : "text-slate-500 hover:text-slate-800"
                          }`}
                        >
                          Starred
                        </button>
                        <button
                          onClick={() => setFilterMode("attachments")}
                          className={`px-2 py-1 rounded-md transition-colors ${
                            filterMode === "attachments"
                              ? "bg-white text-slate-900 shadow-xs font-semibold"
                              : "text-slate-500 hover:text-slate-800"
                          }`}
                        >
                          Files
                        </button>
                      </div>
                    </div>

                    {!selectedFolderId && (currentView === "trash" || currentView === "spam") && (
                      <button
                        type="button"
                        onClick={() => handleViewAction("delete")}
                        className="px-2 py-1 text-[11px] font-semibold text-rose-600 hover:bg-rose-50 rounded-md whitespace-nowrap"
                      >
                        Empty
                      </button>
                    )}
                    {!selectedFolderId && (currentView === "inbox" || currentView === "archive" || currentView === "spam") && (
                      <button
                        type="button"
                        onClick={() => handleViewAction("mark-read")}
                        className="p-1 text-slate-400 hover:text-slate-600 rounded transition-colors"
                        title="Mark all as read"
                        aria-label="Mark all as read"
                      >
                        <CheckCheck className="w-3.5 h-3.5" />
                      </button>
                    )}

                    <button
                      onClick={handleTriggerSync}
                      className="p-1 text-slate-400 hover:text-slate-600 rounded transition-colors"
                      title="Refresh messages"
                    >
                      <RefreshCw
                        className={`w-3.5 h-3.5 ${isSyncing ? "animate-spin text-blue-600" : ""}`}
                      />
                    </button>
                  </div>
                )}
              </div>

              {/* Message Cards List */}
              <div
                ref={messagesContainerRef}
                onScroll={handleMessageListScroll}
                data-density={preferences.density}
                data-preview={preferences.previewLines}
                className="flex-1 overflow-y-auto divide-y divide-slate-100 [overflow-anchor:none] [scrollbar-gutter:stable]"
              >
                {isLoadingMessages && messages.length > 0 && (
                  <div className="h-0.5 bg-blue-600 animate-pulse w-full shrink-0" />
                )}
                {isLoadingMessages && messages.length === 0 ? (
                  <div className="flex flex-col items-center justify-center h-48 text-slate-400 gap-2">
                    <Loader2 className="w-5 h-5 animate-spin text-blue-600" />
                    <span className="text-xs">Loading messages...</span>
                  </div>
                ) : messages.length === 0 ? (
                  <div className="py-16 px-4 text-center">
                    {currentView === "spam" ? (
                      <ShieldAlert className="w-10 h-10 text-slate-300 mx-auto mb-2" />
                    ) : (
                      <Mail className="w-10 h-10 text-slate-300 mx-auto mb-2" />
                    )}
                    <p className="text-xs font-semibold text-slate-600">
                      {currentView === "spam"
                        ? "Hooray, no spam here!"
                        : "No messages found"}
                    </p>
                    <p className="text-[11px] text-slate-400 mt-1">
                      {searchQuery
                        ? "Try a different search term"
                        : currentView === "spam"
                        ? "Messages marked as spam will appear here."
                        : "Your mailbox is all caught up."}
                    </p>
                  </div>
                ) : (
                  messages.map((msg, idx) => {
                    const isSelected = selectedMessageId === msg.id;
                    const isBatchSelected = selectedMessageIds.has(msg.id);
                    const isBeingDragged = draggedMessageIds.includes(msg.id);
                    return (
                      <div
                        key={msg.id}
                        data-message-id={msg.id}
                        draggable={true}
                        onDragStart={(e) => {
                          const idsToDrag = selectedMessageIds.has(msg.id)
                            ? Array.from(selectedMessageIds)
                            : [msg.id];
                          setDraggedMessageIds(idsToDrag);
                          e.dataTransfer.setData(
                            "application/json",
                            JSON.stringify(idsToDrag),
                          );
                          e.dataTransfer.setData(
                            "text/plain",
                            JSON.stringify(idsToDrag),
                          );
                          e.dataTransfer.effectAllowed = "move";
                        }}
                        onDragEnd={() => {
                          setDraggedMessageIds([]);
                          setDragOverFolderKey(null);
                        }}
                        onContextMenu={(e) => handleMessageContextMenu(e, msg)}
                        onClick={(e) => {
                          if (e.metaKey || e.ctrlKey) {
                            e.preventDefault();
                            handleToggleSelectMessage(msg.id, idx, false, e);
                          } else if (e.shiftKey) {
                            e.preventDefault();
                            handleToggleSelectMessage(msg.id, idx, true, e);
                          } else if (currentView === "drafts" || msg.folder?.specialUse === "\\Drafts") {
                            handleOpenDraft(msg.id);
                          } else {
                            handleSelectMessage(msg.id);
                          }
                        }}
                        className={`mail-row group p-3 cursor-pointer transition-colors relative flex items-start gap-2.5 select-none ${
                          isBeingDragged
                            ? "opacity-40 border border-dashed border-blue-400 bg-blue-50/40"
                            : isBatchSelected
                            ? "bg-blue-50/90 ring-1 ring-inset ring-blue-300 border-l-[3px] border-blue-600"
                            : isSelected
                              ? "bg-blue-50/70 border-l-[3px] border-blue-600"
                              : !msg.isRead
                                ? "bg-slate-50/60 hover:bg-slate-100/70"
                                : "bg-white hover:bg-slate-50"
                        }`}
                      >
                        {/* Checkbox button */}
                        <button
                          type="button"
                          onClick={(e) => {
                            if (e.metaKey || e.ctrlKey) {
                              handleToggleSelectMessage(msg.id, idx, false, e);
                            } else if (e.shiftKey) {
                              handleToggleSelectMessage(msg.id, idx, true, e);
                            } else {
                              handleToggleSelectMessage(msg.id, idx, false, e);
                            }
                          }}
                          className="mt-0.5 shrink-0 text-slate-400 hover:text-blue-600 transition-colors focus:outline-none"
                          title="Select (Hold ⌘/Ctrl to select individual, Shift for range)"
                        >
                          {isBatchSelected ? (
                            <CheckSquare className="w-4 h-4 text-blue-600 fill-blue-50" />
                          ) : (
                            <Square className="w-4 h-4 text-slate-300 hover:text-slate-500" />
                          )}
                        </button>

                        {/* Message details */}
                        <div className="flex-1 min-w-0 flex flex-col gap-1">
                          {/* Sender and Date */}
                          <div className="flex items-center justify-between text-xs">
                            <div className="flex items-center gap-1.5 truncate">
                              {!msg.isRead && (
                                <Circle className="w-2 h-2 fill-blue-600 text-blue-600 shrink-0" />
                              )}
                              <span
                                className={`truncate ${
                                  !msg.isRead
                                    ? "font-bold text-slate-900"
                                    : "font-medium text-slate-700"
                                }`}
                              >
                                {currentView === "scheduled" || (msg as any).isScheduled ? (
                                  <span className="flex items-center gap-1">
                                    <span className="text-slate-400 font-normal">To:</span>{" "}
                                    <span className="truncate">{msg.toAddresses}</span>
                                  </span>
                                ) : (
                                  msg.fromName || msg.fromAddress
                                )}
                              </span>
                            </div>
                            <div className="relative h-4 w-14 shrink-0">
                              <span className="absolute inset-0 flex items-center justify-end text-[11px] text-slate-400 opacity-100 group-hover:opacity-0 transition-opacity pointer-events-none">
                                {currentView === "scheduled" || (msg as any).isScheduled ? (
                                  <span className="font-mono text-[10px] text-sky-600 font-semibold flex items-center gap-0.5">
                                    <Clock className="w-2.5 h-2.5" />
                                    {formatMessageDate(msg.date)}
                                  </span>
                                ) : (
                                  formatMessageDate(msg.date)
                                )}
                              </span>
                              <div className="absolute inset-0 flex items-center justify-end gap-1 opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto transition-opacity">
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleArchiveMessage(msg.id);
                                  }}
                                  className="p-0.5 text-slate-400 hover:text-purple-600 hover:bg-purple-50 rounded transition-colors"
                                  title="Archive"
                                >
                                  <Archive className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleDeleteMessage(msg.id);
                                  }}
                                  className="p-0.5 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded transition-colors"
                                  title="Delete"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            </div>
                          </div>

                          {/* Subject */}
                          <div className="flex items-center justify-between gap-2">
                            <h4
                              className={`text-xs truncate ${
                                !msg.isRead
                                  ? "font-bold text-slate-900"
                                  : "font-semibold text-slate-800"
                              }`}
                            >
                              {msg.subject || "(No Subject)"}
                            </h4>
                            <button
                              type="button"
                              onClick={(e) =>
                                handleToggleStar(msg.id, msg.isStarred, e)
                              }
                              className="text-slate-300 hover:text-amber-400 transition-colors shrink-0"
                            >
                              <Star
                                className={`w-3.5 h-3.5 ${
                                  msg.isStarred
                                    ? "text-amber-400 fill-amber-400"
                                    : ""
                                }`}
                              />
                            </button>
                          </div>

                          {/* Snippet */}
                          <p className="mail-snippet text-[11px] text-slate-500 leading-relaxed">
                            {msg.snippet || "(No content)"}
                          </p>

                          {/* Meta badges (Attachments, Account, Calendar Invite) */}
                          <div className="flex items-center gap-2 mt-1">
                            {(msg as any).isScheduled && (
                              <span className="flex items-center gap-1 text-[10px] text-sky-800 font-semibold bg-sky-50 border border-sky-200 px-1.5 py-0.5 rounded shadow-2xs">
                                <Clock className="w-2.5 h-2.5 text-sky-600" />
                                <span>Scheduled</span>
                              </span>
                            )}
                            {msg.hasCalendarInvite && (
                              <span className="flex items-center gap-1 text-[10px] text-blue-700 font-semibold bg-blue-50 border border-blue-200/80 px-1.5 py-0.5 rounded shadow-2xs">
                                <Calendar className="w-2.5 h-2.5 text-blue-600" />
                                <span>Invitation</span>
                              </span>
                            )}
                            {msg.hasAttachments && !msg.hasCalendarInvite && (
                              <span className="flex items-center gap-0.5 text-[10px] text-slate-500 font-medium bg-slate-100 px-1.5 py-0.5 rounded">
                                <Paperclip className="w-2.5 h-2.5" />
                                <span>Attachment</span>
                              </span>
                            )}
                            {msg.hasAttachments && msg.hasCalendarInvite && (
                              <span
                                className="flex items-center gap-0.5 text-[10px] text-slate-500 font-medium bg-slate-100 px-1.5 py-0.5 rounded"
                                title="Has attachments"
                              >
                                <Paperclip className="w-2.5 h-2.5" />
                              </span>
                            )}
                            {!selectedAccountId && (
                              <span className="text-[10px] text-slate-400 truncate max-w-[120px]">
                                {msg.account?.label ||
                                  msg.account?.emailAddress ||
                                  ""}
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })
                )}

                {/* Endless Scroll Sentinel & Status Indicator */}
                {messages.length > 0 && (
                  <div
                    ref={sentinelRef}
                    className="h-12 shrink-0 px-3 flex items-center justify-center text-xs text-slate-400 select-none border-t border-slate-100/70"
                  >
                    {isLoadingMore ? (
                      <div className="flex items-center gap-2 text-slate-600 font-medium">
                        <Loader2 className="w-4 h-4 animate-spin text-blue-600" />
                        <span>Loading more emails...</span>
                      </div>
                    ) : hasMore ? (
                      <button
                        type="button"
                        onClick={() => loadMoreMessages()}
                        className="text-[11px] text-blue-600 hover:text-blue-800 font-medium py-1 px-3 rounded hover:bg-slate-50 transition-colors"
                      >
                        Scroll or click to load more
                      </button>
                    ) : (
                      <div className="text-[11px] text-slate-400">
                        All {totalMessagesCount ?? messages.length} messages
                        loaded
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>

            {/* ===================================================================== */}
            {/* RIGHT PANE: MESSAGE DETAIL */}
            {/* ===================================================================== */}
            <div className="app-reader flex-1 min-w-0 flex flex-col bg-white overflow-hidden">
              {!selectedMessageId ? (
                <div className="flex flex-col items-center justify-center h-full text-slate-400 gap-3">
                  <Mail className="w-12 h-12 text-slate-200 stroke-1" />
                  <p className="text-sm font-medium text-slate-500">
                    Select an email to read
                  </p>
                  <button
                    onClick={() => {
                      setComposerInitialBody("");
                      setComposerScheduledEmail(null);
                      setComposerDraftMessage(null);
                      setComposerMode("new");
                      setIsComposerOpen(true);
                    }}
                    className="px-3.5 py-1.5 text-xs font-semibold text-blue-600 border border-blue-200 hover:bg-blue-50 rounded-lg transition-colors"
                  >
                    Compose a new email
                  </button>
                </div>
              ) : !activeDisplayMessage ? (
                <div className="flex flex-col items-center justify-center h-full text-slate-400 gap-2">
                  {isLoadingDetail ? (
                    <>
                      <Loader2 className="w-6 h-6 animate-spin text-blue-600" />
                      <span className="text-xs">Loading message...</span>
                    </>
                  ) : (
                    <span className="text-xs">Select an email to read</span>
                  )}
                </div>
              ) : (
                /* FULL MESSAGE VIEW */
                <div className="flex flex-col h-full overflow-hidden">
                  {isLoadingDetail && (
                    <div className="h-0.5 bg-blue-600 animate-pulse w-full shrink-0" />
                  )}
                  {/* Action Bar Header */}
                  <div className="reader-toolbar @container flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 border-b border-slate-200 bg-white">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={handleClearSelectedMessage}
                        className="p-1.5 text-slate-500 hover:text-slate-800 hover:bg-slate-100 rounded-lg transition-colors md:hidden mr-1"
                        aria-label="Back to list"
                        title="Back to list"
                      >
                        <ChevronLeft className="w-4 h-4" />
                      </button>
                      {currentView === "drafts" || (activeDisplayMessage as any)?.folder?.specialUse === "\\Drafts" ? (
                        <>
                          <button
                            onClick={() => {
                              setComposerDraftMessage(activeDisplayMessage);
                              setComposerMode("draft");
                              setIsComposerOpen(true);
                            }}
                            className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors shadow-xs"
                            title="Edit draft"
                          >
                            <FileText className="w-3.5 h-3.5" />
                            <span>Edit Draft</span>
                          </button>

                          <button
                            onClick={async () => {
                              if (!confirm("Are you sure you want to discard this draft?")) return;
                              const draftMsgId = activeDisplayMessage.id;
                              const ok = await runAction({
                                label: "Discard draft",
                                success: "Draft discarded",
                                run: () => apiJson(`/api/messages/draft?id=${draftMsgId}`, { method: "DELETE" }),
                              });
                              if (ok === undefined) return;
                              handleClearSelectedMessage();
                              loadMessages(true, false);
                              loadAccountsAndFolders();
                            }}
                            className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-rose-600 hover:bg-rose-50 rounded-lg transition-colors"
                            title="Discard draft"
                          >
                            <Trash2 className="w-3.5 h-3.5 text-rose-500" />
                            <span>Discard Draft</span>
                          </button>
                        </>
                      ) : currentView === "scheduled" || (activeDisplayMessage as any).isScheduled ? (
                        <>
                          <button
                            onClick={() => {
                              setComposerScheduledEmail(activeDisplayMessage);
                              setComposerMode("edit-scheduled");
                              setIsComposerOpen(true);
                            }}
                            className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors shadow-xs"
                            title="Edit scheduled email"
                          >
                            <Clock className="w-3.5 h-3.5" />
                            <span>Edit Scheduled Email</span>
                          </button>

                          <button
                            onClick={async () => {
                              const cleanId = activeDisplayMessage.id.replace(/^sched_/, "");
                              await runAction({
                                label: "Send now",
                                loading: "Sending…",
                                success: "Message sent",
                                successDescription: () => "Saved to Sent",
                                run: () => apiJson(`/api/messages/scheduled/${cleanId}/send-now`, { method: "POST" }),
                              });
                              loadMessages(true, false);
                              loadAccountsAndFolders();
                            }}
                            className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100 rounded-lg transition-colors border border-slate-200"
                            title="Send right now"
                          >
                            <Send className="w-3.5 h-3.5 text-slate-600" />
                            <span>Send Now</span>
                          </button>

                          <button
                            onClick={async () => {
                              if (!confirm("Are you sure you want to cancel this scheduled email?")) return;
                              const cleanId = activeDisplayMessage.id.replace(/^sched_/, "");
                              const ok = await runAction({
                                label: "Cancel scheduled send",
                                success: "Scheduled send cancelled",
                                run: () => apiJson(`/api/messages/scheduled/${cleanId}`, { method: "DELETE" }),
                              });
                              if (ok === undefined) return;
                              handleClearSelectedMessage();
                              loadMessages(true, false);
                              loadAccountsAndFolders();
                            }}
                            className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-rose-600 hover:bg-rose-50 rounded-lg transition-colors"
                            title="Cancel scheduled send"
                          >
                            <Trash2 className="w-3.5 h-3.5 text-rose-500" />
                            <span>Cancel Send</span>
                          </button>
                        </>
                      ) : (
                        <>
                          <button
                            onClick={() => {
                              setComposerTargetMessage(quickReplyTargetMsg);
                              setComposerInitialBody(quickReplyText);
                              setComposerMode(preferences.defaultReplyAll ? "reply-all" : "reply");
                              setIsComposerOpen(true);
                            }}
                            className="flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 rounded-lg transition-colors"
                            title="Reply"
                          >
                            <Reply className="w-3.5 h-3.5 text-slate-600" />
                            <span className="hidden whitespace-nowrap @3xl:inline">Reply</span>
                          </button>

                          <button
                            onClick={() => {
                              setComposerTargetMessage(quickReplyTargetMsg);
                              setComposerInitialBody(quickReplyText);
                              setComposerMode("reply-all");
                              setIsComposerOpen(true);
                            }}
                            className="flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 rounded-lg transition-colors"
                            title="Reply All"
                          >
                            <ReplyAll className="w-3.5 h-3.5 text-slate-600" />
                            <span className="hidden whitespace-nowrap @3xl:inline">Reply All</span>
                          </button>

                          <button
                            onClick={() => {
                              setComposerTargetMessage(quickReplyTargetMsg);
                              setComposerInitialBody(quickReplyText);
                              setComposerMode("forward");
                              setIsComposerOpen(true);
                            }}
                            className="flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 rounded-lg transition-colors"
                            title="Forward"
                          >
                            <Forward className="w-3.5 h-3.5 text-slate-600" />
                            <span className="hidden whitespace-nowrap @3xl:inline">Forward</span>
                          </button>
                        </>
                      )}

                      <div className="w-[1px] h-4 bg-slate-200 mx-1" />

                      {/* Translate to English Button */}
                      <button
                        onClick={() =>
                          handleTranslateEmail(activeDisplayMessage.id)
                        }
                        disabled={translatingMessageIds.has(
                          activeDisplayMessage.id,
                        )}
                        className={`flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-lg transition-colors ${
                          showTranslated[activeDisplayMessage.id]
                            ? "bg-blue-100 text-blue-800 font-semibold hover:bg-blue-200"
                            : "text-slate-700 hover:bg-slate-100"
                        }`}
                        title={
                          showTranslated[activeDisplayMessage.id]
                            ? "Show original email"
                            : "Translate email to English using AI (gemini-3-flash)"
                        }
                      >
                        {translatingMessageIds.has(activeDisplayMessage.id) ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-600" />
                        ) : (
                          <Languages
                            className={`w-3.5 h-3.5 ${
                              showTranslated[activeDisplayMessage.id]
                                ? "text-blue-700"
                                : "text-slate-600"
                            }`}
                          />
                        )}
                        <span className="hidden whitespace-nowrap @3xl:inline">
                          {translatingMessageIds.has(activeDisplayMessage.id)
                            ? "Translating..."
                            : showTranslated[activeDisplayMessage.id]
                              ? "Original"
                              : "Translate to English"}
                        </span>
                      </button>

                      <div className="w-[1px] h-4 bg-slate-200 mx-1" />

                      <button
                        onClick={() =>
                          handleToggleRead(
                            activeDisplayMessage.id,
                            activeDisplayMessage.isRead,
                          )
                        }
                        className="p-1.5 text-slate-500 hover:text-slate-800 hover:bg-slate-100 rounded-lg transition-colors"
                        title={
                          activeDisplayMessage.isRead
                            ? "Mark as unread"
                            : "Mark as read"
                        }
                      >
                        {activeDisplayMessage.isRead ? (
                          <Mail className="w-4 h-4" />
                        ) : (
                          <Eye className="w-4 h-4" />
                        )}
                      </button>

                      <button
                        onClick={() =>
                          handleToggleStar(
                            activeDisplayMessage.id,
                            activeDisplayMessage.isStarred,
                          )
                        }
                        className="p-1.5 text-slate-500 hover:text-amber-500 hover:bg-slate-100 rounded-lg transition-colors"
                        title={
                          activeDisplayMessage.isStarred
                            ? "Unstar"
                            : "Star message"
                        }
                      >
                        <Star
                          className={`w-4 h-4 ${
                            activeDisplayMessage.isStarred
                              ? "text-amber-500 fill-amber-500"
                              : ""
                          }`}
                        />
                      </button>

                      <button
                        onClick={() =>
                          handleArchiveMessage(activeDisplayMessage.id)
                        }
                        className="p-1.5 text-slate-500 hover:text-purple-600 hover:bg-purple-50 rounded-lg transition-colors"
                        title="Archive message"
                      >
                        <Archive className="w-4 h-4" />
                      </button>

                      {currentView === "snoozed" ? (
                        <button
                          type="button"
                          onClick={() => handleSnoozeMessage(activeDisplayMessage.id, null)}
                          className="px-2.5 py-1 text-xs font-semibold text-sky-700 hover:bg-sky-50 rounded-lg"
                        >
                          Unsnooze
                        </button>
                      ) : (
                        <SnoozeMenu
                          onSnooze={(until) => handleSnoozeMessage(activeDisplayMessage.id, until)}
                        />
                      )}

                      {fullMessage?.id === activeDisplayMessage.id && fullMessage.unsubscribe && (
                        <a
                          href={fullMessage.unsubscribe.url ?? fullMessage.unsubscribe.mailto}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-100 rounded-lg"
                          title="Leave this mailing list"
                        >
                          Unsubscribe
                        </a>
                      )}

                      {currentView === "spam" ||
                      roleOf(activeDisplayMessage.folder) === "spam" ? (
                        <button
                          onClick={() =>
                            handleNotSpamMessage(activeDisplayMessage.id)
                          }
                          className="px-2.5 py-1 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg flex items-center gap-1.5 shadow-2xs transition-colors"
                          title="Not spam (move to Inbox and whitelist sender)"
                        >
                          <Inbox className="w-3.5 h-3.5" />
                          <span>Not Spam</span>
                        </button>
                      ) : (
                        <button
                          onClick={() =>
                            handleSpamMessage(activeDisplayMessage.id)
                          }
                          className="p-1.5 text-slate-500 hover:text-amber-600 hover:bg-amber-50 rounded-lg transition-colors"
                          title="Report spam"
                        >
                          <ShieldAlert className="w-4 h-4" />
                        </button>
                      )}

                      {/* Move to folder dropdown */}
                      <div className="relative">
                        <button
                          onClick={() => setIsDetailMoveOpen(!isDetailMoveOpen)}
                          className="p-1.5 text-slate-500 hover:text-blue-600 hover:bg-blue-50 rounded-lg transition-colors flex items-center gap-0.5"
                          title="Move to folder"
                        >
                          <FolderInput className="w-4 h-4" />
                          <ChevronDown className="w-3 h-3 text-slate-400" />
                        </button>
                        {isDetailMoveOpen && (
                          <MoveToMenu
                            onSelect={(dest) =>
                              handleMoveMessages(
                                [activeDisplayMessage.id],
                                dest,
                              )
                            }
                            customFolders={customFolderTargets}
                            onClose={() => setIsDetailMoveOpen(false)}
                            align="right"
                          />
                        )}
                      </div>

                      <button
                        onClick={() =>
                          handleDeleteMessage(activeDisplayMessage.id)
                        }
                        className="p-1.5 text-slate-500 hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors"
                        title="Delete / Move to Trash"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>

                      {fullMessage?.id === activeDisplayMessage.id && (
                        <MessageMoreMenu
                          sender={fullMessage.fromAddress}
                          hasOriginal={fullMessage.uid > 0}
                          onPrint={() => handlePrintMessage(fullMessage)}
                          onDownload={() => void downloadOriginal(fullMessage.id)}
                          onShowOriginal={() => setSourceMessageId(fullMessage.id)}
                          onBlockSender={() => void handleBlockSender(fullMessage.fromAddress)}
                          onCreateRule={() => openRules(ruleForSender(fullMessage.fromAddress))}
                        />
                      )}
                    </div>

                    <div className="text-xs text-slate-400">
                      {format(parseISO(activeDisplayMessage.date), "PPP · p")}
                    </div>
                  </div>

                  {/* Scheduled Message Banner */}
                  {((activeDisplayMessage as any).isScheduled || currentView === "scheduled") && (
                    <div className="bg-sky-50 border-b border-sky-100 px-6 py-2.5 flex items-center justify-between text-xs text-sky-900 shrink-0">
                      <div className="flex items-center gap-2">
                        <Clock className="w-4 h-4 text-sky-600 shrink-0" />
                        <span>
                          This message is scheduled to send on{" "}
                          <strong>
                            {new Date((activeDisplayMessage as any).scheduledAt || activeDisplayMessage.date).toLocaleString([], {
                              dateStyle: "full",
                              timeStyle: "short",
                            })}
                          </strong>{" "}
                          ({(activeDisplayMessage as any).timezone || "UTC"})
                        </span>
                      </div>
                      <button
                        onClick={() => {
                          setComposerScheduledEmail(activeDisplayMessage);
                          setComposerMode("edit-scheduled");
                          setIsComposerOpen(true);
                        }}
                        className="text-xs font-semibold text-sky-700 hover:text-sky-900 underline cursor-pointer"
                      >
                        Edit schedule
                      </button>
                    </div>
                  )}

                  {/* Email Content Container */}
                  <div className="flex-1 overflow-y-auto px-3 py-4 md:px-6 md:py-5 space-y-4">
                    {/* Subject and Thread Header */}
                    <div className="flex items-center justify-between pb-1 border-b border-slate-100">
                      <div className="flex items-center gap-2">
                        <h2 className="text-lg font-bold text-slate-900 tracking-tight">
                          {showTranslated[activeDisplayMessage.id] &&
                          translations[activeDisplayMessage.id]
                            ? translations[activeDisplayMessage.id].subject
                            : activeDisplayMessage.subject || "(No Subject)"}
                        </h2>
                        {showTranslated[activeDisplayMessage.id] &&
                          translations[activeDisplayMessage.id] && (
                            <span className="text-[10px] font-semibold px-2 py-0.5 bg-blue-100 text-blue-800 rounded-full border border-blue-200">
                              Translated (
                              {
                                translations[activeDisplayMessage.id]
                                  .detectedLanguage
                              }{" "}
                              → EN)
                            </span>
                          )}
                        {displayThreadMessages.length > 1 && (
                          <span className="text-[11px] font-semibold px-2 py-0.5 bg-slate-100 text-slate-600 rounded-full border border-slate-200">
                            {displayThreadMessages.length} messages
                          </span>
                        )}
                      </div>
                      {displayThreadMessages.length > 1 && (
                        <button
                          type="button"
                          onClick={() => {
                            if (
                              expandedMessageIds.size ===
                              displayThreadMessages.length
                            ) {
                              // Collapse all except latest
                              setExpandedMessageIds(
                                new Set([
                                  displayThreadMessages[
                                    displayThreadMessages.length - 1
                                  ].id,
                                ]),
                              );
                            } else {
                              // Expand all
                              setExpandedMessageIds(
                                new Set(displayThreadMessages.map((m) => m.id)),
                              );
                            }
                          }}
                          className="text-xs text-blue-600 hover:text-blue-800 font-medium transition-colors"
                        >
                          {expandedMessageIds.size ===
                          displayThreadMessages.length
                            ? "Collapse all"
                            : "Expand all"}
                        </button>
                      )}
                    </div>

                    {/* Location Warning Banner if message is in Trash or Spam */}
                    {activeDisplayMessage?.folder &&
                      roleOf(activeDisplayMessage.folder) === "trash" && (
                        <div className="p-3 border rounded-lg flex items-center justify-between text-xs bg-rose-50 border-rose-200 text-rose-900 animate-in fade-in-50">
                          <div className="flex items-center gap-2">
                            <Trash2 className="w-4 h-4 text-rose-600 shrink-0" />
                            <span>This conversation is in Trash.</span>
                          </div>
                          <div className="flex items-center gap-2">
                            <button
                              onClick={() =>
                                handleNotSpamMessage(activeDisplayMessage.id)
                              }
                              className="px-2.5 py-1 text-xs font-semibold text-rose-800 bg-rose-100 hover:bg-rose-200 rounded transition-colors"
                            >
                              Move to Inbox
                            </button>
                            <button
                              onClick={() =>
                                handleDeleteMessage(activeDisplayMessage.id)
                              }
                              className="px-2.5 py-1 text-xs font-semibold text-white bg-rose-600 hover:bg-rose-700 rounded transition-colors"
                            >
                              Delete Forever
                            </button>
                          </div>
                        </div>
                      )}

                    {activeDisplayMessage?.folder &&
                      roleOf(activeDisplayMessage.folder) === "spam" && (
                        <div className="p-3 border rounded-lg flex items-center justify-between text-xs bg-amber-50 border-amber-200 text-amber-900 animate-in fade-in-50">
                          <div className="flex items-center gap-2">
                            <ShieldAlert className="w-4 h-4 text-amber-600 shrink-0" />
                            <span>
                              Why is this message in Spam? It was classified as spam.
                            </span>
                          </div>
                          <button
                            onClick={() =>
                              handleNotSpamMessage(activeDisplayMessage.id)
                            }
                            className="px-2.5 py-1 text-xs font-semibold text-amber-900 bg-amber-100 hover:bg-amber-200 rounded transition-colors"
                          >
                            Report not spam (Move to Inbox)
                          </button>
                        </div>
                      )}

                    {/* Privacy Banner for Tracking Protection */}
                    {threadHasRemoteImages && (
                    <div
                      className={`p-3 border rounded-lg flex flex-wrap items-center justify-between gap-2 text-xs transition-colors ${
                        isSenderTrusted
                          ? "bg-blue-50/80 border-blue-200 text-blue-900"
                          : "bg-amber-50/80 border-amber-200 text-amber-900"
                      }`}
                    >
                      <div className="flex min-w-56 flex-1 items-center gap-2">
                        {isSenderTrusted ? (
                          <ShieldCheck className="w-4 h-4 text-blue-600 shrink-0" />
                        ) : (
                          <Shield className="w-4 h-4 text-amber-600 shrink-0" />
                        )}
                        <span>
                          {isSenderTrusted ? (
                            <>
                              Remote images automatically loaded from trusted
                              sender{" "}
                              <span className="font-semibold underline decoration-blue-300">
                                {cleanSenderEmail}
                              </span>
                              .
                            </>
                          ) : loadRemoteImages ? (
                            "Remote images proxied through safe privacy gateway."
                          ) : (
                            "Remote images are blocked to prevent email senders from tracking you."
                          )}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        {!loadRemoteImages ? (
                          <>
                            <button
                              onClick={() => setLoadRemoteImages(true)}
                              className="px-2.5 py-1 text-xs font-semibold text-amber-800 bg-amber-100 hover:bg-amber-200 rounded transition-colors"
                            >
                              Load Images
                            </button>
                            {cleanSenderEmail && (
                              <button
                                onClick={() =>
                                  handleAlwaysLoadFromSender(cleanSenderEmail)
                                }
                                className="px-2.5 py-1 text-xs font-semibold text-blue-700 bg-blue-100 hover:bg-blue-200 rounded transition-colors flex items-center gap-1"
                                title={`Always automatically load remote images from ${cleanSenderEmail}`}
                              >
                                <ShieldCheck className="w-3.5 h-3.5" />
                                <span>Always load images from this sender</span>
                              </button>
                            )}
                          </>
                        ) : isSenderTrusted ? (
                          <>
                            <button
                              onClick={() =>
                                handleRemoveTrustedSender(cleanSenderEmail)
                              }
                              className="px-2.5 py-1 text-xs font-semibold text-slate-600 hover:text-rose-700 hover:bg-rose-50 rounded transition-colors"
                              title="Stop automatically loading images for this sender"
                            >
                              Stop auto-loading
                            </button>
                            <button
                              onClick={() => setLoadRemoteImages(false)}
                              className="px-2.5 py-1 text-xs font-semibold text-blue-800 bg-blue-100 hover:bg-blue-200 rounded transition-colors"
                            >
                              Hide Images
                            </button>
                          </>
                        ) : (
                          <>
                            {cleanSenderEmail && (
                              <button
                                onClick={() =>
                                  handleAlwaysLoadFromSender(cleanSenderEmail)
                                }
                                className="px-2.5 py-1 text-xs font-semibold text-blue-700 bg-blue-100 hover:bg-blue-200 rounded transition-colors flex items-center gap-1"
                                title={`Always automatically load remote images from ${cleanSenderEmail}`}
                              >
                                <ShieldCheck className="w-3.5 h-3.5" />
                                <span>Always load images from this sender</span>
                              </button>
                            )}
                            <button
                              onClick={() => setLoadRemoteImages(false)}
                              className="px-2.5 py-1 text-xs font-semibold text-amber-800 bg-amber-100 hover:bg-amber-200 rounded transition-colors"
                            >
                              Hide Images
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                    )}

                    {/* Translation Status & Error Banners */}
                    {showTranslated[activeDisplayMessage.id] &&
                      translations[activeDisplayMessage.id] && (
                        <div className="p-3 border rounded-lg flex items-center justify-between text-xs bg-blue-50/90 border-blue-200 text-blue-900 animate-in fade-in-50">
                          <div className="flex items-center gap-2">
                            <Languages className="w-4 h-4 text-blue-600 shrink-0" />
                            <span>
                              Translated to English from{" "}
                              <strong>
                                {
                                  translations[activeDisplayMessage.id]
                                    .detectedLanguage
                                }
                              </strong>{" "}
                              using AI (
                              {translations[activeDisplayMessage.id]
                                .isAlreadyEnglish
                                ? "already English"
                                : "Gemini"}
                              ).
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={() =>
                              handleTranslateEmail(activeDisplayMessage.id)
                            }
                            className="font-semibold text-blue-700 hover:text-blue-900 underline cursor-pointer"
                          >
                            View Original
                          </button>
                        </div>
                      )}

                    {translationErrors[activeDisplayMessage.id] && (
                      <div className="p-3 border rounded-lg flex items-center justify-between text-xs bg-rose-50 border-rose-200 text-rose-900 animate-in fade-in-50">
                        <div className="flex items-center gap-2">
                          <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
                          <span>
                            Translation failed:{" "}
                            {translationErrors[activeDisplayMessage.id]}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() =>
                            handleTranslateEmail(activeDisplayMessage.id)
                          }
                          className="font-semibold text-rose-700 hover:text-rose-900 underline cursor-pointer"
                        >
                          Retry
                        </button>
                      </div>
                    )}

                    {/* Conversation Thread Stack */}
                    {displayThreadMessages.length > 1 ? (
                      <div className="space-y-3">
                        {displayThreadMessages.map((msg) => {
                          const isExpanded = expandedMessageIds.has(msg.id);
                          const isFromMe =
                            msg.fromAddress.toLowerCase() ===
                            msg.account.emailAddress.toLowerCase();

                          if (!isExpanded) {
                            return (
                              <div
                                key={msg.id}
                                onClick={() =>
                                  setExpandedMessageIds((prev) =>
                                    new Set(prev).add(msg.id),
                                  )
                                }
                                className="flex items-center justify-between p-3.5 bg-slate-50 hover:bg-slate-100/90 border border-slate-200 rounded-xl cursor-pointer transition-colors shadow-2xs"
                              >
                                <div className="flex items-center gap-3 overflow-hidden">
                                  <div
                                    className={`w-7 h-7 rounded-full font-bold text-xs flex items-center justify-center shrink-0 ${
                                      isFromMe
                                        ? "bg-purple-100 text-purple-700"
                                        : "bg-blue-100 text-blue-700"
                                    }`}
                                  >
                                    {isFromMe
                                      ? "Me"
                                      : (msg.fromName || msg.fromAddress)
                                          .slice(0, 1)
                                          .toUpperCase()}
                                  </div>
                                  <div className="flex items-center gap-2 overflow-hidden text-xs">
                                    <span className="font-bold text-slate-800 shrink-0">
                                      {isFromMe
                                        ? "Me"
                                        : msg.fromName || msg.fromAddress}
                                    </span>
                                    <span className="text-slate-500 truncate max-w-[400px]">
                                      {msg.snippet || "(No message body)"}
                                    </span>
                                  </div>
                                </div>
                                <div className="flex items-center gap-3 shrink-0 text-xs text-slate-400">
                                  {msg.hasAttachments && (
                                    <Paperclip className="w-3.5 h-3.5 text-slate-400" />
                                  )}
                                  <span>
                                    {format(
                                      parseISO(msg.date),
                                      "MMM d, h:mm a",
                                    )}
                                  </span>
                                </div>
                              </div>
                            );
                          }

                          return (
                            <div
                              key={msg.id}
                              className="border border-slate-200 rounded-xl bg-white shadow-2xs overflow-hidden"
                            >
                              {/* Expanded Card Header */}
                              <div
                                onClick={() => {
                                  setExpandedMessageIds((prev) => {
                                    const next = new Set(prev);
                                    if (next.has(msg.id)) next.delete(msg.id);
                                    else next.add(msg.id);
                                    return next;
                                  });
                                }}
                                className="flex items-start justify-between p-4 bg-white border-b border-slate-100 cursor-pointer hover:bg-slate-50/50 transition-colors"
                              >
                                <div className="flex items-start gap-3">
                                  <div
                                    className={`w-8 h-8 rounded-full font-bold text-xs flex items-center justify-center shrink-0 ${
                                      isFromMe
                                        ? "bg-purple-100 text-purple-700"
                                        : "bg-blue-100 text-blue-700"
                                    }`}
                                  >
                                    {isFromMe
                                      ? "Me"
                                      : (msg.fromName || msg.fromAddress)
                                          .slice(0, 1)
                                          .toUpperCase()}
                                  </div>
                                  <div
                                    className="select-text cursor-text space-y-0.5"
                                    onClick={(e) => e.stopPropagation()}
                                  >
                                    <div className="flex flex-wrap items-center gap-2 select-text">
                                      <span className="font-bold text-xs text-slate-900 select-text">
                                        {isFromMe
                                          ? "Me"
                                          : msg.fromName || msg.fromAddress}
                                      </span>
                                      <span className="text-slate-500 font-mono text-[11px] select-text">
                                        &lt;{msg.fromAddress}&gt;
                                      </span>
                                      {msg.folder?.name && (
                                        <span className="text-[10px] font-medium text-slate-500 bg-slate-100 px-1.5 py-0.5 rounded select-none">
                                          {msg.folder.name}
                                        </span>
                                      )}
                                    </div>
                                    {parseAddressesForDisplay(msg.toAddresses).length > 0 && (
                                      <div className="text-slate-600 text-[11px] flex flex-wrap items-baseline gap-1 select-text">
                                        <span className="font-medium text-slate-400 select-none">To:</span>
                                        <span className="select-text font-mono text-[11px] text-slate-700">
                                          {parseAddressesForDisplay(msg.toAddresses).join(", ")}
                                        </span>
                                      </div>
                                    )}
                                    {parseAddressesForDisplay(msg.ccAddresses).length > 0 && (
                                      <div className="text-slate-600 text-[11px] flex flex-wrap items-baseline gap-1 select-text">
                                        <span className="font-medium text-slate-400 select-none">Cc:</span>
                                        <span className="select-text font-mono text-[11px] text-slate-700">
                                          {parseAddressesForDisplay(msg.ccAddresses).join(", ")}
                                        </span>
                                      </div>
                                    )}
                                    {parseAddressesForDisplay(msg.bccAddresses).length > 0 && (
                                      <div className="text-slate-600 text-[11px] flex flex-wrap items-baseline gap-1 select-text">
                                        <span className="font-medium text-slate-400 select-none">Bcc:</span>
                                        <span className="select-text font-mono text-[11px] text-slate-700">
                                          {parseAddressesForDisplay(msg.bccAddresses).join(", ")}
                                        </span>
                                      </div>
                                    )}
                                  </div>
                                </div>

                                <div className="flex items-center gap-3 text-xs text-slate-400">
                                  <span>
                                    {format(parseISO(msg.date), "PPP · p")}
                                  </span>
                                  <div
                                    className="flex items-center gap-1"
                                    onClick={(e) => e.stopPropagation()}
                                  >
                                    <button
                                      onClick={() => {
                                        setFullMessage(msg);
                                        setComposerTargetMessage(msg);
                                        setComposerInitialBody(quickReplyText);
                                        setComposerMode("reply");
                                        setIsComposerOpen(true);
                                      }}
                                      className="p-1 hover:text-slate-700 rounded transition-colors"
                                      title="Reply to this message"
                                    >
                                      <Reply className="w-3.5 h-3.5" />
                                    </button>
                                    <button
                                      onClick={() =>
                                        handleToggleStar(msg.id, msg.isStarred)
                                      }
                                      className="p-1 hover:text-amber-500 rounded transition-colors"
                                      title={
                                        msg.isStarred
                                          ? "Unstar"
                                          : "Star message"
                                      }
                                    >
                                      <Star
                                        className={`w-3.5 h-3.5 ${
                                          msg.isStarred
                                            ? "text-amber-500 fill-amber-500"
                                            : ""
                                        }`}
                                      />
                                    </button>
                                    <button
                                      onClick={() => {
                                        const d = new Date(msg.date);
                                        setCalendarInitialDate(d);
                                        setCurrentTab("calendar");
                                        navigateTo({
                                          tab: "calendar",
                                          calendarViewMode: "day",
                                          calendarDate: d,
                                        });
                                      }}
                                      className="p-1 hover:text-blue-600 rounded transition-colors"
                                      title="View schedule on your calendar for this date"
                                    >
                                      <Calendar className="w-3.5 h-3.5" />
                                    </button>
                                    <button
                                      onClick={() =>
                                        handleTranslateEmail(msg.id)
                                      }
                                      disabled={translatingMessageIds.has(
                                        msg.id,
                                      )}
                                      className={`p-1 rounded transition-colors ${
                                        showTranslated[msg.id]
                                          ? "text-blue-700 bg-blue-50"
                                          : "hover:text-slate-700 text-slate-400"
                                      }`}
                                      title={
                                        showTranslated[msg.id]
                                          ? "Show original text"
                                          : "Translate email to English"
                                      }
                                    >
                                      {translatingMessageIds.has(msg.id) ? (
                                        <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-600" />
                                      ) : (
                                        <Languages className="w-3.5 h-3.5" />
                                      )}
                                    </button>
                                  </div>
                                </div>
                              </div>

                              {/* Message Body & Attachments */}
                              <div className="p-4 space-y-3">
                                {/* Attachments */}
                                {msg.attachments &&
                                  msg.attachments.length > 0 && (
                                    <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg space-y-2">
                                      <div className="text-xs font-bold text-slate-700 flex items-center gap-1.5">
                                        <Paperclip className="w-3.5 h-3.5" />
                                        <span>
                                          Attachments ({msg.attachments.length})
                                        </span>
                                      </div>
                                      <div className="flex flex-wrap gap-2">
                                        {msg.attachments.map((att) => (
                                          <div
                                            key={att.id}
                                            className="flex items-center gap-2 bg-white border border-slate-200 rounded px-2.5 py-1 text-xs text-slate-800 shadow-2xs"
                                          >
                                            <span className="font-medium max-w-[180px] truncate">
                                              {att.filename}
                                            </span>
                                            <span className="text-slate-400">
                                              ({Math.round(att.size / 1024)} KB)
                                            </span>
                                            <a
                                              href={`/api/attachments/${att.id}`}
                                              download={att.filename}
                                              className="text-blue-600 hover:text-blue-800 p-0.5 rounded transition-colors"
                                              title="Download attachment"
                                            >
                                              <Download className="w-3.5 h-3.5" />
                                            </a>
                                          </div>
                                        ))}
                                      </div>
                                    </div>
                                  )}

                                {/* Calendar Event Invitation Banner */}
                                {msg.calendarInvite && (
                                  <CalendarInviteBanner
                                    messageId={msg.id}
                                    invite={msg.calendarInvite}
                                    initialRsvpStatus={msg.userRsvpStatus}
                                    onCalendarUpdated={loadAccountsAndFolders}
                                    onNavigateToCalendar={(date) => {
                                      const d = new Date(date);
                                      setCalendarInitialDate(d);
                                      setCurrentTab("calendar");
                                      navigateTo({
                                        tab: "calendar",
                                        calendarViewMode: "day",
                                        calendarDate: d,
                                      });
                                    }}
                                  />
                                )}

                                {/* Thread Message Translation Banner */}
                                {showTranslated[msg.id] &&
                                  translations[msg.id] && (
                                    <div className="flex items-center justify-between px-3 py-1.5 bg-blue-50/80 border border-blue-200 rounded-lg text-xs text-blue-900">
                                      <div className="flex items-center gap-1.5">
                                        <Languages className="w-3.5 h-3.5 text-blue-600" />
                                        <span>
                                          Translated from{" "}
                                          <strong>
                                            {
                                              translations[msg.id]
                                                .detectedLanguage
                                            }
                                          </strong>{" "}
                                          to English
                                        </span>
                                      </div>
                                      <button
                                        type="button"
                                        onClick={() =>
                                          handleTranslateEmail(msg.id)
                                        }
                                        className="text-blue-700 hover:text-blue-900 underline font-medium cursor-pointer"
                                      >
                                        View Original
                                      </button>
                                    </div>
                                  )}

                                {/* Sandboxed HTML Email Renderer */}
                                <MailRenderer
                                  rawHtml={
                                    showTranslated[msg.id] &&
                                    translations[msg.id]
                                      ? translations[msg.id].bodyHtml ??
                                        undefined
                                      : msg.bodyHtml
                                  }
                                  bodyText={
                                    showTranslated[msg.id] &&
                                    translations[msg.id]
                                      ? translations[msg.id].bodyText ??
                                        undefined
                                      : msg.bodyText
                                  }
                                  loadRemoteImages={loadRemoteImages}
                                  imageToken={imageToken}
                                />
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    ) : (
                      /* Single Message View */
                      <div className="border border-slate-200 rounded-xl bg-white shadow-2xs overflow-hidden">
                        <div className="flex items-start justify-between p-4 bg-white border-b border-slate-100 text-xs">
                          <div className="flex items-start gap-3">
                            <div className="w-9 h-9 rounded-full bg-blue-100 text-blue-700 font-bold flex items-center justify-center shrink-0 text-sm">
                              {(
                                activeDisplayMessage.fromName ||
                                activeDisplayMessage.fromAddress
                              )
                                .slice(0, 1)
                                .toUpperCase()}
                            </div>
                            <div
                              className="select-text cursor-text space-y-0.5"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <div className="flex flex-wrap items-center gap-2 select-text">
                                <span className="font-bold text-slate-900 select-text">
                                  {activeDisplayMessage.fromName ||
                                    activeDisplayMessage.fromAddress}
                                </span>
                                <span className="text-slate-500 font-mono text-[11px] select-text">
                                  &lt;{activeDisplayMessage.fromAddress}&gt;
                                </span>
                              </div>
                              {parseAddressesForDisplay(activeDisplayMessage.toAddresses).length > 0 && (
                                <div className="text-slate-600 text-[11px] flex flex-wrap items-baseline gap-1 select-text">
                                  <span className="font-medium text-slate-400 select-none">To:</span>
                                  <span className="select-text font-mono text-[11px] text-slate-700">
                                    {parseAddressesForDisplay(activeDisplayMessage.toAddresses).join(", ")}
                                  </span>
                                </div>
                              )}
                              {parseAddressesForDisplay(activeDisplayMessage.ccAddresses).length > 0 && (
                                <div className="text-slate-600 text-[11px] flex flex-wrap items-baseline gap-1 select-text">
                                  <span className="font-medium text-slate-400 select-none">Cc:</span>
                                  <span className="select-text font-mono text-[11px] text-slate-700">
                                    {parseAddressesForDisplay(activeDisplayMessage.ccAddresses).join(", ")}
                                  </span>
                                </div>
                              )}
                              {parseAddressesForDisplay(activeDisplayMessage.bccAddresses).length > 0 && (
                                <div className="text-slate-600 text-[11px] flex flex-wrap items-baseline gap-1 select-text">
                                  <span className="font-medium text-slate-400 select-none">Bcc:</span>
                                  <span className="select-text font-mono text-[11px] text-slate-700">
                                    {parseAddressesForDisplay(activeDisplayMessage.bccAddresses).join(", ")}
                                  </span>
                                </div>
                              )}
                            </div>
                          </div>

                          <div className="text-right">
                            <span className="text-[11px] font-medium text-slate-500 px-2 py-0.5 bg-slate-100 rounded">
                              {activeDisplayMessage.account.label}
                            </span>
                          </div>
                        </div>

                        <div className="p-4 space-y-3">
                          {/* Attachments Strip */}
                          {activeDisplayMessage.attachments &&
                            activeDisplayMessage.attachments.length > 0 && (
                              <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl space-y-2">
                                <div className="text-xs font-bold text-slate-700 flex items-center gap-1.5">
                                  <Paperclip className="w-3.5 h-3.5" />
                                  <span>
                                    Attachments (
                                    {activeDisplayMessage.attachments.length})
                                  </span>
                                </div>
                                <div className="flex flex-wrap gap-2">
                                  {activeDisplayMessage.attachments.map(
                                    (att) => (
                                      <div
                                        key={att.id}
                                        className="flex items-center gap-2 bg-white border border-slate-200 rounded-lg px-3 py-1.5 text-xs text-slate-800 shadow-2xs"
                                      >
                                        <span className="font-medium max-w-[200px] truncate">
                                          {att.filename}
                                        </span>
                                        <span className="text-slate-400">
                                          ({Math.round(att.size / 1024)} KB)
                                        </span>
                                        <a
                                          href={`/api/attachments/${att.id}`}
                                          download={att.filename}
                                          className="text-blue-600 hover:text-blue-800 p-1 rounded hover:bg-blue-50 transition-colors"
                                          title="Download attachment"
                                        >
                                          <Download className="w-3.5 h-3.5" />
                                        </a>
                                      </div>
                                    ),
                                  )}
                                </div>
                              </div>
                            )}

                          {/* Calendar Event Invitation Banner */}
                          {activeDisplayMessage.calendarInvite && (
                            <CalendarInviteBanner
                              messageId={activeDisplayMessage.id}
                              invite={activeDisplayMessage.calendarInvite}
                              initialRsvpStatus={
                                activeDisplayMessage.userRsvpStatus
                              }
                              onCalendarUpdated={loadAccountsAndFolders}
                              onNavigateToCalendar={(date) => {
                                const d = new Date(date);
                                setCalendarInitialDate(d);
                                setCurrentTab("calendar");
                                navigateTo({
                                  tab: "calendar",
                                  calendarViewMode: "day",
                                  calendarDate: d,
                                });
                              }}
                            />
                          )}

                          {/* Sandboxed HTML Email Renderer */}
                          <MailRenderer
                            rawHtml={
                              showTranslated[activeDisplayMessage.id] &&
                              translations[activeDisplayMessage.id]
                                ? translations[activeDisplayMessage.id]
                                    .bodyHtml ?? undefined
                                : activeDisplayMessage.bodyHtml
                            }
                            bodyText={
                              showTranslated[activeDisplayMessage.id] &&
                              translations[activeDisplayMessage.id]
                                ? translations[activeDisplayMessage.id]
                                    .bodyText ?? undefined
                                : activeDisplayMessage.bodyText
                            }
                            loadRemoteImages={loadRemoteImages}
                                  imageToken={imageToken}
                          />
                        </div>
                      </div>
                    )}

                    {/* Quick Reply Form at Bottom */}
                    <div className="pt-4 mt-6 border-t border-slate-200">
                      <form
                        onSubmit={handleSendQuickReply}
                        className="space-y-2"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 font-semibold">
                          <span>
                            Quick Reply to{" "}
                            {quickReplyRecipients?.displayName ||
                              quickReplyTargetMsg?.fromName ||
                              quickReplyTargetMsg?.fromAddress}
                          </span>
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => {
                                setShowQuickReplyAiPrompt((prev) => !prev);
                              }}
                              className="flex items-center gap-1 text-[11px] font-semibold text-indigo-700 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200/80 px-2 py-0.5 rounded transition-colors"
                              title="Help me write reply with AI"
                            >
                              <Sparkles className="w-3 h-3 text-indigo-600" />
                              <span>Help me write</span>
                            </button>
                            <button
                              type="button"
                              onClick={handleQuickReplyRephrase}
                              disabled={isQuickReplyRephrasing || !quickReplyText.trim()}
                              className="flex items-center gap-1 text-[11px] font-semibold text-purple-700 bg-purple-50 hover:bg-purple-100 border border-purple-200/80 px-2 py-0.5 rounded transition-colors disabled:opacity-50"
                              title="Rephrase reply nicely and professionally"
                            >
                              {isQuickReplyRephrasing ? (
                                <Loader2 className="w-3 h-3 animate-spin text-purple-600" />
                              ) : (
                                <Wand2 className="w-3 h-3 text-purple-600" />
                              )}
                              <span>{isQuickReplyRephrasing ? "Rephrasing..." : "Rephrase"}</span>
                            </button>
                            {quickReplyUndoText !== null && (
                              <button
                                type="button"
                                onClick={() => {
                                  setQuickReplyText(quickReplyUndoText);
                                  setQuickReplyUndoText(null);
                                }}
                                className="flex items-center gap-1 text-[11px] font-medium text-slate-600 hover:text-slate-900 px-1.5 py-0.5 rounded hover:bg-slate-200 transition-colors"
                                title="Undo AI change"
                              >
                                <RotateCcw className="w-3 h-3" />
                                <span>Undo</span>
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => {
                                const target = quickReplyTargetMsg;
                                if (target) setFullMessage(target);
                                setComposerTargetMessage(target);
                                setComposerInitialBody(quickReplyText);
                                setComposerMode("reply");
                                setIsComposerOpen(true);
                              }}
                              className="text-blue-600 hover:underline text-[11px]"
                            >
                              Open in full composer
                            </button>
                          </div>
                        </div>

                        {showQuickReplyAiPrompt && (
                          <div className="flex items-center gap-2 p-2 bg-gradient-to-r from-indigo-50/80 to-purple-50/80 border border-indigo-200 rounded-lg">
                            <Sparkles className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
                            <input
                              type="text"
                              value={quickReplyAiInstruction}
                              onChange={(e) => setQuickReplyAiInstruction(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === "Enter") {
                                  e.preventDefault();
                                  handleQuickReplyDraft();
                                }
                              }}
                              placeholder={
                                quickReplyText.trim()
                                  ? "What should AI change about this draft? (e.g. 'Make it shorter', 'Ask for Friday')..."
                                  : "What should this reply say? (e.g. 'Decline politely and propose next week')..."
                              }
                              className="flex-1 px-2.5 py-1 text-xs bg-white border border-slate-300 rounded text-slate-800 focus:outline-none focus:ring-1 focus:ring-indigo-500"
                              autoFocus
                            />
                            <button
                              type="button"
                              onClick={handleQuickReplyDraft}
                              disabled={isQuickReplyAiDrafting}
                              className="flex items-center gap-1 px-2.5 py-1 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 rounded transition-colors disabled:opacity-50 shrink-0"
                            >
                              {isQuickReplyAiDrafting ? (
                                <Loader2 className="w-3 h-3 animate-spin" />
                              ) : (
                                <Sparkles className="w-3 h-3" />
                              )}
                              <span>{quickReplyText.trim() && quickReplyAiInstruction.trim() ? "Refine" : "Draft"}</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => setShowQuickReplyAiPrompt(false)}
                              className="p-1 text-slate-400 hover:text-slate-600"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        )}
                        <textarea
                          rows={3}
                          value={quickReplyText}
                          onChange={(e) => setQuickReplyText(e.target.value)}
                          placeholder={`Reply to ${
                            quickReplyRecipients?.displayName ||
                            quickReplyTargetMsg?.fromName ||
                            quickReplyTargetMsg?.fromAddress
                          }...`}
                          className="w-full p-3 border border-slate-300 rounded-lg text-xs text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500 resize-none"
                        />
                        <div className="flex justify-between items-center">
                          <span className="text-[11px] text-slate-400">
                            Earlier message will be quoted below your reply
                          </span>
                          <button
                            type="submit"
                            disabled={
                              isSendingQuickReply || !quickReplyText.trim()
                            }
                            className="flex items-center gap-1.5 px-4 py-1.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors shadow-sm disabled:opacity-50"
                          >
                            {isSendingQuickReply ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <Send className="w-3.5 h-3.5" />
                            )}
                            <span>Send Reply</span>
                          </button>
                        </div>
                      </form>
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* ===================================================================== */}
            {/* RIGHT SIDEBAR: TODAY'S AGENDA (collapsible) */}
            {/* ===================================================================== */}
            <div className="hidden xl:contents">
            <TodayAgendaSidebar
              isOpen={isAgendaSidebarOpen}
              onToggle={toggleAgendaSidebar}
              onSelectEvent={(date, eventId) => {
                setCalendarInitialDate(date);
                setCalendarInitialEventId(eventId || null);
                setCurrentTab("calendar");
                navigateTo({
                  tab: "calendar",
                  calendarViewMode: "day",
                  calendarEventId: eventId || null,
                  calendarDate: date,
                });
              }}
            />
            </div>
          </main>
        )}

        {/* Account Settings Modal */}
        <ShortcutsDialog open={isShortcutHelpOpen} onClose={() => setIsShortcutHelpOpen(false)} />
        {sourceMessageId && <SourceDialog messageId={sourceMessageId} onClose={() => setSourceMessageId(null)} />}
        {folderTask && (
          <FolderDialog
            task={folderTask}
            onClose={() => setFolderTask(null)}
            onDone={() => {
              if (folderTask.mode === "delete" && selectedFolderId === folderTask.folder.id) handleNavigateFolder("inbox");
              loadAccountsAndFolders();
            }}
          />
        )}
        {isAccountModalOpen && (
          <AccountModal
            folders={folders}
            ruleDraft={ruleDraft}
            onMailChanged={() => {
              loadMessages(true, false);
              loadAccountsAndFolders();
            }}
            accounts={accounts}
            initialTab={accountModalTab}
            currentUser={currentUser}
            preferences={preferences}
            onPreferencesChange={updatePreferences}
            onAccountDeleted={() => window.location.reload()}
            onClose={() => {
              setIsAccountModalOpen(false);
              setRuleDraft(null);
            }}
            onRefresh={() => {
              loadAccountsAndFolders();
              loadMessages(true, false);
              loadTrustedSenders();
            }}
          />
        )}

        {/* Advanced Search Modal */}
        <AdvancedSearchModal
          isOpen={isAdvancedSearchOpen}
          onClose={() => setIsAdvancedSearchOpen(false)}
          currentQuery={searchQuery}
          onApplySearch={(q) => setSearchQuery(q)}
          currentView={currentView}
        />

        {/* Floating Resizable Compose Modal (~80% size, mouse adjustable) */}
        <ResizableComposerModal
          isOpen={isComposerOpen}
          title={
            composerMode === "reply"
              ? `Reply: ${composerTargetMessage?.subject || quickReplyTargetMsg?.subject || "Email"}`
              : composerMode === "reply-all"
                ? `Reply All: ${composerTargetMessage?.subject || quickReplyTargetMsg?.subject || "Email"}`
                : composerMode === "forward"
                  ? `Forward: ${composerTargetMessage?.subject || quickReplyTargetMsg?.subject || "Email"}`
                  : composerMode === "edit-scheduled"
                    ? `Edit Scheduled Email: ${composerScheduledEmail?.subject || "Scheduled Send"}`
                    : composerMode === "draft"
                      ? `Draft: ${composerDraftMessage?.subject || "Untitled Draft"}`
                      : "New Message"
          }
          onClose={() => {
            setIsComposerOpen(false);
            setComposerInitialBody("");
            setComposerScheduledEmail(null);
            setComposerDraftMessage(null);
            setComposerTargetMessage(null);
          }}
        >
          <MailComposer
            accounts={activeAccounts}
            defaultAccountId={
              composerMode === "edit-scheduled"
                ? composerScheduledEmail?.accountId
                : composerMode === "draft"
                  ? composerDraftMessage?.accountId || selectedAccountId || activeAccounts[0]?.id
                  : composerMode !== "new"
                  ? (composerTargetMessage || quickReplyTargetMsg)?.accountId ||
                    selectedAccountId ||
                    activeAccounts[0]?.id
                  : activeAccounts.find((a) => a.id === preferences.defaultAccountId)?.id ||
                    selectedAccountId ||
                    activeAccounts[0]?.id
            }
            undoSendSeconds={preferences.undoSendSeconds}
            templates={preferences.templates}
            onUndoSend={handleOpenDraft}
            replyToMessage={
              composerMode === "edit-scheduled" || composerMode === "draft"
                ? null
                : composerMode !== "new"
                ? composerTargetMessage || quickReplyTargetMsg
                : null
            }
            threadMessages={displayThreadMessages}
            scheduledEmail={composerScheduledEmail}
            draftMessage={composerDraftMessage}
            mode={composerMode}
            initialBody={composerInitialBody}
            onClose={() => {
              setIsComposerOpen(false);
              setComposerInitialBody("");
              setComposerScheduledEmail(null);
              setComposerDraftMessage(null);
              setComposerTargetMessage(null);
            }}
            onSent={() => {
              setIsComposerOpen(false);
              setComposerInitialBody("");
              setComposerScheduledEmail(null);
              setComposerDraftMessage(null);
              setComposerTargetMessage(null);
              setQuickReplyText("");
              loadMessages(true, false);
              loadAccountsAndFolders();
              if (selectedMessageId) {
                fetch(`/api/messages/${selectedMessageId}`)
                  .then((r) => (r.ok ? r.json() : null))
                  .then((d) => {
                    if (d?.thread) {
                      setThreadMessages(d.thread);
                      setExpandedMessageIds(
                        new Set(d.thread.map((m: any) => m.id)),
                      );
                    }
                  });
              }
            }}
          />
        </ResizableComposerModal>

        {/* Message Right-Click Context Menu */}
        {contextMenu && (
          <div
            style={{ top: contextMenu.y, left: contextMenu.x }}
            className="fixed z-50 min-w-[210px] bg-slate-900 border border-slate-700/80 rounded-xl shadow-2xl py-1 text-slate-200 text-xs backdrop-blur-md animate-in fade-in-50 zoom-in-95 select-none"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header / Subject */}
            <div className="px-3 py-1.5 border-b border-slate-800 text-[10px] text-slate-400 font-medium truncate max-w-[240px]">
              {selectedMessageIds.has(contextMenu.message.id) &&
              selectedMessageIds.size > 1
                ? `${selectedMessageIds.size} messages selected`
                : contextMenu.message.subject || "(No Subject)"}
            </div>

            {/* Spam / Not Spam action */}
            {currentView === "spam" ||
            roleOf(contextMenu.message.folder) === "spam" ? (
              <button
                type="button"
                onClick={() => {
                  const ids = selectedMessageIds.has(contextMenu.message.id)
                    ? Array.from(selectedMessageIds)
                    : [contextMenu.message.id];
                  handleMoveMessages(ids, "inbox");
                  setContextMenu(null);
                }}
                className="w-full px-3 py-1.5 text-left hover:bg-emerald-950/60 text-emerald-400 hover:text-emerald-300 flex items-center gap-2 font-medium transition-colors cursor-pointer"
              >
                <Inbox className="w-3.5 h-3.5 text-emerald-400" />
                <span>Not Spam (Move to Inbox)</span>
              </button>
            ) : (
              <>
                {currentView !== "inbox" && (
                  <button
                    type="button"
                    onClick={() => {
                      const ids = selectedMessageIds.has(contextMenu.message.id)
                        ? Array.from(selectedMessageIds)
                        : [contextMenu.message.id];
                      handleMoveMessages(ids, "inbox");
                      setContextMenu(null);
                    }}
                    className="w-full px-3 py-1.5 text-left hover:bg-slate-800 flex items-center gap-2 transition-colors cursor-pointer"
                  >
                    <Inbox className="w-3.5 h-3.5 text-blue-400" />
                    <span>Move to Inbox</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    const ids = selectedMessageIds.has(contextMenu.message.id)
                      ? Array.from(selectedMessageIds)
                      : [contextMenu.message.id];
                    handleMoveMessages(ids, "spam");
                    setContextMenu(null);
                  }}
                  className="w-full px-3 py-1.5 text-left hover:bg-slate-800 text-amber-400 hover:text-amber-300 flex items-center gap-2 transition-colors cursor-pointer"
                >
                  <ShieldAlert className="w-3.5 h-3.5 text-amber-400" />
                  <span>Report Spam</span>
                </button>
              </>
            )}

            {/* Move to submenu */}
            <div
              className="relative"
              onMouseEnter={() => setContextMenuFolderSubmenuOpen(true)}
              onMouseLeave={() => setContextMenuFolderSubmenuOpen(false)}
            >
              <button
                type="button"
                onClick={() =>
                  setContextMenuFolderSubmenuOpen(!contextMenuFolderSubmenuOpen)
                }
                className="w-full px-3 py-1.5 text-left hover:bg-slate-800 flex items-center justify-between transition-colors cursor-pointer"
              >
                <div className="flex items-center gap-2">
                  <FolderInput className="w-3.5 h-3.5 text-blue-400" />
                  <span>Move to...</span>
                </div>
                <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
              </button>

              {contextMenuFolderSubmenuOpen && (
                <div
                  className={`absolute top-0 ${
                    typeof window !== "undefined" &&
                    contextMenu.x > window.innerWidth - 440
                      ? "right-full mr-1"
                      : "left-full ml-1"
                  } min-w-[200px] max-h-[300px] overflow-y-auto bg-slate-900 border border-slate-700/80 rounded-xl shadow-2xl py-1 text-slate-200 text-xs backdrop-blur-md animate-in fade-in-50 zoom-in-95`}
                >
                  <div className="px-3 py-1 text-[10px] font-bold text-slate-400 uppercase tracking-wider">
                    Standard Folders
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      const ids = selectedMessageIds.has(contextMenu.message.id)
                        ? Array.from(selectedMessageIds)
                        : [contextMenu.message.id];
                      handleMoveMessages(ids, "inbox");
                      setContextMenu(null);
                    }}
                    className="w-full px-3 py-1.5 text-left hover:bg-slate-800 flex items-center gap-2 transition-colors cursor-pointer"
                  >
                    <Inbox className="w-3.5 h-3.5 text-blue-400" />
                    <span>Inbox</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const ids = selectedMessageIds.has(contextMenu.message.id)
                        ? Array.from(selectedMessageIds)
                        : [contextMenu.message.id];
                      handleMoveMessages(ids, "archive");
                      setContextMenu(null);
                    }}
                    className="w-full px-3 py-1.5 text-left hover:bg-slate-800 flex items-center gap-2 transition-colors cursor-pointer"
                  >
                    <Archive className="w-3.5 h-3.5 text-purple-400" />
                    <span>Archive</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const ids = selectedMessageIds.has(contextMenu.message.id)
                        ? Array.from(selectedMessageIds)
                        : [contextMenu.message.id];
                      handleMoveMessages(ids, "spam");
                      setContextMenu(null);
                    }}
                    className="w-full px-3 py-1.5 text-left hover:bg-slate-800 flex items-center gap-2 transition-colors cursor-pointer"
                  >
                    <ShieldAlert className="w-3.5 h-3.5 text-amber-400" />
                    <span>Spam</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const ids = selectedMessageIds.has(contextMenu.message.id)
                        ? Array.from(selectedMessageIds)
                        : [contextMenu.message.id];
                      handleMoveMessages(ids, "trash");
                      setContextMenu(null);
                    }}
                    className="w-full px-3 py-1.5 text-left hover:bg-slate-800 flex items-center gap-2 transition-colors cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5 text-rose-400" />
                    <span>Trash</span>
                  </button>

                  {customFolderTargets.length > 0 && (
                    <>
                      <div className="px-3 pt-2 pb-1 text-[10px] font-bold text-slate-400 uppercase tracking-wider border-t border-slate-800 mt-1">
                        Labels & Folders
                      </div>
                      {customFolderTargets.map((cf) => (
                        <button
                          key={cf.id}
                          type="button"
                          onClick={() => {
                            const ids = selectedMessageIds.has(
                              contextMenu.message.id,
                            )
                              ? Array.from(selectedMessageIds)
                              : [contextMenu.message.id];
                            handleMoveMessages(ids, { folderId: cf.id });
                            setContextMenu(null);
                          }}
                          className="w-full px-3 py-1.5 text-left hover:bg-slate-800 flex items-center justify-between gap-2 transition-colors truncate cursor-pointer"
                          title={`${cf.name} (${cf.accountLabel})`}
                        >
                          <div className="flex items-center gap-1.5 truncate">
                            <Tag className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                            <span className="truncate">{cf.name}</span>
                          </div>
                          {cf.accountLabel && (
                            <span className="text-[10px] text-slate-500 shrink-0 truncate max-w-[70px]">
                              {cf.accountLabel}
                            </span>
                          )}
                        </button>
                      ))}
                    </>
                  )}
                </div>
              )}
            </div>

            <div className="my-1 border-t border-slate-800" />

            {/* Mark Read/Unread */}
            <button
              type="button"
              onClick={() => {
                handleBatchAction(
                  contextMenu.message.isRead ? "mark-unread" : "mark-read",
                );
                setContextMenu(null);
              }}
              className="w-full px-3 py-1.5 text-left hover:bg-slate-800 flex items-center gap-2 transition-colors cursor-pointer"
            >
              {contextMenu.message.isRead ? (
                <>
                  <Mail className="w-3.5 h-3.5 text-slate-400" />
                  <span>Mark as Unread</span>
                </>
              ) : (
                <>
                  <MailOpen className="w-3.5 h-3.5 text-slate-400" />
                  <span>Mark as Read</span>
                </>
              )}
            </button>

            {/* Star/Unstar */}
            <button
              type="button"
              onClick={() => {
                handleBatchAction(
                  contextMenu.message.isStarred ? "unstar" : "star",
                );
                setContextMenu(null);
              }}
              className="w-full px-3 py-1.5 text-left hover:bg-slate-800 flex items-center gap-2 transition-colors cursor-pointer"
            >
              <Star
                className={`w-3.5 h-3.5 ${
                  contextMenu.message.isStarred
                    ? "text-amber-400 fill-amber-400"
                    : "text-slate-400"
                }`}
              />
              <span>{contextMenu.message.isStarred ? "Unstar" : "Star"}</span>
            </button>

            {/* Archive */}
            <button
              type="button"
              onClick={() => {
                const ids = selectedMessageIds.has(contextMenu.message.id)
                  ? Array.from(selectedMessageIds)
                  : [contextMenu.message.id];
                handleMoveMessages(ids, "archive");
                setContextMenu(null);
              }}
              className="w-full px-3 py-1.5 text-left hover:bg-slate-800 flex items-center gap-2 transition-colors cursor-pointer"
            >
              <Archive className="w-3.5 h-3.5 text-purple-400" />
              <span>Archive</span>
            </button>

            {/* Delete */}
            <button
              type="button"
              onClick={() => {
                const ids = selectedMessageIds.has(contextMenu.message.id)
                  ? Array.from(selectedMessageIds)
                  : [contextMenu.message.id];
                handleMoveMessages(ids, "trash");
                setContextMenu(null);
              }}
              className="w-full px-3 py-1.5 text-left hover:bg-rose-950/50 text-rose-400 hover:text-rose-300 flex items-center gap-2 transition-colors cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5 text-rose-400" />
              <span>Move to Trash</span>
            </button>
          </div>
        )}
      </div>
    </ErrorBoundary>
  );
}
