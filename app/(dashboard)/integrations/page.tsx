"use client";

import { Suspense, useCallback, useEffect, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Copy, Download, Globe, KeyRound, Mail, Send, Users } from "lucide-react";
import { AppsList, type CrmLink } from "./AppsList";
import { Webhooks } from "./Webhooks";
import { AutoCard, Pill, call, when, ghostButton as ghost, primaryButton as button, inputClass as input } from "./shared";

type Form = { id: string; name: string; active: boolean; signups: number };
type Event = { id: string; kind: "signup" | "open" | "click"; email: string; detail: string; status: string; result: string; attempts: number; at: string };
type Key = { id: string; name: string; hint: string; canSend: boolean; canAddContacts?: boolean; createdAt: string; lastUsedAt: string | null; revoked: boolean };
type Sent = { month: { sent: number; skipped: number; failed: number }; list: { id: string; source: string; from: string; to: string; subject: string; bulk: boolean; status: "sent" | "skipped" | "failed"; reason: string; createdAt: string }[] };
type Tab = "apps" | "automations" | "keys";

const card = "rounded-xl border border-slate-200 bg-white p-5";
const TABS: { key: Tab; label: string; about: string }[] = [
  { key: "apps", label: "Connected apps", about: "Link our other panels with a key made in each. A link is checked straight away." },
  { key: "automations", label: "Automations", about: "What Email and our other panels do for each other. Each one needs its app linked first." },
  { key: "keys", label: "API keys & webhooks", about: "Keys let our other panels (and your own apps) use this panel; webhooks tell your server when something happens here." },
];
const SENT_STATUS: Record<Sent["list"][number]["status"], "green" | "amber" | "red"> = { sent: "green", skipped: "amber", failed: "red" };
const KIND: Record<Event["kind"], string> = { signup: "Signup", open: "Opened", click: "Clicked" };
const STATUS: Record<string, { tone: "green" | "amber" | "red" | "gray"; label: string }> = {
  done: { tone: "green", label: "Sent" },
  pending: { tone: "amber", label: "Waiting" },
  sending: { tone: "amber", label: "Sending" },
  skipped: { tone: "gray", label: "Skipped" },
  failed: { tone: "red", label: "Failed" },
};

/** Integrations: link our other panels (Connected apps), choose what they do (Automations),
 * and keys + webhooks for other apps. The workspace owner and admins. */
export default function IntegrationsPage() {
  return (
    <Suspense>
      <Integrations />
    </Suspense>
  );
}

function Integrations() {
  const params = useSearchParams();
  const router = useRouter();
  const path = usePathname();
  const asked = params.get("tab");
  const tab: Tab = asked === "automations" || asked === "keys" ? asked : "apps";
  const go = (t: Tab) => router.replace(t === "apps" ? path : `${path}?tab=${t}`, { scroll: false });
  const [link, setLink] = useState<CrmLink | undefined>(undefined);
  const [forms, setForms] = useState<Form[]>([]);
  const [error, setError] = useState("");
  const loadCrm = useCallback(() => {
    call<{ link: CrmLink; forms: Form[] }>("/api/integrations/crm")
      .then((r) => {
        setLink(r.link);
        setForms(r.forms);
      })
      .catch((e) => setError((e as Error).message));
  }, []);
  useEffect(loadCrm, [loadCrm]);

  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Integrations</h1>
        <p className="mt-1 text-sm text-slate-500">Connect Email with our other panels: the CRM, Messaging, WhatsApp and Website.</p>
      </div>
      <div role="tablist" aria-label="Integrations" className="flex gap-1 overflow-x-auto border-b border-slate-200">
        {TABS.map((t) => (
          <button key={t.key} type="button" role="tab" aria-selected={tab === t.key} onClick={() => go(t.key)} className={`-mb-px border-b-2 px-4 py-2.5 text-sm whitespace-nowrap ${tab === t.key ? "border-indigo-600 font-medium text-indigo-700" : "border-transparent text-slate-500 hover:text-slate-900"}`}>
            {t.label}
          </button>
        ))}
      </div>
      <p className="text-sm text-slate-500">{TABS.find((t) => t.key === tab)!.about}</p>

      {error ? (
        <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>
      ) : tab === "apps" ? (
        <AppsList crm={link} reloadCrm={loadCrm} />
      ) : tab === "automations" ? (
        <div className="space-y-5">
          <CrmAutomation link={link} forms={forms} setLink={setLink} onLink={() => go("apps")} />
          <CrmImport link={link} onLink={() => go("apps")} />
          <AutoCard label="Website forms and WhatsApp contacts → your lists" from={Globe} to={Mail} does="People who fill in a website form, or WhatsApp contacts who give an email, can join one of your contact lists." state="elsewhere" onLink={() => go("apps")}>
            <p className="text-sm text-slate-600">
              This is set up in those panels, with a key from <button type="button" onClick={() => go("keys")} className="text-indigo-600 underline">API keys &amp; webhooks</button> that “Can add contacts to lists”: in Website, the form&apos;s settings; in WhatsApp, Integrations › Automations › Email list. People on your do-not-email list are never added.
            </p>
          </AutoCard>
        </div>
      ) : (
        <KeysTab />
      )}
    </div>
  );
}

