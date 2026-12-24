import { NextRequest, NextResponse } from "next/server";
import { emailKeyAuth } from "@/lib/integrations/guard";
import { emitHook } from "@/lib/integrations/hooks";
import { ApiEmail, ApiSendRef } from "@/lib/integrations/models";
import { EmailSuppression } from "@/lib/models/EmailSuppression";
import { LOCAL_PART_PATTERN, senderProblem } from "@/lib/bulk-email/access";
import { MAX_ATTACHMENTS_BYTES, MAX_ATTACHMENTS_PER_EMAIL } from "@/lib/bulk-email/attachments";
import { htmlToText } from "@/lib/bulk-email/template";
import { SendError, sendEmail } from "@/lib/bulk-email/sender";

const EMAIL_RE = /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/;
const oneLine = (s: unknown, max: number) => (typeof s === "string" ? s.replace(/[\r\n]+/g, " ").trim().slice(0, max) : "");
const addr = (s: unknown) => {
  const e = oneLine(s, 200).toLowerCase();
  return EMAIL_RE.test(e) ? e : null;
};

/** Never sent to, even one at a time: the address bounced, or its owner
 * reported an email as spam. */
const ALWAYS_SKIP = ["bounced", "complained"];

type Body = {
  from?: unknown;
  fromName?: unknown;
  to?: unknown;
  toName?: unknown;
  replyTo?: unknown;
  subject?: unknown;
  html?: unknown;
  text?: unknown;
  bulk?: unknown;
  unsubscribeUrl?: unknown;
  attachments?: unknown;
  reference?: unknown;
};

/** POST /api/v1/send -- sends one email from one of the workspace's
 * mailboxes (another app's, e.g. the CRM's Email account; the key needs
 * "Can send email").
 *
 * {from, fromName?, to, toName?, replyTo?, subject, html, text?, bulk?,
 *  unsubscribeUrl?, attachments?: [{filename, contentType, content (base64)}],
 *  reference? (send once: the same reference again returns the first answer with duplicate: true)}
 *
 * Addresses that bounced or complained are never sent to. With bulk:
 * true (a mass email), addresses on the unsubscribe list are skipped too.
 * The email is sent as given: no tracking is added (the sending app does
 * its own). Each one is logged as sent by that app.
 *
 * 200 {status: "sent", id} | {status: "skipped", reason}; 4xx/5xx {error}.
 * 429 means the sending rate limit: try again in a minute (or tomorrow
 * when `retry` is "day"). */
