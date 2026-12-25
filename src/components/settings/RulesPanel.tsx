"use client";

import { useCallback, useEffect, useState } from "react";
import { Pencil, Play, Plus, Trash2, X } from "lucide-react";
import { fieldClass, primaryButton, quietButton } from "@/components/common/Modal";
import { apiJson, errorMessage, postJson, runAction } from "@/lib/client-actions";
import { folderRole } from "@/lib/folder-roles";
import type { RuleAction, RuleCondition, RuleInput } from "@/lib/mail-rules";

type Rule = RuleInput & { id: string; enabled: boolean };
interface PanelAccount {
  id: string;
  label: string;
  emailAddress: string;
}
interface PanelFolder {
  id: string;
  accountId: string;
  name: string;
  path: string;
  specialUse?: string | null;
}

const FIELD_LABELS: Record<RuleCondition["field"], string> = {
  from: "Sender",
  to: "Recipient",
  subject: "Subject",
  body: "Message text",
  attachment: "Attachment",
};
const OP_LABELS: Record<RuleCondition["op"], string> = {
  contains: "contains",
  not_contains: "does not contain",
  is: "is exactly",
};
const FILING: [string, string][] = [
  ["", "Leave in the inbox"],
  ["archive", "Archive"],
  ["trash", "Move to Trash"],
  ["spam", "Move to Spam"],
];

export const ruleForSender = (sender: string): RuleInput => ({
  name: `Mail from ${sender}`,
  accountId: null,
  match: "all",
  conditions: [{ field: "from", op: "contains", value: sender }],
  actions: [],
});
const EMPTY: RuleInput = { ...ruleForSender(""), name: "" };

const isFiling = (a: RuleAction) => a.type !== "mark_read" && a.type !== "star";
const filingValue = (actions: RuleAction[]) => {
  const filing = actions.find(isFiling);
  return !filing ? "" : filing.type === "move" ? `move:${filing.folder}` : filing.type;
};

function describe(rule: Rule): string {
  const when = rule.conditions
    .map((c) => (c.field === "attachment" ? `${c.value === "yes" ? "has" : "has no"} attachment` : `${FIELD_LABELS[c.field].toLowerCase()} ${OP_LABELS[c.op]} "${c.value}"`))
    .join(rule.match === "any" ? " or " : " and ");
  const then = rule.actions
    .map((a) => (a.type === "move" ? `move to ${a.folder}` : a.type === "mark_read" ? "mark as read" : a.type === "star" ? "star" : FILING.find(([v]) => v === a.type)?.[1].toLowerCase()))
    .join(", ");
  return `If ${when}: ${then}`;
}

