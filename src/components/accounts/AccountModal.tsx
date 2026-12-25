"use client";

import { PreferencesPanel } from "@/components/settings/PreferencesPanel";
import { RulesPanel } from "@/components/settings/RulesPanel";
import { VacationPanel } from "@/components/settings/VacationPanel";
import type { RuleInput } from "@/lib/mail-rules";
import type { Preferences } from "@/lib/preferences";
import React, { useState, useEffect } from "react";
import {
  X,
  Plus,
  Trash2,
  CheckCircle,
  AlertCircle,
  Loader2,
  Server,
  Mail,
  Calendar,
  Shield,
  ShieldCheck,
  RefreshCw,
  Pencil,
  Bell,
  BellRing,
  Volume2,
  VolumeX,
  Info,
  Check,
  ExternalLink,
  Sliders,
  Clock,
  Zap,
  Activity,
  CheckCircle2,
  Globe,
  Download,
  Upload,
  FileJson,
  Languages,
  Bot,
  Sparkles,
  Eye,
  EyeOff,
  UserX,
  AlertTriangle,
} from "lucide-react";
import { playChime } from "@/hooks/useLiveStream";
import { apiJson, postJson, runAction } from "@/lib/client-actions";
import { toast } from "@/lib/toast";
import { ActivityLogPanel } from "./ActivityLogPanel";
import { getAllSupportedTimezones } from "@/lib/timezone";

interface Account {
  signature?: string | null;
  id: string;
  label: string;
  emailAddress: string;
  imapHost: string;
  imapPort: number;
  imapSecure: boolean;
  imapUser?: string;
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
  smtpUser?: string;
  caldavUrl?: string | null;
  caldavUser?: string | null;
  syncActive: boolean;
  calendarSyncActive?: boolean;
  syncIntervalMinutes?: number;
  enableIdle?: boolean;
  syncMaxMessages?: number;
  syncFolderScope?: string;
  caldavSyncIntervalMinutes?: number;
  syncStatus?: string | null;
  lastSyncAt?: string | null;
  lastError?: string | null;
}

interface TrustedSenderItem {
  id: string;
  email: string;
  createdAt: string;
}

interface AccountModalProps {
  accounts: Account[];
  onClose: () => void;
  onRefresh: () => void;
  initialTab?: "list" | "add" | "notifications" | "sync" | "images" | "timezone" | "backup" | "ai" | "account" | "activity" | "preferences" | "rules" | "vacation";
  currentUser?: { id: string; email: string; name?: string | null } | null;
  onAccountDeleted?: () => void;
  preferences: Preferences;
  onPreferencesChange: (patch: Partial<Preferences>) => void;
  folders: React.ComponentProps<typeof RulesPanel>["folders"];
  /** Opens the rules tab with this rule filled in. */
  ruleDraft?: RuleInput | null;
  onMailChanged: () => void;
}

