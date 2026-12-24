"use client";

import { useCallback, useEffect, useState } from "react";
import { CheckCircle2, ExternalLink, Network, RefreshCw, XCircle } from "lucide-react";
import { ApiError, apiDelete, apiGet, apiPost, apiPut } from "@/lib/api/client";

type Link = { baseUrl: string; keyHint: string; status: "ok" | "failed"; lastCheckedAt: string | null; lastError: string; workspace: string; scope: string };
type App = { id: string; name: string; keyHelp: string; placeholder: string; ownCard: boolean; builtIn: { status: "ok" | "failed"; baseUrl: string; workspace: string; where: string } | null; link: Link | null };
type Check = { ok: boolean; error: string };

const button = "inline-flex items-center gap-2 rounded-md bg-indigo-600 px-4 py-2 text-sm font-medium text-white transition hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-60";
const ghost = "inline-flex items-center gap-2 rounded-md border border-slate-200 bg-white px-3 py-1.5 text-sm text-slate-700 transition hover:border-indigo-300 disabled:opacity-60";
const input = "w-full rounded-md border border-slate-200 px-3 py-2 text-sm outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100";
const when = (d: string | null) => (d ? new Date(d).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : "never");
const message = (e: unknown) => (e instanceof ApiError ? e.message : "Something went wrong.");

