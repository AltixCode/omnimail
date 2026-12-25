"use client";

import { useState } from "react";
import { dangerButton, fieldClass, Modal, primaryButton, quietButton } from "@/components/common/Modal";
import { apiJson, errorMessage, postJson } from "@/lib/client-actions";
import { toast } from "@/lib/toast";

export type FolderTask =
  | { mode: "create"; accountId: string; parent?: { id: string; name: string } }
  | { mode: "rename" | "delete"; folder: { id: string; name: string; totalCount: number } };

/** New folder, rename and delete. The dialog stays open with the reason when the mail server refuses. */
export function FolderDialog({ task, onClose, onDone }: { task: FolderTask; onClose: () => void; onDone: () => void }) {
  const [name, setName] = useState(task.mode === "rename" ? task.folder.name : "");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    setBusy(true);
    setError("");
    try {
      if (task.mode === "create") {
        await postJson("/api/folders", { accountId: task.accountId, parentId: task.parent?.id, name });
        toast.success(`Folder "${name.trim()}" created`);
      } else if (task.mode === "rename") {
        await postJson(`/api/folders/${task.folder.id}`, { name }, { method: "PATCH" });
        toast.success(`Renamed to "${name.trim()}"`);
      } else {
        await apiJson(`/api/folders/${task.folder.id}`, { method: "DELETE" });
        toast.success(`Folder "${task.folder.name}" deleted`);
      }
      onDone();
      onClose();
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };

  const title =
    task.mode === "create"
      ? task.parent ? `New folder in ${task.parent.name}` : "New folder"
      : task.mode === "rename" ? "Rename folder" : `Delete "${task.folder.name}"?`;
  return (
    <Modal title={title} onClose={onClose}>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        {task.mode === "delete" ? (
          <p className="text-sm text-pretty text-slate-600">
            The folder is deleted on the mail server too. Mail in it moves to Trash; Gmail keeps it in All Mail.
          </p>
        ) : (
          <label className="block space-y-1 text-sm">
            <span className="font-medium">Name</span>
            <input
              className={`${fieldClass} w-full`}
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={100}
              required
              autoFocus
              aria-describedby={error ? "folder-error" : undefined}
            />
          </label>
        )}
        {error && <p id="folder-error" role="alert" className="text-sm text-rose-700">{error}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" className={quietButton} onClick={onClose}>Cancel</button>
          <button type="submit" disabled={busy} className={task.mode === "delete" ? dangerButton : primaryButton}>
            {busy ? "Working…" : task.mode === "create" ? "Create" : task.mode === "rename" ? "Rename" : "Delete folder"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