export async function POST(req: NextRequest) {
  const k = await emailKeyAuth(req);
  if (!k) return NextResponse.json({ error: "Invalid API key." }, { status: 401 });
  if (!k.key.canSend) return NextResponse.json({ error: "This key can't send email: in the Email panel, Integrations → make a key with “Can send email”." }, { status: 403 });
  const workspaceId = k.key.workspaceId;
  const b = ((await req.json().catch(() => null)) ?? {}) as Body;

  const from = addr(b.from);
  if (!from) return NextResponse.json({ error: "Send `from`: one of your mailboxes (GET /api/v1/senders)." }, { status: 400 });
  const [localPart, domain] = from.split("@");
  if (!LOCAL_PART_PATTERN.test(localPart)) return NextResponse.json({ error: "That From address isn't valid." }, { status: 400 });
  const to = addr(b.to);
  if (!to) return NextResponse.json({ error: "Send `to`: one email address." }, { status: 400 });
  const replyTo = b.replyTo === undefined || b.replyTo === "" ? undefined : addr(b.replyTo);
  if (replyTo === null) return NextResponse.json({ error: "The reply-to address isn't an email address." }, { status: 400 });
  const subject = oneLine(b.subject, 250);
  if (!subject) return NextResponse.json({ error: "Give the email a subject." }, { status: 400 });
  const html = typeof b.html === "string" ? b.html : "";
  if (!html.trim()) return NextResponse.json({ error: "Send the message as `html`." }, { status: 400 });
  if (html.length > 500_000) return NextResponse.json({ error: "The message is too long." }, { status: 413 });
  const text = typeof b.text === "string" && b.text.trim() ? b.text.slice(0, 200_000) : htmlToText(html);
  const bulk = b.bulk === true;
  let unsubscribeUrl: string | undefined;
  if (b.unsubscribeUrl !== undefined && b.unsubscribeUrl !== "") {
    try {
      const u = new URL(String(b.unsubscribeUrl));
      if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error();
      unsubscribeUrl = u.toString();
    } catch {
      return NextResponse.json({ error: "unsubscribeUrl isn't a web address." }, { status: 400 });
    }
  }

  const attachments: { filename: string; contentType: string; data: Buffer }[] = [];
  if (b.attachments !== undefined) {
    if (!Array.isArray(b.attachments) || b.attachments.length > MAX_ATTACHMENTS_PER_EMAIL) return NextResponse.json({ error: `Up to ${MAX_ATTACHMENTS_PER_EMAIL} attachments.` }, { status: 400 });
    let total = 0;
    for (const a of b.attachments as { filename?: unknown; contentType?: unknown; content?: unknown }[]) {
      const filename = oneLine(a?.filename, 150).replace(/["\\/]/g, "_");
      const contentType = oneLine(a?.contentType, 100);
      if (!filename || !/^[\w.+-]+\/[\w.+-]+$/.test(contentType) || typeof a?.content !== "string") return NextResponse.json({ error: "Each attachment needs filename, contentType and content (base64)." }, { status: 400 });
      const data = Buffer.from(a.content, "base64");
      total += data.length;
      attachments.push({ filename, contentType, data });
    }
    if (total > MAX_ATTACHMENTS_BYTES) return NextResponse.json({ error: `Attachments total ${(total / 1048576).toFixed(1)} MB: the limit is ${(MAX_ATTACHMENTS_BYTES / 1048576).toFixed(1)} MB per email.` }, { status: 413 });
  }

  const problem = await senderProblem(workspaceId, domain, localPart);
  if (problem) return NextResponse.json({ error: problem }, { status: 400 });

  // "Send once": the same reference again returns the first answer and never sends a second email.
  const reference = typeof b.reference === "string" ? b.reference.trim() : "";
  if (b.reference !== undefined && !/^[\w:.-]{1,100}$/.test(reference)) return NextResponse.json({ error: "`reference`: up to 100 letters, digits, _ : . or -." }, { status: 400 });
  if (reference) {
    try {
      await ApiSendRef.create({ workspaceId, ref: reference });
    } catch (err) {
      if ((err as { code?: number }).code !== 11000) throw err;
      const first = await ApiEmail.findOne({ workspaceId, reference }).sort({ createdAt: -1 }).lean();
      if (!first || first.status === "failed") {
        // A reference left behind by a send that never finished (over 10 minutes ago) is let go.
        const stale = await ApiSendRef.deleteOne({ workspaceId, ref: reference, createdAt: { $lt: new Date(Date.now() - 10 * 60_000) } });
        if (stale.deletedCount) return NextResponse.json({ error: "Try again: an earlier send with this reference didn't finish." }, { status: 409 });
        return NextResponse.json({ error: "An email with this reference is being sent right now: check again in a minute." }, { status: 409 });
      }
      if (first.status === "sent") return NextResponse.json({ status: "sent", id: String(first._id), messageId: first.messageId, duplicate: true });
      return NextResponse.json({ status: "skipped", reason: first.reason, duplicate: true });
    }
  }
  const log = { workspaceId, keyId: String(k.key._id), source: k.key.name, from, to, subject, bulk, ...(reference ? { reference } : {}) };
  const suppressed = await EmailSuppression.findOne({ workspaceId, email: to }).select("reason").lean();
  if (suppressed && (bulk || ALWAYS_SKIP.includes(suppressed.reason))) {
    const reason = suppressed.reason === "unsubscribed" ? "They unsubscribed." : suppressed.reason === "bounced" ? "Emails to this address bounced." : suppressed.reason === "complained" ? "They reported an email as spam." : "The address is on your do-not-email list.";
    await ApiEmail.create({ ...log, status: "skipped", reason });
    return NextResponse.json({ status: "skipped", reason, suppression: suppressed.reason });
  }

  try {
    const r = await sendEmail({
      from: { email: from, name: oneLine(b.fromName, 120) || undefined },
      to: { email: to, name: oneLine(b.toName, 120) || undefined },
      replyTo,
      subject,
      bodyHtml: html,
      bodyText: text,
      unsubscribeUrl,
      attachments: attachments.length ? attachments : undefined,
    });
    if (r.suppressed) {
      const reason = "The mail service won't send to this address (it bounced or complained before).";
      await ApiEmail.create({ ...log, status: "skipped", reason, messageId: r.messageId ?? "" });
      return NextResponse.json({ status: "skipped", reason, suppression: "provider" });
    }
    const row = await ApiEmail.create({ ...log, status: "sent", messageId: r.messageId ?? "" });
    await emitHook(workspaceId, "email.sent", { id: String(row._id), message_id: r.messageId ?? "", from, to, subject, bulk, sent_by: k.key.name, at: new Date().toISOString() });
    return NextResponse.json({ status: "sent", id: String(row._id), messageId: r.messageId ?? "" });
  } catch (err) {
    const e = err instanceof SendError ? err : new SendError(String((err as Error)?.message ?? err), true);
    await ApiEmail.create({ ...log, status: "failed", reason: e.message.slice(0, 300) });
    // Nothing went out: the same reference may be tried again.
    if (reference) await ApiSendRef.deleteOne({ workspaceId, ref: reference });
    if (e.rateLimited) {
      const msg = e.rateLimited === "day" ? "Today's sending limit was reached: try again tomorrow." : "Sending too fast: try again in a minute.";
      return NextResponse.json({ error: msg, retry: e.rateLimited }, { status: 429 });
    }
    return NextResponse.json({ error: `The email wasn't sent: ${e.message.slice(0, 200)}` }, { status: e.retryable ? 503 : 422 });
  }
}
