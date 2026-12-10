"use client";

import { useState } from "react";
import { Trash2 } from "lucide-react";
import { postJson, runAction } from "@/lib/client-actions";
import { MAX_TEMPLATES, SWIPE_ACTIONS, UNDO_SEND_CHOICES, type Preferences } from "@/lib/preferences";
import { SHORTCUTS } from "@/lib/shortcuts";

interface PanelAccount {
  id: string;
  label: string;
  emailAddress: string;
  signature?: string | null;
}

interface PreferencesPanelProps {
  preferences: Preferences;
  onChange: (patch: Partial<Preferences>) => void;
  accounts: PanelAccount[];
  onAccountsChanged: () => void;
}

const SWIPE_LABELS: Record<(typeof SWIPE_ACTIONS)[number], string> = {
  archive: "Archive",
  trash: "Move to Trash",
  read: "Mark read or unread",
  star: "Star",
  spam: "Report spam",
  snooze: "Snooze",
  none: "Nothing",
};

const field =
  "rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-800 min-w-44 focus-visible:outline-2 focus-visible:outline-sky-600";

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-3">
      <h3 className="text-sm font-bold text-slate-800">{title}</h3>
      <div className="divide-y divide-slate-200 rounded-xl border border-slate-200">{children}</div>
    </section>
  );
}

function Row({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
      <span className="min-w-0">
        <span className="block text-sm text-slate-800">{label}</span>
        {hint && <span className="block text-xs text-slate-500">{hint}</span>}
      </span>
      {children}
    </label>
  );
}

function Choice<T extends string | number>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: ReadonlyArray<readonly [T, string]>;
  onChange: (value: T) => void;
}) {
  return (
    <select
      className={field}
      value={value}
      onChange={(e) => {
        const next = options.find(([v]) => String(v) === e.target.value);
        if (next) onChange(next[0]);
      }}
    >
      {options.map(([v, label]) => (
        <option key={v} value={v}>
          {label}
        </option>
      ))}
    </select>
  );
}

function Toggle({ checked, onChange }: { checked: boolean; onChange: (value: boolean) => void }) {
  return (
    <input
      type="checkbox"
      className="size-5 accent-sky-600"
      checked={checked}
      onChange={(e) => onChange(e.target.checked)}
    />
  );
}

function Signature({ account, onSaved }: { account: PanelAccount; onSaved: () => void }) {
  const [text, setText] = useState(account.signature ?? "");
  const changed = text !== (account.signature ?? "");
  return (
    <div className="space-y-2 px-4 py-3">
      <label className="block text-sm text-slate-800" htmlFor={`signature-${account.id}`}>
        {account.label} <span className="text-slate-500">({account.emailAddress})</span>
      </label>
      <textarea
        id={`signature-${account.id}`}
        className={`${field} w-full [field-sizing:content] min-h-16`}
        value={text}
        maxLength={5000}
        placeholder="No signature"
        onChange={(e) => setText(e.target.value)}
      />
      {changed && (
        <button
          type="button"
          className="rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-700"
          onClick={() =>
            void runAction({
              label: "Save signature",
              success: "Signature saved",
              accountId: account.id,
              run: () => postJson(`/api/accounts/${account.id}`, { signature: text }, { method: "PATCH" }),
            }).then((res) => res !== undefined && onSaved())
          }
        >
          Save signature
        </button>
      )}
    </div>
  );
}

function Templates({ preferences, onChange }: Pick<PreferencesPanelProps, "preferences" | "onChange">) {
  const [name, setName] = useState("");
  const [body, setBody] = useState("");
  const { templates } = preferences;
  return (
    <>
      {templates.map((t) => (
        <div key={t.id} className="flex items-start justify-between gap-3 px-4 py-3">
          <div className="min-w-0">
            <p className="text-sm font-semibold text-slate-800">{t.name}</p>
            <p className="line-clamp-2 whitespace-pre-line text-xs text-slate-500">{t.body}</p>
          </div>
          <button
            type="button"
            aria-label={`Delete template ${t.name}`}
            className="rounded-md p-2 text-slate-500 hover:bg-rose-50 hover:text-rose-600"
            onClick={() => onChange({ templates: templates.filter((x) => x.id !== t.id) })}
          >
            <Trash2 className="size-4" />
          </button>
        </div>
      ))}
      {templates.length < MAX_TEMPLATES && (
        <form
          className="space-y-2 px-4 py-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (!name.trim() || !body.trim()) return;
            onChange({ templates: [...templates, { id: crypto.randomUUID(), name, body }] });
            setName("");
            setBody("");
          }}
        >
          <input
            aria-label="Template name"
            className={`${field} w-full`}
            placeholder="Template name"
            value={name}
            maxLength={100}
            required
            onChange={(e) => setName(e.target.value)}
          />
          <textarea
            aria-label="Template text"
            className={`${field} w-full [field-sizing:content] min-h-16`}
            placeholder="Text to insert"
            value={body}
            required
            onChange={(e) => setBody(e.target.value)}
          />
          <button type="submit" className="rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-700">
            Add template
          </button>
        </form>
      )}
    </>
  );
}