/** Automations › Email → CRM: subscribers become leads, opens and clicks go in the lead's history. */
function CrmAutomation({ link, forms, setLink, onLink }: { link: CrmLink | undefined; forms: Form[]; setLink: (l: CrmLink) => void; onLink: () => void }) {
  const [events, setEvents] = useState<Event[] | null>(null);
  const [showList, setShowList] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const loadEvents = useCallback(() => {
    call<Event[]>("/api/integrations/crm/events").then(setEvents).catch(() => setEvents([]));
  }, []);
  useEffect(() => {
    if (showList) loadEvents();
  }, [showList, loadEvents]);
  async function patch(body: Record<string, unknown>) {
    setError("");
    try {
      setLink((await call<{ link: CrmLink }>("/api/integrations/crm", "PATCH", body)).link);
    } catch (e) {
      setError((e as Error).message);
    }
  }
  const on = !!link && (link.signupLeads || link.engagementNotes);
  return (
    <AutoCard label="Email → CRM" from={Mail} to={Users} does="New subscribers become CRM leads, and the CRM sees who opened and clicked your emails." state={link === undefined ? "off" : !link ? { needs: "the CRM" } : on ? "on" : "off"} onLink={onLink}>
      {!link ? (
        <p className="text-sm text-slate-400">Loading…</p>
      ) : (
        <div className="space-y-4 text-sm">
          <label className="flex items-start gap-3 text-slate-700">
            <input type="checkbox" checked={link.signupLeads} onChange={(e) => patch({ signupLeads: e.target.checked })} className="mt-1" aria-label="New subscribers become leads" />
            <span>
              <span className="font-medium text-slate-900">New subscribers become leads.</span> <span className="text-slate-500">When someone confirms a signup form, they&apos;re added to the CRM (source “Email signup – &lt;form&gt;”). If they&apos;re already a lead, it&apos;s noted on their lead.</span>
            </span>
          </label>
          {link.signupLeads && forms.length > 0 && (
            <div className="ml-7 flex flex-wrap gap-x-4 gap-y-1">
              <span className="w-full text-xs text-slate-500">From these signup forms:</span>
              {forms.map((f) => (
                <label key={f.id} className="flex items-center gap-1.5 text-slate-600">
                  <input type="checkbox" checked={!link.offForms.includes(f.id)} onChange={(e) => patch({ offForms: e.target.checked ? link.offForms.filter((x) => x !== f.id) : [...link.offForms, f.id] })} />
                  {f.name}
                </label>
              ))}
            </div>
          )}
          <label className="flex items-start gap-3 text-slate-700">
            <input type="checkbox" checked={link.engagementNotes} onChange={(e) => patch({ engagementNotes: e.target.checked })} className="mt-1" aria-label="Opens and clicks" />
            <span>
              <span className="font-medium text-slate-900">Opens and clicks go in the lead&apos;s history.</span> <span className="text-slate-500">The first time a lead opens a bulk email, and the first time they click a link in it.</span>
            </span>
          </label>
          {error && <p className="rounded-md bg-red-50 px-3 py-2 text-red-700">{error}</p>}
          <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 pt-4">
            <button type="button" onClick={() => setShowList(!showList)} className={ghost}>{showList ? "Hide recent" : "Recently sent to the CRM"}</button>
            {showList && events?.some((e) => e.status === "pending") && (
              <button type="button" disabled={busy} onClick={async () => { setBusy(true); await call("/api/integrations/crm/retry", "POST").catch(() => undefined); loadEvents(); setBusy(false); }} className={ghost}>
                Send waiting now
              </button>
            )}
          </div>
          {showList &&
            (!events ? (
              <p className="text-slate-400">Loading…</p>
            ) : events.length === 0 ? (
              <p className="text-slate-500">Nothing yet. Signups, opens and clicks show here once they happen.</p>
            ) : (
              <ul className="divide-y divide-slate-100 rounded-lg border border-slate-100">
                {events.map((e) => (
                  <li key={e.id} className="flex flex-wrap items-start gap-x-3 gap-y-1 px-3 py-2">
                    <span className="w-28 shrink-0 text-xs text-slate-400">{when(e.at)}</span>
                    <span className="min-w-0 flex-1">
                      <span className="font-medium text-slate-700">{KIND[e.kind]}</span> <span className="text-slate-700">{e.email}</span>
                      {e.detail && <span className="block truncate text-xs text-slate-500">{e.detail}</span>}
                    </span>
                    <span className="text-right">
                      <Pill tone={STATUS[e.status]?.tone ?? "gray"}>{STATUS[e.status]?.label ?? e.status}</Pill>
                      {e.result && <span className="mt-0.5 block text-xs text-slate-500">{e.result}</span>}
                    </span>
                  </li>
                ))}
              </ul>
            ))}
        </div>
      )}
    </AutoCard>
  );
}

