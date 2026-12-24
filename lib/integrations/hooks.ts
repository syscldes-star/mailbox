// Integrations → Webhooks: when something happens in this panel, each
// webhook that asked for it gets a POST with JSON
// {id, event, created_at, workspace_id, data}, signed with its secret:
//   X-Webhook-Signature: sha256=<HMAC-SHA256 of "<X-Webhook-Timestamp>.<body>">
// (the same format as the WhatsApp panel). A call that fails is tried
// again after 1 min, 5 min, 30 min, 2 h and 12 h. Nothing here may break
// what set it off.

import { after } from "next/server";
import mongoose, { Schema } from "mongoose";
import { createHmac, randomBytes } from "crypto";
import { decryptSecret } from "./secret";
import { safeFetch } from "./safe-fetch";
import { emailModel } from "../db/mongodb";

export const HOOK_APP = "Email";
export const HOOK_EVENTS = [
  { id: "email.sent", label: "Email sent", help: "One email sent through this panel's API (e.g. from the CRM)." },
  { id: "campaign.finished", label: "Bulk email finished", help: "A bulk email has gone to everyone, with its counts." },
  { id: "email.opened", label: "Email opened", help: "Someone opened a bulk email (first time only)." },
  { id: "email.clicked", label: "Link clicked", help: "Someone clicked a link in a bulk email (first time only)." },
  { id: "email.bounced", label: "Bounced or spam report", help: "An address bounced, or someone reported an email as spam." },
  { id: "email.unsubscribed", label: "Unsubscribed", help: "Someone used an unsubscribe link." },
  { id: "subscriber.added", label: "New subscriber", help: "Someone confirmed a signup form." },
] as const;
export type HookEvent = (typeof HOOK_EVENTS)[number]["id"];
export const isHookEvent = (v: unknown): v is HookEvent => HOOK_EVENTS.some((e) => e.id === v);

export const HOOK_LIMIT = 10;
const RETRY_MINUTES = [1, 5, 30, 120, 720];
const TIMEOUT_MS = 10_000;

export interface IWebhook {
  _id: mongoose.Types.ObjectId;
  workspaceId: string;
  name: string;
  url: string;
  events: string[];
  secretEnc: string;
  active: boolean;
  lastStatus: string;
  lastOk: boolean | null;
  lastAt: Date | null;
  createdBy: string;
  createdAt: Date;
}