export function RulesPanel({ accounts, folders, draft, onMailChanged }: {
  accounts: PanelAccount[];
  folders: PanelFolder[];
  /** A rule to start with, e.g. from an open message. */
  draft?: RuleInput | null;
  onMailChanged: () => void;
}) {
  const [rules, setRules] = useState<Rule[] | null>(null);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState<{ id?: string; rule: RuleInput } | null>(draft ? { rule: draft } : null);

  const load = useCallback(
    () =>
      apiJson<{ rules: Rule[] }>("/api/rules").then(
        (data) => {
          setRules(data.rules);
          setError("");
        },
        (err) => setError(errorMessage(err)),
      ),
    [],
  );
  useEffect(() => void load(), [load]);

  return (
    <div className="space-y-8">
      <section className="space-y-3">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold text-slate-800">Rules</h3>
            <p className="text-xs text-pretty text-slate-500">Run in this order on new inbox mail, also when OmniMail is closed.</p>
          </div>
          {!editing && (
            <button type="button" className={`${primaryButton} flex items-center gap-1.5`} onClick={() => setEditing({ rule: EMPTY })}>
              <Plus className="size-4" aria-hidden="true" /> New rule
            </button>
          )}
        </div>
        {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
        {editing && (
          <RuleForm
            key={editing.id ?? "new"}
            id={editing.id}
            initial={editing.rule}
            accounts={accounts}
            folders={folders}
            onCancel={() => setEditing(null)}
            onSaved={() => {
              setEditing(null);
              void load();
            }}
          />
        )}
        {rules && rules.length > 0 && (
          <ul className="divide-y divide-slate-200 rounded-xl border border-slate-200">
            {rules.map((rule) => (
              <li key={rule.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                <input
                  type="checkbox"
                  className="size-5 accent-sky-600"
                  aria-label={`Rule ${rule.name} is on`}
                  checked={rule.enabled}
                  onChange={(e) =>
                    void runAction({
                      label: "Change rule",
                      success: e.target.checked ? "Rule on" : "Rule off",
                      run: () => postJson(`/api/rules/${rule.id}`, { enabled: e.target.checked }, { method: "PATCH" }),
                    }).then(load)
                  }
                />
                <div className="min-w-48 flex-1">
                  <p className="text-sm font-semibold text-slate-800">{rule.name}</p>
                  <p className="text-xs text-pretty text-slate-500 [overflow-wrap:anywhere]">{describe(rule)}</p>
                </div>
                <div className="flex">
                  <IconButton
                    label={`Run ${rule.name} on the inbox now`}
                    onClick={() =>
                      void runAction({
                        label: "Run rule",
                        loading: "Running the rule…",
                        success: ({ matched }) => `${matched} message${matched === 1 ? "" : "s"} matched`,
                        run: () => apiJson<{ matched: number }>(`/api/rules/${rule.id}/run`, { method: "POST" }),
                      }).then(onMailChanged)
                    }
                  >
                    <Play className="size-4" />
                  </IconButton>
                  <IconButton label={`Edit ${rule.name}`} onClick={() => setEditing({ id: rule.id, rule })}>
                    <Pencil className="size-4" />
                  </IconButton>
                  <IconButton
                    label={`Delete ${rule.name}`}
                    onClick={() => {
                      if (!window.confirm(`Delete the rule "${rule.name}"? Mail it already moved stays where it is.`)) return;
                      void runAction({ label: "Delete rule", success: "Rule deleted", run: () => apiJson(`/api/rules/${rule.id}`, { method: "DELETE" }) }).then(load);
                    }}
                  >
                    <Trash2 className="size-4" />
                  </IconButton>
                </div>
              </li>
            ))}
          </ul>
        )}
        {rules?.length === 0 && !editing && (
          <p className="rounded-xl border border-dashed border-slate-300 px-4 py-6 text-center text-sm text-slate-500">
            No rules yet. A rule can file, star or mark mail by sender, subject or text.
          </p>
        )}
      </section>
      <BlockedSenders />
    </div>
  );
}

function IconButton({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" title={label} aria-label={label} onClick={onClick} className="grid size-9 place-items-center rounded-md text-slate-500 hover:bg-slate-100 hover:text-slate-800">
      {children}
    </button>
  );
}

function RuleForm({ id, initial, accounts, folders, onCancel, onSaved }: {
  id?: string;
  initial: RuleInput;
  accounts: PanelAccount[];
  folders: PanelFolder[];
  onCancel: () => void;
  onSaved: () => void;
}) {
  const [rule, setRule] = useState(initial);
  const [error, setError] = useState("");
  const change = (patch: Partial<RuleInput>) => setRule((r) => ({ ...r, ...patch }));
  const setCondition = (index: number, patch: Partial<RuleCondition>) =>
    change({ conditions: rule.conditions.with(index, { ...rule.conditions[index]!, ...patch }) });
  const toggle = (type: "mark_read" | "star", on: boolean) =>
    change({ actions: on ? [...rule.actions, { type }] : rule.actions.filter((a) => a.type !== type) });
  const file = (value: string) => {
    const rest = rule.actions.filter((a) => !isFiling(a));
    if (!value) return change({ actions: rest });
    change({
      actions: [...rest, value.startsWith("move:") ? { type: "move", folder: value.slice(5) } : { type: value as RuleAction["type"] }],
    });
  };
  const targets = new Set(
    folders.filter((f) => (!rule.accountId || f.accountId === rule.accountId) && folderRole({ ...f, specialUse: f.specialUse ?? null }) === null && !/^\[(gmail|google mail)\]$/i.test(f.path)).map((f) => f.path),
  );
  const filing = filingValue(rule.actions);

  const save = async () => {
    try {
      await postJson(id ? `/api/rules/${id}` : "/api/rules", rule, { method: id ? "PATCH" : "POST" });
      onSaved();
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  return (
    <form
      className="space-y-4 rounded-xl border border-slate-300 bg-slate-50 p-4"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <label className="block space-y-1 text-sm">
        <span className="font-medium text-slate-800">Name</span>
        <input className={`${fieldClass} w-full`} value={rule.name} maxLength={100} required onChange={(e) => change({ name: e.target.value })} />
      </label>
      {accounts.length > 1 && (
        <label className="block space-y-1 text-sm">
          <span className="font-medium text-slate-800">For</span>
          <select className={`${fieldClass} w-full`} value={rule.accountId ?? ""} onChange={(e) => change({ accountId: e.target.value || null })}>
            <option value="">All accounts</option>
            {accounts.map((a) => <option key={a.id} value={a.id}>{a.label} ({a.emailAddress})</option>)}
          </select>
        </label>
      )}
      <fieldset className="space-y-2">
        <legend className="mb-1 flex flex-wrap items-center gap-2 text-sm font-medium text-slate-800">
          If
          <select aria-label="How conditions combine" className={fieldClass} value={rule.match} onChange={(e) => change({ match: e.target.value === "any" ? "any" : "all" })}>
            <option value="all">all of these are true</option>
            <option value="any">any of these is true</option>
          </select>
        </legend>
        {rule.conditions.map((c, i) => (
          <div key={i} className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Look at"
              className={fieldClass}
              value={c.field}
              onChange={(e) => {
                const field = e.target.value as RuleCondition["field"];
                setCondition(i, field === "attachment" ? { field, op: "is", value: "yes" } : { field, ...(c.field === "attachment" ? { op: "contains" as const, value: "" } : {}) });
              }}
            >
              {Object.entries(FIELD_LABELS).map(([v, label]) => <option key={v} value={v}>{label}</option>)}
            </select>
            {c.field === "attachment" ? (
              <select aria-label="Attachment" className={fieldClass} value={c.value} onChange={(e) => setCondition(i, { value: e.target.value })}>
                <option value="yes">is there</option>
                <option value="no">is not there</option>
              </select>
            ) : (
              <>
                <select aria-label="Comparison" className={fieldClass} value={c.op} onChange={(e) => setCondition(i, { op: e.target.value as RuleCondition["op"] })}>
                  {Object.entries(OP_LABELS).map(([v, label]) => <option key={v} value={v}>{label}</option>)}
                </select>
                <input aria-label="Text to look for" className={`${fieldClass} min-w-40 flex-1`} value={c.value} required maxLength={500} onChange={(e) => setCondition(i, { value: e.target.value })} />
              </>
            )}
            {rule.conditions.length > 1 && (
              <IconButton label="Remove condition" onClick={() => change({ conditions: rule.conditions.toSpliced(i, 1) })}>
                <X className="size-4" />
              </IconButton>
            )}
          </div>
        ))}
        <button type="button" className="text-sm font-medium text-sky-700 hover:underline" onClick={() => change({ conditions: [...rule.conditions, { field: "subject", op: "contains", value: "" }] })}>
          Add condition
        </button>
      </fieldset>
      <fieldset className="space-y-2 text-sm text-slate-800">
        <legend className="mb-1 font-medium">Then</legend>
        <select aria-label="Where to file it" className={`${fieldClass} max-w-full`} value={filing} onChange={(e) => file(e.target.value)}>
          {FILING.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
          {filing.startsWith("move:") && !targets.has(filing.slice(5)) && <option value={filing}>Move to {filing.slice(5)} (missing)</option>}
          {[...targets].toSorted().map((path) => <option key={path} value={`move:${path}`}>Move to {path}</option>)}
        </select>
        {([["mark_read", "Mark as read"], ["star", "Star it"]] as const).map(([type, label]) => (
          <label key={type} className="flex items-center gap-2">
            <input type="checkbox" className="size-5 accent-sky-600" checked={rule.actions.some((a) => a.type === type)} onChange={(e) => toggle(type, e.target.checked)} />
            {label}
          </label>
        ))}
      </fieldset>
      {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
      <div className="flex justify-end gap-2">
        <button type="button" className={quietButton} onClick={onCancel}>Cancel</button>
        <button type="submit" className={primaryButton}>Save rule</button>
      </div>
    </form>
  );
}

function BlockedSenders() {
  const [senders, setSenders] = useState<{ email: string }[]>([]);
  const [email, setEmail] = useState("");
  const [error, setError] = useState("");
  const load = useCallback(
    () => apiJson<{ senders: { email: string }[] }>("/api/blocked-senders").then((d) => setSenders(d.senders), (err) => setError(errorMessage(err))),
    [],
  );
  useEffect(() => void load(), [load]);

  return (
    <section className="space-y-3">
      <div>
        <h3 className="text-sm font-bold text-slate-800">Blocked senders</h3>
        <p className="text-xs text-pretty text-slate-500">Their new mail goes straight to Spam, without a notification.</p>
      </div>
      <form
        className="flex flex-wrap gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          setError("");
          postJson("/api/blocked-senders", { email }).then(() => { setEmail(""); return load(); }, (err) => setError(errorMessage(err)));
        }}
      >
        <input aria-label="Address or @domain to block" placeholder="name@example.com or @example.com" className={`${fieldClass} min-w-56 flex-1`} value={email} required onChange={(e) => setEmail(e.target.value)} />
        <button type="submit" className={primaryButton}>Block</button>
      </form>
      {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
      {senders.length > 0 && (
        <ul className="divide-y divide-slate-200 rounded-xl border border-slate-200">
          {senders.map((s) => (
            <li key={s.email} className="flex items-center justify-between gap-3 py-1.5 pr-2 pl-4 text-sm text-slate-800">
              <span className="[overflow-wrap:anywhere]">{s.email}</span>
              <button
                type="button"
                className={quietButton}
                onClick={() => void runAction({ label: "Unblock", success: `${s.email} unblocked`, run: () => postJson("/api/blocked-senders", { email: s.email }, { method: "DELETE" }) }).then(load)}
              >
                Unblock
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
