"use client";

import { useEffect, useRef, useState, useCallback } from "react";
import {
  buildNotificationUrl,
  parseNotificationTarget,
  type NotificationTarget,
} from "@/lib/notification-navigation";
import { shouldNotifyFolder } from "@/lib/mail-notification";
import type { Preferences } from "@/lib/preferences";

export interface StreamPayload {
  type:
    | "connected"
    | "new-message"
    | "message-updated"
    | "message-deleted"
    | "sync-status"
    | "folder-updated"
    | "calendar-updated"
    | "scheduled-updated"
    | "accounts-changed"
    | "heartbeat";
  data: any;
  timestamp: string;
}

interface UseLiveStreamOptions {
  /** Off until someone is signed in. */
  enabled?: boolean;
  onNewMessage?: (data: any) => void;
  onMessageUpdated?: (data: any) => void;
  onMessageDeleted?: (data: any) => void;
  onFolderUpdated?: (data: any) => void;
  onSyncStatus?: (data: any) => void;
  onCalendarUpdated?: (data: any) => void;
  onScheduledUpdated?: (data: any) => void;
  onAccountsChanged?: (data: any) => void;
  onNotificationClick?: (target: NotificationTarget) => void;
  enableSound?: boolean;
  preferences?: Preferences;
}

// Synthesize a gentle notification chime using Web Audio API
export function playChime() {
  try {
    const AudioContextClass = window.AudioContext || (window as any).webkitAudioContext;
    if (!AudioContextClass) return;
    const ctx = new AudioContextClass();

    const osc1 = ctx.createOscillator();
    const osc2 = ctx.createOscillator();
    const gainNode = ctx.createGain();

    osc1.type = "sine";
    osc1.frequency.setValueAtTime(587.33, ctx.currentTime); // D5
    osc1.frequency.exponentialRampToValueAtTime(880, ctx.currentTime + 0.15); // A5

    osc2.type = "triangle";
    osc2.frequency.setValueAtTime(880, ctx.currentTime); // A5
    osc2.frequency.exponentialRampToValueAtTime(1174.66, ctx.currentTime + 0.2); // D6

    gainNode.gain.setValueAtTime(0.001, ctx.currentTime);
    gainNode.gain.linearRampToValueAtTime(0.15, ctx.currentTime + 0.05);
    gainNode.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.6);

    osc1.connect(gainNode);
    osc2.connect(gainNode);
    gainNode.connect(ctx.destination);

    osc1.start(ctx.currentTime);
    osc2.start(ctx.currentTime + 0.05);
    osc1.stop(ctx.currentTime + 0.6);
    osc2.stop(ctx.currentTime + 0.6);
  } catch (e) {
    // Ignore audio autoplay restrictions
  }
}