const WebhookSchema = new Schema<IWebhook>(
  {
    workspaceId: { type: String, required: true },
    name: { type: String, required: true, trim: true },
    url: { type: String, required: true },
    events: { type: [String], default: [] },
    secretEnc: { type: String, required: true, select: false },
    active: { type: Boolean, default: true },
    lastStatus: { type: String, default: "" },
    lastOk: { type: Boolean, default: null },
    lastAt: { type: Date, default: null },
    createdBy: { type: String, required: true },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);
WebhookSchema.index({ workspaceId: 1, active: 1, events: 1 });

export interface IWebhookDelivery {
  _id: mongoose.Types.ObjectId;
  workspaceId: string;
  webhookId: string;
  event: string;
  body: string;
  status: "pending" | "sent" | "failed";
  attempts: number;
  nextAt: Date | null;
  lastResult: string;
  test: boolean;
  createdAt: Date;
}

const WebhookDeliverySchema = new Schema<IWebhookDelivery>(
  {
    workspaceId: { type: String, required: true },
    webhookId: { type: String, required: true },
    event: { type: String, required: true },
    body: { type: String, required: true },
    status: { type: String, enum: ["pending", "sent", "failed"], default: "pending" },
    attempts: { type: Number, default: 0 },
    nextAt: { type: Date, default: null },
    lastResult: { type: String, default: "" },
    test: { type: Boolean, default: false },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);
WebhookDeliverySchema.index({ status: 1, nextAt: 1 });
WebhookDeliverySchema.index({ webhookId: 1, createdAt: -1 });
// Calls are kept for 7 days.
WebhookDeliverySchema.index({ createdAt: 1 }, { expireAfterSeconds: 7 * 24 * 60 * 60 });

export const Webhook = emailModel<IWebhook>("Webhook", WebhookSchema);
export const WebhookDelivery = emailModel<IWebhookDelivery>("WebhookDelivery", WebhookDeliverySchema);

const localAllowed = () => process.env.WEBHOOKS_ALLOW_LOCAL === "1";
const isLocal = (u: URL) => u.protocol === "http:" && ["localhost", "127.0.0.1"].includes(u.hostname);

/** https only, no username or password (http://localhost only with WEBHOOKS_ALLOW_LOCAL=1, for testing). */
export function cleanHookUrl(raw: unknown): { url: string } | { error: string } {
  if (typeof raw !== "string" || !raw.trim() || raw.length > 500) return { error: "Enter the full address, starting with https://" };
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return { error: "Enter the full address, starting with https://" };
  }
  if (u.username || u.password) return { error: "Leave the username and password out of the address." };
  if (u.protocol !== "https:" && !(isLocal(u) && localAllowed())) return { error: "Use an https:// address." };
  return { url: u.toString() };
}

export const newHookSecret = () => `whsec_${randomBytes(24).toString("base64url")}`;
export const signHook = (secret: string, timestamp: string, body: string) => `sha256=${createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex")}`;

/** One POST: https → safeFetch (public addresses only, pinned, no redirects); allowed localhost → plain fetch. */
async function post(url: string, headers: Record<string, string>, body: string): Promise<Response> {
  const u = new URL(url);
  if (isLocal(u)) {
    if (!localAllowed()) throw new Error("Use an https:// address.");
    return fetch(u, { method: "POST", headers, body, redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS) });
  }
  return safeFetch(url, { method: "POST", headers, body, timeoutMs: TIMEOUT_MS });
}

const why = (e: unknown) => {
  const m = String((e as Error)?.message ?? e);
  if (/timeout|abort/i.test(m)) return "No answer in 10 seconds.";
  if (/ENOTFOUND|EAI_AGAIN/i.test(m)) return "That address doesn't exist.";
  if (/ECONNREFUSED|ECONNRESET|fetch failed|socket hang up/i.test(m)) return "Couldn't reach it.";
  return m.slice(0, 200);
};

/** Sends one call now and notes how it went; true if the other side took it (2xx). */
async function deliver(d: IWebhookDelivery, retry = true): Promise<boolean> {
  const hook = await Webhook.findById(d.webhookId).select("+secretEnc").lean();
  if (!hook || (!hook.active && !d.test)) {
    await WebhookDelivery.updateOne({ _id: d._id }, { status: "failed", nextAt: null, lastResult: hook ? "The webhook is off." : "The webhook was deleted." });
    return false;
  }
  const timestamp = String(Math.floor(Date.now() / 1000));
  const id = (JSON.parse(d.body) as { id: string }).id;
  let ok = false;
  let result = "";
  try {
    const res = await post(hook.url, {
      "Content-Type": "application/json",
      "User-Agent": `ABC-${HOOK_APP}-Webhooks/1`,
      "X-Webhook-Event": d.event,
      "X-Webhook-Id": id,
      "X-Webhook-Timestamp": timestamp,
      "X-Webhook-Signature": signHook(decryptSecret(hook.secretEnc), timestamp, d.body),
    }, d.body);
    ok = res.status >= 200 && res.status < 300;
    result = `HTTP ${res.status}`;
  } catch (e) {
    result = why(e);
  }
  const attempts = d.attempts + 1;
  const wait = retry ? RETRY_MINUTES[attempts - 1] : undefined;
  await WebhookDelivery.updateOne(
    { _id: d._id },
    ok ? { status: "sent", attempts, nextAt: null, lastResult: result }
      : wait ? { status: "pending", attempts, nextAt: new Date(Date.now() + wait * 60_000), lastResult: result }
      : { status: "failed", attempts, nextAt: null, lastResult: result }
  );
  await Webhook.updateOne({ _id: hook._id }, { lastStatus: result, lastOk: ok, lastAt: new Date() });
  return ok;
}

