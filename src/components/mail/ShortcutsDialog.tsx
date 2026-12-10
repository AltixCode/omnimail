"use client";

import { useEffect, useRef } from "react";
import { SHORTCUTS } from "@/lib/shortcuts";

export function ShortcutsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (open && !ref.current?.open) ref.current?.showModal();
    if (!open) ref.current?.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      onClose={onClose}
      closedby="any"
      aria-label="Keyboard shortcuts"
      className="m-auto w-80 max-w-[90vw] rounded-2xl border border-slate-200 bg-white p-5 text-slate-800 shadow-2xl backdrop:bg-slate-950/50"
    >
      <h2 className="mb-3 text-sm font-bold">Keyboard shortcuts</h2>
      <dl className="space-y-1.5 text-sm">
        {SHORTCUTS.map((s) => (
          <div key={s.key} className="flex items-center justify-between gap-4">
            <dt>{s.label}</dt>
            <dd>
              <kbd className="rounded-md border border-slate-300 bg-slate-100 px-2 py-0.5 text-xs">{s.key}</kbd>
            </dd>
          </div>
        ))}
      </dl>
      <form method="dialog" className="mt-4 text-right">
        <button className="rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white">Close</button>
      </form>
    </dialog>
  );
}
