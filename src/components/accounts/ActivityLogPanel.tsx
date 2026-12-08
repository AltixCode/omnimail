"use client";

import { useCallback, useEffect, useState } from "react";
import { RefreshCw, CheckCircle2, XCircle, RotateCw, Info, Loader2, ChevronDown } from "lucide-react";
import { apiJson, errorMessage } from "@/lib/client-actions";

interface ActivityItem {
  id: string;
  accountId: string | null;
  category: string;
  action: string;
  status: string;
  message: string;
  details: unknown;
  correlationId: string | null;
  createdAt: string;
}

const CATEGORIES = [
  { value: "", label: "Everything" },
  { value: "send", label: "Sending" },
  { value: "sync", label: "Sync" },
  { value: "action", label: "Mailbox changes" },
  { value: "account", label: "Accounts" },
  { value: "scheduled", label: "Scheduled" },
  { value: "client", label: "Browser / app" },
];

const STATUSES = [
  { value: "", label: "Any result" },
  { value: "failure", label: "Failures" },
  { value: "retry", label: "Retries" },
  { value: "success", label: "Successes" },
];

const STATUS_ICON: Record<string, typeof CheckCircle2> = {
  success: CheckCircle2,
  failure: XCircle,
  retry: RotateCw,
  started: Loader2,
  info: Info,
};

const STATUS_CLASS: Record<string, string> = {
  success: "text-emerald-700",
  failure: "text-rose-700",
  retry: "text-amber-700",
  started: "text-slate-600",
  info: "text-blue-700",
};

/**
 * Settings → Activity: the user's own trail of sends (each step of each send,
 * grouped by its id), syncs, mailbox changes and account changes.
 */