export function useLiveStream(options: UseLiveStreamOptions = {}) {
  const { enabled = true } = options;
  const [isConnected, setIsConnected] = useState<boolean>(false);
  const [notificationPermission, setNotificationPermission] = useState<NotificationPermission>("default");
  const eventSourceRef = useRef<EventSource | null>(null);

  // Keep latest options in ref to avoid re-subscribing SSE stream on re-renders
  const optionsRef = useRef(options);
  useEffect(() => {
    optionsRef.current = options;
  });

  useEffect(() => {
    if (typeof window !== "undefined" && "Notification" in window) {
      setNotificationPermission(Notification.permission);
    }
  }, []);

  const requestNotificationPermission = useCallback(async () => {
    if (typeof window !== "undefined" && "Notification" in window) {
      try {
        const perm = await Notification.requestPermission();
        setNotificationPermission(perm);
        return perm === "granted";
      } catch (err) {
        console.error("Error requesting notification permission:", err);
      }
    }
    return false;
  }, []);

  const showDesktopNotification = useCallback((message: any, showPreview: boolean = true) => {
    if (typeof window === "undefined" || !("Notification" in window)) return;
    if (Notification.permission !== "granted") return;

    try {
      const prefs = optionsRef.current.preferences;
      const level = showPreview ? (prefs?.notificationPreview ?? "full") : "none";
      const sender = message.fromName || message.fromAddress || "Unknown sender";
      const subject = message.subject || "(No subject)";
      const preview = message.preview || "";
      const title = level === "none" ? "New email" : sender;
      const body =
        level === "none"
          ? "Open OmniMail to read it."
          : level === "full" && preview
            ? `${subject}\n${message.hasAttachments ? "📎 " : ""}${preview}`
            : subject;
      const target: NotificationTarget = {
        type: "email",
        messageId: message.id,
        ...(message.accountId ? { accountId: message.accountId } : {}),
        ...(message.folderId ? { folderId: message.folderId } : {}),
      };

      const notifUrl = buildNotificationUrl(target, window.location.href);

      const options = {
        body,
        icon: "/icon.svg",
        tag: `email-${message.id || Date.now()}`,
        data: {
          ...target,
          url: notifUrl,
        },
      };

      const showPlain = () => {
        const notif = new Notification(title, options);
        notif.onclick = () => {
          window.history.pushState({}, "", notifUrl);
          optionsRef.current.onNotificationClick?.(target);
          window.focus();
          notif.close();
        };
      };

      // Action buttons are only possible through a service worker.
      if (!("serviceWorker" in navigator)) return showPlain();
      const quickAction =
        prefs?.notificationAction === "trash"
          ? { action: "trash", title: "Delete" }
          : { action: "archive", title: "Archive" };
      navigator.serviceWorker
        .register("/sw.js")
        .then(() => navigator.serviceWorker.ready)
        .then((registration) =>
          registration.showNotification(title, {
            ...options,
            actions: [{ action: "mark-read", title: "Mark as read" }, quickAction],
          } as NotificationOptions),
        )
        .catch(showPlain);
    } catch (e) {
      console.warn("Could not display notification:", e);
    }
  }, []);

  const notifiedMessageIdsRef = useRef<Set<string>>(new Set());

  // A clicked service-worker notification asks the open tab to show the message.
  useEffect(() => {
    if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
    const onMessage = (event: MessageEvent) => {
      if (event.data?.type !== "notification-open" || typeof event.data.url !== "string") return;
      const url = new URL(event.data.url, window.location.origin);
      if (url.origin !== window.location.origin) return;
      const target = parseNotificationTarget(url.href);
      if (!target) return;
      window.history.pushState({}, "", url.href);
      optionsRef.current.onNotificationClick?.(target);
    };
    navigator.serviceWorker.addEventListener("message", onMessage);
    return () => navigator.serviceWorker.removeEventListener("message", onMessage);
  }, []);

  useEffect(() => {
    if (!enabled) return;
    let reconnectTimer: NodeJS.Timeout;

    function connect() {
      if (eventSourceRef.current) {
        eventSourceRef.current.close();
      }

      const es = new EventSource("/api/events");
      eventSourceRef.current = es;

      es.onopen = () => {
        setIsConnected(true);
      };

      es.onmessage = (e) => {
        try {
          const payload: StreamPayload = JSON.parse(e.data);

          switch (payload.type) {
            case "connected":
              setIsConnected(true);
              break;

            case "new-message": {
              const msg = payload.data?.message;
              const isOutbound =
                Boolean(payload.data?.isDraft) ||
                Boolean(payload.data?.isSent) ||
                Boolean(msg?.isSent) ||
                payload.data?.folderSpecialUse === "\\Sent" ||
                msg?.folder?.specialUse === "\\Sent";

              const isBackfill = Boolean(payload.data?.isBackfill);
              const isRead = msg?.isRead === true;
              const msgDate = msg?.date ? new Date(msg.date).getTime() : 0;
              // Message is considered old if sent more than 10 minutes ago
              const isOld = msgDate > 0 && Date.now() - msgDate > 10 * 60 * 1000;

              // Only play chime and show notification for genuine NEW, UNREAD, INBOUND, RECENT messages
              const prefs = optionsRef.current.preferences;
              const wanted =
                prefs?.notifications !== false &&
                !prefs?.mutedAccountIds.includes(msg?.accountId) &&
                shouldNotifyFolder(msg?.folder?.specialUse, msg?.folder?.name || "");
              const shouldNotify = wanted && !isOutbound && !isBackfill && !isRead && !isOld;

              if (shouldNotify && msg) {
                const msgId = msg.id || `${msg.uid}-${msgDate}`;
                if (!notifiedMessageIdsRef.current.has(msgId)) {
                  notifiedMessageIdsRef.current.add(msgId);
                  if (notifiedMessageIdsRef.current.size > 500) {
                    const first = notifiedMessageIdsRef.current.values().next().value;
                    if (first) notifiedMessageIdsRef.current.delete(first);
                  }

                  const soundPref =
                    typeof window !== "undefined"
                      ? localStorage.getItem("omnimail_sound_enabled") !== "false"
                      : true;
                  if (optionsRef.current.enableSound !== false && soundPref && prefs?.notificationSound !== false) {
                    playChime();
                  }
                  const previewPref =
                    typeof window !== "undefined"
                      ? localStorage.getItem("omnimail_preview_enabled") !== "false"
                      : true;
                  showDesktopNotification(msg, previewPref);
                }
              }
              optionsRef.current.onNewMessage?.(payload.data);
              break;
            }

            case "message-updated":
              optionsRef.current.onMessageUpdated?.(payload.data);
              break;

            case "message-deleted":
              optionsRef.current.onMessageDeleted?.(payload.data);
              break;

            case "folder-updated":
              optionsRef.current.onFolderUpdated?.(payload.data);
              break;

            case "sync-status":
              optionsRef.current.onSyncStatus?.(payload.data);
              break;

            case "calendar-updated":
              optionsRef.current.onCalendarUpdated?.(payload.data);
              break;

            case "scheduled-updated":
              optionsRef.current.onScheduledUpdated?.(payload.data);
              break;

            case "accounts-changed":
              optionsRef.current.onAccountsChanged?.(payload.data);
              break;

            default:
              break;
          }
        } catch (err) {
          // Heartbeat or comment
        }
      };

      es.onerror = () => {
        setIsConnected(false);
        es.close();
        // Exponential / backoff reconnection after 5 seconds
        clearTimeout(reconnectTimer);
        reconnectTimer = setTimeout(connect, 5000);
      };
    }

    connect();

    return () => {
      clearTimeout(reconnectTimer);
      if (eventSourceRef.current) {
        eventSourceRef.current.close();
        eventSourceRef.current = null;
      }
    };
  }, [enabled, showDesktopNotification]);

  return {
    isConnected,
    notificationPermission,
    requestNotificationPermission,
  };
}

export default useLiveStream;
