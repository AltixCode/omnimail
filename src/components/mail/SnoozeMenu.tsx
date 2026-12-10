"use client";

import { useId, useRef, useState } from "react";
import { AlarmClock } from "lucide-react";
import { snoozeOptions } from "@/lib/snooze-options";

const when = new Intl.DateTimeFormat(undefined, { weekday: "short", hour: "numeric", minute: "2-digit" });

/** "Remind me later" button with the usual choices and a custom time. */
export function SnoozeMenu({ onSnooze, label }: { onSnooze: (until: Date) => void; label?: string }) {
  const id = useId().replace(/[^a-zA-Z0-9]/g, "");
  const menu = useRef<HTMLDivElement>(null);
  const [custom, setCustom] = useState("");
  const [now, setNow] = useState(() => new Date());
  const anchor = `--snooze-${id}`;

  const choose = (until: Date) => {
    menu.current?.hidePopover();
    onSnooze(until);
  };

  return (
    <>
      <button
        type="button"
        popoverTarget={`snooze-${id}`}
        onClick={() => setNow(new Date())}
        style={{ anchorName: anchor } as React.CSSProperties}
        className="p-1.5 text-slate-500 hover:text-sky-700 hover:bg-sky-50 rounded-lg transition-colors flex items-center gap-1 text-xs font-medium"
        title="Snooze"
        aria-label="Snooze"
      >
        <AlarmClock className="w-4 h-4" />
        {label && <span>{label}</span>}
      </button>
      <div
        ref={menu}
        id={`snooze-${id}`}
        popover="auto"
        style={{ positionAnchor: anchor } as React.CSSProperties}
        className="anchored-menu w-64 rounded-xl border border-slate-200 bg-white p-1.5 text-sm text-slate-800 shadow-xl"
      >
        {snoozeOptions(now).map((option) => (
          <button
            key={option.id}
            type="button"
            onClick={() => choose(option.until)}
            className="flex w-full items-center justify-between rounded-lg px-3 py-2 text-left hover:bg-slate-100"
          >
            <span>{option.label}</span>
            <span className="text-xs text-slate-500">{when.format(option.until)}</span>
          </button>
        ))}
        <form
          className="mt-1 flex items-center gap-1.5 border-t border-slate-200 px-2 pt-2"
          onSubmit={(e) => {
            e.preventDefault();
            const until = new Date(custom);
            if (until.getTime() > Date.now()) choose(until);
          }}
        >
          <input
            type="datetime-local"
            aria-label="Snooze until"
            required
            value={custom}
            onChange={(e) => setCustom(e.target.value)}
            className="min-w-0 flex-1 rounded-md border border-slate-300 bg-white px-2 py-1 text-xs"
          />
          <button type="submit" className="rounded-md bg-sky-600 px-2.5 py-1 text-xs font-semibold text-white">
            Set
          </button>
        </form>
      </div>
    </>
  );
}