/** Automations › CRM leads → a contact list (on demand). */
function CrmImport({ link, onLink }: { link: CrmLink | undefined; onLink: () => void }) {
  const [imp, setImp] = useState({ listName: "", stage: "", tag: "", source: "", status: "" });
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setNote(null);
    try {
      const r = await call<{ contacts: number; leads: number; withoutEmail: number }>("/api/integrations/crm/import", "POST", imp);
      setNote({ ok: true, text: `List “${imp.listName}” made with ${r.contacts} contacts${r.withoutEmail ? ` (${r.withoutEmail} leads had no email or were repeats)` : ""}. Find it in Email Marketing → Lists.` });
      setImp({ ...imp, listName: "" });
    } catch (err) {
      setNote({ ok: false, text: (err as Error).message });
    }
    setBusy(false);
  };
  return (
    <AutoCard label="CRM leads → a contact list" from={Users} to={Download} does="Make a contact list from CRM leads with an email (up to 5,000), then send it a bulk email. Each contact gets their mobile, company, city, stage and source as columns." state={link === undefined ? "off" : !link ? { needs: "the CRM" } : "elsewhere"} onLink={onLink}>
      {link && (
        <form onSubmit={submit} className="grid gap-3 sm:grid-cols-3">
          <label className="space-y-1 text-sm sm:col-span-3">
            <span className="font-medium text-slate-700">New list name</span>
            <input value={imp.listName} onChange={(e) => setImp({ ...imp, listName: e.target.value })} placeholder="e.g. Qualified leads – Nov" className={input} />
          </label>
          <label className="space-y-1 text-sm">
            <span className="font-medium text-slate-700">Stage (optional)</span>
            <input value={imp.stage} onChange={(e) => setImp({ ...imp, stage: e.target.value })} placeholder="e.g. Qualified, or Raw" className={input} />
          </label>
          <label className="space-y-1 text-sm">
            <span className="font-medium text-slate-700">Tag (optional)</span>
            <input value={imp.tag} onChange={(e) => setImp({ ...imp, tag: e.target.value })} placeholder="e.g. VIP" className={input} />
          </label>
          <label className="space-y-1 text-sm">
            <span className="font-medium text-slate-700">Source (optional)</span>
            <input value={imp.source} onChange={(e) => setImp({ ...imp, source: e.target.value })} placeholder="e.g. Website" className={input} />
          </label>
          <label className="space-y-1 text-sm">
            <span className="font-medium text-slate-700">Status</span>
            <select value={imp.status} onChange={(e) => setImp({ ...imp, status: e.target.value })} className={input}>
              <option value="">Any</option>
              <option value="lead">Lead</option>
              <option value="prospect">Prospect</option>
              <option value="customer">Customer</option>
              <option value="inactive">Inactive</option>
            </select>
          </label>
          <div className="flex items-end sm:col-span-2">
            <button type="submit" disabled={busy || !imp.listName.trim() || link.status !== "ok"} className={button}>
              {busy ? "Making the list…" : "Make list from CRM"}
            </button>
          </div>
          {note && <p role="status" className={`rounded-md px-3 py-2 text-sm sm:col-span-3 ${note.ok ? "bg-emerald-50 text-emerald-700" : "bg-red-50 text-red-700"}`}>{note.text}</p>}
        </form>
      )}
    </AutoCard>
  );
}

