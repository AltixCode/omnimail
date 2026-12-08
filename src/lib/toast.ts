/**
 * Tiny toast store (no dependency). Components subscribe with
 * useSyncExternalStore; anything can call toast.success / error / loading.
 */

export type ToastKind = "success" | "error" | "loading" | "info" | "warning";

export interface ToastAction {
  label: string;
  onClick: () => void;
}

export interface Toast {
  id: string;
  kind: ToastKind;
  title: string;
  description?: string;
  action?: ToastAction;
  /** ms; 0 keeps it until dismissed. Loading toasts never auto-dismiss. */
  duration: number;
  createdAt: number;
}

type Listener = () => void;

const DEFAULT_DURATION: Record<ToastKind, number> = {
  success: 4000,
  info: 4000,
  warning: 8000,
  error: 0, // failures stay until the user reads them (they carry Retry)
  loading: 0,
};

let toasts: Toast[] = [];
const listeners = new Set<Listener>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();

function emit() {
  for (const l of listeners) l();
}

function schedule(t: Toast) {
  const prev = timers.get(t.id);
  if (prev) clearTimeout(prev);
  timers.delete(t.id);
  if (t.duration > 0 && t.kind !== "loading") {
    timers.set(
      t.id,
      setTimeout(() => dismiss(t.id), t.duration),
    );
  }
}

export interface ToastOptions {
  id?: string;
  description?: string;
  action?: ToastAction;
  duration?: number;
}

function upsert(kind: ToastKind, title: string, opts: ToastOptions = {}): string {
  const id = opts.id ?? crypto.randomUUID();
  const t: Toast = {
    id,
    kind,
    title,
    description: opts.description,
    action: opts.action,
    duration: opts.duration ?? DEFAULT_DURATION[kind],
    createdAt: Date.now(),
  };
  const idx = toasts.findIndex((x) => x.id === id);
  toasts = idx >= 0 ? toasts.with(idx, t) : [...toasts, t].slice(-5);
  schedule(t);
  emit();
  return id;
}

export function dismiss(id: string) {
  const timer = timers.get(id);
  if (timer) clearTimeout(timer);
  timers.delete(id);
  const next = toasts.filter((t) => t.id !== id);
  if (next.length !== toasts.length) {
    toasts = next;
    emit();
  }
}

export const toast = {
  success: (title: string, opts?: ToastOptions) => upsert("success", title, opts),
  error: (title: string, opts?: ToastOptions) => upsert("error", title, opts),
  warning: (title: string, opts?: ToastOptions) => upsert("warning", title, opts),
  info: (title: string, opts?: ToastOptions) => upsert("info", title, opts),
  loading: (title: string, opts?: ToastOptions) => upsert("loading", title, opts),
  dismiss,
};

export function subscribeToasts(l: Listener) {
  listeners.add(l);
  return () => listeners.delete(l);
}

export function getToasts(): Toast[] {
  return toasts;
}

const EMPTY: Toast[] = [];
export function getServerToasts(): Toast[] {
  return EMPTY;
}
