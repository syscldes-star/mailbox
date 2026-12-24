import { NextRequest, NextResponse } from "next/server";
import mongoose from "mongoose";
import { emailKeyAuth } from "@/lib/integrations/guard";
import { ContactList, MAX_CONTACTS_PER_LIST } from "@/lib/models/ContactList";
import { EmailSuppression } from "@/lib/models/EmailSuppression";

const EMAIL_RE = /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/;
const REASONS: Record<string, string> = {
  unsubscribed: "They unsubscribed.",
  bounced: "Emails to this address bounced.",
  complained: "They reported an email as spam.",
};

/** POST /api/v1/lists/:id/contacts {email, name?, vars?} -- adds a person to
 * a contact list (a key with "Can add contacts to lists").
 * 201 {status: "added"} | 200 {status: "updated"} (already on it: name/vars
 * updated) | 200 {status: "skipped", reason} (on the do-not-email list). */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const k = await emailKeyAuth(req);
  if (!k) return NextResponse.json({ error: "Invalid API key." }, { status: 401 });
  if (!k.key.canAddContacts) return NextResponse.json({ error: "This key can't add contacts: in the Email panel, Integrations → make a key with “Can add contacts to lists”." }, { status: 403 });
  const workspaceId = k.key.workspaceId;
  const { id } = await params;
  if (!mongoose.isValidObjectId(id)) return NextResponse.json({ error: "List not found." }, { status: 404 });
  const b = ((await req.json().catch(() => null)) ?? {}) as { email?: unknown; name?: unknown; vars?: unknown };
  const email = typeof b.email === "string" ? b.email.trim().toLowerCase() : "";
  if (!EMAIL_RE.test(email) || email.length > 200) return NextResponse.json({ error: "`email` isn't a valid email address." }, { status: 400 });
  const name = typeof b.name === "string" ? b.name.replace(/[\r\n]+/g, " ").trim().slice(0, 120) : "";
  const vars: Record<string, string> = {};
  if (b.vars && typeof b.vars === "object" && !Array.isArray(b.vars)) {
    for (const [key, v] of Object.entries(b.vars as Record<string, unknown>).slice(0, 20)) {
      const col = key.trim().toLowerCase().replace(/[^a-z0-9_]+/g, "_").slice(0, 40);
      if (col && !["email", "name"].includes(col) && (typeof v === "string" || typeof v === "number")) vars[col] = String(v).slice(0, 500);
    }
  }

  const list = await ContactList.findOne({ _id: id, workspaceId }).select("_id name").lean();
  if (!list) return NextResponse.json({ error: "List not found." }, { status: 404 });
  const suppressed = await EmailSuppression.findOne({ workspaceId, email }).select("reason").lean();
  if (suppressed) return NextResponse.json({ status: "skipped", reason: REASONS[suppressed.reason] ?? "The address is on your do-not-email list.", suppression: suppressed.reason });

  const columns = ["name", ...Object.keys(vars)];
  const update: Record<string, unknown> = {};
  if (name) update["contacts.$.name"] = name;
  for (const [col, v] of Object.entries(vars)) update[`contacts.$.vars.${col}`] = v;
  const existing = await ContactList.updateOne(
    { _id: id, workspaceId, "contacts.email": email },
    { ...(Object.keys(update).length ? { $set: update } : {}), $addToSet: { columns: { $each: columns } } }
  );
  if (existing.matchedCount) return NextResponse.json({ status: "updated", list: { id, name: list.name } });

  const pushed = await ContactList.updateOne(
    { _id: id, workspaceId, "contacts.email": { $ne: email }, [`contacts.${MAX_CONTACTS_PER_LIST - 1}`]: { $exists: false } },
    { $push: { contacts: { email, ...(name ? { name } : {}), ...(Object.keys(vars).length ? { vars } : {}) } }, $addToSet: { columns: { $each: columns } } }
  );
  if (pushed.modifiedCount) return NextResponse.json({ status: "added", list: { id, name: list.name } }, { status: 201 });
  // Added a moment ago by another call, or the list is full.
  if (await ContactList.exists({ _id: id, workspaceId, "contacts.email": email })) return NextResponse.json({ status: "updated", list: { id, name: list.name } });
  return NextResponse.json({ error: `The list “${list.name}” is full (${MAX_CONTACTS_PER_LIST.toLocaleString("en-IN")} contacts).` }, { status: 409 });
}
