"use client";

import { useEffect, useState } from "react";
import { format } from "date-fns";
import { fieldClass, primaryButton } from "@/components/common/Modal";
import { apiJson, errorMessage, postJson } from "@/lib/client-actions";
import { toast } from "@/lib/toast";

interface Vacation {
  enabled: boolean;
  subject: string;
  message: string;
  start: string | null;
  end: string | null;
}
interface PanelAccount {
  id: string;
  label: string;
  emailAddress: string;
}

export function VacationPanel({ accounts }: { accounts: PanelAccount[] }) {
  return (
    <div className="space-y-6">
      <div>
        <h3 className="text-sm font-bold text-slate-800">Vacation reply</h3>
        <p className="text-xs text-pretty text-slate-500">
          Answers people who write to you while you are away: once per person every four days, never to newsletters, mailing lists or other automatic mail.
        </p>
      </div>
      {accounts.length === 0 && <p className="text-sm text-slate-500">Connect a mail account first.</p>}
      {accounts.map((account) => <VacationForm key={account.id} account={account} />)}
    </div>
  );
}

const toInput = (iso: string | null) => (iso ? format(new Date(iso), "yyyy-MM-dd'T'HH:mm") : "");
const toIso = (input: string) => (input ? new Date(input).toISOString() : null);

function VacationForm({ account }: { account: PanelAccount }) {
  const url = `/api/accounts/${account.id}/vacation`;
  const [form, setForm] = useState<Vacation | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let current = true;
    apiJson<Vacation>(url).then(
      (v) => current && setForm(v),
      (err) => current && setError(errorMessage(err)),
    );
    return () => void (current = false);
  }, [url]);
  const change = (patch: Partial<Vacation>) => setForm((f) => f && { ...f, ...patch });

  const save = async () => {
    if (!form) return;
    setError("");
    try {
      const saved = await postJson<Vacation>(url, form, { method: "PUT" });
      setForm(saved);
      toast.success(saved.enabled ? `Vacation reply is on for ${account.emailAddress}` : "Vacation reply is off");
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  return (
    <form
      className="space-y-3 rounded-xl border border-slate-200 p-4 text-sm text-slate-800"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <label className="flex items-center justify-between gap-3">
        <span>
          <span className="block font-semibold">{account.label}</span>
          <span className="block text-xs text-slate-500">{account.emailAddress}</span>
        </span>
        <input type="checkbox" aria-label={`Vacation reply for ${account.emailAddress}`} className="size-5 accent-sky-600" disabled={!form} checked={form?.enabled ?? false} onChange={(e) => change({ enabled: e.target.checked })} />
      </label>
      {form?.enabled && (
        <>
          <label className="block space-y-1">
            <span className="font-medium">Subject</span>
            <input className={`${fieldClass} w-full`} value={form.subject} maxLength={200} placeholder="Re: their subject" onChange={(e) => change({ subject: e.target.value })} />
          </label>
          <label className="block space-y-1">
            <span className="font-medium">Message</span>
            <textarea className={`${fieldClass} min-h-24 w-full [field-sizing:content]`} value={form.message} maxLength={10_000} required onChange={(e) => change({ message: e.target.value })} />
          </label>
          <div className="flex flex-wrap gap-3">
            <label className="space-y-1">
              <span className="block font-medium">From (optional)</span>
              <input type="datetime-local" className={fieldClass} value={toInput(form.start)} onChange={(e) => change({ start: toIso(e.target.value) })} />
            </label>
            <label className="space-y-1">
              <span className="block font-medium">Until (optional)</span>
              <input type="datetime-local" className={fieldClass} value={toInput(form.end)} onChange={(e) => change({ end: toIso(e.target.value) })} />
            </label>
          </div>
        </>
      )}
      {error && <p role="alert" className="text-rose-700">{error}</p>}
      {form && <div className="text-right"><button type="submit" className={primaryButton}>Save</button></div>}
    </form>
  );
}
