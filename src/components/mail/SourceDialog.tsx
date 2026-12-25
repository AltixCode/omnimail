"use client";

import { useEffect, useState } from "react";
import { Modal, primaryButton, quietButton } from "@/components/common/Modal";
import { toast } from "@/lib/toast";

/** Longer sources are cut on screen; the download has everything. */
const SHOWN = 300_000;

export const originalUrl = (messageId: string, download = false) =>
  `/api/messages/${encodeURIComponent(messageId)}/source${download ? "?download=1" : ""}`;

/** Saves the message as an .eml file, or says why the server could not give it. */
export async function downloadOriginal(messageId: string) {
  const id = toast.loading("Fetching the original…");
  try {
    const res = await fetch(originalUrl(messageId, true));
    if (!res.ok) throw new Error((await res.json().catch(() => null))?.error ?? "The download failed");
    const url = URL.createObjectURL(await res.blob());
    const link = document.createElement("a");
    link.href = url;
    link.download = res.headers.get("content-disposition")?.match(/filename="([^"]+)"/)?.[1] ?? "message.eml";
    link.click();
    URL.revokeObjectURL(url);
    toast.success("Message downloaded", { id, description: link.download });
  } catch (err) {
    toast.error("Download failed", { id, description: err instanceof Error ? err.message : String(err) });
  }
}

export function SourceDialog({ messageId, onClose }: { messageId: string; onClose: () => void }) {
  const [state, setState] = useState<{ text?: string; error?: string }>({});
  useEffect(() => {
    const abort = new AbortController();
    fetch(originalUrl(messageId), { signal: abort.signal })
      .then(async (res) => {
        if (!res.ok) throw new Error((await res.json().catch(() => null))?.error ?? "The original could not be loaded");
        setState({ text: await res.text() });
      })
      .catch((err: Error) => {
        if (err.name !== "AbortError") setState({ error: err.message });
      });
    return () => abort.abort();
  }, [messageId]);

  const { text, error } = state;
  return (
    <Modal title="Original message" onClose={onClose} wide>
      {error ? (
        <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-900">{error}</p>
      ) : (
        <pre
          tabIndex={0}
          aria-busy={text === undefined}
          className="max-h-[65dvh] overflow-auto rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs whitespace-pre-wrap text-slate-800 select-text [overflow-wrap:anywhere]"
        >
          {text === undefined ? "Loading from the mail server…" : text.slice(0, SHOWN)}
          {text && text.length > SHOWN && "\n\n… The rest is in the downloaded file."}
        </pre>
      )}
      <div className="mt-4 flex flex-wrap justify-end gap-2">
        {text !== undefined && (
          <>
            <button
              type="button"
              className={quietButton}
              onClick={() =>
                navigator.clipboard.writeText(text).then(
                  () => toast.success("Copied"),
                  () => toast.error("Could not copy"),
                )
              }
            >
              Copy
            </button>
            <button type="button" className={quietButton} onClick={() => void downloadOriginal(messageId)}>
              Download .eml
            </button>
          </>
        )}
        <button type="button" className={primaryButton} onClick={onClose}>Close</button>
      </div>
    </Modal>
  );
}
