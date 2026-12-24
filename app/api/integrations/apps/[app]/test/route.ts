import { connectToDatabase } from "@/lib/db/mongodb";
import { apiError, apiSuccess } from "@/lib/api/response";
import { requireIntegrationsAdmin } from "@/lib/integrations/guard";
import { testLink } from "@/lib/integrations/apps";
import { appName, isAppId } from "@/lib/integrations/apps-core";

/** POST /api/integrations/apps/:app/test -- checks the link again. */
export async function POST(_request: Request, { params }: { params: Promise<{ app: string }> }) {
  const auth = await requireIntegrationsAdmin();
  if (!auth) return apiError("Only the workspace owner and admins can set up integrations.", 403);
  const { app } = await params;
  if (!isAppId(app)) return apiError("Unknown app.", 404);
  await connectToDatabase();
  const check = await testLink(auth.workspaceId, app);
  if (!check) return apiError(`${appName(app)} isn't linked yet.`, 404);
  return apiSuccess(check, check.ok ? `${appName(app)} is connected.` : check.error);
}
