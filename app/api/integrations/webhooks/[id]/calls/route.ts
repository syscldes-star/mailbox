import { NextRequest } from "next/server";
import mongoose from "mongoose";
import { connectToDatabase } from "@/lib/db/mongodb";
import { apiError, apiSuccess } from "@/lib/api/response";
import { requireIntegrationsAdmin } from "@/lib/integrations/guard";
import { Webhook, WebhookDelivery } from "@/lib/integrations/hooks";

/** GET /api/integrations/webhooks/:id/calls -- the latest 30 calls (last 7 days). */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireIntegrationsAdmin();
  if (!auth) return apiError("Only the workspace owner and admins can set up integrations.", 403);
  const { id } = await params;
  if (!mongoose.isValidObjectId(id)) return apiError("Webhook not found.", 404);
  await connectToDatabase();
  const workspaceId = String(auth.workspaceId);
  if (!(await Webhook.exists({ _id: id, workspaceId }))) return apiError("Webhook not found.", 404);
  const rows = await WebhookDelivery.find({ webhookId: id, workspaceId }).sort({ createdAt: -1 }).limit(30).lean();
  return apiSuccess(rows.map((d) => ({ id: String(d._id), event: d.event, status: d.status, attempts: d.attempts, result: d.lastResult, nextAt: d.nextAt, at: d.createdAt, body: d.body })));
}