export function ActivityLogPanel({ accounts }: { accounts: Array<{ id: string; label: string; emailAddress: string }> }) {
  const [category, setCategory] = useState("");
  const [status, setStatus] = useState("");
  const [accountId, setAccountId] = useState("");
  const [items, setItems] = useState<ActivityItem[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [traceId, setTraceId] = useState<string | null>(null);

  const load = useCallback(
    async (append: boolean, after?: string | null) => {
      setLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams({ limit: "50" });
        if (category) params.set("category", category);
        if (status) params.set("status", status);
        if (accountId) params.set("accountId", accountId);
        if (traceId) params.set("correlationId", traceId);
        if (append && after) params.set("cursor", after);
        const page = await apiJson<{ items: ActivityItem[]; nextCursor: string | null }>(`/api/logs?${params}`);
        setItems((prev) => (append ? [...prev, ...page.items] : page.items));
        setCursor(page.nextCursor);
      } catch (err) {
        setError(errorMessage(err));
      } finally {
        setLoading(false);
      }
    },
    [category, status, accountId, traceId],
  );

  useEffect(() => {
    void load(false);
  }, [load]);

  const accountName = (id: string | null) => {
    if (!id) return null;
    const a = accounts.find((x) => x.id === id);
    return a ? a.label || a.emailAddress : "removed account";
  };

  return (
    <section className="space-y-4" aria-labelledby="activity-heading">
      <div className="flex flex-wrap items-end gap-3">
        <div className="mr-auto">
          <h3 id="activity-heading" className="text-sm font-semibold text-slate-900">
            Activity log
          </h3>
          <p className="text-xs text-slate-600 text-pretty">
            Every send, sync and mailbox change OmniMail made for you in the last 30 days.
          </p>
        </div>
        <label className="text-xs text-slate-700">
          <span className="block mb-1 font-medium">Show</span>
          <select
            value={category}
            onChange={(e) => setCategory(e.target.value)}
            className="min-h-11 rounded-lg border border-slate-300 bg-white px-2 text-xs"
          >
            {CATEGORIES.map((c) => (
              <option key={c.value} value={c.value}>
                {c.label}
              </option>
            ))}
          </select>
        </label>
        <label className="text-xs text-slate-700">
          <span className="block mb-1 font-medium">Result</span>
          <select
            value={status}
            onChange={(e) => setStatus(e.target.value)}
            className="min-h-11 rounded-lg border border-slate-300 bg-white px-2 text-xs"
          >
            {STATUSES.map((c) => (
              <option key={c.value} value={c.value}>
                {c.label}
              </option>
            ))}
          </select>
        </label>
        <label className="text-xs text-slate-700">
          <span className="block mb-1 font-medium">Account</span>
          <select
            value={accountId}
            onChange={(e) => setAccountId(e.target.value)}
            className="min-h-11 rounded-lg border border-slate-300 bg-white px-2 text-xs max-w-48"
          >
            <option value="">All accounts</option>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.label || a.emailAddress}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          onClick={() => void load(false)}
          className="min-h-11 min-w-11 inline-grid place-items-center rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-blue-600"
          aria-label="Refresh activity log"
        >
          <RefreshCw className={`w-4 h-4 ${loading ? "animate-spin" : ""}`} aria-hidden="true" />
        </button>
      </div>

      {traceId && (
        <div className="flex items-center justify-between rounded-lg bg-blue-50 px-3 py-2 text-xs text-blue-900">
          <span>
            Showing every step of one operation (<code className="font-mono">{traceId.slice(0, 12)}…</code>)
          </span>
          <button
            type="button"
            className="min-h-11 px-3 font-semibold underline"
            onClick={() => setTraceId(null)}
          >
            Show all
          </button>
        </div>
      )}

      {error && (
        <p role="alert" className="rounded-lg bg-rose-50 px-3 py-2 text-xs text-rose-800">
          Could not load the log: {error}
        </p>
      )}

      {!error && items.length === 0 && !loading && (
        <p className="py-10 text-center text-xs text-slate-600">Nothing logged for this filter yet.</p>
      )}

      <ol className="divide-y divide-slate-100 rounded-xl border border-slate-200 bg-white">
        {items.map((item) => {
          const Icon = STATUS_ICON[item.status] ?? Info;
          const acc = accountName(item.accountId);
          const hasDetails = Boolean(item.details && typeof item.details === "object" && Object.keys(item.details as object).length > 0);
          return (
            <li key={item.id} className="grid grid-cols-[auto_1fr] gap-3 px-3 py-2.5">
              <Icon className={`mt-0.5 w-4 h-4 ${STATUS_CLASS[item.status] ?? "text-slate-600"}`} aria-label={item.status} />
              <div className="min-w-0">
                <p className="text-xs text-slate-900 text-pretty break-words">{item.message}</p>
                <p className="mt-0.5 flex flex-wrap gap-x-2 text-[11px] text-slate-600">
                  <time dateTime={item.createdAt}>{new Date(item.createdAt).toLocaleString()}</time>
                  <span>
                    {item.category} · {item.action}
                  </span>
                  {acc && <span>{acc}</span>}
                  {item.correlationId && !traceId && (
                    <button
                      type="button"
                      className="font-medium text-blue-700 underline"
                      onClick={() => setTraceId(item.correlationId)}
                    >
                      All steps
                    </button>
                  )}
                </p>
                {hasDetails && (
                  <details className="mt-1 group">
                    <summary className="cursor-pointer list-none text-[11px] font-medium text-slate-700 inline-flex items-center gap-1">
                      <ChevronDown className="w-3 h-3 transition-transform group-open:rotate-180" aria-hidden="true" />
                      Details
                    </summary>
                    <pre className="mt-1 max-h-48 overflow-auto rounded bg-slate-50 p-2 text-[11px] text-slate-800 whitespace-pre-wrap break-all">
                      {JSON.stringify(item.details, null, 2)}
                    </pre>
                  </details>
                )}
              </div>
            </li>
          );
        })}
      </ol>

      {cursor && (
        <button
          type="button"
          disabled={loading}
          onClick={() => void load(true, cursor)}
          className="min-h-11 w-full rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-800 hover:bg-slate-50"
        >
          {loading ? "Loading…" : "Load older entries"}
        </button>
      )}
    </section>
  );
}