export function AccountModal({
  accounts,
  onClose,
  onRefresh,
  initialTab = "list",
  currentUser,
  onAccountDeleted,
  preferences,
  onPreferencesChange,
  folders,
  ruleDraft,
  onMailChanged,
}: AccountModalProps) {
  const [activeTab, setActiveTab] = useState<
    "list" | "add" | "notifications" | "sync" | "images" | "timezone" | "backup" | "ai" | "account" | "activity" | "preferences" | "rules" | "vacation"
  >(initialTab);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState<boolean>(false);
  const [deleteConfirmText, setDeleteConfirmText] = useState<string>("");
  const [isDeletingAccount, setIsDeletingAccount] = useState<boolean>(false);
  const [deleteAccountError, setDeleteAccountError] = useState<string | null>(null);
  const [editingAccountId, setEditingAccountId] = useState<string | null>(null);
  const [syncingAccountId, setSyncingAccountId] = useState<string | null>(null);
  const [testingAccountId, setTestingAccountId] = useState<string | null>(null);
  const [togglingAccountId, setTogglingAccountId] = useState<string | null>(null);

  // Timezone Preferences State
  const [timezoneMode, setTimezoneMode] = useState<"automatic" | "manual">("automatic");
  const [selectedManualTimezone, setSelectedManualTimezone] = useState<string>("UTC");
  const [detectedBrowserTimezone, setDetectedBrowserTimezone] = useState<string>("UTC");
  const [tzSearchQuery, setTzSearchQuery] = useState<string>("");
  const [isSavingTimezone, setIsSavingTimezone] = useState<boolean>(false);
  const [timezoneSaveSuccess, setTimezoneSaveSuccess] = useState<boolean>(false);

  // AI Translation Settings State
  const [aiProxyUrl, setAiProxyUrl] = useState<string>("");
  const [aiProxyToken, setAiProxyToken] = useState<string>("");
  const [hasCustomToken, setHasCustomToken] = useState<boolean>(false);
  const [showAiToken, setShowAiToken] = useState<boolean>(false);
  const [aiModel, setAiModel] = useState<string>("");
  const [aiTargetLanguage, setAiTargetLanguage] = useState<string>("English");
  const [aiDefaultUrl, setAiDefaultUrl] = useState<string>("https://aiproxy.itsata.com/v1");
  const [aiDefaultModel, setAiDefaultModel] = useState<string>("gemini-3-flash");
  const [isSavingAiSettings, setIsSavingAiSettings] = useState<boolean>(false);
  const [aiSaveSuccess, setAiSaveSuccess] = useState<boolean>(false);
  const [aiSaveError, setAiSaveError] = useState<string | null>(null);
  const [isTestingAi, setIsTestingAi] = useState<boolean>(false);
  const [aiTestResult, setAiTestResult] = useState<{
    success: boolean;
    latencyMs?: number;
    translatedText?: string;
    detectedLanguage?: string;
    model?: string;
    error?: string;
  } | null>(null);

  // Trusted Senders (Remote Images) State
  const [trustedSenders, setTrustedSenders] = useState<TrustedSenderItem[]>([]);
  const [isLoadingTrustedSenders, setIsLoadingTrustedSenders] = useState<boolean>(false);
  const [newSenderInput, setNewSenderInput] = useState<string>("");
  const [isAddingSender, setIsAddingSender] = useState<boolean>(false);
  const [trustedSenderError, setTrustedSenderError] = useState<string | null>(null);
  const [trustedSenderSuccess, setTrustedSenderSuccess] = useState<string | null>(null);
  const [senderSearchFilter, setSenderSearchFilter] = useState<string>("");

  const loadTrustedSenders = async () => {
    setIsLoadingTrustedSenders(true);
    try {
      const res = await fetch("/api/settings/trusted-senders");
      if (res.ok) {
        const data = await res.json();
        setTrustedSenders(data.senders || []);
      }
    } catch (err) {
      console.error("Failed to load trusted senders:", err);
    } finally {
      setIsLoadingTrustedSenders(false);
    }
  };

  useEffect(() => {
    loadTrustedSenders();
    if (typeof Intl !== "undefined") {
      try {
        setDetectedBrowserTimezone(Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC");
      } catch {}
    }
    fetch("/api/settings/timezone")
      .then((r) => r.json())
      .then((data) => {
        if (data.timezoneMode) setTimezoneMode(data.timezoneMode);
        if (data.timezone) setSelectedManualTimezone(data.timezone);
      })
      .catch(() => {});

    fetch("/api/settings/ai")
      .then((r) => r.json())
      .then((data) => {
        if (!data.error) {
          if (data.aiProxyUrl) setAiProxyUrl(data.aiProxyUrl);
          if (data.hasCustomToken) setHasCustomToken(true);
          if (data.aiModel) setAiModel(data.aiModel);
          if (data.targetLanguage) setAiTargetLanguage(data.targetLanguage);
          if (data.defaultUrl) setAiDefaultUrl(data.defaultUrl);
          if (data.defaultModel) setAiDefaultModel(data.defaultModel);
        }
      })
      .catch(() => {});
  }, []);

  const handleSaveAiSettings = async () => {
    setIsSavingAiSettings(true);
    setAiSaveError(null);
    setAiSaveSuccess(false);
    try {
      const res = await fetch("/api/settings/ai", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          aiProxyUrl: aiProxyUrl.trim(),
          aiProxyToken: aiProxyToken ? aiProxyToken.trim() : (hasCustomToken ? "__KEEP__" : ""),
          aiModel: aiModel.trim(),
          targetLanguage: aiTargetLanguage,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to save AI settings");
      setAiSaveSuccess(true);
      setHasCustomToken(Boolean(data.hasCustomToken));
      setAiProxyToken("");
      setTimeout(() => setAiSaveSuccess(false), 3500);
    } catch (err: any) {
      setAiSaveError(err.message || "Failed to save settings");
    } finally {
      setIsSavingAiSettings(false);
    }
  };

  const handleTestAiSettings = async () => {
    setIsTestingAi(true);
    setAiTestResult(null);
    try {
      const res = await fetch("/api/settings/ai/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          aiProxyUrl: aiProxyUrl.trim() || undefined,
          aiProxyToken: aiProxyToken ? aiProxyToken.trim() : (hasCustomToken ? "__KEEP__" : undefined),
          aiModel: aiModel.trim() || undefined,
          targetLanguage: aiTargetLanguage,
        }),
      });
      const data = await res.json();
      setAiTestResult(data);
    } catch (err: any) {
      setAiTestResult({ success: false, error: err.message || "Test request failed" });
    } finally {
      setIsTestingAi(false);
    }
  };

  const handleSaveTimezone = async () => {
    setIsSavingTimezone(true);
    setTimezoneSaveSuccess(false);
    try {
      const res = await fetch("/api/settings/timezone", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          timezoneMode,
          timezone: selectedManualTimezone,
        }),
      });
      if (!res.ok) throw new Error("Failed to save timezone");
      setTimezoneSaveSuccess(true);
      setTimeout(() => setTimezoneSaveSuccess(false), 3000);
    } catch (err) {
      console.error(err);
    } finally {
      setIsSavingTimezone(false);
    }
  };

  // Export & Import (JSON) State
  const [isExporting, setIsExporting] = useState<boolean>(false);
  const [isImporting, setIsImporting] = useState<boolean>(false);
  const [updateExistingOnImport, setUpdateExistingOnImport] = useState<boolean>(true);
  const [importError, setImportError] = useState<string | null>(null);
  const [importSummary, setImportSummary] = useState<{
    total: number;
    created: number;
    updated: number;
    skipped: number;
    duplicatesAvoided: number;
    errors: Array<{ email: string; error: string }>;
  } | null>(null);
  const [selectedImportFile, setSelectedImportFile] = useState<{
    filename: string;
    rawText: string;
    parsedAccounts: any[];
    newCount: number;
    existingCount: number;
  } | null>(null);
  const fileInputRef = React.useRef<HTMLInputElement>(null);

  const handleExportJson = async () => {
    setIsExporting(true);
    setImportError(null);
    try {
      const res = await fetch("/api/accounts/export");
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || "Failed to export accounts");
      }
      const blob = await res.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `omnimail-accounts-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      document.body.removeChild(a);
    } catch (err: any) {
      setImportError(err.message || "Export failed");
    } finally {
      setIsExporting(false);
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setImportError(null);
    setImportSummary(null);

    const reader = new FileReader();
    reader.onload = (event) => {
      try {
        const text = event.target?.result as string;
        const parsed = JSON.parse(text);
        let list: any[] = [];
        if (Array.isArray(parsed)) {
          list = parsed;
        } else if (Array.isArray(parsed?.accounts)) {
          list = parsed.accounts;
        } else if (Array.isArray(parsed?.mailAccounts)) {
          list = parsed.mailAccounts;
        } else {
          throw new Error("Invalid file format: JSON must contain an 'accounts' array.");
        }

        if (list.length === 0) {
          throw new Error("No accounts found in selected JSON file.");
        }

        const existingSet = new Set(accounts.map((a) => a.emailAddress.toLowerCase().trim()));
        let newCount = 0;
        let existingCount = 0;
        const seenInFile = new Set<string>();

        for (const item of list) {
          const email = String(item.emailAddress || item.email || "").toLowerCase().trim();
          if (!email || seenInFile.has(email)) continue;
          seenInFile.add(email);
          if (existingSet.has(email)) {
            existingCount++;
          } else {
            newCount++;
          }
        }

        setSelectedImportFile({
          filename: file.name,
          rawText: text,
          parsedAccounts: list,
          newCount,
          existingCount,
        });
        setActiveTab("backup");
      } catch (err: any) {
        setImportError(err.message || "Failed to parse JSON file");
        setSelectedImportFile(null);
      } finally {
        if (fileInputRef.current) {
          fileInputRef.current.value = "";
        }
      }
    };
    reader.readAsText(file);
  };

  const handleExecuteImport = async () => {
    if (!selectedImportFile) return;
    setIsImporting(true);
    setImportError(null);
    setImportSummary(null);

    try {
      const payload = JSON.parse(selectedImportFile.rawText);
      const res = await fetch("/api/accounts/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...payload,
          updateExisting: updateExistingOnImport,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Failed to import accounts");
      }

      setImportSummary(data.summary);
      setSelectedImportFile(null);
      onRefresh();
    } catch (err: any) {
      setImportError(err.message || "Import execution failed");
    } finally {
      setIsImporting(false);
    }
  };

  useEffect(() => {
    if (activeTab === "images") {
      loadTrustedSenders();
    }
  }, [activeTab]);

  const handleAddTrustedSender = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newSenderInput.trim()) return;
    setIsAddingSender(true);
    setTrustedSenderError(null);
    setTrustedSenderSuccess(null);

    try {
      const res = await fetch("/api/settings/trusted-senders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: newSenderInput.trim() }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Failed to add sender");
      }
      setTrustedSenderSuccess(`Added "${data.sender.email}" to trusted senders`);
      setNewSenderInput("");
      await loadTrustedSenders();
      onRefresh();
    } catch (err: any) {
      setTrustedSenderError(err.message || "Failed to add sender");
    } finally {
      setIsAddingSender(false);
    }
  };

  const handleDeleteTrustedSender = async (id: string, email: string) => {
    try {
      const res = await fetch(`/api/settings/trusted-senders?id=${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
      if (res.ok) {
        setTrustedSenders((prev) => prev.filter((s) => s.id !== id));
        onRefresh();
      }
    } catch (err) {
      console.error("Failed to delete trusted sender:", err);
    }
  };

  const filteredTrustedSenders = trustedSenders.filter((s) =>
    s.email.toLowerCase().includes(senderSearchFilter.toLowerCase().trim())
  );
  const [accountTestResults, setAccountTestResults] = useState<Record<string, {
    success: boolean;
    imap: { ok: boolean; error?: string | null };
    smtp: { ok: boolean; error?: string | null };
  }>>({});
  const [isTesting, setIsTesting] = useState<boolean>(false);
  const [testResult, setTestResult] = useState<{
    success: boolean;
    imap: { ok: boolean; error?: string | null };
    smtp: { ok: boolean; error?: string | null };
  } | null>(null);

  // Notification & Audio States
  const [notifPermission, setNotifPermission] = useState<NotificationPermission>(() => {
    return typeof window !== "undefined" && "Notification" in window ? Notification.permission : "default";
  });
  const [soundEnabled, setSoundEnabled] = useState<boolean>(() => {
    return typeof window !== "undefined" ? localStorage.getItem("omnimail_sound_enabled") !== "false" : true;
  });
  const [previewEnabled, setPreviewEnabled] = useState<boolean>(() => {
    return typeof window !== "undefined" ? localStorage.getItem("omnimail_preview_enabled") !== "false" : true;
  });
  const [testSent, setTestSent] = useState<boolean>(false);
  const [selectedPreset, setSelectedPreset] = useState<string | null>(null);

  // New Account Form
  const [label, setLabel] = useState<string>("");
  const [emailAddress, setEmailAddress] = useState<string>("");
  const [imapHost, setImapHost] = useState<string>("");
  const [imapPort, setImapPort] = useState<number>(993);
  const [imapSecure, setImapSecure] = useState<boolean>(true);
  const [imapUser, setImapUser] = useState<string>("");
  const [imapPassword, setImapPassword] = useState<string>("");

  const [smtpHost, setSmtpHost] = useState<string>("");
  const [smtpPort, setSmtpPort] = useState<number>(587);
  const [smtpSecure, setSmtpSecure] = useState<boolean>(false);
  const [smtpUser, setSmtpUser] = useState<string>("");
  const [smtpPassword, setSmtpPassword] = useState<string>("");

  const [includeCaldav, setIncludeCaldav] = useState<boolean>(false);
  const [caldavUrl, setCaldavUrl] = useState<string>("");
  const [caldavUser, setCaldavUser] = useState<string>("");
  const [caldavPassword, setCaldavPassword] = useState<string>("");

  const [userModifiedImapUser, setUserModifiedImapUser] = useState<boolean>(false);
  const [userModifiedSmtpUser, setUserModifiedSmtpUser] = useState<boolean>(false);
  const [userModifiedLabel, setUserModifiedLabel] = useState<boolean>(false);

  // Sync Parameters Form State
  const [syncActive, setSyncActive] = useState<boolean>(true);
  const [calendarSyncActive, setCalendarSyncActive] = useState<boolean>(true);
  const [syncIntervalMinutes, setSyncIntervalMinutes] = useState<number>(5);
  const [enableIdle, setEnableIdle] = useState<boolean>(true);
  const [syncMaxMessages, setSyncMaxMessages] = useState<number>(100);
  const [syncFolderScope, setSyncFolderScope] = useState<string>("all");
  const [caldavSyncIntervalMinutes, setCaldavSyncIntervalMinutes] = useState<number>(15);

  const [savingSyncAccId, setSavingSyncAccId] = useState<string | null>(null);
  const [syncSavedMessage, setSyncSavedMessage] = useState<Record<string, boolean>>({});
  const [accountSyncConfigs, setAccountSyncConfigs] = useState<Record<string, {
    syncActive: boolean;
    calendarSyncActive: boolean;
    syncIntervalMinutes: number;
    enableIdle: boolean;
    syncMaxMessages: number;
    syncFolderScope: string;
    caldavSyncIntervalMinutes: number;
  }>>({});

  useEffect(() => {
    const initialConfigs: Record<string, any> = {};
    for (const acc of accounts) {
      initialConfigs[acc.id] = {
        syncActive: acc.syncActive ?? true,
        calendarSyncActive: acc.calendarSyncActive ?? true,
        syncIntervalMinutes: acc.syncIntervalMinutes ?? 5,
        enableIdle: acc.enableIdle ?? true,
        syncMaxMessages: acc.syncMaxMessages ?? 100,
        syncFolderScope: acc.syncFolderScope ?? "all",
        caldavSyncIntervalMinutes: acc.caldavSyncIntervalMinutes ?? 15,
      };
    }
    setAccountSyncConfigs(initialConfigs);
  }, [accounts]);

  const handleSaveSyncConfig = async (accId: string) => {
    const cfg = accountSyncConfigs[accId];
    if (!cfg) return;
    setSavingSyncAccId(accId);
    const acc = accounts.find((a) => a.id === accId);
    const wasActive = acc?.syncActive ?? true;
    try {
      const ok = await runAction({
        label: "Save sync settings",
        accountId: accId,
        success:
          wasActive !== cfg.syncActive
            ? cfg.syncActive
              ? `Sync enabled for ${acc?.emailAddress ?? "account"}`
              : `Sync disabled for ${acc?.emailAddress ?? "account"}`
            : "Sync settings saved",
        successDescription: () =>
          wasActive && !cfg.syncActive
            ? "No new mail, counts or notifications from it. Its stored mail stays available under the account."
            : undefined,
        run: () =>
          apiJson(`/api/accounts/${accId}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(cfg),
          }),
      });
      if (ok !== undefined) {
        setSyncSavedMessage((prev) => ({ ...prev, [accId]: true }));
        setTimeout(() => {
          setSyncSavedMessage((prev) => ({ ...prev, [accId]: false }));
        }, 3000);
        onRefresh();
      }
    } finally {
      setSavingSyncAccId(null);
    }
  };

  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const resetForm = () => {
    setEditingAccountId(null);
    setSelectedPreset(null);
    setLabel("");
    setEmailAddress("");
    setImapHost("");
    setImapPort(993);
    setImapSecure(true);
    setImapUser("");
    setImapPassword("");
    setSmtpHost("");
    setSmtpPort(587);
    setSmtpSecure(false);
    setSmtpUser("");
    setSmtpPassword("");
    setIncludeCaldav(false);
    setCaldavUrl("");
    setCaldavUser("");
    setCaldavPassword("");
    setSyncActive(true);
    setCalendarSyncActive(true);
    setSyncIntervalMinutes(5);
    setEnableIdle(true);
    setSyncMaxMessages(100);
    setSyncFolderScope("all");
    setCaldavSyncIntervalMinutes(15);
    setTestResult(null);
    setErrorMsg(null);
    setUserModifiedImapUser(false);
    setUserModifiedSmtpUser(false);
    setUserModifiedLabel(false);
  };

  const handleEditAccount = (acc: Account) => {
    setEditingAccountId(acc.id);
    setUserModifiedImapUser(true);
    setUserModifiedSmtpUser(true);
    setUserModifiedLabel(true);
    setLabel(acc.label || "");
    setEmailAddress(acc.emailAddress || "");
    setImapHost(acc.imapHost || "");
    setImapPort(acc.imapPort || 993);
    setImapSecure(acc.imapSecure ?? true);
    setImapUser(acc.imapUser || acc.emailAddress || "");
    setImapPassword("");
    setSmtpHost(acc.smtpHost || "");
    setSmtpPort(acc.smtpPort || 465);
    setSmtpSecure(acc.smtpSecure ?? true);
    setSmtpUser(acc.smtpUser || acc.emailAddress || "");
    setSmtpPassword("");
    setIncludeCaldav(Boolean(acc.caldavUrl));
    setCaldavUrl(acc.caldavUrl || "");
    setCaldavUser(acc.caldavUser || acc.emailAddress || "");
    setCaldavPassword("");
    setSyncActive(acc.syncActive ?? true);
    setCalendarSyncActive(acc.calendarSyncActive ?? true);
    setSyncIntervalMinutes(acc.syncIntervalMinutes ?? 5);
    setEnableIdle(acc.enableIdle ?? true);
    setSyncMaxMessages(acc.syncMaxMessages ?? 100);
    setSyncFolderScope(acc.syncFolderScope ?? "all");
    setCaldavSyncIntervalMinutes(acc.caldavSyncIntervalMinutes ?? 15);
    setImapSecure(acc.imapSecure ?? true);
    setImapUser(acc.imapUser || acc.emailAddress || "");
    setImapPassword("");
    setSmtpHost(acc.smtpHost || "");
    setSmtpPort(acc.smtpPort || 465);
    setSmtpSecure(acc.smtpSecure ?? true);
    setSmtpUser(acc.smtpUser || acc.emailAddress || "");
    setSmtpPassword("");
    setIncludeCaldav(Boolean(acc.caldavUrl));
    setCaldavUrl(acc.caldavUrl || "");
    setCaldavUser(acc.caldavUser || acc.emailAddress || "");
    setCaldavPassword("");
    setTestResult(null);
    setErrorMsg(null);
    setTestResult(null);
    setErrorMsg(null);

    const email = (acc.emailAddress || "").toLowerCase();
    const host = (acc.imapHost || "").toLowerCase();

    if (host.includes("gmail.com") || email.includes("@gmail.com") || email.includes("@googlemail.com")) {
      setSelectedPreset("gmail");
    } else if (host.includes("purelymail.com") || email.includes("@purelymail.com")) {
      setSelectedPreset("purelymail");
    } else if (host.includes("fastmail.com") || email.includes("@fastmail")) {
      setSelectedPreset("fastmail");
    } else if (host.includes("mail.me.com") || email.includes("@icloud.com") || email.includes("@me.com") || email.includes("@mac.com")) {
      setSelectedPreset("icloud");
    } else if (host.includes("office365.com") || host.includes("outlook.com") || email.includes("@outlook.") || email.includes("@hotmail.") || email.includes("@live.")) {
      setSelectedPreset("outlook");
    } else if (host.includes("yahoo.com") || host.includes("aol.com") || email.includes("@yahoo.") || email.includes("@aol.")) {
      setSelectedPreset("yahoo");
    } else if (host.includes("zoho") || email.includes("@zoho.")) {
      setSelectedPreset("zoho");
    } else if (host.includes("mailbox.org") || email.includes("@mailbox.org")) {
      setSelectedPreset("mailbox");
    } else if (host.includes("posteo") || email.includes("@posteo.")) {
      setSelectedPreset("posteo");
    } else if (host.includes("gmx") || host.includes("web.de") || email.includes("@gmx.") || email.includes("@web.de")) {
      setSelectedPreset("gmx");
    } else if (acc.caldavUrl?.includes("remote.php/dav")) {
      setSelectedPreset("nextcloud");
    } else {
      setSelectedPreset("custom");
    }
    setActiveTab("add");
  };

  const detectPresetFromEmail = (email: string) => {
    const e = email.toLowerCase().trim();
    if (e.endsWith("@gmail.com") || e.endsWith("@googlemail.com")) return "gmail";
    if (e.endsWith("@icloud.com") || e.endsWith("@me.com") || e.endsWith("@mac.com")) return "icloud";
    if (e.endsWith("@outlook.com") || e.endsWith("@hotmail.com") || e.endsWith("@live.com") || e.endsWith("@msn.com")) return "outlook";
    if (e.endsWith("@yahoo.com") || e.endsWith("@ymail.com") || e.endsWith("@rocketmail.com") || e.endsWith("@myyahoo.com") || e.endsWith("@aol.com")) return "yahoo";
    if (e.endsWith("@fastmail.com") || e.endsWith("@fastmail.fm")) return "fastmail";
    if (e.endsWith("@purelymail.com")) return "purelymail";
    if (e.endsWith("@zoho.com") || e.endsWith("@zoho.eu")) return "zoho";
    if (e.endsWith("@mailbox.org")) return "mailbox";
    if (e.endsWith("@posteo.de") || e.endsWith("@posteo.net")) return "posteo";
    if (e.endsWith("@gmx.net") || e.endsWith("@gmx.de") || e.endsWith("@gmx.com") || e.endsWith("@web.de")) return "gmx";
    return null;
  };

  const handleManualSync = async (accId: string) => {
    setSyncingAccountId(accId);
    try {
      await runAction({
        label: "Sync account",
        loading: "Syncing…",
        accountId: accId,
        run: async () => {
          const data = await postJson<{ results?: Array<{ pending?: boolean; mail?: { success?: boolean; error?: string; newCount?: number } | null }> }>(
            "/api/sync",
            { accountId: accId },
          );
          const r = data.results?.[0];
          if (!r) throw new Error("Sync is disabled for this account");
          if (r.mail && r.mail.success === false) throw new Error(r.mail.error || "Sync failed");
          return r;
        },
        success: (r) => {
          if (r.pending) return "Still syncing. New mail appears as it arrives.";
          const n = r.mail?.newCount ?? 0;
          return n > 0 ? `Synced · ${n} new message${n === 1 ? "" : "s"}` : "Mail is up to date";
        },
      });
      onRefresh();
    } finally {
      setSyncingAccountId(null);
    }
  };

  const handleQuickToggle = async (
    accId: string,
    patch: { syncActive?: boolean; calendarSyncActive?: boolean }
  ) => {
    setTogglingAccountId(accId);
    try {
      const res = await fetch(`/api/accounts/${accId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      if (res.ok) {
        onRefresh();
      }
    } catch (err) {
      console.error("Failed to toggle account setting:", err);
    } finally {
      setTogglingAccountId(null);
    }
  };

  const handleTestAccount = async (accId: string) => {
    setTestingAccountId(accId);
    try {
      const res = await fetch("/api/accounts/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ accountId: accId }),
      });
      const data = await res.json();
      setAccountTestResults((prev) => ({ ...prev, [accId]: data }));
    } catch (err: any) {
      setAccountTestResults((prev) => ({
        ...prev,
        [accId]: {
          success: false,
          imap: { ok: false, error: err.message },
          smtp: { ok: false, error: err.message },
        },
      }));
    } finally {
      setTestingAccountId(null);
    }
  };

  // Preset quick fill with full CalDAV support for popular providers
  const applyPreset = (preset: string, emailForContext?: string) => {
    setSelectedPreset(preset);
    const email = (emailForContext || emailAddress || "").trim();
    const emailLower = email.toLowerCase();

    if (preset === "fastmail") {
      setImapHost("imap.fastmail.com");
      setImapPort(993);
      setImapSecure(true);
      setSmtpHost("smtp.fastmail.com");
      setSmtpPort(465);
      setSmtpSecure(true);
      setCaldavUrl("https://caldav.fastmail.com/dav/");
      setIncludeCaldav(true);
    } else if (preset === "purelymail") {
      setImapHost("imap.purelymail.com");
      setImapPort(993);
      setImapSecure(true);
      setSmtpHost("smtp.purelymail.com");
      setSmtpPort(587);
      setSmtpSecure(false);
      setCaldavUrl("https://purelymail.com/dav/");
      setIncludeCaldav(true);
    } else if (preset === "gmail") {
      setImapHost("imap.gmail.com");
      setImapPort(993);
      setImapSecure(true);
      setSmtpHost("smtp.gmail.com");
      setSmtpPort(587);
      setSmtpSecure(false);
      setCaldavUrl(""); // Google direct CalDAV with App Password
      setIncludeCaldav(true);
    } else if (preset === "icloud") {
      setImapHost("imap.mail.me.com");
      setImapPort(993);
      setImapSecure(true);
      setSmtpHost("smtp.mail.me.com");
      setSmtpPort(587);
      setSmtpSecure(false);
      setCaldavUrl("https://caldav.icloud.com/");
      setIncludeCaldav(true);
    } else if (preset === "outlook") {
      setImapHost("outlook.office365.com");
      setImapPort(993);
      setImapSecure(true);
      setSmtpHost("smtp.office365.com");
      setSmtpPort(587);
      setSmtpSecure(false);
      setCaldavUrl(""); // Supports published ICS / Webcal link
      setIncludeCaldav(true);
    } else if (preset === "yahoo") {
      setImapHost("imap.mail.yahoo.com");
      setImapPort(993);
      setImapSecure(true);
      setSmtpHost("smtp.mail.yahoo.com");
      setSmtpPort(465);
      setSmtpSecure(true);
      setCaldavUrl("https://caldav.calendar.yahoo.com/");
      setIncludeCaldav(true);
    } else if (preset === "zoho") {
      const isEu = emailLower.endsWith(".eu");
      setImapHost(isEu ? "imap.zoho.eu" : "imap.zoho.com");
      setImapPort(993);
      setImapSecure(true);
      setSmtpHost(isEu ? "smtp.zoho.eu" : "smtp.zoho.com");
      setSmtpPort(465);
      setSmtpSecure(true);
      setCaldavUrl(isEu ? "https://calendar.zoho.eu/" : "https://calendar.zoho.com/");
      setIncludeCaldav(true);
    } else if (preset === "mailbox") {
      setImapHost("imap.mailbox.org");
      setImapPort(993);
      setImapSecure(true);
      setSmtpHost("smtp.mailbox.org");
      setSmtpPort(465);
      setSmtpSecure(true);
      setCaldavUrl("https://dav.mailbox.org/caldav/");
      setIncludeCaldav(true);
    } else if (preset === "posteo") {
      setImapHost("posteo.de");
      setImapPort(993);
      setImapSecure(true);
      setSmtpHost("posteo.de");
      setSmtpPort(465);
      setSmtpSecure(true);
      setCaldavUrl("https://posteo.de:8443/");
      setIncludeCaldav(true);
    } else if (preset === "gmx") {
      const isWebDe = emailLower.endsWith("@web.de");
      setImapHost(isWebDe ? "imap.web.de" : "imap.gmx.net");
      setImapPort(993);
      setImapSecure(true);
      setSmtpHost(isWebDe ? "smtp.web.de" : "mail.gmx.net");
      setSmtpPort(587);
      setSmtpSecure(false);
      const user = email || "user@example.com";
      setCaldavUrl(isWebDe ? `https://caldav.web.de/begenda/dav/users/${encodeURIComponent(user)}/` : `https://caldav.gmx.net/begenda/dav/users/${encodeURIComponent(user)}/`);
      setIncludeCaldav(true);
    } else if (preset === "nextcloud") {
      setCaldavUrl("https://your-domain.com/remote.php/dav/");
      setIncludeCaldav(true);
    } else if (preset === "custom") {
      setIncludeCaldav(true);
    }
  };

  const handleTestConnection = async () => {
    if (!imapPassword) {
      setErrorMsg("Please enter account password above to test live authentication.");
      return;
    }
    setIsTesting(true);
    setTestResult(null);
    setErrorMsg(null);

    try {
      const res = await fetch("/api/accounts/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          imapHost,
          imapPort,
          imapSecure,
          imapUser: imapUser || emailAddress,
          imapPassword,
          smtpHost,
          smtpPort,
          smtpSecure,
          smtpUser: smtpUser || emailAddress,
          smtpPassword: smtpPassword || imapPassword,
        }),
      });

      const data = await res.json();
      setTestResult(data);
    } catch (err: any) {
      setErrorMsg("Failed to test connection: " + err.message);
    } finally {
      setIsTesting(false);
    }
  };

  const handleSaveAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSaving(true);
    setErrorMsg(null);

    try {
      if (editingAccountId) {
        // Edit mode - PATCH
        const updatePayload: any = {
          label: label || emailAddress,
          emailAddress,
          imapHost,
          imapPort: Number(imapPort),
          imapSecure: Boolean(imapSecure),
          imapUser: imapUser || emailAddress,
          smtpHost,
          smtpPort: Number(smtpPort),
          smtpSecure: Boolean(smtpSecure),
          smtpUser: smtpUser || emailAddress,
          caldavUrl: includeCaldav ? (caldavUrl || null) : null,
          caldavUser: includeCaldav ? (caldavUser || emailAddress) : null,
          syncActive,
          calendarSyncActive,
          syncIntervalMinutes: Number(syncIntervalMinutes),
          enableIdle: Boolean(enableIdle),
          syncMaxMessages: Number(syncMaxMessages),
          syncFolderScope: String(syncFolderScope),
          caldavSyncIntervalMinutes: Number(caldavSyncIntervalMinutes),
        };

        if (imapPassword) updatePayload.imapPassword = imapPassword;
        if (smtpPassword) updatePayload.smtpPassword = smtpPassword;
        if (includeCaldav && caldavPassword) updatePayload.caldavPassword = caldavPassword;

        const res = await fetch(`/api/accounts/${editingAccountId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(updatePayload),
        });

        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.error || "Failed to update account");
        }
        toast.success("Account saved", { description: emailAddress });
      } else {
        // Create mode - POST
        const res = await fetch("/api/accounts", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            label: label || emailAddress,
            emailAddress,
            imapHost,
            imapPort: Number(imapPort),
            imapSecure: Boolean(imapSecure),
            imapUser: imapUser || emailAddress,
            imapPassword,
            smtpHost,
            smtpPort: Number(smtpPort),
            smtpSecure: Boolean(smtpSecure),
            smtpUser: smtpUser || emailAddress,
            smtpPassword: smtpPassword || imapPassword,
            caldavUrl: includeCaldav ? caldavUrl : undefined,
            caldavUser: includeCaldav ? (caldavUser || emailAddress) : undefined,
            caldavPassword: includeCaldav ? (caldavPassword || imapPassword) : undefined,
            syncActive,
            calendarSyncActive,
            syncIntervalMinutes: Number(syncIntervalMinutes),
            enableIdle: Boolean(enableIdle),
            syncMaxMessages: Number(syncMaxMessages),
            syncFolderScope: String(syncFolderScope),
            caldavSyncIntervalMinutes: Number(caldavSyncIntervalMinutes),
          }),
        });

        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.error || "Failed to add account");
        }
        toast.success("Account added", { description: `${emailAddress} · first sync started` });
      }

      resetForm();
      onRefresh();
      setActiveTab("list");
    } catch (err: any) {
      setErrorMsg(err.message || "Failed to save account");
      toast.error("Could not save account", { description: err.message || "Failed to save account" });
    } finally {
      setIsSaving(false);
    }
  };

  const handleDeleteAccount = async (id: string, email: string) => {
    if (!confirm(`Are you sure you want to remove account ${email}? All cached emails will be removed.`)) {
      return;
    }

    const ok = await runAction({
      label: `Remove ${email}`,
      success: `Removed ${email}`,
      run: () => apiJson(`/api/accounts/${id}`, { method: "DELETE" }),
    });
    if (ok !== undefined) onRefresh();
  };

  const handleRequestPermission = async () => {
    if (typeof window === "undefined" || !("Notification" in window)) return;
    try {
      const perm = await Notification.requestPermission();
      setNotifPermission(perm);
      if (perm === "granted") {
        new Notification("OmniMail Notifications Active", {
          body: "Desktop alerts will notify you instantly when new emails arrive.",
          icon: "/icon.svg",
        });
        if (soundEnabled) {
          playChime();
        }
      }
    } catch (e) {
      console.error(e);
    }
  };

  const handleSendTestNotification = () => {
    if (typeof window === "undefined" || !("Notification" in window)) return;
    if (Notification.permission !== "granted") {
      handleRequestPermission();
      return;
    }
    try {
      new Notification("OmniMail Test Notification", {
        body: previewEnabled
          ? "Desktop notifications and audio alerts are verified and working!"
          : "New email received in OmniMail.",
        icon: "/icon.svg",
      });
      if (soundEnabled) {
        playChime();
      }
      setTestSent(true);
      setTimeout(() => setTestSent(false), 3000);
    } catch (e) {
      console.error("Test notification error:", e);
    }
  };

  const toggleSound = () => {
    const next = !soundEnabled;
    setSoundEnabled(next);
    localStorage.setItem("omnimail_sound_enabled", String(next));
    if (next) playChime();
  };

  const togglePreview = () => {
    const next = !previewEnabled;
    setPreviewEnabled(next);
    localStorage.setItem("omnimail_preview_enabled", String(next));
  };

  return (
    <div data-modal className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
      <div className="bg-white rounded-xl shadow-2xl border border-slate-200 max-w-3xl w-full max-h-[90vh] flex flex-col overflow-hidden animate-in fade-in-50 zoom-in-95">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 bg-slate-900 text-white">
          <div className="flex items-center gap-2">
            <Mail className="w-5 h-5 text-blue-400" />
            <h3 className="text-base font-bold">Settings</h3>
          </div>
          <button onClick={onClose} className="text-slate-400 hover:text-white transition-colors">
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Tab Switcher */}
        <div className="flex shrink-0 whitespace-nowrap border-b border-slate-200 bg-slate-50 px-6 pt-2 overflow-x-auto scrollbar-none">
          <button
            onClick={() => setActiveTab("preferences")}
            className={`shrink-0 whitespace-nowrap pb-2.5 px-4 text-xs font-semibold border-b-2 transition-colors ${
              activeTab === "preferences"
                ? "border-blue-600 text-blue-600"
                : "border-transparent text-slate-500 hover:text-slate-800"
            }`}
          >
            Preferences
          </button>
          {([["rules", "Rules & blocked"], ["vacation", "Vacation reply"]] as const).map(([tab, label]) => (
            <button
              key={tab}
              onClick={() => setActiveTab(tab)}
              className={`shrink-0 whitespace-nowrap pb-2.5 px-4 text-xs font-semibold border-b-2 transition-colors ${
                activeTab === tab
                  ? "border-blue-600 text-blue-600"
                  : "border-transparent text-slate-500 hover:text-slate-800"
              }`}
            >
              {label}
            </button>
          ))}
          <button
            onClick={() => {
              resetForm();
              setActiveTab("list");
            }}
            className={`shrink-0 whitespace-nowrap pb-2.5 px-4 text-xs font-semibold border-b-2 transition-colors ${
              activeTab === "list"
                ? "border-blue-600 text-blue-600"
                : "border-transparent text-slate-500 hover:text-slate-800"
            }`}
          >
            Connected Accounts ({accounts.length})
          </button>
          <button
            onClick={() => {
              if (!editingAccountId) {
                resetForm();
              }
              setActiveTab("add");
            }}
            className={`shrink-0 whitespace-nowrap pb-2.5 px-4 text-xs font-semibold border-b-2 transition-colors flex items-center gap-1.5 ${
              activeTab === "add"
                ? "border-blue-600 text-blue-600"
                : "border-transparent text-slate-500 hover:text-slate-800"
            }`}
          >
            {editingAccountId ? (
              <>
                <Pencil className="w-3.5 h-3.5" />
                <span>Edit Account</span>
              </>
            ) : (
              <>
                <Plus className="w-3.5 h-3.5" />
                <span>Add Account</span>
              </>
            )}
          </button>
          <button
            onClick={() => {
              setActiveTab("sync");
            }}
            className={`shrink-0 whitespace-nowrap pb-2.5 px-4 text-xs font-semibold border-b-2 transition-colors flex items-center gap-1.5 ${
              activeTab === "sync"
                ? "border-blue-600 text-blue-600"
                : "border-transparent text-slate-500 hover:text-slate-800"
            }`}
          >
            <Sliders className="w-3.5 h-3.5" />
            <span>Sync & Engine</span>
          </button>
          <button
            onClick={() => {
              resetForm();
              setActiveTab("notifications");
            }}
            className={`shrink-0 whitespace-nowrap pb-2.5 px-4 text-xs font-semibold border-b-2 transition-colors flex items-center gap-1.5 ${
              activeTab === "notifications"
                ? "border-blue-600 text-blue-600"
                : "border-transparent text-slate-500 hover:text-slate-800"
            }`}
          >
            <Bell className="w-3.5 h-3.5" />
            <span>Notifications & Sound</span>
          </button>
          <button
            onClick={() => {
              resetForm();
              setActiveTab("images");
            }}
            className={`shrink-0 whitespace-nowrap pb-2.5 px-4 text-xs font-semibold border-b-2 transition-colors flex items-center gap-1.5 ${
              activeTab === "images"
                ? "border-blue-600 text-blue-600"
                : "border-transparent text-slate-500 hover:text-slate-800"
            }`}
          >
            <ShieldCheck className="w-3.5 h-3.5" />
            <span>Remote Images</span>
            {trustedSenders.length > 0 && (
              <span className="px-1.5 py-0.5 bg-slate-200 text-slate-700 rounded-full text-[10px] font-bold">
                {trustedSenders.length}
              </span>
            )}
          </button>
          <button
            onClick={() => {
              resetForm();
              setActiveTab("timezone");
            }}
            className={`shrink-0 whitespace-nowrap pb-2.5 px-4 text-xs font-semibold border-b-2 transition-colors flex items-center gap-1.5 ${
              activeTab === "timezone"
                ? "border-blue-600 text-blue-600"
                : "border-transparent text-slate-500 hover:text-slate-800"
            }`}
          >
            <Globe className="w-3.5 h-3.5" />
            <span>Timezone</span>
          </button>
          <button
            onClick={() => {
              resetForm();
              setActiveTab("ai");
            }}
            className={`shrink-0 whitespace-nowrap pb-2.5 px-4 text-xs font-semibold border-b-2 transition-colors flex items-center gap-1.5 ${
              activeTab === "ai"
                ? "border-blue-600 text-blue-600"
                : "border-transparent text-slate-500 hover:text-slate-800"
            }`}
          >
            <Languages className="w-3.5 h-3.5" />
            <span>AI Translation</span>
          </button>
          <button
            onClick={() => {
              resetForm();
              setActiveTab("backup");
            }}
            className={`shrink-0 whitespace-nowrap pb-2.5 px-4 text-xs font-semibold border-b-2 transition-colors flex items-center gap-1.5 ${
              activeTab === "backup"
                ? "border-blue-600 text-blue-600"
                : "border-transparent text-slate-500 hover:text-slate-800"
            }`}
          >
            <FileJson className="w-3.5 h-3.5" />
            <span>Export & Import</span>
          </button>
          <button
            onClick={() => {
              resetForm();
              setActiveTab("activity");
            }}
            className={`shrink-0 whitespace-nowrap pb-2.5 px-4 text-xs font-semibold border-b-2 transition-colors flex items-center gap-1.5 ${
              activeTab === "activity"
                ? "border-blue-600 text-blue-600"
                : "border-transparent text-slate-500 hover:text-slate-800"
            }`}
          >
            <Activity className="w-3.5 h-3.5" />
            <span>Activity</span>
          </button>
          <button
            onClick={() => {
              resetForm();
              setShowDeleteConfirm(false);
              setDeleteConfirmText("");
              setDeleteAccountError(null);
              setActiveTab("account");
            }}
            className={`shrink-0 whitespace-nowrap pb-2.5 px-4 text-xs font-semibold border-b-2 transition-colors flex items-center gap-1.5 ${
              activeTab === "account"
                ? "border-rose-600 text-rose-600"
                : "border-transparent text-slate-500 hover:text-slate-800"
            }`}
          >
            <UserX className="w-3.5 h-3.5" />
            <span>Account</span>
          </button>
        </div>

        {/* Content Area */}
        <div className="flex-1 overflow-y-auto p-4 md:p-6">
          {activeTab === "preferences" && (
            <PreferencesPanel
              preferences={preferences}
              onChange={onPreferencesChange}
              accounts={accounts}
              onAccountsChanged={onRefresh}
            />
          )}
          {activeTab === "rules" && (
            <RulesPanel accounts={accounts} folders={folders} draft={ruleDraft} onMailChanged={onMailChanged} />
          )}
          {activeTab === "vacation" && <VacationPanel accounts={accounts} />}
          {activeTab === "list" && (
            <div className="space-y-3">
              {accounts.length === 0 ? (
                <div className="text-center py-12">
                  <Server className="w-12 h-12 text-slate-300 mx-auto mb-3" />
                  <h4 className="text-sm font-semibold text-slate-700">No accounts connected</h4>
                  <p className="text-xs text-slate-500 mt-1 max-w-sm mx-auto">
                    Connect an IMAP/SMTP mail server or CalDAV calendar to start aggregating your messages and events.
                  </p>
                  <div className="flex flex-wrap items-center justify-center gap-3 mt-4">
                    <button
                      onClick={() => {
                        resetForm();
                        setActiveTab("add");
                      }}
                      className="px-4 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg shadow-sm"
                    >
                      Add your first account
                    </button>
                    <button
                      onClick={() => {
                        resetForm();
                        setActiveTab("backup");
                      }}
                      className="px-4 py-2 text-xs font-semibold text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-lg shadow-xs flex items-center gap-1.5"
                    >
                      <Upload className="w-3.5 h-3.5" />
                      <span>Import from JSON</span>
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 p-3 bg-slate-50 border border-slate-200 rounded-xl mb-3 shadow-2xs">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <FileJson className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                        <span className="text-xs font-bold text-slate-800">JSON Settings & Backup</span>
                      </div>
                      <p className="text-[11px] text-slate-500 mt-0.5">
                        Export all accounts with credentials or import from a backup (avoids duplicates).
                      </p>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={handleExportJson}
                        disabled={isExporting}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-700 bg-white hover:bg-slate-100 border border-slate-200 rounded-lg shadow-2xs transition-colors disabled:opacity-50"
                        title="Download all accounts and credentials in JSON"
                      >
                        {isExporting ? <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-600" /> : <Download className="w-3.5 h-3.5 text-blue-600" />}
                        <span>Export JSON</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => fileInputRef.current?.click()}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-lg shadow-2xs transition-colors"
                        title="Import accounts from JSON backup"
                      >
                        <Upload className="w-3.5 h-3.5 text-blue-600" />
                        <span>Import JSON</span>
                      </button>
                    </div>
                  </div>
                  {accounts.map((acc) => {
                    const isAccountActive = acc.syncActive !== false;
                    const isCalendarActive = acc.calendarSyncActive !== false;
                    const isToggling = togglingAccountId === acc.id;
                    return (
                  <div
                    key={acc.id}
                    className={`p-4 border rounded-xl flex flex-col gap-2.5 transition-colors shadow-xs ${
                      isAccountActive
                        ? "border-slate-200 bg-white hover:border-slate-300"
                        : "border-slate-200/80 bg-slate-50/80 opacity-75"
                    }`}
                  >
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 min-w-0">
                      <div className="space-y-1 min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 min-w-0">
                          <span className="text-sm font-bold text-slate-900 truncate max-w-full" title={acc.label}>
                            {acc.label}
                          </span>
                          {!isAccountActive && (
                            <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-semibold bg-slate-200 text-slate-600 shrink-0">
                              Disabled
                            </span>
                          )}
                          {acc.label.trim().toLowerCase() !== acc.emailAddress.trim().toLowerCase() && (
                            <span className="text-xs text-slate-500 font-mono truncate max-w-full" title={acc.emailAddress}>
                              &lt;{acc.emailAddress}&gt;
                            </span>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500 min-w-0">
                          <span className="truncate">IMAP: {acc.imapHost}:{acc.imapPort}</span>
                          <span className="truncate">SMTP: {acc.smtpHost}:{acc.smtpPort}</span>
                          {acc.caldavUrl && (
                            <span className={`flex items-center gap-1 font-medium shrink-0 ${isAccountActive && isCalendarActive ? "text-emerald-600" : "text-slate-400"}`}>
                              <Calendar className="w-3 h-3 shrink-0" /> CalDAV{!isCalendarActive ? " (Off)" : ""}
                            </span>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-400 pt-0.5 min-w-0">
                          <span>Status: <strong className={acc.syncStatus === "error" ? "text-red-600 font-semibold" : "text-slate-600 font-medium"}>{!isAccountActive ? "disabled" : (acc.syncStatus || "idle")}</strong></span>
                          {acc.lastSyncAt && (
                            <span>· Last sync: {new Date(acc.lastSyncAt).toLocaleTimeString()}</span>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0 self-start sm:self-center">
                        <button
                          onClick={() => handleTestAccount(acc.id)}
                          disabled={testingAccountId === acc.id}
                          className="px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:text-blue-700 bg-slate-50 hover:bg-blue-50 border border-slate-200 hover:border-blue-300 rounded-lg transition-colors flex items-center gap-1.5 disabled:opacity-50 shrink-0"
                          title="Test IMAP & SMTP connection using saved credentials"
                        >
                          {testingAccountId === acc.id ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-600 shrink-0" />
                          ) : (
                            <ShieldCheck className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                          )}
                          <span>Test</span>
                        </button>
                        <button
                          onClick={() => handleManualSync(acc.id)}
                          disabled={!isAccountActive || syncingAccountId === acc.id}
                          className="p-2 text-slate-400 hover:text-blue-600 hover:bg-blue-50 rounded-lg transition-colors disabled:opacity-40 disabled:pointer-events-none shrink-0"
                          title={isAccountActive ? "Sync Account Now" : "Enable account to sync"}
                        >
                          <RefreshCw className={`w-4 h-4 shrink-0 ${syncingAccountId === acc.id ? "animate-spin text-blue-600" : ""}`} />
                        </button>
                        <button
                          onClick={() => handleEditAccount(acc)}
                          className="p-2 text-slate-400 hover:text-blue-600 hover:bg-blue-50 rounded-lg transition-colors shrink-0"
                          title="Edit Account Settings"
                        >
                          <Pencil className="w-4 h-4 shrink-0" />
                        </button>
                        <button
                          onClick={() => handleDeleteAccount(acc.id, acc.emailAddress)}
                          className="p-2 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors shrink-0"
                          title="Remove Account"
                        >
                          <Trash2 className="w-4 h-4 shrink-0" />
                        </button>
                      </div>
                    </div>

                    {/* Quick Sync Toggles */}
                    <div className="flex flex-wrap items-center gap-x-5 gap-y-2 pt-2 border-t border-slate-100 text-xs">
                      <label className="inline-flex items-center gap-2 cursor-pointer select-none">
                        <button
                          type="button"
                          role="switch"
                          aria-checked={isAccountActive}
                          aria-label={`Toggle account ${acc.label}`}
                          disabled={isToggling}
                          onClick={() => handleQuickToggle(acc.id, { syncActive: !isAccountActive })}
                          className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-1 disabled:opacity-50 ${
                            isAccountActive ? "bg-blue-600" : "bg-slate-300"
                          }`}
                        >
                          <span
                            className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow-xs transition-transform ${
                              isAccountActive ? "translate-x-4.5" : "translate-x-0.5"
                            }`}
                          />
                        </button>
                        <span className="font-medium text-slate-700">Account Enabled</span>
                        <span className="text-[11px] text-slate-400">(Emails &amp; Calendar)</span>
                      </label>

                      <label
                        className={`inline-flex items-center gap-2 select-none ${
                          isAccountActive ? "cursor-pointer" : "cursor-not-allowed opacity-50"
                        }`}
                      >
                        <button
                          type="button"
                          role="switch"
                          aria-checked={isCalendarActive}
                          aria-label={`Toggle calendar sync for ${acc.label}`}
                          disabled={isToggling || !isAccountActive}
                          onClick={() => handleQuickToggle(acc.id, { calendarSyncActive: !isCalendarActive })}
                          className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors focus:outline-none focus:ring-2 focus:ring-emerald-500 focus:ring-offset-1 disabled:opacity-50 ${
                            isAccountActive && isCalendarActive ? "bg-emerald-600" : "bg-slate-300"
                          }`}
                        >
                          <span
                            className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow-xs transition-transform ${
                              isCalendarActive ? "translate-x-4.5" : "translate-x-0.5"
                            }`}
                          />
                        </button>
                        <span className="font-medium text-slate-700">Calendar Sync</span>
                      </label>
                    </div>

                    {/* Inline Test Result */}
                    {accountTestResults[acc.id] && (
                      <div
                        className={`p-3 rounded-lg border text-xs space-y-1.5 ${
                          accountTestResults[acc.id].success
                            ? "bg-emerald-50/90 border-emerald-300"
                            : "bg-red-50/90 border-red-300"
                        }`}
                      >
                        <div
                          className={`flex items-start gap-1.5 font-bold ${
                            accountTestResults[acc.id].success ? "text-emerald-800" : "text-red-800"
                          }`}
                        >
                          {accountTestResults[acc.id].success ? (
                            <CheckCircle className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                          ) : (
                            <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                          )}
                          <span>
                            {accountTestResults[acc.id].success
                              ? "Connection Verified: IMAP & SMTP authenticated successfully"
                              : "Connection Test Failed"}
                          </span>
                        </div>

                        {!accountTestResults[acc.id].imap.ok && (
                          <div className="text-[11px] text-red-800 pl-5 font-medium leading-relaxed">
                            <strong className="font-bold">IMAP:</strong> {accountTestResults[acc.id].imap.error}
                          </div>
                        )}

                        {!accountTestResults[acc.id].smtp.ok && (
                          <div className="text-[11px] text-red-800 pl-5 font-medium leading-relaxed">
                            <strong className="font-bold">SMTP:</strong> {accountTestResults[acc.id].smtp.error}
                          </div>
                        )}

                        {!accountTestResults[acc.id].success && (
                          <div className="pt-1 pl-5">
                            <button
                              type="button"
                              onClick={() => handleEditAccount(acc)}
                              className="text-xs font-bold text-blue-700 underline hover:text-blue-900"
                            >
                              Edit account settings or update password &rarr;
                            </button>
                          </div>
                        )}
                      </div>
                    )}

                    {/* Unresolved error notice if test hasn't been explicitly run */}
                    {!accountTestResults[acc.id] && acc.lastError && (
                      <div className="p-2.5 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700 flex items-center justify-between">
                        <div className="flex items-center gap-1.5 truncate pr-2">
                          <AlertCircle className="w-3.5 h-3.5 text-red-600 shrink-0" />
                          <span className="truncate">{acc.lastError}</span>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleEditAccount(acc)}
                          className="text-[11px] font-bold text-red-800 underline hover:text-red-950 shrink-0"
                        >
                          Fix
                        </button>
                      </div>
                    )}
                  </div>
                );
                  })}
              </>
            )}
            </div>
          )}

          {activeTab === "add" && (
            /* ADD / EDIT ACCOUNT FORM */
            <form onSubmit={handleSaveAccount} className="space-y-4 text-xs">
              {editingAccountId && (
                <div className="p-3 bg-blue-50 border border-blue-200 rounded-xl text-blue-900 flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Pencil className="w-4 h-4 text-blue-600 shrink-0" />
                    <div>
                      <span className="font-bold">Editing Account:</span>{" "}
                      <span className="font-medium">{label || emailAddress}</span>
                    </div>
                  </div>
                  <span className="text-[11px] text-blue-700 bg-blue-100/90 px-2 py-0.5 rounded-full font-medium">
                    Passwords blank = keep current
                  </span>
                </div>
              )}

              {errorMsg && (
                <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-red-600 font-medium flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{errorMsg}</span>
                </div>
              )}

              {!editingAccountId && (
                <div className="p-3 bg-blue-50/70 border border-blue-200/80 rounded-xl text-blue-900 flex items-start gap-2.5">
                  <Info className="w-4 h-4 text-blue-600 shrink-0 mt-0.5" />
                  <div className="text-[11px] leading-relaxed">
                    <span className="font-bold text-blue-900">Aggregator Notice: </span>
                    OmniMail connects directly to your existing mailbox on external providers. Enter your current email address and app password/IMAP credentials to sync your mail and calendar.
                  </div>
                </div>
              )}

              {/* Provider Quick Presets */}
              <div>
                <label className="block text-slate-600 font-bold mb-1.5 uppercase tracking-wide text-[10px]">
                  Popular Services & Protocols
                </label>
                <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-6 gap-2">
                  {[
                    { id: "gmail", label: "Gmail", badge: "Google" },
                    { id: "icloud", label: "iCloud", badge: "Apple" },
                    { id: "outlook", label: "Outlook", badge: "Microsoft" },
                    { id: "yahoo", label: "Yahoo", badge: "Yahoo" },
                    { id: "fastmail", label: "Fastmail", badge: "CalDAV" },
                    { id: "purelymail", label: "Purelymail", badge: "CalDAV" },
                    { id: "zoho", label: "Zoho Mail", badge: "CalDAV" },
                    { id: "mailbox", label: "Mailbox.org", badge: "CalDAV" },
                    { id: "posteo", label: "Posteo", badge: "CalDAV" },
                    { id: "gmx", label: "GMX / Web.de", badge: "CalDAV" },
                    { id: "nextcloud", label: "Nextcloud", badge: "CalDAV" },
                    { id: "custom", label: "Custom / ICS", badge: "Manual" },
                  ].map((p) => {
                    const isSelected = selectedPreset === p.id;
                    return (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => applyPreset(p.id)}
                        className={`px-2 py-2 border rounded-lg text-center transition-all flex flex-col items-center justify-center gap-0.5 cursor-pointer ${
                          isSelected
                            ? "border-blue-600 bg-blue-50/80 text-blue-700 font-bold shadow-2xs ring-1 ring-blue-500"
                            : "border-slate-200 hover:border-blue-400 text-slate-700 hover:bg-slate-50"
                        }`}
                      >
                        <span className="text-xs font-semibold leading-tight">{p.label}</span>
                        <span
                          className={`text-[9px] px-1 rounded ${
                            isSelected ? "bg-blue-200/80 text-blue-800" : "bg-slate-100 text-slate-400"
                          }`}
                        >
                          {p.badge}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Basic Info */}
              <div className="grid grid-cols-2 gap-3 pt-2">
                <div>
                  <label className="block text-slate-700 font-semibold mb-1">Account Label</label>
                  <input
                    type="text"
                    required
                    value={label}
                    onChange={(e) => {
                      setLabel(e.target.value);
                      setUserModifiedLabel(true);
                    }}
                    placeholder="Work Mail, Personal..."
                    className="w-full px-3 py-1.5 border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>
                <div>
                  <label className="block text-slate-700 font-semibold mb-1">Email Address *</label>
                  <input
                    type="email"
                    required
                    value={emailAddress}
                    onChange={(e) => {
                      const newEmail = e.target.value;
                      const prevEmail = emailAddress;
                      setEmailAddress(newEmail);
                      if (!userModifiedLabel || !label || label === prevEmail) {
                        setLabel(newEmail);
                      }
                      if (!userModifiedImapUser || !imapUser || imapUser === prevEmail) {
                        setImapUser(newEmail);
                      }
                      if (!userModifiedSmtpUser || !smtpUser || smtpUser === prevEmail) {
                        setSmtpUser(newEmail);
                      }
                      // Auto-apply preset if user is on custom/unset preset
                      if (selectedPreset === "custom" || !selectedPreset) {
                        const detected = detectPresetFromEmail(newEmail);
                        if (detected) {
                          applyPreset(detected, newEmail);
                        }
                      }
                    }}
                    placeholder="user@example.com"
                    className="w-full px-3 py-1.5 border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>
              </div>

              {/* IMAP SETTINGS */}
              <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl space-y-3">
                <div className="font-bold text-slate-800 flex items-center gap-1.5">
                  <Server className="w-3.5 h-3.5 text-blue-600" />
                  <span>Incoming Mail (IMAP)</span>
                </div>

                {(selectedPreset === "gmail" ||
                  emailAddress.toLowerCase().includes("@gmail.com") ||
                  imapHost.toLowerCase().includes("gmail.com")) && (
                  <div className="p-3.5 bg-gradient-to-br from-amber-50 to-orange-50 border border-amber-300 rounded-xl text-amber-950 text-[11px] space-y-2.5 shadow-xs">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 font-bold text-amber-900 text-xs">
                        <AlertCircle className="w-4 h-4 text-amber-600 shrink-0" />
                        <span>Gmail Setup: 16-Character App Password Required</span>
                      </div>
                      <a
                        href="https://myaccount.google.com/apppasswords"
                        target="_blank"
                        rel="noopener noreferrer"
                        className="px-2.5 py-1 bg-amber-600 hover:bg-amber-700 text-white font-semibold rounded text-[10px] transition-colors flex items-center gap-1 shadow-2xs shrink-0"
                      >
                        <span>Open Google App Passwords</span>
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    </div>

                    <p className="text-slate-700 leading-relaxed">
                      Google permanently disabled standard passwords and 2FA prompt logins for IMAP/SMTP mail clients. To connect Gmail, you must generate a dedicated <strong>App Password</strong>:
                    </p>

                    <div className="bg-white/80 p-2.5 rounded-lg border border-amber-200/80 space-y-1.5">
                      <div className="font-bold text-slate-800 text-[11px]">How to get your Gmail App Password:</div>
                      <ol className="list-decimal list-inside space-y-1 text-slate-700 font-medium">
                        <li>
                          Ensure <span className="font-semibold text-slate-900">2-Step Verification</span> is turned <strong>ON</strong> in your Google Account.
                        </li>
                        <li>
                          Go to{" "}
                          <a
                            href="https://myaccount.google.com/apppasswords"
                            target="_blank"
                            rel="noopener noreferrer"
                            className="font-bold text-blue-700 underline hover:text-blue-900"
                          >
                            myaccount.google.com/apppasswords
                          </a>{" "}
                          (sign in with this Gmail address).
                        </li>
                        <li>
                          Under <em>&quot;App name&quot;</em>, type <strong>OmniMail</strong> and click <strong>Create</strong>.
                        </li>
                        <li>
                          Google displays a 16-character code (e.g. <span className="font-mono bg-slate-100 text-slate-800 px-1 py-0.5 rounded">abcd efgh ijkl mnop</span>).
                        </li>
                        <li>
                          Copy the code and paste it into the <strong>IMAP Password</strong> field below (OmniMail automatically strips all spaces).
                        </li>
                      </ol>
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-3 gap-2">
                  <div className="col-span-2">
                    <label className="block text-slate-600 mb-1">IMAP Host *</label>
                    <input
                      type="text"
                      required
                      value={imapHost}
                      onChange={(e) => setImapHost(e.target.value)}
                      placeholder="imap.example.com"
                      className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg text-slate-900 bg-white"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-600 mb-1">Port</label>
                    <input
                      type="number"
                      value={imapPort}
                      onChange={(e) => setImapPort(Number(e.target.value))}
                      className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg text-slate-900 bg-white"
                    />
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-slate-600 mb-1">IMAP Username</label>
                    <input
                      type="text"
                      value={imapUser}
                      onChange={(e) => {
                        setImapUser(e.target.value);
                        setUserModifiedImapUser(true);
                      }}
                      placeholder={emailAddress || "user@example.com"}
                      className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg text-slate-900 bg-white"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-600 mb-1">
                      IMAP Password {editingAccountId ? "(Optional)" : "*"}
                    </label>
                    <input
                      type="password"
                      required={!editingAccountId}
                      value={imapPassword}
                      onChange={(e) => setImapPassword(e.target.value)}
                      placeholder={
                        selectedPreset === "gmail" || emailAddress.toLowerCase().includes("@gmail.com")
                          ? "16-char App Password (e.g. abcd efgh ijkl mnop)"
                          : editingAccountId
                          ? "Leave blank to keep current password"
                          : "••••••••••••"
                      }
                      className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg text-slate-900 bg-white"
                    />
                  </div>
                </div>
              </div>

              {/* SMTP SETTINGS */}
              <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl space-y-3">
                <div className="font-bold text-slate-800 flex items-center gap-1.5">
                  <Mail className="w-3.5 h-3.5 text-blue-600" />
                  <span>Outgoing Mail (SMTP)</span>
                </div>
                <div className="grid grid-cols-3 gap-2">
                  <div className="col-span-2">
                    <label className="block text-slate-600 mb-1">SMTP Host *</label>
                    <input
                      type="text"
                      required
                      value={smtpHost}
                      onChange={(e) => setSmtpHost(e.target.value)}
                      placeholder="smtp.example.com"
                      className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg text-slate-900 bg-white"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-600 mb-1">Port</label>
                    <input
                      type="number"
                      value={smtpPort}
                      onChange={(e) => setSmtpPort(Number(e.target.value))}
                      className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg text-slate-900 bg-white"
                    />
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-slate-600 mb-1">SMTP Username</label>
                    <input
                      type="text"
                      value={smtpUser}
                      onChange={(e) => {
                        setSmtpUser(e.target.value);
                        setUserModifiedSmtpUser(true);
                      }}
                      placeholder={emailAddress || "user@example.com"}
                      className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg text-slate-900 bg-white"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-600 mb-1">SMTP Password</label>
                    <input
                      type="password"
                      value={smtpPassword}
                      onChange={(e) => setSmtpPassword(e.target.value)}
                      placeholder={editingAccountId ? "Leave blank to keep current password" : "Leave blank to use IMAP password"}
                      className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg text-slate-900 bg-white"
                    />
                  </div>
                </div>
              </div>

              {/* CALDAV SETTINGS (Optional) */}
              <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl space-y-2">
                <div className="flex items-center justify-between">
                  <div className="font-bold text-slate-800 flex items-center gap-1.5">
                    <Calendar className="w-3.5 h-3.5 text-blue-600" />
                    <span>CalDAV Calendar Support</span>
                  </div>
                  <input
                    type="checkbox"
                    id="caldavToggle"
                    checked={includeCaldav}
                    onChange={(e) => setIncludeCaldav(e.target.checked)}
                    className="rounded text-blue-600 focus:ring-blue-500"
                  />
                </div>

                {includeCaldav && (
                  <div className="space-y-2.5 pt-2 border-t border-slate-200">
                    {/* Provider-specific Guidance */}
                    {(selectedPreset === "gmail" ||
                      emailAddress.toLowerCase().includes("@gmail.com") ||
                      imapHost.toLowerCase().includes("gmail.com")) && (
                      <div className="p-3 bg-gradient-to-br from-blue-50 to-indigo-50 border border-blue-200 rounded-xl text-blue-950 text-[11px] space-y-1.5 shadow-xs">
                        <div className="flex items-center gap-1.5 font-bold text-blue-900 text-xs">
                          <Calendar className="w-4 h-4 text-blue-600 shrink-0" />
                          <span>Google Calendar Support</span>
                        </div>
                        <p className="text-[11px] leading-relaxed text-blue-900">
                          <strong>Direct CalDAV Sync is enabled by default:</strong> Leave the URL blank and OmniMail will automatically sync your Google Calendar using your Google App Password. Alternatively, you can paste your <em>Secret address in iCal format</em> below.
                        </p>
                      </div>
                    )}

                    {(selectedPreset === "icloud" ||
                      emailAddress.toLowerCase().includes("@icloud.com") ||
                      emailAddress.toLowerCase().includes("@me.com") ||
                      emailAddress.toLowerCase().includes("@mac.com")) && (
                      <div className="p-3 bg-gradient-to-br from-sky-50 to-blue-50 border border-sky-200 rounded-xl text-sky-950 text-[11px] space-y-1 shadow-xs">
                        <div className="flex items-center gap-1.5 font-bold text-sky-900 text-xs">
                          <Calendar className="w-4 h-4 text-sky-600 shrink-0" />
                          <span>Apple iCloud CalDAV</span>
                        </div>
                        <p className="text-[11px] leading-relaxed text-sky-900">
                          Preconfigured to <code>https://caldav.icloud.com/</code>. Uses your Apple App-Specific Password for 2-way event syncing.
                        </p>
                      </div>
                    )}

                    {(selectedPreset === "outlook" ||
                      emailAddress.toLowerCase().includes("@outlook.com") ||
                      emailAddress.toLowerCase().includes("@hotmail.com") ||
                      emailAddress.toLowerCase().includes("@live.com")) && (
                      <div className="p-3 bg-gradient-to-br from-amber-50 to-yellow-50 border border-amber-200 rounded-xl text-amber-950 text-[11px] space-y-1.5 shadow-xs">
                        <div className="flex items-center gap-1.5 font-bold text-amber-900 text-xs">
                          <Calendar className="w-4 h-4 text-amber-600 shrink-0" />
                          <span>Microsoft Outlook / 365 Calendar</span>
                        </div>
                        <p className="text-[11px] leading-relaxed text-slate-700">
                          Microsoft requires publishing your calendar to an ICS link: In Outlook Web, go to <strong>Settings → Calendar → Shared calendars → Publish a calendar</strong>, copy the <strong>ICS link</strong> and paste it below.
                        </p>
                      </div>
                    )}

                    {(selectedPreset === "yahoo" ||
                      emailAddress.toLowerCase().includes("@yahoo.") ||
                      emailAddress.toLowerCase().includes("@aol.")) && (
                      <div className="p-3 bg-gradient-to-br from-purple-50 to-indigo-50 border border-purple-200 rounded-xl text-purple-950 text-[11px] space-y-1 shadow-xs">
                        <div className="flex items-center gap-1.5 font-bold text-purple-900 text-xs">
                          <Calendar className="w-4 h-4 text-purple-600 shrink-0" />
                          <span>Yahoo / AOL CalDAV</span>
                        </div>
                        <p className="text-[11px] leading-relaxed text-purple-900">
                          Preconfigured to <code>https://caldav.calendar.yahoo.com/</code>. Uses your Yahoo App Password for calendar syncing.
                        </p>
                      </div>
                    )}

                    <div>
                      <label className="block text-slate-600 mb-1 font-medium">
                        CalDAV or ICS Calendar Feed URL
                      </label>
                      <input
                        type="url"
                        value={caldavUrl}
                        onChange={(e) => setCaldavUrl(e.target.value)}
                        placeholder={
                          selectedPreset === "gmail" || emailAddress.toLowerCase().includes("@gmail.com")
                            ? "Leave blank for direct Google CalDAV, or paste Secret iCal URL"
                            : selectedPreset === "outlook"
                            ? "https://outlook.live.com/owa/calendar/.../calendar.ics"
                            : "https://caldav.example.com/dav/"
                        }
                        className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg text-slate-900 bg-white text-xs"
                      />
                      <span className="text-[10px] text-slate-400 mt-1 block">
                        Supports standard CalDAV endpoints (iCloud, Fastmail, Purelymail, Zoho, Mailbox, Posteo, Nextcloud) and read-only iCal (.ics / webcal://) feeds.
                      </span>
                    </div>
                  </div>
                )}
              </div>

              {/* SYNC & ENGINE PERFORMANCE SETTINGS */}
              <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl space-y-3">
                <div className="font-bold text-slate-800 flex items-center gap-1.5">
                  <Sliders className="w-3.5 h-3.5 text-blue-600" />
                  <span>Sync & Engine Configuration</span>
                </div>

                <div className="grid grid-cols-2 gap-3 text-xs">
                  <div>
                    <label className="block text-slate-600 mb-1 font-medium">
                      Background Check Frequency
                    </label>
                    <select
                      value={syncIntervalMinutes}
                      onChange={(e) => setSyncIntervalMinutes(Number(e.target.value))}
                      className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg text-slate-900 bg-white"
                    >
                      <option value={1}>Every 1 minute (Fastest)</option>
                      <option value={2}>Every 2 minutes</option>
                      <option value={5}>Every 5 minutes (Recommended)</option>
                      <option value={10}>Every 10 minutes</option>
                      <option value={15}>Every 15 minutes</option>
                      <option value={30}>Every 30 minutes</option>
                      <option value={60}>Every 1 hour</option>
                      <option value={0}>Manual refresh only</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-slate-600 mb-1 font-medium">
                      Message Fetch Limit (Per Folder)
                    </label>
                    <select
                      value={syncMaxMessages}
                      onChange={(e) => setSyncMaxMessages(Number(e.target.value))}
                      className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg text-slate-900 bg-white"
                    >
                      <option value={50}>50 newest messages</option>
                      <option value={100}>100 newest messages (Default)</option>
                      <option value={250}>250 newest messages</option>
                      <option value={500}>500 newest messages</option>
                      <option value={1000}>1,000 newest messages</option>
                      <option value={0}>Unlimited (Full mailbox)</option>
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3 text-xs">
                  <div>
                    <label className="block text-slate-600 mb-1 font-medium">
                      Folder Sync Scope
                    </label>
                    <select
                      value={syncFolderScope}
                      onChange={(e) => setSyncFolderScope(e.target.value)}
                      className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg text-slate-900 bg-white"
                    >
                      <option value="all">All Folders (INBOX, Sent, Archive, Trash, Custom)</option>
                      <option value="inbox_only">INBOX Only (Fastest & lowest memory)</option>
                      <option value="inbox_sent">INBOX & Sent Only</option>
                    </select>
                  </div>

                  {includeCaldav && (
                    <div>
                      <label className="block text-slate-600 mb-1 font-medium">
                        CalDAV Calendar Sync
                      </label>
                      <select
                        value={caldavSyncIntervalMinutes}
                        onChange={(e) => setCaldavSyncIntervalMinutes(Number(e.target.value))}
                        className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg text-slate-900 bg-white"
                      >
                        <option value={5}>Every 5 minutes</option>
                        <option value={15}>Every 15 minutes (Default)</option>
                        <option value={30}>Every 30 minutes</option>
                        <option value={60}>Every 1 hour</option>
                        <option value={0}>Manual only</option>
                      </select>
                    </div>
                  )}
                </div>

                <div className="pt-1 flex flex-wrap items-center gap-x-6 gap-y-2">
                  <div className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      id="enableIdleCheckbox"
                      checked={enableIdle}
                      onChange={(e) => setEnableIdle(e.target.checked)}
                      className="rounded text-blue-600 focus:ring-blue-500"
                    />
                    <label htmlFor="enableIdleCheckbox" className="text-xs text-slate-700 font-medium cursor-pointer">
                      Enable Real-Time IMAP IDLE Push (Immediate INBOX notifications)
                    </label>
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      id="syncActiveCheckbox"
                      checked={syncActive}
                      onChange={(e) => setSyncActive(e.target.checked)}
                      className="rounded text-blue-600 focus:ring-blue-500"
                    />
                    <label htmlFor="syncActiveCheckbox" className="text-xs text-slate-700 font-medium cursor-pointer">
                      Account Enabled (Emails &amp; Calendar)
                    </label>
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      id="calendarSyncActiveCheckbox"
                      checked={calendarSyncActive}
                      onChange={(e) => setCalendarSyncActive(e.target.checked)}
                      className="rounded text-emerald-600 focus:ring-emerald-500"
                    />
                    <label htmlFor="calendarSyncActiveCheckbox" className="text-xs text-slate-700 font-medium cursor-pointer">
                      Sync Calendar Events
                    </label>
                  </div>
                </div>
              </div>

              {/* Test Results Display */}
              {testResult && (
                <div className="p-3.5 rounded-xl border text-xs space-y-2 bg-slate-100/90 border-slate-300 shadow-xs">
                  <div className={`flex items-start gap-2 ${testResult.imap.ok ? "text-emerald-800" : "text-red-700"}`}>
                    {testResult.imap.ok ? (
                      <CheckCircle className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                    ) : (
                      <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                    )}
                    <span className="leading-relaxed font-medium">
                      <strong className="font-bold">IMAP:</strong> {testResult.imap.ok ? "Connected & authenticated successfully" : testResult.imap.error}
                    </span>
                  </div>
                  <div className={`flex items-start gap-2 ${testResult.smtp.ok ? "text-emerald-800" : "text-red-700"}`}>
                    {testResult.smtp.ok ? (
                      <CheckCircle className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                    ) : (
                      <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                    )}
                    <span className="leading-relaxed font-medium">
                      <strong className="font-bold">SMTP:</strong> {testResult.smtp.ok ? "Verified & authenticated successfully" : testResult.smtp.error}
                    </span>
                  </div>
                </div>
              )}

              {/* Form Buttons */}
              <div className="flex items-center justify-between pt-3 border-t border-slate-200">
                <button
                  type="button"
                  disabled={isTesting || !imapHost}
                  onClick={handleTestConnection}
                  className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors flex items-center gap-1.5 disabled:opacity-50"
                >
                  {isTesting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ShieldCheck className="w-3.5 h-3.5" />}
                  <span>Test Connection</span>
                </button>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      resetForm();
                      setActiveTab("list");
                    }}
                    className="px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-100 rounded-lg transition-colors"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={isSaving}
                    className="flex items-center gap-1.5 px-4 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors shadow-sm disabled:opacity-50"
                  >
                    {isSaving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : null}
                    <span>{editingAccountId ? "Save Changes" : "Save & Sync"}</span>
                  </button>
                </div>
              </div>
            </form>
          )}

          {/* SYNC & ENGINE PARAMETERS TAB */}
          {activeTab === "sync" && (
            <div className="space-y-6 text-xs">
              {/* Architecture & Frequency Explainer Banner */}
              <div className="p-4 bg-gradient-to-r from-slate-900 via-blue-950 to-slate-900 text-white rounded-xl shadow-md border border-slate-800 space-y-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Zap className="w-5 h-5 text-amber-400" />
                    <h4 className="text-sm font-bold tracking-tight">OmniMail Sync Architecture & Timing</h4>
                  </div>
                  <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-blue-600/30 text-blue-300 border border-blue-500/30 font-semibold">
                    Dual-Engine
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1 text-xs">
                  <div className="p-2.5 rounded-lg bg-white/5 border border-white/10 space-y-1">
                    <div className="flex items-center gap-1.5 font-bold text-amber-300">
                      <Zap className="w-3.5 h-3.5" />
                      <span>1. Real-Time Push (IDLE)</span>
                    </div>
                    <p className="text-[11px] text-slate-300 leading-relaxed">
                      Maintains a persistent socket on INBOX. When a new email arrives at your provider, it pushes to your screen in &lt;1 second.
                    </p>
                  </div>

                  <div className="p-2.5 rounded-lg bg-white/5 border border-white/10 space-y-1">
                    <div className="flex items-center gap-1.5 font-bold text-blue-300">
                      <Clock className="w-3.5 h-3.5" />
                      <span>2. Background Poller</span>
                    </div>
                    <p className="text-[11px] text-slate-300 leading-relaxed">
                      Periodic timer (configurable from 1 to 60 min) sweeps Sent, Archive, and subfolders, and self-heals any dropped connections.
                    </p>
                  </div>

                  <div className="p-2.5 rounded-lg bg-white/5 border border-white/10 space-y-1">
                    <div className="flex items-center gap-1.5 font-bold text-emerald-300">
                      <Calendar className="w-3.5 h-3.5" />
                      <span>3. CalDAV Engine</span>
                    </div>
                    <p className="text-[11px] text-slate-300 leading-relaxed">
                      Syncs calendar collections, recurring meeting events, and agenda changes on a background interval (default 15 min).
                    </p>
                  </div>
                </div>
              </div>

              {/* Per-Account Sync Settings Cards */}
              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <h4 className="text-xs font-bold text-slate-700 uppercase tracking-wider">
                    Per-Account Engine Parameters
                  </h4>
                  <span className="text-[11px] text-slate-400">
                    Changes take effect immediately on the server worker pool
                  </span>
                </div>

                {accounts.length === 0 ? (
                  <div className="p-6 text-center border border-slate-200 rounded-xl bg-slate-50 text-slate-500 text-xs">
                    No connected accounts found. Add an account to configure sync parameters.
                  </div>
                ) : (
                  accounts.map((acc) => {
                    const cfg = accountSyncConfigs[acc.id] || {
                      syncActive: acc.syncActive ?? true,
                      calendarSyncActive: acc.calendarSyncActive ?? true,
                      syncIntervalMinutes: acc.syncIntervalMinutes ?? 5,
                      enableIdle: acc.enableIdle ?? true,
                      syncMaxMessages: acc.syncMaxMessages ?? 100,
                      syncFolderScope: acc.syncFolderScope ?? "all",
                      caldavSyncIntervalMinutes: acc.caldavSyncIntervalMinutes ?? 15,
                    };

                    const updateCfg = (key: string, val: any) => {
                      setAccountSyncConfigs((prev) => ({
                        ...prev,
                        [acc.id]: {
                          ...cfg,
                          [key]: val,
                        },
                      }));
                    };

                    const isSavingThis = savingSyncAccId === acc.id;
                    const isSavedThis = syncSavedMessage[acc.id];

                    return (
                      <div
                        key={acc.id}
                        className="p-4 border border-slate-200 rounded-xl bg-white space-y-4 shadow-2xs hover:border-slate-300 transition-colors"
                      >
                        {/* Account Header */}
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between pb-3 border-b border-slate-100 gap-3 min-w-0">
                          <div className="flex items-center gap-2.5 min-w-0 flex-1">
                            <div className="w-7 h-7 rounded-lg bg-blue-50 border border-blue-200 flex items-center justify-center font-bold text-blue-700 text-xs shrink-0">
                              {acc.label?.[0]?.toUpperCase() || "M"}
                            </div>
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 min-w-0">
                                <span className="text-xs font-bold text-slate-900 truncate max-w-full" title={acc.label}>
                                  {acc.label}
                                </span>
                                {acc.label.trim().toLowerCase() !== acc.emailAddress.trim().toLowerCase() && (
                                  <span className="text-[11px] text-slate-500 font-mono truncate max-w-full" title={acc.emailAddress}>
                                    &lt;{acc.emailAddress}&gt;
                                  </span>
                                )}
                              </div>
                              <div className="text-[10px] text-slate-400 flex flex-wrap items-center gap-x-2 gap-y-0.5 mt-0.5 min-w-0">
                                <span>Status: <strong className={acc.syncStatus === "error" ? "text-red-600" : "text-slate-600"}>{acc.syncStatus || "idle"}</strong></span>
                                {acc.lastSyncAt && (
                                  <span>· Last active sync: {new Date(acc.lastSyncAt).toLocaleTimeString()}</span>
                                )}
                              </div>
                            </div>
                          </div>

                          <div className="flex items-center gap-2 shrink-0 self-start sm:self-center">
                            <button
                              type="button"
                              onClick={() => handleManualSync(acc.id)}
                              disabled={syncingAccountId === acc.id}
                              className="px-2.5 py-1 text-[11px] font-medium text-slate-600 hover:text-blue-600 bg-slate-50 hover:bg-blue-50 border border-slate-200 rounded-lg transition-colors flex items-center gap-1.5 disabled:opacity-50 shrink-0"
                              title="Sync immediately"
                            >
                              <RefreshCw className={`w-3 h-3 shrink-0 ${syncingAccountId === acc.id ? "animate-spin text-blue-600" : ""}`} />
                              <span>Sync Now</span>
                            </button>
                            <label className="flex items-center gap-1.5 text-xs text-slate-700 font-medium cursor-pointer ml-2 shrink-0">
                              <input
                                type="checkbox"
                                checked={cfg.syncActive}
                                onChange={(e) => updateCfg("syncActive", e.target.checked)}
                                className="rounded text-blue-600 focus:ring-blue-500"
                              />
                              <span>Account Enabled</span>
                            </label>
                            <label className="flex items-center gap-1.5 text-xs text-slate-700 font-medium cursor-pointer ml-2 shrink-0">
                              <input
                                type="checkbox"
                                checked={cfg.calendarSyncActive}
                                onChange={(e) => updateCfg("calendarSyncActive", e.target.checked)}
                                className="rounded text-emerald-600 focus:ring-emerald-500"
                              />
                              <span>Calendar Sync</span>
                            </label>
                          </div>
                        </div>

                        {/* Controls Grid */}
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                          <div>
                            <label className="block text-slate-600 font-medium mb-1">
                              Background Polling Frequency
                            </label>
                            <select
                              value={cfg.syncIntervalMinutes}
                              onChange={(e) => updateCfg("syncIntervalMinutes", Number(e.target.value))}
                              className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg text-slate-900 bg-white focus:outline-none focus:ring-2 focus:ring-blue-500"
                            >
                              <option value={1}>Every 1 minute (Fastest)</option>
                              <option value={2}>Every 2 minutes</option>
                              <option value={5}>Every 5 minutes (Recommended)</option>
                              <option value={10}>Every 10 minutes</option>
                              <option value={15}>Every 15 minutes</option>
                              <option value={30}>Every 30 minutes</option>
                              <option value={60}>Every 1 hour</option>
                              <option value={0}>Manual refresh only (Disable timer)</option>
                            </select>
                          </div>

                          <div>
                            <label className="block text-slate-600 font-medium mb-1">
                              Max Messages Synced (Per Folder)
                            </label>
                            <select
                              value={cfg.syncMaxMessages}
                              onChange={(e) => updateCfg("syncMaxMessages", Number(e.target.value))}
                              className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg text-slate-900 bg-white focus:outline-none focus:ring-2 focus:ring-blue-500"
                            >
                              <option value={50}>50 latest messages</option>
                              <option value={100}>100 latest messages (Default)</option>
                              <option value={250}>250 latest messages</option>
                              <option value={500}>500 latest messages</option>
                              <option value={1000}>1,000 latest messages</option>
                              <option value={0}>Unlimited (Full mailbox history)</option>
                            </select>
                          </div>

                          <div>
                            <label className="block text-slate-600 font-medium mb-1">
                              Folder Sync Scope
                            </label>
                            <select
                              value={cfg.syncFolderScope}
                              onChange={(e) => updateCfg("syncFolderScope", e.target.value)}
                              className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg text-slate-900 bg-white focus:outline-none focus:ring-2 focus:ring-blue-500"
                            >
                              <option value="all">All Folders (INBOX, Sent, Archive, Trash, Custom)</option>
                              <option value="inbox_only">INBOX Only (Lowest memory & bandwidth)</option>
                              <option value="inbox_sent">INBOX & Sent Folders Only</option>
                            </select>
                          </div>

                          {acc.caldavUrl && (
                            <div>
                              <label className="block text-slate-600 font-medium mb-1">
                                CalDAV Calendar Sync Interval
                              </label>
                              <select
                                value={cfg.caldavSyncIntervalMinutes}
                                onChange={(e) => updateCfg("caldavSyncIntervalMinutes", Number(e.target.value))}
                                className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg text-slate-900 bg-white focus:outline-none focus:ring-2 focus:ring-blue-500"
                              >
                                <option value={5}>Every 5 minutes</option>
                                <option value={15}>Every 15 minutes (Default)</option>
                                <option value={30}>Every 30 minutes</option>
                                <option value={60}>Every 1 hour</option>
                                <option value={0}>Manual only</option>
                              </select>
                            </div>
                          )}
                        </div>

                        {/* IDLE Push Checkbox & Save Bar */}
                        <div className="flex items-center justify-between pt-2 border-t border-slate-100">
                          <label className="flex items-center gap-2 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={cfg.enableIdle}
                              onChange={(e) => updateCfg("enableIdle", e.target.checked)}
                              className="rounded text-blue-600 focus:ring-blue-500"
                            />
                            <span className="text-xs text-slate-700 font-medium">
                              Enable Real-Time IMAP IDLE Push (Immediate INBOX notifications)
                            </span>
                          </label>

                          <button
                            type="button"
                            onClick={() => handleSaveSyncConfig(acc.id)}
                            disabled={isSavingThis}
                            className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-all flex items-center gap-1.5 shadow-2xs ${
                              isSavedThis
                                ? "bg-emerald-600 text-white"
                                : "bg-blue-600 hover:bg-blue-700 text-white"
                            } disabled:opacity-50`}
                          >
                            {isSavingThis ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : isSavedThis ? (
                              <CheckCircle2 className="w-3.5 h-3.5" />
                            ) : (
                              <Check className="w-3.5 h-3.5" />
                            )}
                            <span>{isSavingThis ? "Saving..." : isSavedThis ? "Applied!" : "Save & Apply"}</span>
                          </button>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          )}

          {activeTab === "notifications" && (
            <div className="space-y-5 text-xs">
              {/* Permission Banner Card */}
              <div className="p-4 rounded-xl border bg-slate-50 border-slate-200 space-y-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Bell className="w-5 h-5 text-blue-600 shrink-0" />
                    <div>
                      <h4 className="text-sm font-bold text-slate-900">Desktop Push Notifications</h4>
                      <p className="text-[11px] text-slate-500">
                        Receive instant native notifications whenever a new email arrives in any connected inbox.
                      </p>
                    </div>
                  </div>
                  {notifPermission === "granted" ? (
                    <span className="px-2.5 py-1 rounded-full text-[11px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200 flex items-center gap-1 shrink-0">
                      <CheckCircle className="w-3.5 h-3.5 text-emerald-600" />
                      Active
                    </span>
                  ) : notifPermission === "denied" ? (
                    <span className="px-2.5 py-1 rounded-full text-[11px] font-bold bg-rose-100 text-rose-800 border border-rose-200 flex items-center gap-1 shrink-0">
                      <AlertCircle className="w-3.5 h-3.5 text-rose-600" />
                      Blocked in Browser
                    </span>
                  ) : (
                    <span className="px-2.5 py-1 rounded-full text-[11px] font-bold bg-amber-100 text-amber-800 border border-amber-200 flex items-center gap-1 shrink-0">
                      <AlertCircle className="w-3.5 h-3.5 text-amber-600" />
                      Not Enabled
                    </span>
                  )}
                </div>

                {notifPermission === "denied" && (
                  <div className="p-3 bg-rose-50 border border-rose-200 rounded-lg text-rose-800 text-[11px] leading-relaxed">
                    <strong>Notifications are blocked:</strong> To re-enable them, click the padlock or site settings icon next to <code>webmail.altixcode.com</code> in your browser address bar, change <strong>Notifications</strong> to <strong>Allow</strong>, and refresh the page.
                  </div>
                )}

                {notifPermission !== "granted" && notifPermission !== "denied" && (
                  <div className="pt-2 flex items-center gap-3">
                    <button
                      type="button"
                      onClick={handleRequestPermission}
                      className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white font-semibold rounded-lg text-xs transition-colors shadow-xs flex items-center gap-1.5"
                    >
                      <BellRing className="w-4 h-4" />
                      <span>Enable Desktop Notifications</span>
                    </button>
                    <span className="text-[11px] text-slate-500">
                      Your browser will display a permission prompt.
                    </span>
                  </div>
                )}

                {notifPermission === "granted" && (
                  <div className="pt-2 flex items-center gap-3">
                    <button
                      type="button"
                      onClick={handleSendTestNotification}
                      className="px-3.5 py-1.5 bg-white border border-slate-300 hover:bg-slate-100 text-slate-800 font-semibold rounded-lg text-xs transition-colors shadow-2xs flex items-center gap-1.5"
                    >
                      {testSent ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <BellRing className="w-3.5 h-3.5 text-blue-600" />}
                      <span>{testSent ? "Test Alert Dispatched!" : "Send Test Notification"}</span>
                    </button>
                    <span className="text-[11px] text-slate-500">
                      Dispatches a live browser notification and plays the chime.
                    </span>
                  </div>
                )}
              </div>

              {/* Sound & Chime Options */}
              <div className="p-4 rounded-xl border bg-white border-slate-200 space-y-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    {soundEnabled ? (
                      <Volume2 className="w-4 h-4 text-blue-600 shrink-0" />
                    ) : (
                      <VolumeX className="w-4 h-4 text-slate-400 shrink-0" />
                    )}
                    <div>
                      <h4 className="font-bold text-slate-900">Audio Chime</h4>
                      <p className="text-[11px] text-slate-500">
                        Synthesizes a pleasant audio chime via Web Audio API whenever a new email lands.
                      </p>
                    </div>
                  </div>
                  <label className="relative inline-flex items-center cursor-pointer">
                    <input
                      type="checkbox"
                      checked={soundEnabled}
                      onChange={toggleSound}
                      className="sr-only peer"
                    />
                    <div className="w-9 h-5 bg-slate-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-blue-600"></div>
                  </label>
                </div>

                <div className="pt-1 flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => playChime()}
                    className="px-3 py-1 bg-slate-100 hover:bg-slate-200 text-slate-700 font-medium rounded text-[11px] transition-colors flex items-center gap-1.5"
                  >
                    <Volume2 className="w-3.5 h-3.5 text-slate-500" />
                    <span>Play Sample Chime</span>
                  </button>
                </div>
              </div>

              {/* Notification Content Privacy */}
              <div className="p-4 rounded-xl border bg-white border-slate-200 space-y-3">
                <div className="flex items-center justify-between">
                  <div>
                    <h4 className="font-bold text-slate-900">Email Previews in Popups</h4>
                    <p className="text-[11px] text-slate-500">
                      When enabled, alerts display the sender name, email subject, and preview snippet. If disabled for privacy, alerts will only indicate &quot;New email received&quot;.
                    </p>
                  </div>
                  <label className="relative inline-flex items-center cursor-pointer ml-4 shrink-0">
                    <input
                      type="checkbox"
                      checked={previewEnabled}
                      onChange={togglePreview}
                      className="sr-only peer"
                    />
                    <div className="w-9 h-5 bg-slate-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-blue-600"></div>
                  </label>
                </div>
              </div>

              {/* Real-time Streaming Info */}
              <div className="p-3.5 rounded-xl border border-blue-100 bg-blue-50/60 text-blue-950 flex items-start gap-2.5">
                <Info className="w-4 h-4 text-blue-600 shrink-0 mt-0.5" />
                <div className="space-y-1 text-[11px] leading-relaxed">
                  <span className="font-bold">Always-On Live Streaming:</span>
                  <p className="text-slate-600">
                    OmniMail keeps open persistent IMAP IDLE connections and Server-Sent Events (SSE). New emails push directly to your browser without needing to refresh or poll manually.
                  </p>
                </div>
              </div>
            </div>
          )}

          {activeTab === "images" && (
            <div className="space-y-5 text-xs">
              {/* Informational Header Card */}
              <div className="p-4 rounded-xl border bg-slate-50 border-slate-200 space-y-2">
                <div className="flex items-center gap-2">
                  <ShieldCheck className="w-5 h-5 text-blue-600 shrink-0" />
                  <div>
                    <h4 className="text-sm font-bold text-slate-900">Automatic Remote Image Loading</h4>
                    <p className="text-[11px] text-slate-500">
                      External images in emails are blocked by default to prevent senders from tracking your open rate and IP address.
                      Senders and domains listed below are trusted: their images will load automatically when you open their messages.
                    </p>
                  </div>
                </div>
              </div>

              {/* Add Sender Form */}
              <div className="p-4 rounded-xl border bg-white border-slate-200 space-y-3">
                <h4 className="font-bold text-slate-900">Add Trusted Sender or Domain</h4>
                <form onSubmit={handleAddTrustedSender} className="flex gap-2">
                  <input
                    type="text"
                    value={newSenderInput}
                    onChange={(e) => setNewSenderInput(e.target.value)}
                    placeholder="e.g. notifications@github.com or @company.com"
                    className="flex-1 px-3 py-2 border border-slate-300 rounded-lg text-xs text-slate-800 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                  <button
                    type="submit"
                    disabled={isAddingSender || !newSenderInput.trim()}
                    className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white font-semibold rounded-lg text-xs transition-colors shadow-xs flex items-center gap-1.5 disabled:opacity-50"
                  >
                    {isAddingSender ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />}
                    <span>Add Sender</span>
                  </button>
                </form>
                {trustedSenderError && (
                  <p className="text-[11px] text-rose-600 font-medium flex items-center gap-1">
                    <AlertCircle className="w-3.5 h-3.5" />
                    {trustedSenderError}
                  </p>
                )}
                {trustedSenderSuccess && (
                  <p className="text-[11px] text-emerald-600 font-medium flex items-center gap-1">
                    <Check className="w-3.5 h-3.5" />
                    {trustedSenderSuccess}
                  </p>
                )}
              </div>

              {/* Senders List */}
              <div className="p-4 rounded-xl border bg-white border-slate-200 space-y-3">
                <div className="flex items-center justify-between">
                  <div>
                    <h4 className="font-bold text-slate-900">
                      Trusted Senders List ({trustedSenders.length})
                    </h4>
                    <p className="text-[11px] text-slate-500">
                      Senders you authorize will automatically render remote images.
                    </p>
                  </div>
                  {trustedSenders.length > 3 && (
                    <input
                      type="text"
                      value={senderSearchFilter}
                      onChange={(e) => setSenderSearchFilter(e.target.value)}
                      placeholder="Filter senders..."
                      className="px-2.5 py-1 border border-slate-200 rounded-md text-xs text-slate-700 focus:outline-none focus:ring-1 focus:ring-blue-500"
                    />
                  )}
                </div>

                {isLoadingTrustedSenders ? (
                  <div className="flex items-center justify-center py-8 text-slate-400 gap-2">
                    <Loader2 className="w-4 h-4 animate-spin text-blue-600" />
                    <span>Loading trusted senders...</span>
                  </div>
                ) : trustedSenders.length === 0 ? (
                  <div className="py-8 px-4 text-center border border-dashed border-slate-200 rounded-lg">
                    <Shield className="w-8 h-8 text-slate-300 mx-auto mb-2" />
                    <p className="text-xs font-semibold text-slate-600">No trusted senders yet</p>
                    <p className="text-[11px] text-slate-400 mt-1 max-w-sm mx-auto">
                      When viewing an email, click &quot;Always load images from this sender&quot; to auto-load images in the future, or add addresses manually using the form above.
                    </p>
                  </div>
                ) : (
                  <div className="divide-y divide-slate-100 max-h-72 overflow-y-auto rounded-lg border border-slate-100">
                    {filteredTrustedSenders.map((sender) => (
                      <div
                        key={sender.id}
                        className="flex items-center justify-between p-2.5 hover:bg-slate-50 transition-colors gap-2 min-w-0"
                      >
                        <div className="flex items-center gap-2 min-w-0 flex-1">
                          <div className="w-6 h-6 rounded-full bg-blue-50 text-blue-600 flex items-center justify-center font-bold text-[10px] shrink-0">
                            {sender.email.startsWith("@") ? "@" : sender.email[0].toUpperCase()}
                          </div>
                          <div className="min-w-0 flex-1">
                            <span className="font-mono text-xs font-semibold text-slate-800 truncate block" title={sender.email}>
                              {sender.email}
                            </span>
                            <div className="text-[10px] text-slate-400">
                              Added {new Date(sender.createdAt).toLocaleDateString()}
                            </div>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleDeleteTrustedSender(sender.id, sender.email)}
                          className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded transition-colors shrink-0"
                          title="Remove sender"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {activeTab === "timezone" && (
            <div className="space-y-6">
              <div>
                <h3 className="text-sm font-bold text-slate-900">Timezone Preferences</h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Choose how your timezone is resolved for scheduled email delivery, calendar agenda views, and notifications.
                </p>
              </div>

              {timezoneSaveSuccess && (
                <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-xl flex items-center gap-2 text-xs text-emerald-800">
                  <CheckCircle className="w-4 h-4 text-emerald-600 shrink-0" />
                  <span>Timezone preferences saved and synced across web and mobile.</span>
                </div>
              )}

              {/* Mode selection */}
              <div className="space-y-3">
                {/* Automatic mode */}
                <label className={`block p-4 rounded-xl border transition-all cursor-pointer ${
                  timezoneMode === "automatic"
                    ? "border-blue-600 bg-blue-50/40 ring-1 ring-blue-600"
                    : "border-slate-200 hover:border-slate-300 bg-white"
                }`}>
                  <div className="flex items-start gap-3">
                    <input
                      type="radio"
                      name="timezoneMode"
                      value="automatic"
                      checked={timezoneMode === "automatic"}
                      onChange={() => setTimezoneMode("automatic")}
                      className="mt-0.5 text-blue-600 focus:ring-blue-500"
                    />
                    <div className="space-y-1">
                      <span className="text-xs font-bold text-slate-900 block">
                        Automatic (Browser & Device Location)
                      </span>
                      <span className="text-xs text-slate-500 block">
                        OmniMail automatically detects your current timezone from the browser or mobile device you are currently using.
                      </span>
                      <div className="mt-2 text-[11px] font-mono text-slate-600 bg-slate-100/80 px-2 py-1 rounded inline-block">
                        Detected local timezone: <strong>{detectedBrowserTimezone}</strong>
                      </div>
                    </div>
                  </div>
                </label>

                {/* Manual mode */}
                <label className={`block p-4 rounded-xl border transition-all cursor-pointer ${
                  timezoneMode === "manual"
                    ? "border-blue-600 bg-blue-50/40 ring-1 ring-blue-600"
                    : "border-slate-200 hover:border-slate-300 bg-white"
                }`}>
                  <div className="flex items-start gap-3">
                    <input
                      type="radio"
                      name="timezoneMode"
                      value="manual"
                      checked={timezoneMode === "manual"}
                      onChange={() => setTimezoneMode("manual")}
                      className="mt-0.5 text-blue-600 focus:ring-blue-500"
                    />
                    <div className="space-y-2 flex-1">
                      <div>
                        <span className="text-xs font-bold text-slate-900 block">
                          Manual (Fixed Timezone)
                        </span>
                        <span className="text-xs text-slate-500 block">
                          Always use this specific timezone across all browsers, computers, and mobile devices, regardless of where you connect from.
                        </span>
                      </div>

                      {timezoneMode === "manual" && (
                        <div className="pt-2">
                          <input
                            type="text"
                            placeholder="Search timezones (e.g. New York, Berlin, London)..."
                            value={tzSearchQuery}
                            onChange={(e) => setTzSearchQuery(e.target.value)}
                            className="w-full px-3 py-1.5 border border-slate-300 rounded-lg text-xs focus:outline-none focus:ring-2 focus:ring-blue-500 mb-2"
                          />
                          <select
                            value={selectedManualTimezone}
                            onChange={(e) => setSelectedManualTimezone(e.target.value)}
                            className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs font-mono text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white"
                            size={5}
                          >
                            {getAllSupportedTimezones()
                              .filter((tz) => tz.toLowerCase().includes(tzSearchQuery.toLowerCase()))
                              .map((tz) => (
                                <option key={tz} value={tz}>
                                  {tz}
                                </option>
                              ))}
                          </select>
                          <div className="mt-2 text-[11px] text-slate-500">
                            Currently selected: <strong className="font-mono text-slate-800">{selectedManualTimezone}</strong>
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                </label>
              </div>

              <div className="flex items-center justify-end gap-3 pt-4 border-t border-slate-100">
                <button
                  type="button"
                  disabled={isSavingTimezone}
                  onClick={handleSaveTimezone}
                  className="px-5 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold transition-all shadow-sm flex items-center gap-1.5 disabled:opacity-50"
                >
                  {isSavingTimezone ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>Saving...</span>
                    </>
                  ) : (
                    <span>Save Timezone Preferences</span>
                  )}
                </button>
              </div>
            </div>
          )}

          {activeTab === "ai" && (
            <div className="space-y-6 text-xs">
              {/* Header Box */}
              <div className="p-4 bg-blue-50/70 border border-blue-200 rounded-xl text-blue-900 flex items-start gap-3">
                <Languages className="w-5 h-5 text-blue-600 shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <h4 className="text-sm font-bold text-slate-900">AI Provider & Translation Settings</h4>
                  <p className="text-xs text-slate-600 leading-relaxed">
                    Configure the AI engine used to translate incoming and scheduled emails. OmniMail connects via any OpenAI-compatible API endpoint. You can use the high-speed default AI Proxy with Gemini Flash Lite, or connect directly to OpenAI, DeepSeek, Groq, OpenRouter, or a local Ollama instance.
                  </p>
                </div>
              </div>

              {/* Status Notifications */}
              {aiSaveSuccess && (
                <div className="p-3 bg-emerald-50 border border-emerald-300 rounded-xl text-emerald-950 flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                  <span className="font-semibold text-xs">AI translation preferences saved successfully!</span>
                </div>
              )}

              {aiSaveError && (
                <div className="p-3 bg-red-50 border border-red-200 rounded-xl text-red-800 flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                  <div>
                    <span className="font-bold">Error saving preferences:</span>
                    <p className="text-[11px] mt-0.5">{aiSaveError}</p>
                  </div>
                </div>
              )}

              {/* Settings Form */}
              <div className="space-y-4">
                {/* AI Endpoint */}
                <div className="p-4 border border-slate-200 rounded-xl space-y-2 bg-slate-50/50">
                  <label className="block text-xs font-bold text-slate-800">
                    AI Endpoint Base URL
                  </label>
                  <input
                    type="url"
                    value={aiProxyUrl}
                    onChange={(e) => setAiProxyUrl(e.target.value)}
                    placeholder={`Default: ${aiDefaultUrl}`}
                    className="w-full px-3 py-2 bg-white border border-slate-300 rounded-lg text-xs font-mono text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                  <p className="text-[11px] text-slate-500">
                    Must be an OpenAI-compatible base URL (e.g. <code className="text-slate-700 bg-slate-200/70 px-1 py-0.5 rounded">https://api.openai.com/v1</code>, <code className="text-slate-700 bg-slate-200/70 px-1 py-0.5 rounded">https://api.deepseek.com/v1</code>, or <code className="text-slate-700 bg-slate-200/70 px-1 py-0.5 rounded">https://openrouter.ai/api/v1</code>). Leave blank to use system default.
                  </p>
                </div>

                {/* API Token */}
                <div className="p-4 border border-slate-200 rounded-xl space-y-2 bg-slate-50/50">
                  <div className="flex items-center justify-between">
                    <label className="text-xs font-bold text-slate-800">
                      API Key / Bearer Token
                    </label>
                    <span className="text-[11px] text-slate-500">
                      {hasCustomToken ? (
                        <span className="text-blue-600 font-semibold">● Custom token active</span>
                      ) : (
                        <span className="text-slate-500 font-medium">Using system default token</span>
                      )}
                    </span>
                  </div>
                  <div className="relative">
                    <input
                      type={showAiToken ? "text" : "password"}
                      value={aiProxyToken}
                      onChange={(e) => setAiProxyToken(e.target.value)}
                      placeholder={hasCustomToken ? "•••••••••••••••• (Leave blank to keep existing)" : "Paste custom API key or leave blank for default"}
                      className="w-full px-3 py-2 pr-10 bg-white border border-slate-300 rounded-lg text-xs font-mono text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500"
                    />
                    <button
                      type="button"
                      onClick={() => setShowAiToken(!showAiToken)}
                      className="absolute right-2.5 top-2.5 text-slate-400 hover:text-slate-600"
                      title={showAiToken ? "Hide token" : "Show token"}
                    >
                      {showAiToken ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                    </button>
                  </div>
                  {hasCustomToken && (
                    <button
                      type="button"
                      onClick={() => {
                        setAiProxyToken("");
                        setHasCustomToken(false);
                      }}
                      className="text-[11px] font-semibold text-red-600 hover:text-red-700 transition-colors"
                    >
                      Revert to system default token
                    </button>
                  )}
                </div>

                {/* Model Selection */}
                <div className="p-4 border border-slate-200 rounded-xl space-y-2.5 bg-slate-50/50">
                  <div className="flex items-center justify-between">
                    <label className="text-xs font-bold text-slate-800">
                      AI Model Name
                    </label>
                    <span className="text-[11px] text-slate-500">
                      Active: <code className="font-mono text-slate-700 font-semibold">{aiModel.trim() || aiDefaultModel}</code>
                    </span>
                  </div>
                  <input
                    type="text"
                    value={aiModel}
                    onChange={(e) => setAiModel(e.target.value)}
                    placeholder={`Default: ${aiDefaultModel}`}
                    className="w-full px-3 py-2 bg-white border border-slate-300 rounded-lg text-xs font-mono text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                  <div className="flex flex-wrap items-center gap-1.5 pt-1">
                    <span className="text-[10px] text-slate-500 font-semibold mr-1">Presets:</span>
                    {[
                      { id: "gemini-3-flash", label: "Gemini 3 Flash (Fast)" },
                      { id: "gemini-3.5-flash-lite", label: "Gemini 3.5 Flash Lite" },
                      { id: "gemini-4-hydrogen-low", label: "Gemini 4 Hydrogen Low" },
                      { id: "gemini-4-hydrogen-medium", label: "Gemini 4 Hydrogen Medium" },
                      { id: "gpt-4o-mini", label: "GPT-4o Mini" },
                      { id: "deepseek-chat", label: "DeepSeek Chat" },
                      { id: "claude-3-5-haiku-latest", label: "Claude 3.5 Haiku" },
                    ].map((preset) => (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => setAiModel(preset.id)}
                        className={`px-2 py-1 rounded-md text-[10px] font-medium border transition-colors ${
                          (aiModel || aiDefaultModel) === preset.id
                            ? "bg-blue-100 text-blue-800 border-blue-300 font-bold"
                            : "bg-white text-slate-700 border-slate-200 hover:bg-slate-100"
                        }`}
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Default Target Language */}
                <div className="p-4 border border-slate-200 rounded-xl space-y-2 bg-slate-50/50">
                  <label className="block text-xs font-bold text-slate-800">
                    Default Target Language
                  </label>
                  <select
                    value={aiTargetLanguage}
                    onChange={(e) => setAiTargetLanguage(e.target.value)}
                    className="w-full px-3 py-2 bg-white border border-slate-300 rounded-lg text-xs font-medium text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500"
                  >
                    {[
                      "English",
                      "Spanish",
                      "French",
                      "German",
                      "Italian",
                      "Greek",
                      "Turkish",
                      "Japanese",
                      "Chinese (Simplified)",
                      "Portuguese",
                      "Dutch",
                      "Russian",
                      "Arabic",
                      "Polish",
                      "Swedish",
                    ].map((lang) => (
                      <option key={lang} value={lang}>
                        {lang}
                      </option>
                    ))}
                  </select>
                </div>

                {/* Test Connection Card */}
                <div className="p-4 border border-slate-200 rounded-xl space-y-3 bg-white">
                  <div className="flex items-center justify-between">
                    <div>
                      <h5 className="text-xs font-bold text-slate-900">Verify AI Connection</h5>
                      <p className="text-[11px] text-slate-500">
                        Sends a test translation request to verify your endpoint, token, and model connectivity.
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={isTestingAi}
                      onClick={handleTestAiSettings}
                      className="px-3.5 py-1.5 bg-slate-800 hover:bg-slate-900 text-white rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors disabled:opacity-50"
                    >
                      {isTestingAi ? (
                        <>
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          <span>Testing...</span>
                        </>
                      ) : (
                        <>
                          <Zap className="w-3.5 h-3.5 text-amber-300" />
                          <span>Test Connection</span>
                        </>
                      )}
                    </button>
                  </div>

                  {aiTestResult && (
                    <div
                      className={`p-3 rounded-xl border text-xs flex items-start gap-2.5 transition-all ${
                        aiTestResult.success
                          ? "bg-emerald-50 border-emerald-300 text-emerald-950"
                          : "bg-red-50 border-red-200 text-red-900"
                      }`}
                    >
                      {aiTestResult.success ? (
                        <>
                          <CheckCircle className="w-4 h-4 text-emerald-600 mt-0.5 shrink-0" />
                          <div className="space-y-1">
                            <div className="flex items-center gap-2">
                              <span className="font-bold text-emerald-900">Connection Verified!</span>
                              <span className="px-1.5 py-0.5 bg-emerald-200/60 text-emerald-800 rounded text-[10px] font-mono">
                                {aiTestResult.latencyMs}ms
                              </span>
                              <span className="px-1.5 py-0.5 bg-emerald-200/60 text-emerald-800 rounded text-[10px] font-mono">
                                {aiTestResult.model}
                              </span>
                            </div>
                            <p className="text-[11px] text-emerald-800 leading-relaxed">
                              Sample translation (detected {aiTestResult.detectedLanguage}): &ldquo;{aiTestResult.translatedText}&rdquo;
                            </p>
                          </div>
                        </>
                      ) : (
                        <>
                          <AlertCircle className="w-4 h-4 text-red-600 mt-0.5 shrink-0" />
                          <div>
                            <span className="font-bold">Connection Test Failed:</span>
                            <p className="text-[11px] text-red-800 mt-0.5 leading-relaxed font-mono">
                              {aiTestResult.error}
                            </p>
                          </div>
                        </>
                      )}
                    </div>
                  )}
                </div>
              </div>

              {/* Bottom Actions */}
              <div className="flex items-center justify-between pt-4 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => {
                    setAiProxyUrl("");
                    setAiProxyToken("");
                    setHasCustomToken(false);
                    setAiModel("");
                    setAiTargetLanguage("English");
                    setAiTestResult(null);
                  }}
                  className="px-3 py-2 text-xs font-semibold text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded-lg transition-colors"
                >
                  Reset to Defaults
                </button>

                <button
                  type="button"
                  disabled={isSavingAiSettings}
                  onClick={handleSaveAiSettings}
                  className="px-5 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold transition-all shadow-sm flex items-center gap-1.5 disabled:opacity-50"
                >
                  {isSavingAiSettings ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>Saving Preferences...</span>
                    </>
                  ) : (
                    <>
                      <Check className="w-3.5 h-3.5" />
                      <span>Save AI Preferences</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          )}

          {activeTab === "backup" && (
            <div className="space-y-6 text-xs">
              <div className="p-4 bg-blue-50/70 border border-blue-200 rounded-xl text-blue-900 flex items-start gap-3">
                <FileJson className="w-5 h-5 text-blue-600 shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <h4 className="text-sm font-bold text-slate-900">Email Accounts JSON Backup & Migration</h4>
                  <p className="text-xs text-slate-600 leading-relaxed">
                    Export all configured accounts, decrypted credentials, IMAP/SMTP host specifications, CalDAV calendars, and sync parameters into a portable JSON backup. When importing, OmniMail automatically checks for duplicate accounts by email address to prevent duplicate records.
                  </p>
                </div>
              </div>

              {/* Status Notifications */}
              {importError && (
                <div className="p-3 bg-red-50 border border-red-200 rounded-xl text-red-800 flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                  <div className="space-y-0.5">
                    <span className="font-bold">Import Error:</span>
                    <p className="text-[11px] leading-relaxed">{importError}</p>
                  </div>
                </div>
              )}

              {importSummary && (
                <div className="p-4 bg-emerald-50 border border-emerald-300 rounded-xl text-emerald-950 space-y-2">
                  <div className="flex items-center gap-2 font-bold text-emerald-800 text-sm">
                    <CheckCircle className="w-4 h-4 text-emerald-600" />
                    <span>Import Completed Successfully</span>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1 text-center">
                    <div className="bg-white/80 p-2 rounded-lg border border-emerald-200">
                      <div className="text-base font-bold text-slate-900">{importSummary.total}</div>
                      <div className="text-[10px] text-slate-500 font-medium uppercase">Processed</div>
                    </div>
                    <div className="bg-white/80 p-2 rounded-lg border border-emerald-200">
                      <div className="text-base font-bold text-emerald-700">{importSummary.created}</div>
                      <div className="text-[10px] text-emerald-600 font-medium uppercase">New Created</div>
                    </div>
                    <div className="bg-white/80 p-2 rounded-lg border border-emerald-200">
                      <div className="text-base font-bold text-blue-700">{importSummary.updated}</div>
                      <div className="text-[10px] text-blue-600 font-medium uppercase">Updated (No Duplicates)</div>
                    </div>
                    <div className="bg-white/80 p-2 rounded-lg border border-emerald-200">
                      <div className="text-base font-bold text-slate-700">{importSummary.duplicatesAvoided}</div>
                      <div className="text-[10px] text-slate-500 font-medium uppercase">Duplicates Avoided</div>
                    </div>
                  </div>
                  {importSummary.errors.length > 0 && (
                    <div className="mt-2 text-[11px] text-red-700 bg-red-50/80 p-2 rounded-lg border border-red-200">
                      <strong>Warnings / Skipped:</strong>
                      <ul className="list-disc pl-4 mt-1 space-y-0.5">
                        {importSummary.errors.map((e, idx) => (
                          <li key={idx}><strong>{e.email}:</strong> {e.error}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              )}

              {/* Grid: Export vs Import */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {/* Export Card */}
                <div className="p-5 border border-slate-200 rounded-xl bg-white shadow-xs flex flex-col justify-between space-y-4">
                  <div className="space-y-2">
                    <div className="flex items-center gap-2">
                      <Download className="w-4 h-4 text-blue-600" />
                      <h4 className="text-sm font-bold text-slate-900">Export All Accounts</h4>
                    </div>
                    <p className="text-xs text-slate-500 leading-relaxed">
                      Download a JSON file containing all <strong>{accounts.length}</strong> configured email accounts with full credentials, server configs, CalDAV calendars, and sync parameters.
                    </p>
                    <div className="pt-2 flex flex-wrap gap-2 text-[11px] text-slate-600">
                      <span className="px-2 py-0.5 bg-slate-100 rounded-md font-medium">
                        {accounts.length} Accounts
                      </span>
                      <span className="px-2 py-0.5 bg-slate-100 rounded-md font-medium">
                        Full Credentials
                      </span>
                      <span className="px-2 py-0.5 bg-slate-100 rounded-md font-medium">
                        Portable JSON
                      </span>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={handleExportJson}
                    disabled={isExporting || accounts.length === 0}
                    className="w-full py-2.5 px-4 bg-blue-600 hover:bg-blue-700 text-white rounded-xl font-bold transition-all shadow-xs flex items-center justify-center gap-2 disabled:opacity-50"
                  >
                    {isExporting ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        <span>Generating JSON Export...</span>
                      </>
                    ) : (
                      <>
                        <Download className="w-4 h-4" />
                        <span>Export All Accounts (.json)</span>
                      </>
                    )}
                  </button>
                </div>

                {/* Import Card */}
                <div className="p-5 border border-slate-200 rounded-xl bg-white shadow-xs flex flex-col justify-between space-y-4">
                  <div className="space-y-2">
                    <div className="flex items-center gap-2">
                      <Upload className="w-4 h-4 text-emerald-600" />
                      <h4 className="text-sm font-bold text-slate-900">Import From JSON</h4>
                    </div>
                    <p className="text-xs text-slate-500 leading-relaxed">
                      Select or drop an OmniMail accounts JSON backup. Existing accounts matching by email address are automatically detected to avoid duplicates.
                    </p>

                    <label className="flex items-center gap-2 pt-1 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={updateExistingOnImport}
                        onChange={(e) => setUpdateExistingOnImport(e.target.checked)}
                        className="rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                      />
                      <span className="text-[11px] font-medium text-slate-700">
                        Avoid duplicates: update existing accounts matching by email
                      </span>
                    </label>
                  </div>

                  <div>
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="w-full py-2.5 px-4 bg-slate-100 hover:bg-slate-200 text-slate-800 border border-slate-200 rounded-xl font-bold transition-all shadow-xs flex items-center justify-center gap-2"
                    >
                      <Upload className="w-4 h-4 text-slate-600" />
                      <span>{selectedImportFile ? "Choose Different File" : "Select JSON Backup File"}</span>
                    </button>
                  </div>
                </div>
              </div>

              {/* Selected File Preview Box */}
              {selectedImportFile && (
                <div className="p-4 border border-blue-200 bg-blue-50/40 rounded-xl space-y-3">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <FileJson className="w-4 h-4 text-blue-600" />
                      <span className="font-bold text-slate-900 text-xs">
                        File: {selectedImportFile.filename}
                      </span>
                    </div>
                    <div className="flex items-center gap-2 text-[11px]">
                      <span className="text-emerald-700 font-semibold bg-emerald-100/80 px-2 py-0.5 rounded-full">
                        {selectedImportFile.newCount} New
                      </span>
                      <span className="text-blue-700 font-semibold bg-blue-100/80 px-2 py-0.5 rounded-full">
                        {selectedImportFile.existingCount} Existing (Deduplicated)
                      </span>
                    </div>
                  </div>

                  <div className="max-h-48 overflow-y-auto border border-slate-200 rounded-lg bg-white divide-y divide-slate-100">
                    {selectedImportFile.parsedAccounts.map((acc, idx) => {
                      const email = (acc.emailAddress || acc.email || "").toLowerCase().trim();
                      const isExisting = accounts.some((a) => a.emailAddress.toLowerCase().trim() === email);
                      return (
                        <div key={idx} className="p-2.5 flex items-center justify-between text-[11px]">
                          <div className="flex items-center gap-2 truncate pr-2">
                            <Mail className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                            <span className="font-semibold text-slate-800 truncate">{acc.label || email}</span>
                            <span className="text-slate-400 font-mono truncate">&lt;{email}&gt;</span>
                          </div>
                          <span
                            className={`shrink-0 px-2 py-0.5 rounded-full text-[10px] font-bold ${
                              isExisting ? "bg-blue-100 text-blue-800" : "bg-emerald-100 text-emerald-800"
                            }`}
                          >
                            {isExisting
                              ? updateExistingOnImport
                                ? "Will Update (No Duplicate)"
                                : "Will Skip"
                              : "Will Create"}
                          </span>
                        </div>
                      );
                    })}
                  </div>

                  <div className="flex items-center justify-end gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => setSelectedImportFile(null)}
                      className="px-3 py-1.5 text-xs text-slate-600 hover:text-slate-800 font-semibold"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={handleExecuteImport}
                      disabled={isImporting}
                      className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold transition-all shadow-xs flex items-center gap-1.5 disabled:opacity-50"
                    >
                      {isImporting ? (
                        <>
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          <span>Importing & Deduplicating...</span>
                        </>
                      ) : (
                        <>
                          <Check className="w-3.5 h-3.5" />
                          <span>Confirm & Import {selectedImportFile.parsedAccounts.length} Accounts</span>
                        </>
                      )}
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {activeTab === "activity" && (
            <ActivityLogPanel accounts={accounts.map((a) => ({ id: a.id, label: a.label, emailAddress: a.emailAddress }))} />
          )}

          {activeTab === "account" && (
            <div className="space-y-5">
              {currentUser && (
                <div className="p-4 rounded-xl border border-slate-200 bg-slate-50">
                  <h4 className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-2">
                    Signed-In OmniMail Account
                  </h4>
                  <p className="text-sm font-semibold text-slate-900">
                    {currentUser.name || "OmniMail User"}
                  </p>
                  <p className="text-xs text-slate-600 mt-0.5">{currentUser.email}</p>
                </div>
              )}

              <div className="p-5 rounded-xl border border-rose-200 bg-rose-50/70 space-y-4">
                <div className="flex items-start gap-3">
                  <div className="p-2 rounded-lg bg-rose-100 text-rose-600 shrink-0">
                    <AlertTriangle className="w-5 h-5" />
                  </div>
                  <div>
                    <h4 className="text-sm font-bold text-rose-950">
                      Delete OmniMail Account
                    </h4>
                    <p className="text-xs text-rose-900/80 mt-1 leading-relaxed">
                      Permanently delete your OmniMail account and all associated data from this
                      server, including connected mailbox configurations, synced messages,
                      calendars, trusted senders, scheduled emails, and push notification tokens.
                      This action is permanent and cannot be undone. Your external email providers
                      (such as Gmail, Fastmail, or iCloud) will not be affected.
                    </p>
                  </div>
                </div>

                {!showDeleteConfirm ? (
                  <div className="flex justify-end">
                    <button
                      type="button"
                      onClick={() => {
                        setShowDeleteConfirm(true);
                        setDeleteConfirmText("");
                        setDeleteAccountError(null);
                      }}
                      className="px-4 py-2 bg-rose-600 hover:bg-rose-700 text-white rounded-lg text-xs font-bold transition-colors flex items-center gap-1.5"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Delete Account</span>
                    </button>
                  </div>
                ) : (
                  <div className="pt-3 border-t border-rose-200 space-y-3">
                    <div>
                      <label className="block text-xs font-semibold text-rose-950 mb-1">
                        Type <span className="font-mono font-bold">DELETE</span> to confirm permanent account deletion
                      </label>
                      <input
                        type="text"
                        value={deleteConfirmText}
                        onChange={(e) => {
                          setDeleteConfirmText(e.target.value);
                          setDeleteAccountError(null);
                        }}
                        placeholder="DELETE"
                        className="w-full px-3 py-2 text-sm border border-rose-300 rounded-lg bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-rose-500"
                      />
                    </div>

                    {deleteAccountError && (
                      <div className="p-2.5 rounded-lg bg-rose-100 border border-rose-300 text-xs text-rose-800 flex items-center gap-2">
                        <AlertCircle className="w-4 h-4 shrink-0" />
                        <span>{deleteAccountError}</span>
                      </div>
                    )}

                    <div className="flex items-center justify-end gap-2">
                      <button
                        type="button"
                        disabled={isDeletingAccount}
                        onClick={() => {
                          setShowDeleteConfirm(false);
                          setDeleteConfirmText("");
                          setDeleteAccountError(null);
                        }}
                        className="px-3.5 py-2 text-xs font-semibold text-slate-600 hover:text-slate-900 rounded-lg hover:bg-white/70 transition-colors disabled:opacity-50"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        disabled={
                          isDeletingAccount ||
                          deleteConfirmText.trim().toUpperCase() !== "DELETE"
                        }
                        onClick={async () => {
                          setIsDeletingAccount(true);
                          setDeleteAccountError(null);
                          try {
                            const res = await fetch("/api/auth/account", {
                              method: "DELETE",
                            });
                            if (!res.ok) {
                              const data = await res.json().catch(() => null);
                              throw new Error(
                                data?.error || "Failed to delete account",
                              );
                            }
                            onAccountDeleted?.();
                            onClose();
                          } catch (err: any) {
                            setDeleteAccountError(
                              err?.message || "Failed to delete account",
                            );
                          } finally {
                            setIsDeletingAccount(false);
                          }
                        }}
                        className="px-4 py-2 bg-rose-600 hover:bg-rose-700 text-white rounded-lg text-xs font-bold transition-colors flex items-center gap-1.5 disabled:opacity-50"
                      >
                        {isDeletingAccount ? (
                          <>
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            <span>Deleting Account...</span>
                          </>
                        ) : (
                          <>
                            <Trash2 className="w-3.5 h-3.5" />
                            <span>Permanently Delete Account</span>
                          </>
                        )}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Global hidden file input for JSON import across tabs */}
        <input
          ref={fileInputRef}
          type="file"
          accept=".json,application/json"
          onChange={handleFileChange}
          className="hidden"
        />
      </div>
    </div>
  );
}

export default AccountModal;
