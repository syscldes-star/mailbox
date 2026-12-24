import { NextRequest } from "next/server";
import mongoose from "mongoose";
import { connectToDatabase } from "@/lib/db/mongodb";
import { apiError, apiSuccess } from "@/lib/api/response";
import { requireIntegrationsAdmin } from "@/lib/integrations/guard";
import { Webhook, hookViews, testHook } from "@/lib/integrations/hooks";

/** POST /api/integrations/webhooks/:id/test -- one "test" call now (not tried again). */
export async function POST(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireIntegrationsAdmin();
  if (!auth) return apiError("Only the workspace owner and admins can set up integrations.", 403);
  const { id } = await params;
  if (!mongoose.isValidObjectId(id)) return apiError("Webhook not found.", 404);
  await connectToDatabase();
  const workspaceId = String(auth.workspaceId);
  const hook = await Webhook.findOne({ _id: id, workspaceId }).lean();
  if (!hook) return apiError("Webhook not found.", 404);
  const r = await testHook(hook);
  return apiSuccess({ ...r, items: await hookViews(workspaceId) });
}