/** API keys & webhooks tab: keys for our other apps, webhooks out, and what other apps sent. */
function KeysTab() {
  const [keys, setKeys] = useState<Key[]>([]);
  const [sent, setSent] = useState<Sent | null>(null);
  const [keyName, setKeyName] = useState("CRM");
  const [newKey, setNewKey] = useState("");
  const [keyCanSend, setKeyCanSend] = useState(false);
  const [keyCanAdd, setKeyCanAdd] = useState(false);
  const [error, setError] = useState("");
  const load = useCallback(() => {
    call<Key[]>("/api/integrations/keys").then(setKeys).catch(() => undefined);
    call<Sent>("/api/integrations/sent").then(setSent).catch(() => undefined);
  }, []);
  useEffect(load, [load]);
  const make = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    try {
      const r = await call<{ key: string }>("/api/integrations/keys", "POST", { name: keyName, canSend: keyCanSend, canAddContacts: keyCanAdd });
      setNewKey(r.key);
      load();
    } catch (err) {
      setError((err as Error).message);
    }
  };
  const turnOff = async (k: Key) => {
    if (!window.confirm(`Turn off the key “${k.name}”?`)) return;
    await call(`/api/integrations/keys/${k.id}`, "DELETE").catch((err) => setError((err as Error).message));
    load();
  };

  return (
    <div className="space-y-5">
      <section className={card}>
        <h2 className="flex items-center gap-2 text-lg font-semibold text-slate-900">
          <KeyRound size={18} /> API keys
        </h2>
        <p className="text-sm text-slate-500">Give a key to another app so it can show the emails each lead got, opened and clicked. With “Can send email”, the CRM can also send its emails from your mailboxes here; with “Can add contacts to lists”, the Website and WhatsApp panels can add people to your contact lists.</p>
        <form onSubmit={make} className="mt-4 flex flex-wrap items-end gap-2">
          <label className="space-y-1 text-sm">
            <span className="font-medium text-slate-700">Name</span>
            <input value={keyName} onChange={(e) => setKeyName(e.target.value)} maxLength={60} className={input} />
          </label>
          <label className="flex items-center gap-2 py-2 text-sm text-slate-700">
            <input type="checkbox" checked={keyCanSend} onChange={(e) => setKeyCanSend(e.target.checked)} data-testid="key-can-send" />
            Can send email
          </label>
          <label className="flex items-center gap-2 py-2 text-sm text-slate-700">
            <input type="checkbox" checked={keyCanAdd} onChange={(e) => setKeyCanAdd(e.target.checked)} data-testid="key-can-add" />
            Can add contacts to lists
          </label>
          <button type="submit" disabled={!keyName.trim()} className={button}>
            New key
          </button>
        </form>
        {error && <p className="mt-3 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
        {newKey && (
          <div className="mt-3 rounded-md bg-slate-900 p-3">
            <div className="flex items-center gap-2">
              <code className="flex-1 break-all text-xs text-slate-100" data-testid="email-key">{newKey}</code>
              <button type="button" onClick={() => navigator.clipboard?.writeText(newKey)} className="text-slate-300 hover:text-white" aria-label="Copy">
                <Copy size={15} />
              </button>
            </div>
            <p className="mt-2 text-xs text-slate-300">Copy it now: it won&apos;t be shown again.</p>
          </div>
        )}
        <ul className="mt-4 divide-y divide-slate-100">
          {keys.map((k) => (
            <li key={k.id} className={`flex flex-wrap items-center gap-3 py-2 text-sm ${k.revoked ? "opacity-50" : ""}`}>
              <span className="flex-1">
                <span className="font-medium text-slate-900">{k.name}</span> <span className="text-xs text-slate-500">emlk_…{k.hint} · {[k.canSend ? "read & send email" : "read", k.canAddContacts ? "add contacts to lists" : ""].filter(Boolean).join(" · ")} · last used {when(k.lastUsedAt)}</span>
                {k.revoked && <span className="ml-2 text-xs text-red-600">Turned off</span>}
              </span>
              {!k.revoked && (
                <button type="button" onClick={() => turnOff(k)} className="text-sm text-red-600 hover:underline">
                  Turn off
                </button>
              )}
            </li>
          ))}
        </ul>
      </section>

      <Webhooks app="Email" />

      {sent && (sent.list.length > 0 || keys.some((k) => k.canSend && !k.revoked)) && (
        <section className={card}>
          <h2 className="flex items-center gap-2 text-lg font-semibold text-slate-900">
            <Send size={18} /> Sent from other apps
          </h2>
          <p className="text-sm text-slate-500">
            Emails the CRM (or another app with a “Can send email” key) sent from your mailboxes. This month: {sent.month.sent} sent · {sent.month.skipped} skipped · {sent.month.failed} failed.
          </p>
          <ul className="mt-3 divide-y divide-slate-100" data-testid="api-sent">
            {sent.list.map((e) => (
              <li key={e.id} className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 py-2 text-sm">
                <span className="w-20"><Pill tone={SENT_STATUS[e.status]}>{e.status[0].toUpperCase() + e.status.slice(1)}</Pill></span>
                <span className="min-w-0 flex-1">
                  <span className="text-slate-900">{e.subject}</span> <span className="text-xs text-slate-500">to {e.to} · from {e.from} · {e.source}{e.bulk ? " · mass email" : ""}</span>
                  {e.reason && <span className="block text-xs text-slate-500">{e.reason}</span>}
                </span>
                <span className="text-xs text-slate-400">{when(e.createdAt)}</span>
              </li>
            ))}
            {sent.list.length === 0 && <li className="py-2 text-sm text-slate-500">Nothing sent yet.</li>}
          </ul>
        </section>
      )}
    </div>
  );
}