function Status({ ok }: { ok: boolean }) {
  return (
    <span className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium ${ok ? "bg-emerald-50 text-emerald-700" : "bg-red-50 text-red-700"}`}>
      {ok ? <CheckCircle2 size={14} /> : <XCircle size={14} />}
      {ok ? "Connected" : "Not connected"}
    </span>
  );
}

/** Integrations → Connected apps: link our other panels (address + a key made there), check, open, unlink. */
export function ConnectedApps() {
  const [apps, setApps] = useState<App[] | null>(null);
  const [error, setError] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const [baseUrl, setBaseUrl] = useState("");
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState("");
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);

  const load = useCallback(() => {
    apiGet<App[]>("/api/integrations/apps").then(setApps).catch((e) => setError(message(e)));
  }, []);
  useEffect(load, [load]);

  async function run(what: string, fn: () => Promise<void>) {
    setBusy(what);
    setNote(null);
    try {
      await fn();
    } catch (e) {
      setNote({ ok: false, text: message(e) });
    }
    setBusy("");
  }

  const edit = (a: App) => {
    setOpen(a.id);
    setBaseUrl(a.link?.baseUrl ?? "");
    setKey("");
    setNote(null);
  };
  const save = (a: App) => (e: React.FormEvent) => {
    e.preventDefault();
    void run(`save-${a.id}`, async () => {
      const r = await apiPut<{ apps: App[]; check: Check }>("/api/integrations/apps", { app: a.id, baseUrl, ...(key.trim() ? { key: key.trim() } : {}) });
      setApps(r.apps);
      setOpen(null);
      setKey("");
      setNote({ ok: r.check.ok, text: r.check.ok ? `${a.name} is connected.` : `Saved, but the check failed: ${r.check.error}` });
    });
  };
  const check = (a: App) =>
    run(`check-${a.id}`, async () => {
      const r = await apiPost<Check>(`/api/integrations/apps/${a.id}/test`);
      setNote({ ok: r.ok, text: r.ok ? `${a.name} is connected.` : r.error });
      load();
    });
  const unlink = (a: App) => {
    if (!window.confirm(`Unlink ${a.name}? Its key is forgotten here.`)) return;
    void run(`unlink-${a.id}`, async () => {
      setApps(await apiDelete<App[]>(`/api/integrations/apps/${a.id}`));
      setNote({ ok: true, text: `${a.name} is unlinked.` });
    });
  };

  return (
    <section className="rounded-xl border border-slate-200 bg-white p-5" aria-label="Connected apps">
      <h2 className="flex items-center gap-2 text-lg font-semibold text-slate-900">
        <Network size={18} /> Connected apps
      </h2>
      <p className="text-sm text-slate-500">Link our other apps with a key made in each. A link is checked at once; features that use it work only while it&apos;s connected.</p>
      {error && <p className="mt-3 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
      {note && <p className={`mt-3 rounded-md px-3 py-2 text-sm ${note.ok ? "bg-emerald-50 text-emerald-700" : "bg-red-50 text-red-700"}`} role="status">{note.text}</p>}
      {!apps ? (
        !error && <p className="mt-4 text-sm text-slate-400">Loading…</p>
      ) : (
        <ul className="mt-4 divide-y divide-slate-100 rounded-lg border border-slate-100">
          {apps.map((a) => {
            const link = a.link;
            const own = a.builtIn;
            return (
              <li key={a.id} className="p-4" data-app={a.id}>
                <div className="flex flex-wrap items-start gap-3">
                  <div className="min-w-0 flex-1">
                    <p className="font-medium text-slate-900">{a.name}</p>
                    {own ? (
                      <p className="break-words text-xs text-slate-500">
                        {own.workspace || a.name} at <code>{own.baseUrl}</code> · linked on {own.where}
                      </p>
                    ) : a.ownCard ? (
                      <p className="text-xs text-slate-500">Link it on its own card on this page.</p>
                    ) : link ? (
                      <>
                        <p className="break-words text-xs text-slate-500">
                          {link.workspace || a.name} at <code>{link.baseUrl}</code> · key …{link.keyHint}
                          {link.scope && ` · ${link.scope === "read" ? "read only" : link.scope} access`}
                        </p>
                        <p className={`text-xs ${link.lastError ? "text-red-600" : "text-slate-400"}`}>{link.lastError || `Checked ${when(link.lastCheckedAt)}`}</p>
                      </>
                    ) : (
                      <p className="text-xs text-slate-400">Not linked</p>
                    )}
                  </div>
                  {own && <Status ok={own.status === "ok"} />}
                  {!own && link && <Status ok={link.status === "ok"} />}
                </div>
                {!own && !a.ownCard && open !== a.id && (
                  <div className="mt-2 flex flex-wrap gap-2">
                    {link ? (
                      <>
                        <button type="button" onClick={() => check(a)} disabled={!!busy} className={ghost}>
                          <RefreshCw size={13} /> Check again
                        </button>
                        <button type="button" onClick={() => edit(a)} className={ghost}>
                          Change key or address
                        </button>
                        <a href={link.baseUrl} target="_blank" rel="noreferrer" className={ghost}>
                          <ExternalLink size={13} /> Open
                        </a>
                        <button type="button" onClick={() => unlink(a)} disabled={!!busy} className="text-sm text-red-600 hover:underline">
                          Unlink
                        </button>
                      </>
                    ) : (
                      <button type="button" onClick={() => edit(a)} className={ghost}>
                        Link {a.name}
                      </button>
                    )}
                  </div>
                )}
                {own && (
                  <div className="mt-2">
                    <a href={own.baseUrl} target="_blank" rel="noreferrer" className={ghost}>
                      <ExternalLink size={13} /> Open
                    </a>
                  </div>
                )}
                {open === a.id && (
                  <form onSubmit={save(a)} className="mt-3 grid gap-3 sm:grid-cols-2">
                    <label className="space-y-1 text-sm">
                      <span className="font-medium text-slate-700">{a.name} address</span>
                      <input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="https://app.example.com" className={input} aria-label={`${a.name} address`} />
                    </label>
                    <label className="space-y-1 text-sm">
                      <span className="font-medium text-slate-700">{a.name} API key</span>
                      <input value={key} onChange={(e) => setKey(e.target.value)} type="password" autoComplete="off" placeholder={link ? `Leave empty to keep …${link.keyHint}` : a.placeholder} className={input} aria-label={`${a.name} API key`} />
                    </label>
                    <p className="text-xs text-slate-500 sm:col-span-2">{a.keyHelp} The key is kept encrypted.</p>
                    <div className="flex gap-2 sm:col-span-2">
                      <button type="submit" disabled={busy === `save-${a.id}` || !baseUrl.trim() || (!link && !key.trim())} className={button}>
                        {busy === `save-${a.id}` ? "Checking…" : "Link and check"}
                      </button>
                      <button type="button" onClick={() => setOpen(null)} className={ghost}>
                        Cancel
                      </button>
                    </div>
                  </form>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
