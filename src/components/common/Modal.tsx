"use client";

import { useEffect, useRef } from "react";

/** A native modal dialog: Escape, click outside and focus handling come from the browser. */
export function Modal({
  title,
  onClose,
  wide = false,
  children,
}: {
  title: string;
  onClose: () => void;
  wide?: boolean;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);
  return (
    <dialog
      ref={ref}
      onClose={onClose}
      closedby="any"
      aria-label={title}
      className={`m-auto max-h-[90dvh] ${wide ? "w-[min(60rem,94vw)]" : "w-[min(26rem,94vw)]"} rounded-2xl border border-slate-200 bg-white p-5 text-slate-800 shadow-2xl backdrop:bg-slate-950/50`}
    >
      <h2 className="mb-3 text-base font-bold text-balance">{title}</h2>
      {children}
    </dialog>
  );
}

export const primaryButton =
  "min-h-9 rounded-lg bg-sky-700 px-3.5 text-sm font-semibold text-white hover:bg-sky-800 disabled:opacity-60";
export const quietButton =
  "min-h-9 rounded-lg border border-slate-300 bg-white px-3.5 text-sm font-medium text-slate-700 hover:bg-slate-50";
export const dangerButton =
  "min-h-9 rounded-lg bg-rose-700 px-3.5 text-sm font-semibold text-white hover:bg-rose-800 disabled:opacity-60";
export const fieldClass =
  "min-h-9 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-800 focus-visible:outline-2 focus-visible:outline-sky-600";