export function PreferencesPanel({ preferences, onChange, accounts, onAccountsChanged }: PreferencesPanelProps) {
  const p = preferences;
  return (
    <div className="space-y-6">
      <Section title="Appearance">
        <Row label="Theme">
          <Choice
            value={p.theme}
            options={[["system", "Match my device"], ["light", "Light"], ["dark", "Dark"]]}
            onChange={(theme) => onChange({ theme })}
          />
        </Row>
        <Row label="List density">
          <Choice
            value={p.density}
            options={[["comfortable", "Comfortable"], ["compact", "Compact"]]}
            onChange={(density) => onChange({ density })}
          />
        </Row>
        <Row label="Preview text in the list">
          <Choice
            value={p.previewLines}
            options={[[0, "None"], [1, "One line"], [2, "Two lines"]]}
            onChange={(previewLines) => onChange({ previewLines })}
          />
        </Row>
      </Section>

      <Section title="Notifications">
        <Row label="Notify me about new mail" hint="Phones and open browser tabs.">
          <Toggle checked={p.notifications} onChange={(notifications) => onChange({ notifications })} />
        </Row>
        {p.notifications && (
          <>
            <Row label="Show in the notification">
              <Choice
                value={p.notificationPreview}
                options={[["full", "Sender, subject and preview"], ["subject", "Sender and subject"], ["none", "Nothing about the email"]]}
                onChange={(notificationPreview) => onChange({ notificationPreview })}
              />
            </Row>
            <Row label="Quick action button">
              <Choice
                value={p.notificationAction}
                options={[["archive", "Archive"], ["trash", "Delete"]]}
                onChange={(notificationAction) => onChange({ notificationAction })}
              />
            </Row>
            <Row label="Play a sound">
              <Toggle checked={p.notificationSound} onChange={(notificationSound) => onChange({ notificationSound })} />
            </Row>
            {accounts.map((account) => (
              <Row key={account.id} label={account.label} hint={account.emailAddress}>
                <Toggle
                  checked={!p.mutedAccountIds.includes(account.id)}
                  onChange={(on) =>
                    onChange({
                      mutedAccountIds: on
                        ? p.mutedAccountIds.filter((id) => id !== account.id)
                        : [...p.mutedAccountIds, account.id],
                    })
                  }
                />
              </Row>
            ))}
          </>
        )}
      </Section>

      <Section title="Reading">
        <Row label="Mark mail as read when opened">
          <Toggle checked={p.markReadOnOpen} onChange={(markReadOnOpen) => onChange({ markReadOnOpen })} />
        </Row>
        <Row label="Remote images" hint="Loading them can tell a sender you opened the mail.">
          <Choice
            value={p.remoteImages}
            options={[["ask", "Ask, except trusted senders"], ["always", "Always load"]]}
            onChange={(remoteImages) => onChange({ remoteImages })}
          />
        </Row>
        <Row label="Ask before deleting">
          <Toggle checked={p.confirmDelete} onChange={(confirmDelete) => onChange({ confirmDelete })} />
        </Row>
        <Row
          label="Keyboard shortcuts"
          hint={SHORTCUTS.slice(0, 6).map((s) => `${s.key} ${s.label.toLowerCase()}`).join(", ") + ", ? for all"}
        >
          <Toggle checked={p.keyboardShortcuts} onChange={(keyboardShortcuts) => onChange({ keyboardShortcuts })} />
        </Row>
      </Section>

      <Section title="Writing">
        <Row label="Undo send" hint="How long a sent email can still be taken back.">
          <Choice
            value={p.undoSendSeconds}
            options={UNDO_SEND_CHOICES.map((s) => [s, s === 0 ? "Off" : `${s} seconds`] as const)}
            onChange={(undoSendSeconds) => onChange({ undoSendSeconds })}
          />
        </Row>
        <Row label="Reply button replies to everyone">
          <Toggle checked={p.defaultReplyAll} onChange={(defaultReplyAll) => onChange({ defaultReplyAll })} />
        </Row>
        <Row label="Write new mail from">
          <Choice
            value={p.defaultAccountId ?? ""}
            options={[["", "The account I am viewing"], ...accounts.map((a) => [a.id, a.label] as const)]}
            onChange={(id) => onChange({ defaultAccountId: id || null })}
          />
        </Row>
      </Section>

      {accounts.length > 0 && (
        <Section title="Signatures">
          {accounts.map((account) => (
            <Signature key={account.id} account={account} onSaved={onAccountsChanged} />
          ))}
        </Section>
      )}

      <Section title="Templates">
        <Templates preferences={p} onChange={onChange} />
      </Section>

      <Section title="Phone app swipe actions">
        <Row label="Swipe left">
          <Choice
            value={p.swipeLeft}
            options={SWIPE_ACTIONS.map((a) => [a, SWIPE_LABELS[a]] as const)}
            onChange={(swipeLeft) => onChange({ swipeLeft })}
          />
        </Row>
        <Row label="Swipe right">
          <Choice
            value={p.swipeRight}
            options={SWIPE_ACTIONS.map((a) => [a, SWIPE_LABELS[a]] as const)}
            onChange={(swipeRight) => onChange({ swipeRight })}
          />
        </Row>
      </Section>
    </div>
  );
}
