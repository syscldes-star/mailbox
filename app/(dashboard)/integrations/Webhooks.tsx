"use client";

import { useCallback, useEffect, useState } from "react";
import { Copy, Send, Webhook as WebhookIcon } from "lucide-react";
import { ApiError, apiDelete, apiGet, apiPatch, apiPost } from "@/lib/api/client";

type EventDef = { id: string; label: string; help: string };
type Hook = { id: string; name: string; url: string; events: string[]; active: boolean; lastStatus: string; lastOk: boolean | null; lastAt: string | null; week: { sent: number; pending: number; failed: number } };
type Call = { id: string; event: string; status: "pending" | "sent" | "failed"; attempts: number; result: string; nextAt: string | null; at: string; body: string };

const button = "inline-flex items-center gap-2 rounded-md bg-indigo-600 px-4 py-2 text-sm font-medium text-white transition hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-60";
const ghost = "inline-flex items-center gap-2 rounded-md border border-slate-200 bg-white px-3 py-1.5 text-sm text-slate-700 transition hover:border-indigo-300 disabled:opacity-60";
const input = "w-full rounded-md border border-slate-200 px-3 py-2 text-sm outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100";
const when = (d: string | null) => (d ? new Date(d).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : "never");
const message = (e: unknown) => (e instanceof ApiError ? e.message : "Something went wrong.");

function State({ hook }: { hook: Hook }) {
  const [text, tone] = !hook.active ? ["Off", "bg-slate-100 text-slate-600"] : hook.lastOk === null ? ["Not called yet", "bg-slate-100 text-slate-600"] : hook.lastOk ? ["Working", "bg-emerald-50 text-emerald-700"] : ["Failing", "bg-red-50 text-red-700"];
  return <span className={`rounded-full px-2.5 py-1 text-xs font-medium ${tone}`}>{text}</span>;
}

