"use client";

import { useId, useRef } from "react";
import { Ban, Download, EllipsisVertical, FileCode2, Filter, Printer } from "lucide-react";

interface MessageMoreMenuProps {
  sender: string;
  /** Without a copy on the mail server there is no original to show. */
  hasOriginal: boolean;
  onPrint: () => void;
  onDownload: () => void;
  onShowOriginal: () => void;
  onBlockSender: () => void;
  onCreateRule: () => void;
}

/** The less frequent things to do with an open message. */
export function MessageMoreMenu(props: MessageMoreMenuProps) {
  const id = `more-${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  const menu = useRef<HTMLDivElement>(null);
  const items = [
    { label: "Print", Icon: Printer, run: props.onPrint },
    ...(props.hasOriginal
      ? [
          { label: "Download as .eml", Icon: Download, run: props.onDownload },
          { label: "Show original", Icon: FileCode2, run: props.onShowOriginal },
        ]
      : []),
    { label: "Create rule from this…", Icon: Filter, run: props.onCreateRule },
    { label: `Block ${props.sender}`, Icon: Ban, run: props.onBlockSender },
  ];
  return (
    <>
      <button
        type="button"
        popoverTarget={id}
        style={{ anchorName: `--${id}` } as React.CSSProperties}
        className="rounded-lg p-1.5 text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-800"
        title="More"
        aria-label="More actions"
      >
        <EllipsisVertical className="size-4" />
      </button>
      <div
        ref={menu}
        id={id}
        popover="auto"
        style={{ positionAnchor: `--${id}` } as React.CSSProperties}
        className="anchored-menu w-64 rounded-xl border border-slate-200 bg-white p-1.5 text-sm text-slate-800 shadow-xl"
      >
        {items.map(({ label, Icon, run }) => (
          <button
            key={label}
            type="button"
            onClick={() => {
              menu.current?.hidePopover();
              run();
            }}
            className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left hover:bg-slate-100"
          >
            <Icon className="size-4 shrink-0 text-slate-500" aria-hidden="true" />
            <span className="truncate">{label}</span>
          </button>
        ))}
      </div>
    </>
  );
}
