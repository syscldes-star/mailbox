"use client";

import { useCallback, useEffect, useState } from "react";
import { ExternalLink, Globe, MessageCircle, MessageSquareText, RefreshCw, Users, type LucideIcon } from "lucide-react";
import { AppRow, Note, call, when, inputClass as input, primaryButton as button, ghostButton as ghost } from "./shared";

export type CrmLink = { baseUrl: string; keyHint: string; status: "ok" | "failed"; lastCheckedAt: string | null; lastError: string; crmWorkspace: string; signupLeads: boolean; offForms: string[]; engagementNotes: boolean } | null;
type Link = { baseUrl: string; keyHint: string; status: "ok" | "failed"; lastCheckedAt: string | null; lastError: string; workspace: string; scope: string };
type App = { id: string; name: string; keyHelp: string; placeholder: string; link: Link | null };
type Check = { ok: boolean; error: string };

/** What each link is for, in this panel. */
const ABOUT: Record<string, { icon: LucideIcon; does: string }> = {
  crm: { icon: Users, does: "Subscribers can become leads, the CRM sees opens and clicks, and CRM leads can become a list." },
  messaging: { icon: MessageSquareText, does: "Links the two panels. No automation uses it yet." },
  whatsapp: { icon: MessageCircle, does: "Links the two panels. WhatsApp contacts can join your lists (set up in WhatsApp)." },
  website: { icon: Globe, does: "Links the two panels. Website forms can add people to a list (set up in the Website panel)." },
};
const host = (u: string) => u.replace(/^https?:\/\//, "");

/** Integrations › Connected apps: our other panels, one row each (the CRM included). */
export function AppsList({ crm, reloadCrm }: { crm: CrmLink | undefined; reloadCrm: () => void }) {
  const [apps, setApps] = useState<App[] | null>(null);
  const [error, setError] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [baseUrl, setBaseUrl] = useState("");
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState("");
  const [note, setNote] = useState<{ app: string; ok: boolean; text: string } | null>(null);

  const load = useCallback(() => {
    call<App[]>("/api/integrations/apps").then(setApps).catch((e) => setError((e as Error).message));
  }, []);
  useEffect(load, [load]);

  async function run(app: string, what: string, fn: () => Promise<string>) {
    setBusy(what);
    setNote(null);
    try {
      setNote({ app, ok: true, text: await fn() });
    } catch (e) {
      setNote({ app, ok: false, text: (e as Error).message });
    }
    setBusy("");
  }
  const toggle = (id: string, address = "") => {
    setOpen(open === id ? null : id);
    setEditing(false);
    setBaseUrl(address);
    setKey("");
    setNote(null);
  };

  if (error) return <p className="rounded-xl border border-slate-200 bg-white p-6 text-sm text-red-600">{error}</p>;
  if (!apps || crm === undefined) return <p className="rounded-xl border border-slate-200 bg-white p-6 text-sm text-slate-400">Loading…</p>;

  const form = (o: { id: string; name: string; hasLink: boolean; keyHint?: string; keyKept: boolean; help: string; placeholder: string; onSubmit: () => void }) => (
    <form onSubmit={(e) => { e.preventDefault(); o.onSubmit(); }} className="grid gap-3 sm:grid-cols-2">
      <p className="text-sm text-slate-600 sm:col-span-2">{o.help}</p>
      <label className="space-y-1 text-sm">
        <span className="font-medium text-slate-700">{o.name} address</span>
        <input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="https://app.example.com" className={input} aria-label={`${o.name} address`} />
      </label>
      <label className="space-y-1 text-sm">
        <span className="font-medium text-slate-700">{o.name} API key</span>
        <input value={key} onChange={(e) => setKey(e.target.value)} type="password" autoComplete="off" placeholder={o.hasLink && o.keyKept ? `Leave empty to keep …${o.keyHint}` : o.placeholder} className={input} aria-label={`${o.name} API key`} />
      </label>
      <p className="text-xs text-slate-500 sm:col-span-2">The key is kept encrypted and never shown again.</p>
      <div className="flex flex-wrap gap-2 sm:col-span-2">
        <button type="submit" disabled={busy === `save-${o.id}` || !baseUrl.trim() || ((!o.hasLink || !o.keyKept) && !key.trim())} className={button}>{busy === `save-${o.id}` ? "Checking…" : "Link and check"}</button>
        {o.hasLink && <button type="button" onClick={() => setEditing(false)} className={ghost}>Cancel</button>}
      </div>
    </form>
  );

  const details = (o: { id: string; baseUrl: string; workspace: string; keyHint: string; lastError: string; lastCheckedAt: string | null; extra?: React.ReactNode; check: () => void; unlink: () => void }) => (
    <div className="space-y-3 text-sm">
      <dl className="grid gap-x-6 gap-y-1 sm:grid-cols-[max-content_1fr]">
        <dt className="text-slate-500">Workspace there</dt><dd className="text-slate-900">{o.workspace || "—"}</dd>
        <dt className="text-slate-500">Address</dt><dd className="break-all text-slate-900"><code className="text-xs">{o.baseUrl}</code></dd>
        <dt className="text-slate-500">Key</dt><dd className="text-slate-900">…{o.keyHint}</dd>
        <dt className="text-slate-500">Last check</dt><dd className={o.lastError ? "text-red-600" : "text-slate-900"}>{o.lastError || `OK · ${when(o.lastCheckedAt)}`}</dd>
      </dl>
      {o.extra}
      <div className="flex flex-wrap items-center gap-2 pt-1">
        <button type="button" onClick={o.check} disabled={!!busy} className={ghost}><RefreshCw size={14} /> {busy === `check-${o.id}` ? "Checking…" : "Check again"}</button>
        <button type="button" onClick={() => { setEditing(true); setBaseUrl(o.baseUrl); setKey(""); }} className={ghost}>Change key or address</button>
        <a href={o.baseUrl} target="_blank" rel="noreferrer" className={ghost}><ExternalLink size={14} /> Open</a>
        <button type="button" onClick={o.unlink} disabled={!!busy} className="px-2 text-sm text-red-600 hover:underline">Unlink</button>
      </div>
    </div>
  );

  const crmRow = (
    <AppRow key="crm" id="crm" name="CRM" icon={ABOUT.crm.icon} does={ABOUT.crm.does} link={crm} open={open === "crm"} onToggle={() => toggle("crm", crm?.baseUrl ?? "")} line={crm ? <>{crm.crmWorkspace || "CRM"} · {host(crm.baseUrl)}</> : undefined}>
      {!crm || editing
        ? form({
            id: "crm", name: "CRM", hasLink: !!crm, keyHint: crm?.keyHint, keyKept: false, placeholder: "crmk_…",
            help: "In the CRM: Settings → API & Integrations → New API key, with “Read & write” access.",
            onSubmit: () => run("crm", "save-crm", async () => {
              const r = await call<{ test: Check }>("/api/integrations/crm", "PUT", { baseUrl, key: key.trim() });
              setEditing(false);
              setKey("");
              reloadCrm();
              if (!r.test.ok) throw new Error(`Saved, but the check failed: ${r.test.error}`);
              return "The CRM is connected.";
            }),
          })
        : details({
            id: "crm", baseUrl: crm.baseUrl, workspace: crm.crmWorkspace, keyHint: crm.keyHint, lastError: crm.lastError, lastCheckedAt: crm.lastCheckedAt,
            extra: <p className="text-xs text-slate-500">What goes to the CRM (new subscribers, opens and clicks) is set in Automations.</p>,
            check: () => run("crm", "check-crm", async () => {
              const r = await call<Check>("/api/integrations/crm/test", "POST");
              reloadCrm();
              if (!r.ok) throw new Error(r.error);
              return "The CRM is connected.";
            }),
            unlink: () => {
              if (!window.confirm("Unlink the CRM? Signups and engagement stop going there.")) return;
              void run("crm", "unlink-crm", async () => {
                await call("/api/integrations/crm", "DELETE");
                reloadCrm();
                load();
                return "The CRM is unlinked.";
              });
            },
          })}
      {note?.app === "crm" && <Note note={note} />}
    </AppRow>
  );

  return (
    <section className="rounded-xl border border-slate-200 bg-white" aria-label="Connected apps" role="region">
      <ul className="divide-y divide-slate-100">
        {apps.map((a) => {
          if (a.id === "crm") return crmRow;
          const l = a.link;
          const about = ABOUT[a.id] ?? { icon: Globe, does: "" };
          return (
            <AppRow key={a.id} id={a.id} name={a.name} icon={about.icon} does={about.does} link={l} open={open === a.id} onToggle={() => toggle(a.id, l?.baseUrl ?? "")} line={l ? <>{l.workspace || a.name} · {host(l.baseUrl)}</> : undefined}>
              {!l || editing
                ? form({
                    id: a.id, name: a.name, hasLink: !!l, keyHint: l?.keyHint, keyKept: true, placeholder: a.placeholder, help: a.keyHelp,
                    onSubmit: () => run(a.id, `save-${a.id}`, async () => {
                      const r = await call<{ apps: App[]; check: Check }>("/api/integrations/apps", "PUT", { app: a.id, baseUrl, ...(key.trim() ? { key: key.trim() } : {}) });
                      setApps(r.apps);
                      setEditing(false);
                      setKey("");
                      if (!r.check.ok) throw new Error(`Saved, but the check failed: ${r.check.error}`);
                      return `${a.name} is connected.`;
                    }),
                  })
                : details({
                    id: a.id, baseUrl: l.baseUrl, workspace: l.workspace, keyHint: l.keyHint, lastError: l.lastError, lastCheckedAt: l.lastCheckedAt,
                    extra: l.scope ? <p className="text-xs text-slate-500">The key has {l.scope === "read" ? "read-only" : l.scope} access there.</p> : undefined,
                    check: () => run(a.id, `check-${a.id}`, async () => {
                      const r = await call<Check>(`/api/integrations/apps/${a.id}/test`, "POST");
                      load();
                      if (!r.ok) throw new Error(r.error);
                      return `${a.name} is connected.`;
                    }),
                    unlink: () => {
                      if (!window.confirm(`Unlink ${a.name}? Its key is forgotten here.`)) return;
                      void run(a.id, `unlink-${a.id}`, async () => {
                        setApps(await call<App[]>(`/api/integrations/apps/${a.id}`, "DELETE"));
                        return `${a.name} is unlinked.`;
                      });
                    },
                  })}
              {note?.app === a.id && <Note note={note} />}
            </AppRow>
          );
        })}
      </ul>
    </section>
  );
}