/** Integrations → Webhooks: tell another app (the CRM, Zapier, your server) when something happens here. */
export function Webhooks({ app }: { app: string }) {
  const [events, setEvents] = useState<EventDef[]>([]);
  const [hooks, setHooks] = useState<Hook[] | null>(null);
  const [error, setError] = useState("");
  const [form, setForm] = useState<{ id: string | null; name: string; url: string; events: string[] } | null>(null);
  const [secret, setSecret] = useState<{ id: string; value: string } | null>(null);
  const [calls, setCalls] = useState<{ id: string; rows: Call[] } | null>(null);
  const [busy, setBusy] = useState("");
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);

  const load = useCallback(() => {
    apiGet<{ events: EventDef[]; items: Hook[] }>("/api/integrations/webhooks")
      .then((r) => {
        setEvents(r.events);
        setHooks(r.items);
      })
      .catch((e) => setError(message(e)));
  }, []);
  useEffect(load, [load]);

  async function run(what: string, fn: () => Promise<void>) {
    setBusy(what);
    setNote(null);
    try {
      await fn();
    } catch (e) {
      setNote({ ok: false, text: message(e) });
    } finally {
      setBusy("");
    }
  }

  const save = (e: React.FormEvent) => {
    e.preventDefault();
    if (!form) return;
    void run("save", async () => {
      const body = { name: form.name, url: form.url, events: form.events };
      if (form.id) {
        const r = await apiPatch<{ items: Hook[] }>(`/api/integrations/webhooks/${form.id}`, body);
        setHooks(r.items);
        setNote({ ok: true, text: `${form.name} is saved.` });
      } else {
        const r = await apiPost<{ secret: string; items: Hook[] }>("/api/integrations/webhooks", body);
        setHooks(r.items);
        const made = r.items[r.items.length - 1];
        setSecret({ id: made.id, value: r.secret });
      }
      setForm(null);
    });
  };
  const test = (h: Hook) =>
    run(`test-${h.id}`, async () => {
      const r = await apiPost<{ ok: boolean; result: string; items: Hook[] }>(`/api/integrations/webhooks/${h.id}/test`);
      setHooks(r.items);
      setNote({ ok: r.ok, text: r.ok ? `The test reached ${h.name} (${r.result}).` : `The test didn't reach ${h.name}: ${r.result}` });
      if (calls?.id === h.id) await showCalls(h, true);
    });
  const toggle = (h: Hook) =>
    run(`on-${h.id}`, async () => {
      setHooks((await apiPatch<{ items: Hook[] }>(`/api/integrations/webhooks/${h.id}`, { active: !h.active })).items);
    });
  const rotate = (h: Hook) => {
    if (!window.confirm(`Make a new secret for ${h.name}? The old one stops working at once.`)) return;
    void run(`secret-${h.id}`, async () => {
      const r = await apiPatch<{ items: Hook[]; secret: string }>(`/api/integrations/webhooks/${h.id}`, { newSecret: true });
      setHooks(r.items);
      setSecret({ id: h.id, value: r.secret });
    });
  };
  const remove = (h: Hook) => {
    if (!window.confirm(`Delete the webhook ${h.name}?`)) return;
    void run(`delete-${h.id}`, async () => {
      setHooks((await apiDelete<{ items: Hook[] }>(`/api/integrations/webhooks/${h.id}`)).items);
      setNote({ ok: true, text: `${h.name} is deleted.` });
    });
  };
  async function showCalls(h: Hook, keepOpen = false) {
    if (calls?.id === h.id && !keepOpen) return setCalls(null);
    setCalls({ id: h.id, rows: await apiGet<Call[]>(`/api/integrations/webhooks/${h.id}/calls`) });
  }
  const label = (id: string) => (id === "test" ? "Test" : events.find((e) => e.id === id)?.label ?? id);

  return (
    <section className="rounded-xl border border-slate-200 bg-white p-5" aria-label="Webhooks">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-base font-semibold text-slate-900"><WebhookIcon size={18} /> Webhooks</h2>
          <p className="mt-1 text-sm text-slate-500">Tell another app (the CRM, Zapier, your own server) when something happens in {app}. Each call is signed with the webhook&apos;s secret; a failed call is tried again 5 times over 12 hours.</p>
        </div>
        {hooks && !form && (
          <button type="button" className={button} onClick={() => setForm({ id: null, name: "", url: "", events: [] })}>New webhook</button>
        )}
      </div>

      {error && <p className="mt-4 text-sm text-red-600">{error}</p>}
      {note && <p role="status" className={`mt-4 rounded-md px-3 py-2 text-sm ${note.ok ? "bg-emerald-50 text-emerald-800" : "bg-red-50 text-red-700"}`}>{note.text}</p>}
      {secret && (
        <div className="mt-4 rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900" role="alert">
          <p className="font-medium">Copy the signing secret now: it won&apos;t be shown again.</p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <code className="break-all rounded bg-white px-2 py-1" data-testid="hook-secret">{secret.value}</code>
            <button type="button" className={ghost} onClick={() => void navigator.clipboard?.writeText(secret.value)}><Copy size={14} /> Copy</button>
            <button type="button" className="text-sm underline" onClick={() => setSecret(null)}>Done</button>
          </div>
        </div>
      )}

      {form && (
        <form onSubmit={save} className="mt-4 grid gap-3 rounded-lg border border-slate-200 p-4 sm:grid-cols-2">
          <label className="block text-sm">
            <span className="mb-1 block font-medium text-slate-700">Name</span>
            <input className={input} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="CRM" aria-label="Webhook name" maxLength={60} />
          </label>
          <label className="block text-sm">
            <span className="mb-1 block font-medium text-slate-700">Address</span>
            <input className={input} value={form.url} onChange={(e) => setForm({ ...form, url: e.target.value })} placeholder="https://example.com/hooks/email" aria-label="Webhook address" />
          </label>
          <fieldset className="sm:col-span-2">
            <legend className="mb-1 text-sm font-medium text-slate-700">Events</legend>
            <div className="grid gap-2 sm:grid-cols-2">
              {events.map((ev) => (
                <label key={ev.id} className="flex items-start gap-2 rounded-md border border-slate-200 p-2 text-sm">
                  <input type="checkbox" className="mt-1" checked={form.events.includes(ev.id)} onChange={(e) => setForm({ ...form, events: e.target.checked ? [...form.events, ev.id] : form.events.filter((x) => x !== ev.id) })} aria-label={ev.label} />
                  <span>
                    <span className="font-medium text-slate-800">{ev.label}</span> <code className="text-xs text-slate-400">{ev.id}</code>
                    <span className="block text-xs text-slate-500">{ev.help}</span>
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
          <div className="flex gap-2 sm:col-span-2">
            <button type="submit" className={button} disabled={busy === "save" || !form.name.trim() || !form.url.trim() || !form.events.length}>{busy === "save" ? "Saving…" : form.id ? "Save" : "Add webhook"}</button>
            <button type="button" className={ghost} onClick={() => setForm(null)}>Cancel</button>
          </div>
        </form>
      )}

      {hooks === null && !error && <p className="mt-4 text-sm text-slate-500">Loading…</p>}
      {hooks && hooks.length === 0 && !form && <p className="mt-4 text-sm text-slate-500">No webhooks yet.</p>}
      {hooks && hooks.length > 0 && (
        <ul className="mt-4 divide-y divide-slate-200 rounded-lg border border-slate-200">
          {hooks.map((h) => (
            <li key={h.id} className="p-4" data-hook={h.name}>
              <div className="flex flex-wrap items-start gap-3">
                <div className="min-w-0 flex-1">
                  <p className="font-medium text-slate-900">{h.name}</p>
                  <p className="break-all text-xs text-slate-500"><code>{h.url}</code></p>
                  <p className="mt-1 text-xs text-slate-500">{h.events.map(label).join(" · ")}</p>
                  <p className="text-xs text-slate-400">
                    7 days: {h.week.sent} sent · {h.week.pending} waiting · {h.week.failed} failed · last call {when(h.lastAt)}{h.lastStatus && ` (${h.lastStatus})`}
                  </p>
                </div>
                <State hook={h} />
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <button type="button" className={ghost} onClick={() => test(h)} disabled={!!busy}><Send size={14} /> Send a test</button>
                <button type="button" className={ghost} onClick={() => void showCalls(h).catch((e) => setNote({ ok: false, text: message(e) }))}>{calls?.id === h.id ? "Hide calls" : "Recent calls"}</button>
                <button type="button" className={ghost} onClick={() => setForm({ id: h.id, name: h.name, url: h.url, events: h.events })}>Edit</button>
                <button type="button" className={ghost} onClick={() => toggle(h)} disabled={!!busy}>{h.active ? "Turn off" : "Turn on"}</button>
                <button type="button" className={ghost} onClick={() => rotate(h)} disabled={!!busy}>New secret</button>
                <button type="button" className="text-sm text-red-600 hover:underline" onClick={() => remove(h)} disabled={!!busy}>Delete</button>
              </div>
              {calls?.id === h.id && (
                <div className="mt-3 overflow-x-auto">
                  {calls.rows.length === 0 ? (
                    <p className="text-xs text-slate-500">No calls in the last 7 days.</p>
                  ) : (
                    <table className="w-full text-left text-xs">
                      <thead className="text-slate-500"><tr><th className="py-1 pr-3">When</th><th className="pr-3">Event</th><th className="pr-3">Result</th><th>Tries</th></tr></thead>
                      <tbody>
                        {calls.rows.map((c) => (
                          <tr key={c.id} className="border-t border-slate-100" title={c.body}>
                            <td className="py-1 pr-3 whitespace-nowrap">{when(c.at)}</td>
                            <td className="pr-3">{label(c.event)}</td>
                            <td className={`pr-3 ${c.status === "failed" ? "text-red-600" : c.status === "sent" ? "text-emerald-700" : "text-amber-700"}`}>
                              {c.status === "sent" ? "Delivered" : c.status === "failed" ? "Failed" : `Will try again ${when(c.nextAt)}`}{c.result && ` · ${c.result}`}
                            </td>
                            <td>{c.attempts}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      <details className="mt-4 text-sm text-slate-600">
        <summary className="cursor-pointer font-medium text-slate-700">How to check a call</summary>
        <p className="mt-2">Each call is a POST with JSON <code>{"{id, event, created_at, workspace_id, data}"}</code> and the headers <code>X-Webhook-Event</code>, <code>X-Webhook-Id</code>, <code>X-Webhook-Timestamp</code> and <code>X-Webhook-Signature</code>. The signature is <code>sha256=</code> + the HMAC-SHA256 of <code>timestamp + &quot;.&quot; + body</code> with the secret. Answer with any 2xx within 10 seconds. The same <code>id</code> can come twice if a call is tried again.</p>
      </details>
    </section>
  );
}
