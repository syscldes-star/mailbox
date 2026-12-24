import { NextRequest } from "next/server";
import mongoose from "mongoose";
import { connectToDatabase } from "@/lib/db/mongodb";
import { apiError, apiSuccess } from "@/lib/api/response";
import { requireIntegrationsAdmin } from "@/lib/integrations/guard";
import { encryptSecret } from "@/lib/integrations/secret";
import { Webhook, WebhookDelivery, cleanHookUrl, hookViews, isHookEvent, newHookSecret } from "@/lib/integrations/hooks";

type Ctx = { params: Promise<{ id: string }> };
const NOPE = "Only the workspace owner and admins can set up integrations.";

/** PATCH /api/integrations/webhooks/:id {name?, url?, events?, active?, newSecret?} */
export async function PATCH(req: NextRequest, { params }: Ctx) {
  const auth = await requireIntegrationsAdmin();
  if (!auth) return apiError(NOPE, 403);
  const { id } = await params;
  if (!mongoose.isValidObjectId(id)) return apiError("Webhook not found.", 404);
  const body = (await req.json().catch(() => null)) as { name?: unknown; url?: unknown; events?: unknown; active?: unknown; newSecret?: unknown } | null;
  const set: Record<string, unknown> = {};
  if (body?.name !== undefined) {
    const name = typeof body.name === "string" ? body.name.trim().slice(0, 60) : "";
    if (!name) return apiError("Name the webhook (e.g. CRM).");
    set.name = name;
  }
  if (body?.url !== undefined) {
    const u = cleanHookUrl(body.url);
    if ("error" in u) return apiError(u.error);
    set.url = u.url;
  }
  if (body?.events !== undefined) {
    const events = Array.isArray(body.events) ? [...new Set(body.events.filter(isHookEvent))] : [];
    if (!events.length) return apiError("Choose at least one event.");
    set.events = events;
  }
  if (body?.active !== undefined) set.active = body.active === true;
  let secret: string | undefined;
  if (body?.newSecret === true) {
    secret = newHookSecret();
    set.secretEnc = encryptSecret(secret);
  }
  await connectToDatabase();
  const workspaceId = String(auth.workspaceId);
  const done = await Webhook.updateOne({ _id: id, workspaceId }, { $set: set });
  if (!done.matchedCount) return apiError("Webhook not found.", 404);
  // Off: calls still waiting are dropped.
  if (set.active === false) await WebhookDelivery.updateMany({ webhookId: id, workspaceId, status: "pending" }, { status: "failed", nextAt: null, lastResult: "The webhook was turned off." });
  return apiSuccess({ items: await hookViews(workspaceId), ...(secret ? { secret } : {}) }, secret ? "Copy the new secret now: the old one stops working." : "Saved.");
}

/** DELETE /api/integrations/webhooks/:id -- with its calls. */
export async function DELETE(_req: NextRequest, { params }: Ctx) {
  const auth = await requireIntegrationsAdmin();
  if (!auth) return apiError(NOPE, 403);
  const { id } = await params;
  if (!mongoose.isValidObjectId(id)) return apiError("Webhook not found.", 404);
  await connectToDatabase();
  const workspaceId = String(auth.workspaceId);
  const done = await Webhook.deleteOne({ _id: id, workspaceId });
  if (!done.deletedCount) return apiError("Webhook not found.", 404);
  await WebhookDelivery.deleteMany({ webhookId: id, workspaceId });
  return apiSuccess({ items: await hookViews(workspaceId) }, "Deleted.");
}
