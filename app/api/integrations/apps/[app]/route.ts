import { connectToDatabase } from "@/lib/db/mongodb";
import { apiError, apiSuccess } from "@/lib/api/response";
import { requireIntegrationsAdmin } from "@/lib/integrations/guard";
import { AppLink, appsView } from "@/lib/integrations/apps";
import { appName, isAppId } from "@/lib/integrations/apps-core";

/** DELETE /api/integrations/apps/:app -- unlinks the app (its key is forgotten). */
export async function DELETE(_request: Request, { params }: { params: Promise<{ app: string }> }) {
  const auth = await requireIntegrationsAdmin();
  if (!auth) return apiError("Only the workspace owner and admins can set up integrations.", 403);
  const { app } = await params;
  if (!isAppId(app)) return apiError("Unknown app.", 404);
  await connectToDatabase();
  await AppLink.deleteOne({ workspaceId: auth.workspaceId, app });
  return apiSuccess(await appsView(auth.workspaceId), `${appName(app)} is unlinked.`);
}
