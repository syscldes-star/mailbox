"use client";

import { ArrowRight, type LucideIcon } from "lucide-react";
import { apiFetch } from "@/lib/api/client";

export const ghostButton = "inline-flex items-center gap-2 rounded-md border border-slate-200 bg-white px-3 py-1.5 text-sm text-slate-700 transition hover:border-indigo-300 disabled:opacity-60";
export const primaryButton = "inline-flex items-center gap-2 rounded-md bg-indigo-600 px-4 py-2 text-sm font-medium text-white transition hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-60";
export const inputClass = "w-full rounded-md border border-slate-200 px-3 py-2 text-sm outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100";

export const when = (d: string | null) => (d ? new Date(d).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : "never");

/** Calls our API ({success, data} answers); throws the server's message. */
export function call<T>(path: string, method = "GET", body?: unknown): Promise<T> {
  return apiFetch<T>(path, { method, headers: body === undefined ? undefined : { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
}

const TONES = { green: "bg-emerald-50 text-emerald-700", red: "bg-red-50 text-red-700", gray: "bg-slate-100 text-slate-600", amber: "bg-amber-50 text-amber-800" };
export function Pill({ tone, children }: { tone: keyof typeof TONES; children: React.ReactNode }) {
  return <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium ${TONES[tone]}`}>{children}</span>;
}

/** Connected / Not working / Not linked. */
export function LinkStatus({ link }: { link: { status: "ok" | "failed" } | null }) {
  if (!link) return <Pill tone="gray">Not linked</Pill>;
  return link.status === "ok" ? <Pill tone="green">Connected</Pill> : <Pill tone="red">Not working</Pill>;
}

export function Note({ note }: { note: { ok: boolean; text: string } | null }) {
  if (!note) return null;
  return <p role="status" className={`mt-3 rounded-md px-3 py-2 text-sm ${note.ok ? "bg-emerald-50 text-emerald-700" : "bg-red-50 text-red-700"}`}>{note.text}</p>;
}

export type AutoState = "on" | "off" | "elsewhere" | { needs: string };

/** One automation: "From → To", what it does, On / Off / Needs X linked, then its settings. */
export function AutoCard({ label, from, to, does, state, onLink, children }: { label: string; from: LucideIcon; to: LucideIcon; does: string; state: AutoState; onLink: () => void; children?: React.ReactNode }) {
  const needs = typeof state === "object" ? state.needs : null;
  const From = from;
  const To = to;
  return (
    <section className="rounded-xl border border-slate-200 bg-white shadow-sm" role="region" aria-label={label}>
      <div className="flex flex-wrap items-start gap-3 px-5 pt-5">
        <div className="flex items-center gap-1.5">
          <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600"><From size={18} /></span>
          <ArrowRight size={16} className="text-slate-400" />
          <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600"><To size={18} /></span>
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-base font-semibold text-slate-900">{label}</h3>
            {needs ? <Pill tone="amber">Needs {needs} linked</Pill> : state === "on" ? <Pill tone="green">On</Pill> : state === "off" ? <Pill tone="gray">Off</Pill> : null}
          </div>
          <p className="mt-0.5 text-sm text-slate-500">{does}</p>
        </div>
      </div>
      <div className="px-5 pt-4 pb-5">
        {needs ? (
          <div className="flex flex-wrap items-center gap-3 rounded-lg bg-slate-50 px-4 py-3 text-sm text-slate-600">
            <span className="flex-1">Link {needs} first, then set this up here.</span>
            <button type="button" onClick={onLink} className={ghostButton}>Go to Connected apps</button>
          </div>
        ) : (
          children
        )}
      </div>
    </section>
  );
}

/** One app in the Connected apps list: icon, name, status, what it is for, one button; details open underneath. */
export function AppRow({ id, name, icon: Icon, does, link, line, open, onToggle, children }: { id: string; name: string; icon: LucideIcon; does: string; link: { status: "ok" | "failed" } | null; line?: React.ReactNode; open: boolean; onToggle: () => void; children: React.ReactNode }) {
  return (
    <li className="p-4" data-app={id}>
      <div className="flex items-start gap-3">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600"><Icon size={20} /></span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <p className="font-medium text-slate-900">{name}</p>
            <LinkStatus link={link} />
          </div>
          <p className="mt-0.5 text-sm text-slate-500">{does}</p>
          {line && <p className="mt-1 break-words text-xs text-slate-500">{line}</p>}
        </div>
        <button type="button" onClick={onToggle} className={`${ghostButton} shrink-0`} aria-expanded={open}>
          {link ? <>Manage <span aria-hidden className={`inline-block transition ${open ? "rotate-180" : ""}`}>▾</span></> : open ? "Cancel" : `Link ${name}`}
        </button>
      </div>
      {open && <div className="mt-4 rounded-lg bg-slate-50 p-4 sm:ml-[52px]">{children}</div>}
    </li>
  );
}