const bodyOf = (workspaceId: string, event: string, data: unknown) =>
  JSON.stringify({ id: `evt_${randomBytes(12).toString("hex")}`, event, created_at: new Date().toISOString(), workspace_id: workspaceId, data });

/** Runs after the answer when called inside a request, else straight away. */
function later(run: () => Promise<unknown>) {
  try {
    after(run);
  } catch {
    void run().catch(() => undefined);
  }
}

/** Queues an event for every webhook of the workspace that is on and wants
 * it, and tries each at once. `data` may be a function, called only when
 * someone listens. Never throws. */
export async function emitHook(workspaceId: string, event: HookEvent, data: unknown | (() => unknown | Promise<unknown>)): Promise<void> {
  try {
    const hooks = await Webhook.find({ workspaceId, active: true, events: event }).select("_id").lean();
    if (hooks.length === 0) return;
    const payload = typeof data === "function" ? await (data as () => unknown)() : data;
    const body = bodyOf(workspaceId, event, payload);
    // Not due for the queue for 2 minutes: the call below is the first try.
    const nextAt = new Date(Date.now() + 2 * 60_000);
    const queued = await WebhookDelivery.insertMany(hooks.map((h) => ({ workspaceId, webhookId: String(h._id), event, body, nextAt })));
    later(() => Promise.all(queued.map((d) => deliver(d.toObject() as IWebhookDelivery).catch(() => false))));
  } catch (e) {
    console.error(`[webhooks] ${event} failed`, e);
  }
}

/** "Send a test": one call now, not tried again. */
export async function testHook(hook: IWebhook): Promise<{ ok: boolean; result: string }> {
  const body = bodyOf(hook.workspaceId, "test", { message: `A test from the ${HOOK_APP} panel.`, webhook: { id: String(hook._id), name: hook.name } });
  const d = await WebhookDelivery.create({ workspaceId: hook.workspaceId, webhookId: String(hook._id), event: "test", body, test: true });
  const ok = await deliver(d.toObject() as IWebhookDelivery, false);
  const row = await WebhookDelivery.findById(d._id).select("lastResult").lean();
  return { ok, result: row?.lastResult ?? "" };
}

/** Tries again the calls that are due (the scheduler / cron). */
export async function runHookQueue(limit = 200): Promise<number> {
  const due = await WebhookDelivery.find({ status: "pending", nextAt: { $lte: new Date() } }).sort({ nextAt: 1 }).limit(limit).lean();
  let sent = 0;
  for (const d of due) {
    // Claimed first, so two runs don't send it twice.
    const claimed = await WebhookDelivery.updateOne({ _id: d._id, status: "pending", nextAt: d.nextAt }, { nextAt: new Date(Date.now() + 2 * 60_000) });
    if (!claimed.modifiedCount) continue;
    if (await deliver(d).catch(() => false)) sent++;
  }
  return sent;
}

/** A webhook as the page shows it (never the secret), with 7-day counts. */
export async function hookViews(workspaceId: string) {
  const hooks = await Webhook.find({ workspaceId }).sort({ createdAt: 1 }).lean();
  const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
  const counts = await WebhookDelivery.aggregate<{ _id: { h: string; s: string }; n: number }>([
    { $match: { workspaceId, createdAt: { $gte: since }, test: { $ne: true } } },
    { $group: { _id: { h: "$webhookId", s: "$status" }, n: { $sum: 1 } } },
  ]);
  return hooks.map((h) => {
    const c = (s: string) => counts.find((x) => x._id.h === String(h._id) && x._id.s === s)?.n ?? 0;
    return {
      id: String(h._id), name: h.name, url: h.url, events: h.events, active: h.active,
      lastStatus: h.lastStatus, lastOk: h.lastOk, lastAt: h.lastAt, createdAt: h.createdAt,
      week: { sent: c("sent"), pending: c("pending"), failed: c("failed") },
    };
  });
}
