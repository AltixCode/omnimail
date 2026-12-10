"use client";

import { containsSignature, forwardedAttachments, withSignature } from "@/lib/composer-extras";
import React, { useState, useEffect, useRef, useCallback } from "react";
import { useEditor, EditorContent } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Link from "@tiptap/extension-link";
import Underline from "@tiptap/extension-underline";
import { Table } from "@tiptap/extension-table";
import TableRow from "@tiptap/extension-table-row";
import TableHeader from "@tiptap/extension-table-header";
import TableCell from "@tiptap/extension-table-cell";
import DOMPurify from "isomorphic-dompurify";
import { marked } from "marked";
import { processPastedContent, cleanRedundantListMarkers } from "@/lib/paste-handler";
import {
  Send,
  X,
  Paperclip,
  Bold,
  Italic,
  Underline as UnderlineIcon,
  Strikethrough,
  Heading1,
  Heading2,
  Table as TableIcon,
  List,
  ListOrdered,
  Quote,
  Code,
  Link as LinkIcon,
  FileCode,
  ChevronDown,
  ChevronUp,
  Trash2,
  Loader2,
  Clock,
  Globe,
  Calendar as CalendarIcon,
  Check,
  Save,
  Sparkles,
  Wand2,
  RotateCcw,
} from "lucide-react";
import {
  buildQuotedHtml,
  buildQuotedPlaintext,
  formatQuoteDate,
  formatSenderString,
  sanitizeForQuoting,
  escapeHtml,
} from "@/lib/email-quote";
import { resolveReplyRecipients } from "@/lib/email-reply";
import { sendWithFeedback } from "@/lib/send-client";
import { apiJson, runAction } from "@/lib/client-actions";
import {
  getComposerSessionKey,
  getCleanRecipients,
  mergeRecipientChips,
  buildDraftFingerprint,
  createDraftSaveCoordinator,
} from "@/lib/composer-state";
import {
  resolveEffectiveTimezone,
  getAllSupportedTimezones,
  getSchedulePresets,
  wallTimeToUTC,
  formatScheduledDisplay,
  getWallClockInTimezone,
  SchedulePreset,
} from "@/lib/timezone";

interface Account {
  id: string;
  label: string;
  emailAddress: string;
  signature?: string | null;
}

interface AttachmentItem {
  filename: string;
  contentType: string;
  size: number;
  content: string; // base64; empty for a forwarded attachment
  /** Forwarding: the server copies this stored attachment's bytes. */
  sourceAttachmentId?: string;
}

interface MailComposerProps {
  accounts: Account[];
  defaultAccountId?: string;
  replyToMessage?: {
    id: string;
    messageId?: string | null;
    threadId?: string | null;
    subject?: string | null;
    fromAddress: string;
    fromName?: string | null;
    date: string | Date;
    bodyHtml?: string | null;
    bodyText?: string | null;
    toAddresses?: string;
    ccAddresses?: string | null;
    replyTo?: string | null;
    account?: {
      emailAddress?: string | null;
    } | null;
    attachments?: Array<{
      id: string;
      filename: string;
      contentType: string;
      size: number;
      contentId?: string | null;
    }>;
  } | null;
  threadMessages?: Array<{
    id?: string;
    fromAddress: string;
    fromName?: string | null;
    toAddresses?: string | null;
    ccAddresses?: string | null;
    date?: string | Date | null;
    subject?: string | null;
    bodyText?: string | null;
    bodyHtml?: string | null;
    replyTo?: string | null;
    account?: {
      emailAddress?: string | null;
    } | null;
  }>;
  scheduledEmail?: {
    id: string;
    scheduledAt: string;
    timezone: string;
    accountId?: string;
    toAddresses?: string;
    ccAddresses?: string | null;
    bccAddresses?: string | null;
    subject?: string | null;
    bodyHtml?: string | null;
    bodyText?: string | null;
    attachments?: Array<{
      filename: string;
      contentType: string;
      size: number;
      dataBase64?: string;
      content?: string;
    }>;
  } | null;
  draftMessage?: {
    id: string;
    accountId?: string;
    toAddresses?: string;
    ccAddresses?: string | null;
    bccAddresses?: string | null;
    subject?: string | null;
    bodyHtml?: string | null;
    bodyText?: string | null;
    attachments?: Array<{
      filename: string;
      contentType: string;
      size: number;
      dataBase64?: string;
      content?: string;
    }>;
  } | null;
  mode?: "new" | "reply" | "reply-all" | "forward" | "edit-scheduled" | "draft";
  initialBody?: string | null;
  showHeader?: boolean;
  onClose: () => void;
  onSent?: () => void;
  undoSendSeconds?: number;
  templates?: Array<{ id: string; name: string; body: string }>;
  onUndoSend?: (draftId: string) => void;
}

