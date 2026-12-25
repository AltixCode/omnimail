"use client";

import { useEffect, useRef, useSyncExternalStore } from "react";
import { CheckCircle2, AlertTriangle, XCircle, Info, Loader2, X } from "lucide-react";
import { dismiss, getServerToasts, getToasts, subscribeToasts, type Toast } from "@/lib/toast";

const ICONS = {
  success: CheckCircle2,
  error: XCircle,
  warning: AlertTriangle,
  info: Info,
  loading: Loader2,
} as const;

/**
 * Renders in the top layer (popover="manual"), so toasts stay above the
 * composer and every modal without a z-index contest.
 */
export function Toaster() {
  const toasts = useSyncExternalStore(subscribeToasts, getToasts, getServerToasts);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = ref.current as (HTMLDivElement & { showPopover?: () => void; hidePopover?: () => void }) | null;
    if (!el?.showPopover) return;
    try {
      if (toasts.length > 0 && !el.matches(":popover-open")) el.showPopover();
      else if (toasts.length === 0 && el.matches(":popover-open")) el.hidePopover?.();
    } catch {
      // older browsers: the fixed-position fallback below still shows them
    }
  }, [toasts.length]);

  return (
    <div ref={ref} popover="manual" className="omni-toaster" aria-label="Notifications">
      <ol className="omni-toast-list">
        {toasts.map((t) => (
          <ToastItem key={t.id} t={t} />
        ))}
      </ol>
    </div>
  );
}

function ToastItem({ t }: { t: Toast }) {
  const Icon = ICONS[t.kind];
  return (
    <li
      className="omni-toast"
      data-kind={t.kind}
      role={t.kind === "error" ? "alert" : "status"}
      aria-live={t.kind === "error" ? "assertive" : "polite"}
    >
      <Icon className="omni-toast-icon" aria-hidden="true" data-spin={t.kind === "loading" || undefined} />
      <div className="omni-toast-body">
        <p className="omni-toast-title">{t.title}</p>
        {t.description && <p className="omni-toast-desc">{t.description}</p>}
      </div>
      {t.action && (
        <button
          type="button"
          className="omni-toast-action"
          onClick={() => {
            // A failed action's Retry reuses its toast; an Undo works once.
            if (t.kind === "success") dismiss(t.id);
            t.action!.onClick();
          }}
        >
          {t.action.label}
        </button>
      )}
      {t.kind !== "loading" && (
        <button type="button" className="omni-toast-close" aria-label="Dismiss notification" onClick={() => dismiss(t.id)}>
          <X aria-hidden="true" />
        </button>
      )}
    </li>
  );
}