export function MailComposer({
  accounts,
  defaultAccountId,
  replyToMessage,
  threadMessages,
  scheduledEmail,
  draftMessage,
  mode = "new",
  initialBody,
  showHeader = false,
  onClose,
  onSent,
  undoSendSeconds = 0,
  templates = [],
  onUndoSend,
}: MailComposerProps) {
  const [selectedAccountId, setSelectedAccountId] = useState<string>(
    draftMessage?.accountId || scheduledEmail?.accountId || defaultAccountId || accounts[0]?.id || ""
  );
  const [draftId, setDraftId] = useState<string | null>(draftMessage?.id || null);
  const [draftStatus, setDraftStatus] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [lastDraftSavedAt, setLastDraftSavedAt] = useState<Date | null>(null);
  const [toInput, setToInput] = useState<string>("");
  const [toChips, setToChips] = useState<string[]>([]);
  const [ccInput, setCcInput] = useState<string>("");
  const [ccChips, setCcChips] = useState<string[]>([]);
  const [bccInput, setBccInput] = useState<string>("");
  const [bccChips, setBccChips] = useState<string[]>([]);
  const [showCcBcc, setShowCcBcc] = useState<boolean>(false);
  const [subject, setSubject] = useState<string>("");
  const [attachments, setAttachments] = useState<AttachmentItem[]>([]);
  const [isSending, setIsSending] = useState<boolean>(false);
  const [includeSignature, setIncludeSignature] = useState<boolean>(true);
  const signature = accounts.find((a) => a.id === selectedAccountId)?.signature?.trim() || "";
  // Forwards carry it inside the editor; reopened drafts may already hold it.
  const canAppendSignature =
    Boolean(signature) &&
    mode !== "forward" &&
    !containsSignature(draftMessage?.bodyHtml || scheduledEmail?.bodyHtml || "", signature);
  const appendSignature = canAppendSignature && includeSignature;

  // Scheduled send state
  const [isScheduleModalOpen, setIsScheduleModalOpen] = useState(false);
  const [isScheduleDropdownOpen, setIsScheduleDropdownOpen] = useState(false);
  const [scheduleTimezone, setScheduleTimezone] = useState<string>(() => resolveEffectiveTimezone());
  const [scheduleDate, setScheduleDate] = useState<string>("");
  const [scheduleTime, setScheduleTime] = useState<string>("08:00");
  const [presets, setPresets] = useState<SchedulePreset[]>([]);
  const [timezoneSearch, setTimezoneSearch] = useState<string>("");
  const [showTzPicker, setShowTzPicker] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [includeQuote, setIncludeQuote] = useState<boolean>(true);
  const [showQuotedPreview, setShowQuotedPreview] = useState<boolean>(false);
  const [isMdModalOpen, setIsMdModalOpen] = useState<boolean>(false);
  const [mdInputText, setMdInputText] = useState<string>("");

  // AI Help Me Write & Rephrasing states
  const [showAiPromptBar, setShowAiPromptBar] = useState<boolean>(false);
  const [aiInstruction, setAiInstruction] = useState<string>("");
  const [aiTone, setAiTone] = useState<string>("professional");
  const [isAiLoading, setIsAiLoading] = useState<boolean>(false);
  const [isRephrasing, setIsRephrasing] = useState<boolean>(false);
  const [aiGeneratedResult, setAiGeneratedResult] = useState<string | null>(null);
  const [aiError, setAiError] = useState<string | null>(null);
  const [previousEditorContent, setPreviousEditorContent] = useState<string | null>(null);
  const [showUndoBanner, setShowUndoBanner] = useState<boolean>(false);

  // Contact memory and auto-complete state
  const [contacts, setContacts] = useState<
    Array<{
      address: string;
      name?: string | null;
      lastContactedAt?: string | null;
      count?: number;
    }>
  >([]);
  const [activeRecipientField, setActiveRecipientField] = useState<"to" | "cc" | "bcc" | null>(null);
  const [highlightedIndex, setHighlightedIndex] = useState<number>(0);
  const [editorVersion, setEditorVersion] = useState<number>(0);

  const editorRef = useRef<any>(null);
  // One idempotency key per message being composed: every retry of this send
  // (automatic or the toast's Retry button) reuses it, so it can't go out twice.
  const clientSendIdRef = useRef<string>(crypto.randomUUID());

  const sessionKey = getComposerSessionKey({
    mode,
    replyToMessageId: replyToMessage?.id,
    draftMessageId: draftMessage?.id,
    scheduledEmailId: scheduledEmail?.id,
  });

  const draftCoordinatorRef = useRef(
    createDraftSaveCoordinator(mode === "draft" ? draftMessage?.id || null : null)
  );
  const autoSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const prevSessionKeyRef = useRef<string>(sessionKey);
  const initializedMetaKeyRef = useRef<string | null>(null);
  const initializedEditorKeyRef = useRef<string | null>(null);
  const baselineAppliedKeyRef = useRef<string | null>(null);
  const initMetaSnapshotRef = useRef<{
    key: string;
    accountId: string;
    to: string[];
    cc: string[];
    bcc: string[];
    subject: string;
    attachments: AttachmentItem[];
  } | null>(null);
  const initEditorSnapshotRef = useRef<{
    key: string;
    bodyHtml: string;
  } | null>(null);

  const applyBaselineIfReady = useCallback((key: string) => {
    if (baselineAppliedKeyRef.current === key) return;
    const meta = initMetaSnapshotRef.current;
    const ed = initEditorSnapshotRef.current;
    if (meta && ed && meta.key === key && ed.key === key) {
      baselineAppliedKeyRef.current = key;
      draftCoordinatorRef.current.setBaselineFingerprint(
        buildDraftFingerprint({
          accountId: meta.accountId,
          to: meta.to,
          cc: meta.cc,
          bcc: meta.bcc,
          subject: meta.subject,
          bodyHtml: ed.bodyHtml,
          attachments: meta.attachments,
        })
      );
    }
  }, []);

  const toInputRef = useRef<string>(toInput);
  toInputRef.current = toInput;
  const ccInputRef = useRef<string>(ccInput);
  ccInputRef.current = ccInput;
  const bccInputRef = useRef<string>(bccInput);
  bccInputRef.current = bccInput;

  const latestComposerStateRef = useRef({
    selectedAccountId,
    isSending,
    toChips,
    toInput,
    ccChips,
    ccInput,
    bccChips,
    bccInput,
    subject,
    attachments,
    replyToMessage,
  });
  latestComposerStateRef.current = {
    selectedAccountId,
    isSending,
    toChips,
    toInput,
    ccChips,
    ccInput,
    bccChips,
    bccInput,
    subject,
    attachments,
    replyToMessage,
  };

  // Reset draft coordinator and initialization guards only when switching to a genuinely new composer session
  useEffect(() => {
    if (prevSessionKeyRef.current !== sessionKey) {
      if (autoSaveTimerRef.current) {
        clearTimeout(autoSaveTimerRef.current);
        autoSaveTimerRef.current = null;
      }
      const nextDraftId = mode === "draft" ? draftMessage?.id || null : null;
      draftCoordinatorRef.current.reset(nextDraftId);
      setDraftId(nextDraftId);
      setDraftStatus("idle");
      setLastDraftSavedAt(null);
      initializedMetaKeyRef.current = null;
      initializedEditorKeyRef.current = null;
      baselineAppliedKeyRef.current = null;
      initMetaSnapshotRef.current = null;
      initEditorSnapshotRef.current = null;
      prevSessionKeyRef.current = sessionKey;
    }
  }, [sessionKey, mode, draftMessage?.id]);

  // Cancel any pending auto-save timer and ignore in-flight draft saves on unmount
  useEffect(() => {
    return () => {
      if (autoSaveTimerRef.current) {
        clearTimeout(autoSaveTimerRef.current);
        autoSaveTimerRef.current = null;
      }
      draftCoordinatorRef.current.invalidate();
    };
  }, []);

  // Fetch contacts for auto-complete and hydrate from local cache
  useEffect(() => {
    try {
      const local = localStorage.getItem("omnimail_contacts_cache");
      if (local) {
        const parsed = JSON.parse(local);
        if (Array.isArray(parsed) && parsed.length > 0) {
          setContacts(parsed);
        }
      }
    } catch {}

    fetch("/api/contacts?limit=500")
      .then((r) => r.json())
      .then((data) => {
        if (data.contacts && Array.isArray(data.contacts)) {
          setContacts((prev) => {
            const map = new Map(prev.map((c) => [c.address.toLowerCase(), c]));
            for (const c of data.contacts) {
              map.set(c.address.toLowerCase(), c);
            }
            const merged = Array.from(map.values());
            try {
              localStorage.setItem("omnimail_contacts_cache", JSON.stringify(merged));
            } catch {}
            return merged;
          });
        }
      })
      .catch(() => {});
  }, []);

  // Ensure all user accounts are present in contacts for global autocomplete across accounts
  useEffect(() => {
    if (accounts && accounts.length > 0) {
      setContacts((prev) => {
        const map = new Map(prev.map((c) => [c.address.toLowerCase(), c]));
        let modified = false;
        for (const acc of accounts) {
          if (acc.emailAddress) {
            const lower = acc.emailAddress.toLowerCase();
            if (!map.has(lower)) {
              map.set(lower, {
                address: lower,
                name: acc.label || null,
                count: 500,
              });
              modified = true;
            }
          }
        }
        return modified ? Array.from(map.values()) : prev;
      });
    }
  }, [accounts]);

  // Debounced server search to guarantee any known contact across all accounts is suggested
  useEffect(() => {
    const rawVal =
      activeRecipientField === "to"
        ? toInput
        : activeRecipientField === "cc"
        ? ccInput
        : activeRecipientField === "bcc"
        ? bccInput
        : "";
    const query = rawVal.trim().toLowerCase();
    if (query.length < 2) return;

    const timer = setTimeout(() => {
      fetch(`/api/contacts?query=${encodeURIComponent(query)}&limit=50`)
        .then((r) => r.json())
        .then((data) => {
          if (data.contacts && Array.isArray(data.contacts)) {
            setContacts((prev) => {
              const map = new Map(prev.map((c) => [c.address.toLowerCase(), c]));
              let added = false;
              for (const c of data.contacts) {
                const lower = c.address.toLowerCase();
                if (!map.has(lower)) {
                  map.set(lower, c);
                  added = true;
                }
              }
              return added ? Array.from(map.values()) : prev;
            });
          }
        })
        .catch(() => {});
    }, 250);

    return () => clearTimeout(timer);
  }, [toInput, ccInput, bccInput, activeRecipientField]);

  // Fetch timezone preferences
  useEffect(() => {
    fetch("/api/settings/timezone")
      .then((r) => r.json())
      .then((data) => {
        if (data.timezoneMode === "manual" && data.timezone) {
          setScheduleTimezone(data.timezone);
        } else {
          setScheduleTimezone(resolveEffectiveTimezone());
        }
      })
      .catch(() => {});
  }, []);

  // Update presets whenever timezone changes
  useEffect(() => {
    const computed = getSchedulePresets(new Date(), scheduleTimezone);
    setPresets(computed);

    const tomorrowPreset = computed.find((p) => p.id === "tomorrow-morning");
    if (tomorrowPreset) {
      const wall = getWallClockInTimezone(tomorrowPreset.date, scheduleTimezone);
      const yyyy = wall.year;
      const mm = String(wall.month).padStart(2, "0");
      const dd = String(wall.day).padStart(2, "0");
      setScheduleDate(`${yyyy}-${mm}-${dd}`);
      setScheduleTime("08:00");
    }
  }, [scheduleTimezone]);

  // Setup TipTap WYSIWYG editor with rich extensions & smart paste handling
  const editor = useEditor({
    extensions: [
      StarterKit,
      Underline,
      Table.configure({
        resizable: true,
      }),
      TableRow,
      TableHeader,
      TableCell,
      Link.configure({
        openOnClick: false,
      }),
    ],
    content: "",
    onUpdate: () => {
      setEditorVersion((v) => v + 1);
    },
    editorProps: {
      attributes: {
        class:
          "focus:outline-none min-h-[220px] max-h-[460px] overflow-y-auto px-4 py-3 text-slate-800 text-sm leading-relaxed [&_p]:mb-3 [&_p:last-child]:mb-0 [&_ul]:list-disc [&_ul]:pl-6 [&_ul]:my-2 [&_ol]:list-decimal [&_ol]:pl-6 [&_ol]:my-2 [&_li]:my-1 [&_table]:border-collapse [&_table]:w-full [&_table]:my-2 [&_th]:border [&_th]:border-slate-300 [&_th]:bg-slate-100 [&_th]:p-2 [&_th]:text-left [&_th]:font-semibold [&_td]:border [&_td]:border-slate-200 [&_td]:p-2 [&_blockquote]:border-l-4 [&_blockquote]:border-slate-300 [&_blockquote]:pl-3 [&_blockquote]:italic [&_pre]:bg-slate-900 [&_pre]:text-slate-100 [&_pre]:p-3 [&_pre]:rounded-lg",
      },
      handlePaste(view, event) {
        if (!event.clipboardData) return false;

        const text = event.clipboardData.getData("text/plain");
        const html = event.clipboardData.getData("text/html");

        const result = processPastedContent({ text, html });
        if (result.processed && result.html) {
          event.preventDefault();
          if (editorRef.current) {
            editorRef.current.commands.insertContent(result.html);
          }
          return true;
        }

        return false;
      },
    },
    immediatelyRender: false,
  });

  useEffect(() => {
    editorRef.current = editor;
  }, [editor]);

  // Edit scheduled message initialization (runs once per sessionKey)
  useEffect(() => {
    if (mode !== "edit-scheduled" || !scheduledEmail) return;

    if (initializedMetaKeyRef.current !== sessionKey) {
      initializedMetaKeyRef.current = sessionKey;

      const nextAccountId = scheduledEmail.accountId || selectedAccountId;
      const nextSubject = scheduledEmail.subject || "";
      let nextTo: string[] = [];
      let nextCc: string[] = [];
      let nextBcc: string[] = [];
      let nextAttachments: AttachmentItem[] = [];

      if (scheduledEmail.accountId) {
        setSelectedAccountId(scheduledEmail.accountId);
      }
      if (scheduledEmail.subject) {
        setSubject(scheduledEmail.subject);
      }
      if (scheduledEmail.toAddresses) {
        try {
          const parsed = JSON.parse(scheduledEmail.toAddresses);
          if (Array.isArray(parsed)) nextTo = parsed;
          else if (typeof parsed === "string") nextTo = [parsed];
        } catch {
          nextTo = scheduledEmail.toAddresses.split(",").map((s) => s.trim()).filter(Boolean);
        }
        setToChips(nextTo);
      }
      if (scheduledEmail.ccAddresses) {
        try {
          const parsed = JSON.parse(scheduledEmail.ccAddresses);
          if (Array.isArray(parsed) && parsed.length > 0) {
            nextCc = parsed;
            setCcChips(parsed);
            setShowCcBcc(true);
          }
        } catch {}
      }
      if (scheduledEmail.bccAddresses) {
        try {
          const parsed = JSON.parse(scheduledEmail.bccAddresses);
          if (Array.isArray(parsed) && parsed.length > 0) {
            nextBcc = parsed;
            setBccChips(parsed);
            setShowCcBcc(true);
          }
        } catch {}
      }
      if (scheduledEmail.attachments && scheduledEmail.attachments.length > 0) {
        nextAttachments = scheduledEmail.attachments.map((a: any) => ({
          filename: a.filename,
          contentType: a.contentType,
          size: a.size,
          content: a.dataBase64 || a.content || "",
        }));
        setAttachments(nextAttachments);
      }
      if (scheduledEmail.timezone) {
        setScheduleTimezone(scheduledEmail.timezone);
      }
      if (scheduledEmail.scheduledAt) {
        const targetDate = new Date(scheduledEmail.scheduledAt);
        const wall = getWallClockInTimezone(targetDate, scheduledEmail.timezone || scheduleTimezone);
        const yyyy = wall.year;
        const mm = String(wall.month).padStart(2, "0");
        const dd = String(wall.day).padStart(2, "0");
        const hh = String(wall.hour).padStart(2, "0");
        const min = String(wall.minute).padStart(2, "0");
        setScheduleDate(`${yyyy}-${mm}-${dd}`);
        setScheduleTime(`${hh}:${min}`);
      }

      initMetaSnapshotRef.current = {
        key: sessionKey,
        accountId: nextAccountId,
        to: nextTo,
        cc: nextCc,
        bcc: nextBcc,
        subject: nextSubject,
        attachments: nextAttachments,
      };
      applyBaselineIfReady(sessionKey);
    }

    if (editor && initializedEditorKeyRef.current !== sessionKey) {
      initializedEditorKeyRef.current = sessionKey;
      editor.commands.setContent(scheduledEmail.bodyHtml || scheduledEmail.bodyText || "");
      initEditorSnapshotRef.current = {
        key: sessionKey,
        bodyHtml: cleanRedundantListMarkers(editor.getHTML()),
      };
      applyBaselineIfReady(sessionKey);
    }
  }, [mode, scheduledEmail, editor, sessionKey, selectedAccountId, scheduleTimezone, applyBaselineIfReady]);

  // Handle draft message initialization (runs once per sessionKey)
  useEffect(() => {
    if (mode !== "draft" || !draftMessage) return;

    if (initializedMetaKeyRef.current !== sessionKey) {
      initializedMetaKeyRef.current = sessionKey;

      const nextAccountId = draftMessage.accountId || selectedAccountId;
      const nextSubject = draftMessage.subject || "";
      let nextTo: string[] = [];
      let nextCc: string[] = [];
      let nextBcc: string[] = [];
      let nextAttachments: AttachmentItem[] = [];

      if (draftMessage.id) {
        setDraftId(draftMessage.id);
        draftCoordinatorRef.current.setDraftId(draftMessage.id);
      }
      if (draftMessage.accountId) setSelectedAccountId(draftMessage.accountId);
      if (draftMessage.subject) setSubject(draftMessage.subject);

      if (draftMessage.toAddresses) {
        try {
          const parsed = JSON.parse(draftMessage.toAddresses);
          if (Array.isArray(parsed)) nextTo = parsed;
          else if (typeof parsed === "string") nextTo = [parsed];
        } catch {
          nextTo = draftMessage.toAddresses.split(/[,;]/).map((s) => s.trim()).filter(Boolean);
        }
        setToChips(nextTo);
      }
      if (draftMessage.ccAddresses) {
        try {
          const parsed = JSON.parse(draftMessage.ccAddresses);
          if (Array.isArray(parsed) && parsed.length > 0) {
            nextCc = parsed;
            setCcChips(parsed);
            setShowCcBcc(true);
          }
        } catch {}
      }
      if (draftMessage.bccAddresses) {
        try {
          const parsed = JSON.parse(draftMessage.bccAddresses);
          if (Array.isArray(parsed) && parsed.length > 0) {
            nextBcc = parsed;
            setBccChips(parsed);
            setShowCcBcc(true);
          }
        } catch {}
      }
      if (draftMessage.attachments && draftMessage.attachments.length > 0) {
        nextAttachments = draftMessage.attachments.map((a: any) => ({
          filename: a.filename,
          contentType: a.contentType,
          size: a.size,
          content: a.dataBase64 || a.content || "",
        }));
        setAttachments(nextAttachments);
      }

      initMetaSnapshotRef.current = {
        key: sessionKey,
        accountId: nextAccountId,
        to: nextTo,
        cc: nextCc,
        bcc: nextBcc,
        subject: nextSubject,
        attachments: nextAttachments,
      };
      applyBaselineIfReady(sessionKey);
    }

    if (editor && initializedEditorKeyRef.current !== sessionKey) {
      initializedEditorKeyRef.current = sessionKey;
      editor.commands.setContent(draftMessage.bodyHtml || draftMessage.bodyText || "");
      initEditorSnapshotRef.current = {
        key: sessionKey,
        bodyHtml: cleanRedundantListMarkers(editor.getHTML()),
      };
      applyBaselineIfReady(sessionKey);
    }
  }, [mode, draftMessage, editor, sessionKey, selectedAccountId, applyBaselineIfReady]);

  // Handle reply / forward defaults (runs once per sessionKey — immune to accounts/threadMessages reference churn)
  useEffect(() => {
    if (!replyToMessage) return;
    if (mode !== "reply" && mode !== "reply-all" && mode !== "forward") return;

    if (mode === "reply" || mode === "reply-all") {
      if (initializedMetaKeyRef.current !== sessionKey) {
        initializedMetaKeyRef.current = sessionKey;

        const userEmails = accounts.map((a) => a.emailAddress).filter(Boolean);
        const resolved = resolveReplyRecipients({
          targetMessage: replyToMessage,
          threadMessages,
          userEmails,
        });

        const nextTo = mode === "reply"
          ? (resolved.toAddress ? [resolved.toAddress] : [])
          : resolved.replyAllTo;
        const nextCc = mode === "reply" ? [] : resolved.replyAllCc;

        setToChips(nextTo);
        setCcChips(nextCc);
        if (mode === "reply-all" && nextCc.length > 0) setShowCcBcc(true);

        const cleanSubj = replyToMessage.subject || "";
        const nextSubject = cleanSubj.toLowerCase().startsWith("re:") ? cleanSubj : `Re: ${cleanSubj}`;
        setSubject(nextSubject);
        setIncludeQuote(true);
        setShowQuotedPreview(false);

        initMetaSnapshotRef.current = {
          key: sessionKey,
          accountId: selectedAccountId,
          to: nextTo,
          cc: nextCc,
          bcc: [],
          subject: nextSubject,
          attachments: [],
        };
        applyBaselineIfReady(sessionKey);
      }

      if (editor && initializedEditorKeyRef.current !== sessionKey) {
        initializedEditorKeyRef.current = sessionKey;
        if (initialBody && initialBody.trim()) {
          const bodyHtml = initialBody
            .split("\n")
            .map((line) => (line.trim() ? `<p>${escapeHtml(line)}</p>` : `<p><br></p>`))
            .join("");
          editor.commands.setContent(bodyHtml);
          editor.commands.focus("end");
        } else {
          editor.commands.setContent("<p></p>");
          editor.commands.focus();
        }
        initEditorSnapshotRef.current = {
          key: sessionKey,
          bodyHtml: cleanRedundantListMarkers(editor.getHTML()),
        };
        applyBaselineIfReady(sessionKey);
      }
    } else if (mode === "forward") {
      if (initializedMetaKeyRef.current !== sessionKey) {
        initializedMetaKeyRef.current = sessionKey;
        const cleanSubj = replyToMessage.subject || "";
        const nextSubject = cleanSubj.toLowerCase().startsWith("fwd:") ? cleanSubj : `Fwd: ${cleanSubj}`;
        setSubject(nextSubject);
        const carried = forwardedAttachments(replyToMessage.attachments, replyToMessage.bodyHtml).map(
          (a) => ({ ...a, content: "" }),
        );
        setAttachments(carried);

        initMetaSnapshotRef.current = {
          key: sessionKey,
          accountId: selectedAccountId,
          to: [],
          cc: [],
          bcc: [],
          subject: nextSubject,
          attachments: carried,
        };
        applyBaselineIfReady(sessionKey);
      }

      if (editor && initializedEditorKeyRef.current !== sessionKey) {
        initializedEditorKeyRef.current = sessionKey;
        const dateStr = formatQuoteDate(replyToMessage.date);
        const senderStr = formatSenderString(replyToMessage.fromName, replyToMessage.fromAddress);
        const inner = sanitizeForQuoting(replyToMessage.bodyHtml, replyToMessage.bodyText);
        const typed = initialBody && initialBody.trim()
          ? initialBody.split("\n").map((line) => (line.trim() ? `<p>${escapeHtml(line)}</p>` : `<p><br></p>`)).join("")
          : "<p><br></p>";
        // A forward's signature sits above the forwarded block, in the editor.
        const userHeader = withSignature(
          typed,
          accounts.find((a) => a.id === selectedAccountId)?.signature,
        );
        const fwdHtml = `
          ${userHeader}
          <div class="gmail_quote">
            <div dir="ltr" class="gmail_attr" style="color: #64748b; font-size: 12px; margin-bottom: 6px;">
              ---------- Forwarded message ---------<br>
              <b>From:</b> ${escapeHtml(senderStr)}<br>
              <b>Date:</b> ${dateStr}<br>
              <b>Subject:</b> ${escapeHtml(replyToMessage.subject || "")}<br>
            </div>
            <blockquote class="gmail_quote" style="margin: 0 0 0 0.8ex; border-left: 2px solid #cbd5e1; padding-left: 10px; color: #475569;">
              ${inner}
            </blockquote>
          </div>
        `;
        editor.commands.setContent(fwdHtml);
        editor.commands.focus(initialBody && initialBody.trim() ? "end" : "start");
        initEditorSnapshotRef.current = {
          key: sessionKey,
          bodyHtml: cleanRedundantListMarkers(editor.getHTML()),
        };
        applyBaselineIfReady(sessionKey);
      }
    }
  }, [replyToMessage, mode, editor, initialBody, accounts, threadMessages, sessionKey, selectedAccountId, applyBaselineIfReady]);

  const getSuggestions = (field: "to" | "cc" | "bcc") => {
    const inputVal = field === "to" ? toInput : field === "cc" ? ccInput : bccInput;
    const chips = field === "to" ? toChips : field === "cc" ? ccChips : bccChips;
    const query = inputVal.trim().toLowerCase();

    return contacts
      .filter((c) => !chips.includes(c.address))
      .filter((c) => {
        if (!query) return true;
        return (
          c.address.toLowerCase().includes(query) ||
          (c.name && c.name.toLowerCase().includes(query))
        );
      })
      .slice(0, 10);
  };

  const handleRecipientInputChange = (
    field: "to" | "cc" | "bcc",
    val: string,
    setInput: React.Dispatch<React.SetStateAction<string>>,
    inputRef: React.MutableRefObject<string>,
    setChips: React.Dispatch<React.SetStateAction<string[]>>
  ) => {
    if (val.includes(",") || val.includes(";")) {
      const parts = val.split(/[,;]/);
      const endsWithDelim = val.endsWith(",") || val.endsWith(";");
      const completedParts = endsWithDelim ? parts : parts.slice(0, -1);
      const remainder = (endsWithDelim ? "" : parts[parts.length - 1]) || "";

      if (completedParts.some((p) => p.trim())) {
        setChips((prev) => mergeRecipientChips(prev, completedParts));
      }
      inputRef.current = remainder;
      setInput(remainder);
      setActiveRecipientField(null);
      setHighlightedIndex(0);
    } else {
      inputRef.current = val;
      setInput(val);
      setActiveRecipientField(field);
      setHighlightedIndex(0);
    }
  };

  const handleRecipientKeyDown = (
    e: React.KeyboardEvent<HTMLInputElement>,
    field: "to" | "cc" | "bcc",
    inputVal: string,
    setInput: React.Dispatch<React.SetStateAction<string>>,
    inputRef: React.MutableRefObject<string>,
    chips: string[],
    setChips: React.Dispatch<React.SetStateAction<string[]>>
  ) => {
    const suggestions = getSuggestions(field);
    if (e.key === "Enter" || e.key === "Tab") {
      if (
        activeRecipientField === field &&
        suggestions.length > 0 &&
        highlightedIndex >= 0 &&
        suggestions[highlightedIndex]
      ) {
        e.preventDefault();
        const selected = suggestions[highlightedIndex];
        setChips((prev) => mergeRecipientChips(prev, [selected.address]));
        inputRef.current = "";
        setInput("");
        setActiveRecipientField(null);
        setHighlightedIndex(0);
        return;
      }

      const trimmed = inputVal.trim().replace(/[,;]/g, "");
      if (trimmed) {
        e.preventDefault();
        setChips((prev) => mergeRecipientChips(prev, [trimmed]));
        inputRef.current = "";
        setInput("");
        setActiveRecipientField(null);
        setHighlightedIndex(0);
      }
    } else if (e.key === "," || e.key === ";") {
      e.preventDefault();
      const trimmed = inputVal.trim().replace(/[,;]/g, "");
      if (trimmed) {
        setChips((prev) => mergeRecipientChips(prev, [trimmed]));
      }
      inputRef.current = "";
      setInput("");
      setActiveRecipientField(null);
      setHighlightedIndex(0);
    } else if (e.key === "ArrowDown") {
      if (suggestions.length > 0) {
        e.preventDefault();
        setActiveRecipientField(field);
        setHighlightedIndex((prev) => (prev + 1) % suggestions.length);
      }
    } else if (e.key === "ArrowUp") {
      if (suggestions.length > 0) {
        e.preventDefault();
        setActiveRecipientField(field);
        setHighlightedIndex((prev) => (prev - 1 + suggestions.length) % suggestions.length);
      }
    } else if (e.key === "Escape") {
      setActiveRecipientField(null);
    } else if (e.key === "Backspace" && inputVal === "" && chips.length > 0) {
      setChips((prev) => prev.slice(0, -1));
    }
  };

  const handleRecipientBlur = (
    field: "to" | "cc" | "bcc",
    inputRef: React.MutableRefObject<string>,
    setInput: React.Dispatch<React.SetStateAction<string>>,
    setChips: React.Dispatch<React.SetStateAction<string[]>>
  ) => {
    setTimeout(() => {
      const latestInput = inputRef.current;
      const trimmed = latestInput.trim().replace(/[,;]/g, "");
      if (trimmed) {
        setChips((prev) => mergeRecipientChips(prev, latestInput.split(/[,;]/)));
        inputRef.current = "";
        setInput("");
      }
      setActiveRecipientField((prev) => (prev === field ? null : prev));
    }, 200);
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files) return;

    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      const reader = new FileReader();
      reader.onload = () => {
        const base64Content = (reader.result as string).split(",")[1];
        setAttachments((prev) => [
          ...prev,
          {
            filename: file.name,
            contentType: file.type || "application/octet-stream",
            size: file.size,
            content: base64Content,
          },
        ]);
      };
      reader.readAsDataURL(file);
    }
  };

  const rememberUsedContacts = (recipients: string[]) => {
    try {
      const updated = [...contacts];
      const nowStr = new Date().toISOString();
      for (const raw of recipients) {
        const clean = raw.trim().replace(/^<|>$/g, "").toLowerCase();
        if (!clean || !clean.includes("@")) continue;
        const existing = updated.find((c) => c.address.toLowerCase() === clean);
        if (existing) {
          existing.count = (existing.count || 1) + 2;
          existing.lastContactedAt = nowStr;
        } else {
          updated.unshift({
            address: clean,
            name: null,
            lastContactedAt: nowStr,
            count: 2,
          });
        }
      }
      setContacts(updated);
      localStorage.setItem("omnimail_contacts_cache", JSON.stringify(updated));
    } catch {}
  };

  const handleSaveDraft = useCallback(async (isAutoSave: boolean = false) => {
    const state = latestComposerStateRef.current;
    if (!state.selectedAccountId || state.isSending) return;

    await draftCoordinatorRef.current.requestSave({
      isAutoSave,
      getSnapshot: () => {
        const s = latestComposerStateRef.current;
        if (!s.selectedAccountId || s.isSending) return null;

        const finalTo = getCleanRecipients(s.toChips, s.toInput);
        const finalCc = getCleanRecipients(s.ccChips, s.ccInput);
        const finalBcc = getCleanRecipients(s.bccChips, s.bccInput);
        const rawHtml = editorRef.current?.getHTML() || editor?.getHTML() || "";
        const textContent = editorRef.current?.getText() || editor?.getText() || "";
        const htmlContent = cleanRedundantListMarkers(rawHtml);

        const hasContent =
          finalTo.length > 0 ||
          finalCc.length > 0 ||
          finalBcc.length > 0 ||
          s.subject.trim().length > 0 ||
          textContent.trim().length > 0 ||
          s.attachments.length > 0;

        const fingerprint = buildDraftFingerprint({
          accountId: s.selectedAccountId,
          to: finalTo,
          cc: finalCc,
          bcc: finalBcc,
          subject: s.subject.trim(),
          bodyHtml: htmlContent,
          attachments: s.attachments,
        });

        return { fingerprint, hasContent };
      },
      performSave: async (currentDraftId) => {
        const s = latestComposerStateRef.current;
        const finalTo = getCleanRecipients(s.toChips, s.toInput);
        const finalCc = getCleanRecipients(s.ccChips, s.ccInput);
        const finalBcc = getCleanRecipients(s.bccChips, s.bccInput);
        const rawHtml = editorRef.current?.getHTML() || editor?.getHTML() || "";
        const textContent = editorRef.current?.getText() || editor?.getText() || "";
        const htmlContent = cleanRedundantListMarkers(rawHtml);

        const res = await fetch("/api/messages/draft", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            draftId: currentDraftId || undefined,
            accountId: s.selectedAccountId,
            to: finalTo,
            cc: finalCc.length > 0 ? finalCc : undefined,
            bcc: finalBcc.length > 0 ? finalBcc : undefined,
            subject: s.subject.trim(),
            bodyText: textContent,
            bodyHtml: htmlContent,
            inReplyTo: s.replyToMessage?.messageId || undefined,
            references: s.replyToMessage?.messageId || s.replyToMessage?.threadId || undefined,
            threadId: s.replyToMessage?.threadId || s.replyToMessage?.messageId || undefined,
            attachments: s.attachments,
          }),
        });

        const data = await res.json();
        if (!res.ok || !data.draftId) {
          throw new Error(data.error || "Failed to save draft");
        }
        return { draftId: data.draftId };
      },
      onDraftIdAssigned: (assignedId) => {
        setDraftId(assignedId);
      },
      onSkippedEmpty: (auto) => {
        if (!auto) {
          setErrorMsg("Cannot save empty draft. Add a recipient, subject, or message content.");
        }
      },
      onStatusChange: (status) => {
        setDraftStatus(status);
        if (status === "saved") {
          setLastDraftSavedAt(new Date());
        }
      },
    });
  }, [editor]);

  // Auto-save timer (Gmail style debounced, triggered by recipients, subject, and editor keystrokes)
  useEffect(() => {
    if (mode === "edit-scheduled" || isSending) return;

    if (autoSaveTimerRef.current) {
      clearTimeout(autoSaveTimerRef.current);
    }

    autoSaveTimerRef.current = setTimeout(() => {
      autoSaveTimerRef.current = null;
      handleSaveDraft(true);
    }, 2500);

    return () => {
      if (autoSaveTimerRef.current) {
        clearTimeout(autoSaveTimerRef.current);
        autoSaveTimerRef.current = null;
      }
    };
  }, [
    toChips,
    toInput,
    ccChips,
    ccInput,
    bccChips,
    bccInput,
    subject,
    attachments,
    editorVersion,
    selectedAccountId,
    handleSaveDraft,
    mode,
    isSending,
    sessionKey,
  ]);

  const textToEditorHtml = (text: string): string => {
    return text
      .split(/\n{2,}/)
      .map((para) => `<p>${escapeHtml(para).replace(/\n/g, "<br>")}</p>`)
      .join("");
  };

  const handleAiRephrase = async () => {
    if (!editor) return;
    const currentText = editor.getText().trim();
    if (!currentText) {
      setShowAiPromptBar(true);
      setAiInstruction("");
      return;
    }

    setIsRephrasing(true);
    setAiError(null);
    try {
      setPreviousEditorContent(editor.getHTML());
      const res = await fetch("/api/ai/assist", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "rephrase",
          text: currentText,
          tone: aiTone,
          messageId: replyToMessage?.id,
          subject,
          recipient: toChips.join(", "),
          threadMessages: threadMessages?.map((m) => ({
            id: m.id,
            from: m.fromName ? `${m.fromName} <${m.fromAddress}>` : m.fromAddress,
            to: m.toAddresses,
            date: m.date,
            subject: m.subject,
            body: m.bodyText || m.bodyHtml,
          })),
        }),
      });

      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || `Rephrase failed (${res.status})`);
      }

      const data = await res.json();
      if (data.text) {
        editor.commands.setContent(textToEditorHtml(data.text));
        setShowUndoBanner(true);
        setTimeout(() => setShowUndoBanner(false), 8000);
      }
    } catch (err: any) {
      setAiError(err.message || "Failed to rephrase email");
    } finally {
      setIsRephrasing(false);
    }
  };

  const handleAiDraft = async (overrideInstruction?: string) => {
    if (!editor) return;
    const currentText = editor.getText().trim();
    const instructionToUse = (overrideInstruction ?? aiInstruction).trim();

    if (!instructionToUse && !currentText) {
      setAiError("Please type what you want the email to say or change.");
      return;
    }

    setIsAiLoading(true);
    setAiError(null);
    try {
      const res = await fetch("/api/ai/assist", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "draft",
          text: currentText,
          instruction: instructionToUse || "Draft a helpful, professional reply based on the thread context.",
          tone: aiTone,
          messageId: replyToMessage?.id,
          subject,
          recipient: toChips.join(", "),
          threadMessages: threadMessages?.map((m) => ({
            id: m.id,
            from: m.fromName ? `${m.fromName} <${m.fromAddress}>` : m.fromAddress,
            to: m.toAddresses,
            date: m.date,
            subject: m.subject,
            body: m.bodyText || m.bodyHtml,
          })),
        }),
      });

      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || `AI drafting failed (${res.status})`);
      }

      const data = await res.json();
      if (data.text) {
        setAiGeneratedResult(data.text);
      }
    } catch (err: any) {
      setAiError(err.message || "Failed to draft email with AI");
    } finally {
      setIsAiLoading(false);
    }
  };

  const handleInsertAiResult = () => {
    if (!editor || !aiGeneratedResult) return;
    setPreviousEditorContent(editor.getHTML());
    editor.commands.setContent(textToEditorHtml(aiGeneratedResult));
    setShowUndoBanner(true);
    setTimeout(() => setShowUndoBanner(false), 8000);
    setAiGeneratedResult(null);
    setShowAiPromptBar(false);
    setAiInstruction("");
  };

  const handleUndoAi = () => {
    if (!editor || !previousEditorContent) return;
    editor.commands.setContent(previousEditorContent);
    setPreviousEditorContent(null);
    setShowUndoBanner(false);
  };

  const handleDiscardDraft = async () => {
    if (autoSaveTimerRef.current) {
      clearTimeout(autoSaveTimerRef.current);
      autoSaveTimerRef.current = null;
    }
    draftCoordinatorRef.current.invalidate();
    const activeDraftId = draftCoordinatorRef.current.getDraftId() || draftId;
    if (activeDraftId) {
      try {
        await fetch(`/api/messages/draft?id=${activeDraftId}`, { method: "DELETE" });
      } catch {}
      draftCoordinatorRef.current.setDraftId(null);
      setDraftId(null);
    }
    onClose();
  };

  const handleSend = async () => {
    setErrorMsg(null);
    const finalTo = getCleanRecipients(toChips, toInput);
    const finalCc = getCleanRecipients(ccChips, ccInput);
    const finalBcc = getCleanRecipients(bccChips, bccInput);

    if (finalTo.length === 0) {
      setErrorMsg("Please specify at least one recipient (To)");
      return;
    }

    if (!subject.trim()) {
      setErrorMsg("Please enter a subject");
      return;
    }

    if (autoSaveTimerRef.current) {
      clearTimeout(autoSaveTimerRef.current);
      autoSaveTimerRef.current = null;
    }
    draftCoordinatorRef.current.invalidate();
    setIsSending(true);

    try {
      let rawHtml = editorRef.current?.getHTML() || editor?.getHTML() || "";
      let htmlContent = cleanRedundantListMarkers(rawHtml);
      let textContent = editorRef.current?.getText() || editor?.getText() || "";

      if (appendSignature) {
        htmlContent = withSignature(htmlContent, signature);
        textContent = `${textContent}\n\n-- \n${signature}`;
      }

      if (replyToMessage && (mode === "reply" || mode === "reply-all") && includeQuote) {
        const quotedHtml = buildQuotedHtml(replyToMessage);
        const quotedText = buildQuotedPlaintext(replyToMessage);
        htmlContent = `${htmlContent}<br>${quotedHtml}`;
        textContent = `${textContent}${quotedText}`;
      }

      const activeDraftId = draftCoordinatorRef.current.getDraftId() || draftId;

      // Retries itself on temporary failures and reports the outcome in a
      // toast; the composer stays open (content intact) until it succeeds.
      const sent = await sendWithFeedback(
        {
          accountId: selectedAccountId,
          to: finalTo,
          cc: finalCc.length > 0 ? finalCc : undefined,
          bcc: finalBcc.length > 0 ? finalBcc : undefined,
          subject,
          bodyHtml: htmlContent,
          bodyText: textContent,
          inReplyTo: replyToMessage?.messageId || undefined,
          references: replyToMessage?.messageId || replyToMessage?.threadId || undefined,
          threadId: replyToMessage?.threadId || replyToMessage?.messageId || undefined,
          attachments: attachments.length > 0 ? attachments : undefined,
          draftId: activeDraftId || undefined,
          delaySeconds: undoSendSeconds || undefined,
        },
        {
          clientSendId: clientSendIdRef.current,
          onUndone: onUndoSend,
          // The toast's Retry got it out after this attempt gave up: finish
          // exactly as a first-time success would.
          onRetrySuccess: () => {
            setErrorMsg(null);
            draftCoordinatorRef.current.setDraftId(null);
            setDraftId(null);
            rememberUsedContacts([...finalTo, ...finalCc, ...finalBcc]);
            onSent?.();
            onClose();
          },
        },
      );
      if (!sent) {
        throw new Error("Not sent. Your message is still here; use Retry in the notification or press Send again.");
      }

      draftCoordinatorRef.current.setDraftId(null);
      setDraftId(null);
      rememberUsedContacts([...finalTo, ...finalCc, ...finalBcc]);
      onSent?.();
      onClose();
    } catch (err: any) {
      draftCoordinatorRef.current.rearm();
      setErrorMsg(err.message || "Failed to send email");
    } finally {
      setIsSending(false);
    }
  };

  const handleScheduleSend = async (targetUtcDate: Date, targetTimezone: string) => {
    setErrorMsg(null);
    const finalTo = getCleanRecipients(toChips, toInput);
    const finalCc = getCleanRecipients(ccChips, ccInput);
    const finalBcc = getCleanRecipients(bccChips, bccInput);

    if (finalTo.length === 0) {
      setErrorMsg("Please specify at least one recipient (To)");
      return;
    }

    if (!subject.trim()) {
      setErrorMsg("Please enter a subject");
      return;
    }

    if (targetUtcDate.getTime() <= Date.now()) {
      setErrorMsg("Scheduled time must be in the future");
      return;
    }

    if (autoSaveTimerRef.current) {
      clearTimeout(autoSaveTimerRef.current);
      autoSaveTimerRef.current = null;
    }
    draftCoordinatorRef.current.invalidate();
    setIsSending(true);

    try {
      let rawHtml = editorRef.current?.getHTML() || editor?.getHTML() || "";
      let htmlContent = cleanRedundantListMarkers(rawHtml);
      let textContent = editorRef.current?.getText() || editor?.getText() || "";

      if (appendSignature) {
        htmlContent = withSignature(htmlContent, signature);
        textContent = `${textContent}\n\n-- \n${signature}`;
      }

      if (replyToMessage && (mode === "reply" || mode === "reply-all") && includeQuote) {
        const quotedHtml = buildQuotedHtml(replyToMessage);
        const quotedText = buildQuotedPlaintext(replyToMessage);
        htmlContent = `${htmlContent}<br>${quotedHtml}`;
        textContent = `${textContent}${quotedText}`;
      }

      const activeDraftId = draftCoordinatorRef.current.getDraftId() || draftId;

      if (mode === "edit-scheduled" && scheduledEmail?.id) {
        const cleanId = scheduledEmail.id.startsWith("sched_")
          ? scheduledEmail.id.slice(6)
          : scheduledEmail.id;
        const updated = await runAction({
          label: "Update scheduled message",
          success: "Scheduled message updated",
          run: () => apiJson(`/api/messages/scheduled/${cleanId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            accountId: selectedAccountId,
            to: finalTo,
            cc: finalCc.length > 0 ? finalCc : undefined,
            bcc: finalBcc.length > 0 ? finalBcc : undefined,
            subject,
            bodyHtml: htmlContent,
            bodyText: textContent,
            scheduledAt: targetUtcDate.toISOString(),
            timezone: targetTimezone,
            attachments: attachments.length > 0 ? attachments : [],
          }),
          }),
        });
        if (updated === undefined) throw new Error("Not updated. Your changes are still here; try again.");
      } else {
        const scheduled = await sendWithFeedback(
          {
            accountId: selectedAccountId,
            to: finalTo,
            cc: finalCc.length > 0 ? finalCc : undefined,
            bcc: finalBcc.length > 0 ? finalBcc : undefined,
            subject,
            bodyHtml: htmlContent,
            bodyText: textContent,
            inReplyTo: replyToMessage?.messageId || undefined,
            references: replyToMessage?.messageId || replyToMessage?.threadId || undefined,
            threadId: replyToMessage?.threadId || replyToMessage?.messageId || undefined,
            attachments: attachments.length > 0 ? attachments : undefined,
            scheduledAt: targetUtcDate.toISOString(),
            timezone: targetTimezone,
            draftId: activeDraftId || undefined,
          },
          {
            scheduled: true,
            clientSendId: clientSendIdRef.current,
            onRetrySuccess: () => {
              setErrorMsg(null);
              draftCoordinatorRef.current.setDraftId(null);
              setDraftId(null);
              setIsScheduleModalOpen(false);
              onSent?.();
              onClose();
            },
          },
        );
        if (!scheduled) throw new Error("Not scheduled. Your message is still here; try again.");
      }

      draftCoordinatorRef.current.setDraftId(null);
      setDraftId(null);
      setIsScheduleModalOpen(false);
      rememberUsedContacts([...finalTo, ...finalCc, ...finalBcc]);
      onSent?.();
      onClose();
    } catch (err: any) {
      draftCoordinatorRef.current.rearm();
      setErrorMsg(err.message || "Failed to schedule email");
    } finally {
      setIsSending(false);
    }
  };

  const handleCustomScheduleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!scheduleDate || !scheduleTime) {
      setErrorMsg("Please select both date and time");
      return;
    }
    const [year, month, day] = scheduleDate.split("-").map((n) => parseInt(n, 10));
    const [hour, minute] = scheduleTime.split(":").map((n) => parseInt(n, 10));
    const utcDate = wallTimeToUTC(year, month, day, hour, minute, 0, scheduleTimezone);

    if (utcDate.getTime() <= Date.now()) {
      setErrorMsg("Selected scheduled time must be in the future");
      return;
    }

    handleScheduleSend(utcDate, scheduleTimezone);
  };

  const handleSendScheduledNow = async () => {
    if (!scheduledEmail?.id) return;
    setErrorMsg(null);
    setIsSending(true);
    try {
      const cleanId = scheduledEmail.id.startsWith("sched_")
        ? scheduledEmail.id.slice(6)
        : scheduledEmail.id;
      const ok = await runAction({
        label: "Send now",
        loading: "Sending…",
        success: "Message sent",
        successDescription: () => "Saved to Sent",
        run: () => apiJson(`/api/messages/scheduled/${cleanId}/send-now`, { method: "POST" }),
        onRetrySuccess: () => {
          setErrorMsg(null);
          onSent?.();
          onClose();
        },
      });
      if (ok === undefined) throw new Error("Not sent yet. Use Retry in the notification.");
      onSent?.();
      onClose();
    } catch (err: any) {
      setErrorMsg(err.message || "Failed to send email now");
    } finally {
      setIsSending(false);
    }
  };

  const handleCancelScheduled = async () => {
    if (!scheduledEmail?.id) return;
    if (!confirm("Are you sure you want to cancel this scheduled email?")) return;
    setErrorMsg(null);
    setIsSending(true);
    try {
      const cleanId = scheduledEmail.id.startsWith("sched_")
        ? scheduledEmail.id.slice(6)
        : scheduledEmail.id;
      const ok = await runAction({
        label: "Cancel scheduled send",
        success: "Scheduled send cancelled",
        run: () => apiJson(`/api/messages/scheduled/${cleanId}`, { method: "DELETE" }),
      });
      if (ok === undefined) throw new Error("Could not cancel it. Try again.");
      onSent?.();
      onClose();
    } catch (err: any) {
      setErrorMsg(err.message || "Failed to cancel scheduled email");
    } finally {
      setIsSending(false);
    }
  };

  const handleSetLink = () => {
    if (!editor) return;
    const previousUrl = editor.getAttributes("link").href;
    const url = window.prompt("Enter URL:", previousUrl || "https://");

    if (url === null) return;
    if (url === "") {
      editor.chain().focus().extendMarkRange("link").unsetLink().run();
      return;
    }
    editor.chain().focus().extendMarkRange("link").setLink({ href: url }).run();
  };

  const handleInsertCustomContent = () => {
    if (!mdInputText.trim() || !editor) return;
    const result = processPastedContent({ text: mdInputText });
    if (result.processed && result.html) {
      editor.commands.insertContent(result.html);
    } else {
      const html = DOMPurify.sanitize(marked.parse(mdInputText) as string);
      editor.commands.insertContent(html);
    }
    setMdInputText("");
    setIsMdModalOpen(false);
  };

  return (
    <div className={`flex flex-col h-full bg-white overflow-hidden ${showHeader ? "border border-slate-200 rounded-lg shadow-xl" : ""}`}>
      {/* Header bar (only rendered when standalone) */}
      {showHeader && (
        <div className="flex items-center justify-between px-4 py-3 bg-slate-900 text-white">
          <h3 className="text-sm font-semibold tracking-wide">
            {mode === "reply"
              ? "Reply"
              : mode === "reply-all"
              ? "Reply All"
              : mode === "forward"
              ? "Forward Email"
              : "New Message"}
          </h3>
          <button
            onClick={onClose}
            className="text-slate-400 hover:text-white transition-colors"
            title="Close composer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {errorMsg && (
        <div className="px-4 py-2 bg-red-50 border-b border-red-200 text-xs text-red-600 font-medium">
          {errorMsg}
        </div>
      )}

      {/* Recipient & Account selectors */}
      <div className="px-4 py-2 border-b border-slate-100 space-y-2 text-xs">
        {/* From Account */}
        <div className="flex items-center">
          <span className="w-16 text-slate-500 font-medium">From:</span>
          <select
            value={selectedAccountId}
            onChange={(e) => setSelectedAccountId(e.target.value)}
            className="flex-1 bg-transparent border-none text-slate-800 font-medium focus:ring-0 focus:outline-none cursor-pointer py-1 min-w-0 truncate"
          >
            {accounts.map((acc) => (
              <option key={acc.id} value={acc.id}>
                {acc.label.trim().toLowerCase() !== acc.emailAddress.trim().toLowerCase()
                  ? `${acc.label} <${acc.emailAddress}>`
                  : acc.emailAddress}
              </option>
            ))}
          </select>
        </div>

        {/* To: Recipient chips */}
        <div className="relative flex items-center flex-wrap gap-1">
          <span className="w-16 text-slate-500 font-medium">To:</span>
          <div className="flex-1 flex flex-wrap items-center gap-1.5 min-h-[28px]">
            {toChips.map((chip, idx) => (
              <span
                key={idx}
                className="inline-flex items-center gap-1 bg-slate-100 text-slate-800 rounded px-2 py-0.5 text-xs border border-slate-200"
              >
                {chip}
                <button
                  type="button"
                  onClick={() => setToChips((prev) => prev.filter((_, i) => i !== idx))}
                  className="hover:text-red-500"
                >
                  <X className="w-3 h-3" />
                </button>
              </span>
            ))}
            <input
              type="text"
              value={toInput}
              onFocus={() => {
                setActiveRecipientField("to");
                setHighlightedIndex(0);
              }}
              onChange={(e) =>
                handleRecipientInputChange("to", e.target.value, setToInput, toInputRef, setToChips)
              }
              onKeyDown={(e) =>
                handleRecipientKeyDown(e, "to", toInput, setToInput, toInputRef, toChips, setToChips)
              }
              onBlur={() => handleRecipientBlur("to", toInputRef, setToInput, setToChips)}
              placeholder={toChips.length === 0 ? "recipients@example.com" : ""}
              className="flex-1 min-w-[140px] border-none bg-transparent focus:outline-none text-slate-800 text-xs py-0.5"
            />
          </div>
          <button
            type="button"
            onClick={() => setShowCcBcc(!showCcBcc)}
            className="text-slate-400 hover:text-slate-600 font-medium text-xs px-1"
          >
            {showCcBcc ? "Hide CC/BCC" : "Cc/Bcc"}
          </button>

          {/* Auto-complete dropdown for To */}
          {activeRecipientField === "to" && getSuggestions("to").length > 0 && (
            <div className="absolute top-full left-16 right-0 mt-1 z-50 bg-white border border-slate-200 rounded-lg shadow-xl overflow-hidden max-h-56 overflow-y-auto">
              {getSuggestions("to").map((contact, idx) => (
                <div
                  key={contact.address}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    setToChips((prev) => mergeRecipientChips(prev, [contact.address]));
                    toInputRef.current = "";
                    setToInput("");
                    setActiveRecipientField(null);
                  }}
                  onMouseEnter={() => setHighlightedIndex(idx)}
                  className={`flex items-center gap-2.5 px-3 py-2 cursor-pointer transition-colors text-xs ${
                    highlightedIndex === idx
                      ? "bg-blue-50 text-blue-900"
                      : "hover:bg-slate-50 text-slate-800"
                  }`}
                >
                  <div className="w-6 h-6 rounded-full bg-slate-200 flex items-center justify-center text-[10px] font-semibold text-slate-700 shrink-0 uppercase">
                    {(contact.name || contact.address).slice(0, 2)}
                  </div>
                  <div className="flex-1 min-w-0">
                    {contact.name && (
                      <div className="font-medium truncate text-slate-900 leading-tight">
                        {contact.name}
                      </div>
                    )}
                    <div className="truncate text-slate-500 text-[11px] leading-tight">
                      {contact.address}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* CC & BCC */}
        {showCcBcc && (
          <>
            <div className="relative flex items-center flex-wrap gap-1">
              <span className="w-16 text-slate-500 font-medium">Cc:</span>
              <div className="flex-1 flex flex-wrap items-center gap-1.5">
                {ccChips.map((chip, idx) => (
                  <span
                    key={idx}
                    className="inline-flex items-center gap-1 bg-slate-100 text-slate-800 rounded px-2 py-0.5 text-xs border border-slate-200"
                  >
                    {chip}
                    <button
                      type="button"
                      onClick={() => setCcChips((prev) => prev.filter((_, i) => i !== idx))}
                      className="hover:text-red-500"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </span>
                ))}
                <input
                  type="text"
                  value={ccInput}
                  onFocus={() => {
                    setActiveRecipientField("cc");
                    setHighlightedIndex(0);
                  }}
                  onChange={(e) =>
                    handleRecipientInputChange("cc", e.target.value, setCcInput, ccInputRef, setCcChips)
                  }
                  onKeyDown={(e) =>
                    handleRecipientKeyDown(e, "cc", ccInput, setCcInput, ccInputRef, ccChips, setCcChips)
                  }
                  onBlur={() => handleRecipientBlur("cc", ccInputRef, setCcInput, setCcChips)}
                  placeholder="Cc recipients..."
                  className="flex-1 min-w-[120px] border-none bg-transparent focus:outline-none text-slate-800 text-xs py-0.5"
                />
              </div>

              {/* Auto-complete dropdown for Cc */}
              {activeRecipientField === "cc" && getSuggestions("cc").length > 0 && (
                <div className="absolute top-full left-16 right-0 mt-1 z-50 bg-white border border-slate-200 rounded-lg shadow-xl overflow-hidden max-h-56 overflow-y-auto">
                  {getSuggestions("cc").map((contact, idx) => (
                    <div
                      key={contact.address}
                      onMouseDown={(e) => {
                        e.preventDefault();
                        setCcChips((prev) => mergeRecipientChips(prev, [contact.address]));
                        ccInputRef.current = "";
                        setCcInput("");
                        setActiveRecipientField(null);
                      }}
                      onMouseEnter={() => setHighlightedIndex(idx)}
                      className={`flex items-center gap-2.5 px-3 py-2 cursor-pointer transition-colors text-xs ${
                        highlightedIndex === idx
                          ? "bg-blue-50 text-blue-900"
                          : "hover:bg-slate-50 text-slate-800"
                      }`}
                    >
                      <div className="w-6 h-6 rounded-full bg-slate-200 flex items-center justify-center text-[10px] font-semibold text-slate-700 shrink-0 uppercase">
                        {(contact.name || contact.address).slice(0, 2)}
                      </div>
                      <div className="flex-1 min-w-0">
                        {contact.name && (
                          <div className="font-medium truncate text-slate-900 leading-tight">
                            {contact.name}
                          </div>
                        )}
                        <div className="truncate text-slate-500 text-[11px] leading-tight">
                          {contact.address}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="relative flex items-center flex-wrap gap-1">
              <span className="w-16 text-slate-500 font-medium">Bcc:</span>
              <div className="flex-1 flex flex-wrap items-center gap-1.5">
                {bccChips.map((chip, idx) => (
                  <span
                    key={idx}
                    className="inline-flex items-center gap-1 bg-slate-100 text-slate-800 rounded px-2 py-0.5 text-xs border border-slate-200"
                  >
                    {chip}
                    <button
                      type="button"
                      onClick={() => setBccChips((prev) => prev.filter((_, i) => i !== idx))}
                      className="hover:text-red-500"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </span>
                ))}
                <input
                  type="text"
                  value={bccInput}
                  onFocus={() => {
                    setActiveRecipientField("bcc");
                    setHighlightedIndex(0);
                  }}
                  onChange={(e) =>
                    handleRecipientInputChange("bcc", e.target.value, setBccInput, bccInputRef, setBccChips)
                  }
                  onKeyDown={(e) =>
                    handleRecipientKeyDown(e, "bcc", bccInput, setBccInput, bccInputRef, bccChips, setBccChips)
                  }
                  onBlur={() => handleRecipientBlur("bcc", bccInputRef, setBccInput, setBccChips)}
                  placeholder="Bcc recipients..."
                  className="flex-1 min-w-[120px] border-none bg-transparent focus:outline-none text-slate-800 text-xs py-0.5"
                />
              </div>

              {/* Auto-complete dropdown for Bcc */}
              {activeRecipientField === "bcc" && getSuggestions("bcc").length > 0 && (
                <div className="absolute top-full left-16 right-0 mt-1 z-50 bg-white border border-slate-200 rounded-lg shadow-xl overflow-hidden max-h-56 overflow-y-auto">
                  {getSuggestions("bcc").map((contact, idx) => (
                    <div
                      key={contact.address}
                      onMouseDown={(e) => {
                        e.preventDefault();
                        setBccChips((prev) => mergeRecipientChips(prev, [contact.address]));
                        bccInputRef.current = "";
                        setBccInput("");
                        setActiveRecipientField(null);
                      }}
                      onMouseEnter={() => setHighlightedIndex(idx)}
                      className={`flex items-center gap-2.5 px-3 py-2 cursor-pointer transition-colors text-xs ${
                        highlightedIndex === idx
                          ? "bg-blue-50 text-blue-900"
                          : "hover:bg-slate-50 text-slate-800"
                      }`}
                    >
                      <div className="w-6 h-6 rounded-full bg-slate-200 flex items-center justify-center text-[10px] font-semibold text-slate-700 shrink-0 uppercase">
                        {(contact.name || contact.address).slice(0, 2)}
                      </div>
                      <div className="flex-1 min-w-0">
                        {contact.name && (
                          <div className="font-medium truncate text-slate-900 leading-tight">
                            {contact.name}
                          </div>
                        )}
                        <div className="truncate text-slate-500 text-[11px] leading-tight">
                          {contact.address}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </>
        )}

        {/* Subject */}
        <div className="flex items-center pt-1">
          <span className="w-16 text-slate-500 font-medium">Subject:</span>
          <input
            type="text"
            value={subject}
            onChange={(e) => setSubject(e.target.value)}
            placeholder="Subject line"
            className="flex-1 border-none bg-transparent focus:outline-none text-slate-900 font-medium text-xs py-0.5"
          />
        </div>
      </div>

      {/* Editor Formatting Toolbar */}
      {editor && (
        <div className="flex items-center gap-1 px-3 py-1.5 bg-slate-50 border-b border-slate-200 flex-wrap">
          <button
            type="button"
            onClick={() => editor.chain().focus().toggleBold().run()}
            className={`p-1.5 rounded hover:bg-slate-200 transition-colors ${
              editor.isActive("bold") ? "bg-slate-300 font-bold" : ""
            }`}
            title="Bold (Ctrl+B)"
          >
            <Bold className="w-3.5 h-3.5 text-slate-700" />
          </button>
          <button
            type="button"
            onClick={() => editor.chain().focus().toggleItalic().run()}
            className={`p-1.5 rounded hover:bg-slate-200 transition-colors ${
              editor.isActive("italic") ? "bg-slate-300 font-bold" : ""
            }`}
            title="Italic (Ctrl+I)"
          >
            <Italic className="w-3.5 h-3.5 text-slate-700" />
          </button>
          <button
            type="button"
            onClick={() => editor.chain().focus().toggleUnderline().run()}
            className={`p-1.5 rounded hover:bg-slate-200 transition-colors ${
              editor.isActive("underline") ? "bg-slate-300 font-bold" : ""
            }`}
            title="Underline (Ctrl+U)"
          >
            <UnderlineIcon className="w-3.5 h-3.5 text-slate-700" />
          </button>
          <button
            type="button"
            onClick={() => editor.chain().focus().toggleStrike().run()}
            className={`p-1.5 rounded hover:bg-slate-200 transition-colors ${
              editor.isActive("strike") ? "bg-slate-300 font-bold" : ""
            }`}
            title="Strikethrough"
          >
            <Strikethrough className="w-3.5 h-3.5 text-slate-700" />
          </button>
          <div className="w-[1px] h-4 bg-slate-300 mx-1" />
          <button
            type="button"
            onClick={() => editor.chain().focus().toggleHeading({ level: 1 }).run()}
            className={`p-1.5 rounded hover:bg-slate-200 transition-colors ${
              editor.isActive("heading", { level: 1 }) ? "bg-slate-300 font-bold" : ""
            }`}
            title="Heading 1"
          >
            <Heading1 className="w-3.5 h-3.5 text-slate-700" />
          </button>
          <button
            type="button"
            onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}
            className={`p-1.5 rounded hover:bg-slate-200 transition-colors ${
              editor.isActive("heading", { level: 2 }) ? "bg-slate-300 font-bold" : ""
            }`}
            title="Heading 2"
          >
            <Heading2 className="w-3.5 h-3.5 text-slate-700" />
          </button>
          <div className="w-[1px] h-4 bg-slate-300 mx-1" />
          <button
            type="button"
            onClick={() => editor.chain().focus().toggleBulletList().run()}
            className={`p-1.5 rounded hover:bg-slate-200 transition-colors ${
              editor.isActive("bulletList") ? "bg-slate-300" : ""
            }`}
            title="Bullet List"
          >
            <List className="w-3.5 h-3.5 text-slate-700" />
          </button>
          <button
            type="button"
            onClick={() => editor.chain().focus().toggleOrderedList().run()}
            className={`p-1.5 rounded hover:bg-slate-200 transition-colors ${
              editor.isActive("orderedList") ? "bg-slate-300" : ""
            }`}
            title="Numbered List"
          >
            <ListOrdered className="w-3.5 h-3.5 text-slate-700" />
          </button>
          <button
            type="button"
            onClick={() => editor.chain().focus().toggleBlockquote().run()}
            className={`p-1.5 rounded hover:bg-slate-200 transition-colors ${
              editor.isActive("blockquote") ? "bg-slate-300" : ""
            }`}
            title="Quote"
          >
            <Quote className="w-3.5 h-3.5 text-slate-700" />
          </button>
          <button
            type="button"
            onClick={() => editor.chain().focus().toggleCodeBlock().run()}
            className={`p-1.5 rounded hover:bg-slate-200 transition-colors ${
              editor.isActive("codeBlock") ? "bg-slate-300" : ""
            }`}
            title="Code Block"
          >
            <Code className="w-3.5 h-3.5 text-slate-700" />
          </button>
          <div className="w-[1px] h-4 bg-slate-300 mx-1" />
          <button
            type="button"
            onClick={handleSetLink}
            className={`p-1.5 rounded hover:bg-slate-200 transition-colors ${
              editor.isActive("link") ? "bg-slate-300 text-blue-600" : ""
            }`}
            title="Insert Link"
          >
            <LinkIcon className="w-3.5 h-3.5 text-slate-700" />
          </button>
          <button
            type="button"
            onClick={() => editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()}
            className="p-1.5 rounded hover:bg-slate-200 transition-colors"
            title="Insert Table"
          >
            <TableIcon className="w-3.5 h-3.5 text-slate-700" />
          </button>
          <div className="w-[1px] h-4 bg-slate-300 mx-1" />
          <button
            type="button"
            onClick={() => setIsMdModalOpen(true)}
            className="flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-slate-700 hover:text-blue-600 rounded hover:bg-slate-200 transition-colors"
            title="Paste or insert Markdown / HTML"
          >
            <FileCode className="w-3.5 h-3.5 text-blue-600" />
            <span>MD / HTML</span>
          </button>
          <div className="w-[1px] h-4 bg-slate-300 mx-1" />
          <button
            type="button"
            onClick={() => {
              setShowAiPromptBar((prev) => !prev);
              setAiError(null);
            }}
            className={`flex items-center gap-1.5 px-2.5 py-1 text-xs font-semibold rounded transition-colors ${
              showAiPromptBar
                ? "bg-indigo-600 text-white shadow-2xs"
                : "text-indigo-700 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200"
            }`}
            title="Draft an email or refine with AI (Gmail-style Help me write)"
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>Help me write</span>
          </button>
          <button
            type="button"
            onClick={handleAiRephrase}
            disabled={isRephrasing}
            className="flex items-center gap-1.5 px-2.5 py-1 text-xs font-semibold text-purple-700 bg-purple-50 hover:bg-purple-100 border border-purple-200 rounded transition-colors disabled:opacity-50"
            title="Rephrase current email nicely and professionally based on thread context"
          >
            {isRephrasing ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin text-purple-600" />
            ) : (
              <Wand2 className="w-3.5 h-3.5 text-purple-600" />
            )}
            <span>{isRephrasing ? "Rephrasing..." : "Rephrase"}</span>
          </button>
        </div>
      )}

      {/* AI Help Me Write Prompt Bar */}
      {showAiPromptBar && (
        <div className="border-b border-indigo-200 bg-gradient-to-r from-indigo-50/70 via-white to-purple-50/70 p-3 space-y-2">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-indigo-900">
              <Sparkles className="w-4 h-4 text-indigo-600" />
              <span>Help me write</span>
              <span className="text-[11px] font-normal text-indigo-600/80">
                (Context-aware via Gemini 3.8)
              </span>
            </div>
            <div className="flex items-center gap-2">
              <div className="flex items-center gap-1 bg-white border border-slate-200 rounded-lg p-0.5 text-[11px]">
                {(["professional", "casual", "concise", "formal"] as const).map((t) => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => setAiTone(t)}
                    className={`px-2 py-0.5 rounded capitalize transition-colors ${
                      aiTone === t
                        ? "bg-indigo-600 text-white font-medium shadow-2xs"
                        : "text-slate-600 hover:text-slate-900"
                    }`}
                  >
                    {t}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={() => {
                  setShowAiPromptBar(false);
                  setAiGeneratedResult(null);
                  setAiError(null);
                }}
                className="p-1 text-slate-400 hover:text-slate-600 rounded"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <input
              type="text"
              value={aiInstruction}
              onChange={(e) => setAiInstruction(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  handleAiDraft();
                }
              }}
              placeholder={
                editor?.getText()?.trim()
                  ? "Tell AI what to change about this email (e.g. 'Make it more concise', 'Propose next Tuesday 2pm')..."
                  : "What do you want this email to say? (e.g. 'Draft a polite reply accepting the proposal')..."
              }
              className="flex-1 px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-lg text-slate-800 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500"
              autoFocus
            />
            <button
              type="button"
              onClick={() => handleAiDraft()}
              disabled={isAiLoading || (!aiInstruction.trim() && !editor?.getText()?.trim())}
              className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 rounded-lg transition-colors shadow-2xs disabled:opacity-50"
            >
              {isAiLoading ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Sparkles className="w-3.5 h-3.5" />
              )}
              <span>{editor?.getText()?.trim() && aiInstruction.trim() ? "Refine" : "Generate"}</span>
            </button>
          </div>

          {aiError && (
            <p className="text-[11px] text-rose-600 font-medium">{aiError}</p>
          )}

          {aiGeneratedResult && (
            <div className="bg-white border border-indigo-200 rounded-lg p-3 space-y-2.5 shadow-2xs">
              <div className="flex items-center justify-between text-[11px] text-slate-500">
                <span className="font-semibold text-indigo-700 flex items-center gap-1">
                  <Check className="w-3.5 h-3.5 text-emerald-600" />
                  <span>Generated Draft Preview</span>
                </span>
                <span className="text-[10px] text-slate-400">Review before inserting</span>
              </div>
              <div className="text-xs text-slate-800 whitespace-pre-wrap max-h-48 overflow-y-auto border-l-2 border-indigo-300 pl-2.5 py-0.5 leading-relaxed font-sans">
                {aiGeneratedResult}
              </div>
              <div className="flex items-center justify-end gap-2 pt-1 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setAiGeneratedResult(null)}
                  className="px-2.5 py-1 text-xs text-slate-600 hover:text-slate-800 hover:bg-slate-100 rounded transition-colors"
                >
                  Discard
                </button>
                <button
                  type="button"
                  onClick={handleInsertAiResult}
                  className="flex items-center gap-1 px-3 py-1 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded transition-colors shadow-2xs"
                >
                  <Check className="w-3.5 h-3.5" />
                  <span>Insert into Email</span>
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Rephrase Undo Notification */}
      {showUndoBanner && (
        <div className="flex items-center justify-between px-3 py-1.5 bg-purple-50 border-b border-purple-200 text-xs text-purple-900 animate-in fade-in duration-200">
          <div className="flex items-center gap-1.5 font-medium">
            <Sparkles className="w-3.5 h-3.5 text-purple-600" />
            <span>Email updated with AI ✨</span>
          </div>
          <button
            type="button"
            onClick={handleUndoAi}
            className="flex items-center gap-1 px-2 py-0.5 text-[11px] font-semibold text-purple-700 hover:text-purple-900 bg-white border border-purple-200 rounded hover:bg-purple-100/50 transition-colors shadow-2xs"
          >
            <RotateCcw className="w-3 h-3" />
            <span>Undo</span>
          </button>
        </div>
      )}

      {/* Editor Content Body */}
      <div className="flex-1 overflow-y-auto min-h-[220px]">
        <EditorContent editor={editor} />
      </div>

      {canAppendSignature && (
        <div className="border-t border-slate-200 px-4 py-2 text-xs text-slate-500 flex items-start justify-between gap-3">
          <p className={`min-w-0 whitespace-pre-line line-clamp-3 ${includeSignature ? "" : "line-through"}`}>
            {signature}
          </p>
          <label className="flex items-center gap-1.5 shrink-0 cursor-pointer">
            <input
              type="checkbox"
              checked={includeSignature}
              onChange={(e) => setIncludeSignature(e.target.checked)}
            />
            Signature
          </label>
        </div>
      )}

      {/* Quoted Email Section (Gmail-Style Trimmed Content) */}
      {replyToMessage && (mode === "reply" || mode === "reply-all") && (
        <div className="border-t border-slate-200 bg-slate-50/70 px-4 py-2 text-xs select-none">
          {showQuotedPreview ? (
            <div className="space-y-2">
              <div className="flex items-center justify-between text-slate-500 font-medium">
                <span className="flex items-center gap-1.5">
                  <Quote className="w-3.5 h-3.5 text-slate-400" />
                  <span>Quoted email from {replyToMessage.fromName || replyToMessage.fromAddress}</span>
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setIncludeQuote(!includeQuote)}
                    className={`text-[11px] font-medium px-2 py-0.5 rounded transition-colors ${
                      includeQuote
                        ? "text-emerald-700 bg-emerald-100/70 hover:bg-emerald-200/70"
                        : "text-slate-500 bg-slate-200/70 hover:bg-slate-300/70"
                    }`}
                  >
                    {includeQuote ? "Quote attached" : "Quote removed"}
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowQuotedPreview(false)}
                    className="p-1 text-slate-400 hover:text-slate-600 rounded"
                    title="Collapse preview"
                  >
                    <ChevronUp className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
              {includeQuote && (
                <div className="border-l-2 border-slate-300 pl-3 py-1.5 max-h-40 overflow-y-auto bg-white rounded p-2.5 text-[11px] text-slate-600 space-y-1 shadow-2xs">
                  <p className="font-semibold text-slate-700 text-xs">
                    On {formatQuoteDate(replyToMessage.date)}, {formatSenderString(replyToMessage.fromName, replyToMessage.fromAddress)} wrote:
                  </p>
                  <div
                    dangerouslySetInnerHTML={{
                      __html: sanitizeForQuoting(replyToMessage.bodyHtml, replyToMessage.bodyText),
                    }}
                  />
                </div>
              )}
            </div>
          ) : (
            <div className="flex items-center justify-between">
              <button
                type="button"
                onClick={() => setShowQuotedPreview(true)}
                className="flex items-center gap-2 text-slate-500 hover:text-slate-800 font-medium transition-colors group"
                title="Show quoted content"
              >
                <span className="px-1.5 py-0.5 bg-slate-200 group-hover:bg-slate-300 rounded font-bold text-[10px] tracking-widest text-slate-600">
                  ···
                </span>
                <span className="text-[11px]">
                  {includeQuote
                    ? `Quoted email (${replyToMessage.fromName || replyToMessage.fromAddress})`
                    : "Quote removed"}
                </span>
              </button>
              {includeQuote && (
                <span className="text-[10px] text-slate-400 font-normal">Will be quoted below reply</span>
              )}
            </div>
          )}
        </div>
      )}

      {/* Attachment Pills */}
      {attachments.length > 0 && (
        <div className="px-4 py-2 bg-slate-50 border-t border-slate-200 flex flex-wrap gap-2">
          {attachments.map((att, idx) => (
            <div
              key={idx}
              className="flex items-center gap-1.5 bg-white border border-slate-200 rounded px-2.5 py-1 text-xs text-slate-700 shadow-sm"
            >
              <Paperclip className="w-3 h-3 text-slate-400" />
              <span className="max-w-[150px] truncate">{att.filename}</span>
              <span className="text-slate-400">({Math.round(att.size / 1024)} KB)</span>
              <button
                type="button"
                onClick={() => setAttachments(attachments.filter((_, i) => i !== idx))}
                className="text-slate-400 hover:text-red-500"
              >
                <X className="w-3 h-3" />
              </button>
            </div>
          ))}
        </div>
      )}

      {/* Bottom Actions Bar */}
      <div className="flex items-center justify-between px-4 py-3 bg-slate-50 border-t border-slate-200">
        <div className="flex items-center gap-2">
          <label className="cursor-pointer p-2 rounded-md hover:bg-slate-200 text-slate-600 transition-colors flex items-center gap-1 text-xs font-medium">
            <Paperclip className="w-4 h-4" />
            <span>Attach File</span>
            <input
              type="file"
              multiple
              onChange={handleFileUpload}
              className="hidden"
            />
          </label>

          {templates.length > 0 && (
            <select
              aria-label="Insert a template"
              value=""
              onChange={(e) => {
                const template = templates.find((t) => t.id === e.target.value);
                if (template) editor?.chain().focus().insertContent(textToEditorHtml(template.body)).run();
              }}
              className="text-xs font-medium text-slate-600 bg-transparent rounded-md border border-slate-300 py-1.5 px-2 max-w-36"
            >
              <option value="" disabled>
                Templates
              </option>
              {templates.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          )}

          <div className="w-[1px] h-4 bg-slate-300 mx-1" />

          <button
            type="button"
            onClick={() => {
              setShowAiPromptBar((prev) => !prev);
              setAiError(null);
            }}
            className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-md hover:bg-indigo-100/70 text-indigo-700 transition-colors text-xs font-semibold bg-indigo-50 border border-indigo-200/60"
            title="Help me write / refine with AI"
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>Help me write</span>
          </button>

          <button
            type="button"
            onClick={handleAiRephrase}
            disabled={isRephrasing}
            className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-md hover:bg-purple-100/70 text-purple-700 transition-colors text-xs font-semibold bg-purple-50 border border-purple-200/60 disabled:opacity-50"
            title="Rephrase nicely and professionally"
          >
            {isRephrasing ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin text-purple-600" />
            ) : (
              <Wand2 className="w-3.5 h-3.5 text-purple-600" />
            )}
            <span>{isRephrasing ? "Rephrasing..." : "Rephrase"}</span>
          </button>

          {/* Draft Status Indicator */}
          {draftStatus === "saving" && (
            <span className="flex items-center gap-1 text-[11px] text-slate-500 font-medium ml-2">
              <Loader2 className="w-3 h-3 animate-spin text-slate-400" />
              <span>Saving draft...</span>
            </span>
          )}
          {draftStatus === "saved" && lastDraftSavedAt && (
            <span className="flex items-center gap-1 text-[11px] text-slate-500 font-medium ml-2">
              <Check className="w-3 h-3 text-emerald-600" />
              <span>Saved {lastDraftSavedAt.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span>
            </span>
          )}
          {draftStatus === "error" && (
            <span className="text-[11px] text-red-500 font-medium ml-2">
              Failed to save draft
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          {mode === "edit-scheduled" ? (
            <>
              <button
                type="button"
                disabled={isSending}
                onClick={handleCancelScheduled}
                className="flex items-center gap-1 px-3 py-1.5 text-xs text-rose-600 hover:text-rose-700 hover:bg-rose-50 font-medium rounded-md transition-colors disabled:opacity-50"
                title="Cancel and remove scheduled email"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Cancel Scheduled Send</span>
              </button>

              <button
                type="button"
                disabled={isSending}
                onClick={handleSendScheduledNow}
                className="flex items-center gap-1 px-3 py-1.5 text-xs text-slate-700 hover:text-slate-900 bg-slate-200/70 hover:bg-slate-200 font-medium rounded-md transition-colors disabled:opacity-50"
                title="Send immediately via SMTP"
              >
                <Send className="w-3.5 h-3.5" />
                <span>Send Now</span>
              </button>

              <button
                type="button"
                disabled={isSending}
                onClick={() => setIsScheduleModalOpen(true)}
                className="flex items-center gap-1.5 px-4 py-1.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-md transition-colors shadow-sm disabled:opacity-50"
              >
                <Clock className="w-3.5 h-3.5" />
                <span>Reschedule / Save</span>
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={handleDiscardDraft}
                className="px-3 py-1.5 text-xs text-slate-600 hover:text-slate-800 font-medium rounded-md hover:bg-slate-200 transition-colors"
                title="Discard draft"
              >
                Discard
              </button>

              <button
                type="button"
                onClick={() => handleSaveDraft(false)}
                disabled={isSending || draftStatus === "saving"}
                className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white hover:bg-slate-100 rounded-md transition-colors border border-slate-200 shadow-2xs disabled:opacity-50"
                title="Save as draft"
              >
                <Save className="w-3.5 h-3.5 text-slate-600" />
                <span>Save Draft</span>
              </button>

              {/* Split Send Button with Schedule Send dropdown */}
              <div className="relative inline-flex rounded-md shadow-sm">
                <button
                  type="button"
                  disabled={isSending}
                  onClick={handleSend}
                  className="flex items-center gap-1.5 px-4 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-l-md transition-colors disabled:opacity-50"
                >
                  {isSending ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>Sending...</span>
                    </>
                  ) : (
                    <>
                      <Send className="w-3.5 h-3.5" />
                      <span>Send</span>
                    </>
                  )}
                </button>

                <button
                  type="button"
                  disabled={isSending}
                  onClick={() => setIsScheduleDropdownOpen(!isScheduleDropdownOpen)}
                  className="px-2 py-1.5 text-xs text-white bg-blue-600 hover:bg-blue-700 border-l border-blue-500 rounded-r-md transition-colors disabled:opacity-50 flex items-center justify-center"
                  title="More send options"
                >
                  <ChevronDown className="w-3.5 h-3.5" />
                </button>

                {/* Dropdown Menu */}
                {isScheduleDropdownOpen && (
                  <div className="absolute right-0 bottom-full mb-1 w-48 bg-white rounded-xl shadow-xl border border-slate-200 py-1 z-30 animate-in fade-in zoom-in-95">
                    <button
                      type="button"
                      onClick={() => {
                        setIsScheduleDropdownOpen(false);
                        setIsScheduleModalOpen(true);
                      }}
                      className="w-full flex items-center gap-2 px-3 py-2 text-xs text-slate-700 hover:bg-blue-50 hover:text-blue-700 transition-colors font-medium text-left"
                    >
                      <Clock className="w-3.5 h-3.5 text-blue-600" />
                      <span>Schedule send</span>
                    </button>
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>

      {/* Gmail-Style Schedule Send Modal */}
      {isScheduleModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 max-w-md w-full p-6 overflow-hidden animate-in fade-in-50 zoom-in-95 flex flex-col max-h-[90vh]">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <div className="flex items-center gap-2">
                <div className="p-1.5 bg-blue-50 text-blue-600 rounded-lg">
                  <Clock className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-slate-900">
                    {mode === "edit-scheduled" ? "Reschedule Email" : "Schedule Send"}
                  </h3>
                  <p className="text-[11px] text-slate-500">
                    Email will be sent automatically by the server.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsScheduleModalOpen(false)}
                className="text-slate-400 hover:text-slate-600 p-1.5 rounded-lg hover:bg-slate-100 transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Timezone Info / Switcher Banner */}
            <div className="mt-3 p-2.5 bg-slate-50 border border-slate-200 rounded-xl">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-1.5 text-xs text-slate-700">
                  <Globe className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                  <span className="font-medium">Timezone:</span>
                  <span className="font-mono text-[11px] bg-white px-2 py-0.5 rounded border border-slate-200 text-slate-800 truncate max-w-[150px]">
                    {scheduleTimezone}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setShowTzPicker(!showTzPicker)}
                  className="text-[11px] text-blue-600 hover:text-blue-700 font-semibold hover:underline"
                >
                  {showTzPicker ? "Done" : "Change"}
                </button>
              </div>

              {/* Collapsible Timezone Picker */}
              {showTzPicker && (
                <div className="mt-2.5 pt-2.5 border-t border-slate-200">
                  <input
                    type="text"
                    value={timezoneSearch}
                    onChange={(e) => setTimezoneSearch(e.target.value)}
                    placeholder="Search timezones (e.g. New York, Berlin, London)..."
                    className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg text-xs focus:outline-none focus:ring-1 focus:ring-blue-500 mb-2"
                  />
                  <div className="max-h-36 overflow-y-auto space-y-0.5 pr-1">
                    {getAllSupportedTimezones()
                      .filter((tz) => tz.toLowerCase().includes(timezoneSearch.toLowerCase()))
                      .slice(0, 30)
                      .map((tz) => (
                        <button
                          key={tz}
                          type="button"
                          onClick={() => {
                            setScheduleTimezone(tz);
                            setShowTzPicker(false);
                          }}
                          className={`w-full text-left px-2 py-1 rounded text-xs flex items-center justify-between transition-colors ${
                            scheduleTimezone === tz
                              ? "bg-blue-100 text-blue-800 font-semibold"
                              : "text-slate-700 hover:bg-slate-200/70"
                          }`}
                        >
                          <span className="truncate">{tz}</span>
                          {scheduleTimezone === tz && <Check className="w-3 h-3 text-blue-600" />}
                        </button>
                      ))}
                  </div>
                </div>
              )}
            </div>

            {/* Quick Gmail-Style Presets */}
            <div className="mt-4 space-y-2">
              <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block px-1">
                Presets ({scheduleTimezone})
              </span>
              <div className="space-y-1.5">
                {presets.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    disabled={isSending}
                    onClick={() => handleScheduleSend(preset.date, scheduleTimezone)}
                    className="w-full flex items-center justify-between p-2.5 rounded-xl border border-slate-200 hover:border-blue-300 hover:bg-blue-50/50 transition-all text-left text-xs group"
                  >
                    <div className="flex items-center gap-2">
                      <Clock className="w-3.5 h-3.5 text-slate-400 group-hover:text-blue-600" />
                      <span className="font-semibold text-slate-800 group-hover:text-blue-900">
                        {preset.label}
                      </span>
                    </div>
                    <span className="text-slate-500 font-mono text-[11px] group-hover:text-blue-700">
                      {preset.displayTime}
                    </span>
                  </button>
                ))}
              </div>
            </div>

            {/* Custom Date & Time Picker */}
            <form onSubmit={handleCustomScheduleSubmit} className="mt-4 pt-3 border-t border-slate-100">
              <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block mb-2 px-1">
                Pick Custom Date & Time
              </span>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[11px] font-medium text-slate-600 mb-1">
                    Date
                  </label>
                  <input
                    type="date"
                    required
                    value={scheduleDate}
                    onChange={(e) => setScheduleDate(e.target.value)}
                    className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg text-xs text-slate-800 focus:outline-none focus:ring-1 focus:ring-blue-500"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-slate-600 mb-1">
                    Time
                  </label>
                  <input
                    type="time"
                    required
                    value={scheduleTime}
                    onChange={(e) => setScheduleTime(e.target.value)}
                    className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg text-xs text-slate-800 focus:outline-none focus:ring-1 focus:ring-blue-500"
                  />
                </div>
              </div>

              {scheduleDate && scheduleTime && (
                <div className="mt-2 text-[11px] text-slate-500 flex items-center gap-1.5">
                  <CalendarIcon className="w-3 h-3 text-slate-400" />
                  <span>
                    Will send on:{" "}
                    <strong>
                      {scheduleDate} at {scheduleTime} ({scheduleTimezone})
                    </strong>
                  </span>
                </div>
              )}

              <div className="flex items-center justify-end gap-2 mt-4 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setIsScheduleModalOpen(false)}
                  className="px-3.5 py-1.5 text-xs text-slate-600 hover:text-slate-800 font-medium rounded-lg hover:bg-slate-100 transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSending || !scheduleDate || !scheduleTime}
                  className="flex items-center gap-1.5 px-4 py-1.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors shadow-sm disabled:opacity-50"
                >
                  {isSending ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>Scheduling...</span>
                    </>
                  ) : (
                    <>
                      <Clock className="w-3.5 h-3.5" />
                      <span>
                        {mode === "edit-scheduled" ? "Update Schedule" : "Schedule Send"}
                      </span>
                    </>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Markdown / HTML Paste Modal */}
      {isMdModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 max-w-2xl w-full p-5 overflow-hidden animate-in fade-in-50 zoom-in-95 flex flex-col max-h-[85vh]">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <div className="flex items-center gap-2">
                <FileCode className="w-4 h-4 text-blue-600" />
                <h3 className="text-sm font-bold text-slate-900">Insert Markdown or HTML</h3>
              </div>
              <button
                type="button"
                onClick={() => setIsMdModalOpen(false)}
                className="text-slate-400 hover:text-slate-600 p-1 rounded-lg hover:bg-slate-100"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="text-xs text-slate-500 mt-2">
              Paste Markdown syntax (tables, headers, bold, links, lists) or raw HTML markup. OmniMail will format and sanitize it nicely into your email body.
            </p>

            <textarea
              rows={8}
              value={mdInputText}
              onChange={(e) => setMdInputText(e.target.value)}
              placeholder="Paste Markdown or HTML code here... e.g. # Title, **bold**, | table |, or <p>HTML</p>"
              className="w-full mt-3 p-3 border border-slate-300 rounded-xl text-xs font-mono text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500 resize-y"
            />

            {mdInputText.trim() && (
              <div className="mt-3 p-3 bg-slate-50 rounded-xl border border-slate-200 text-xs max-h-48 overflow-y-auto">
                <span className="text-[10px] uppercase font-bold text-slate-400 block mb-1.5">Formatted Preview:</span>
                <div
                  className="prose prose-xs max-w-none [&_table]:border-collapse [&_table]:w-full [&_th]:border [&_th]:border-slate-300 [&_th]:p-1 [&_td]:border [&_td]:border-slate-200 [&_td]:p-1"
                  dangerouslySetInnerHTML={{
                    __html: processPastedContent({ text: mdInputText }).html || DOMPurify.sanitize(marked.parse(mdInputText) as string),
                  }}
                />
              </div>
            )}

            <div className="flex items-center justify-end gap-2 mt-4 pt-3 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setIsMdModalOpen(false)}
                className="px-3.5 py-1.5 text-xs text-slate-600 hover:text-slate-800 font-medium rounded-lg hover:bg-slate-100 transition-colors"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleInsertCustomContent}
                disabled={!mdInputText.trim()}
                className="px-4 py-1.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors shadow-sm disabled:opacity-50"
              >
                Insert Formatted Content
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default MailComposer;
