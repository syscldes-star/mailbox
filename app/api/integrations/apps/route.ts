import { NextRequest } from "next/server";
import { connectToDatabase } from "@/lib/db/mongodb";
import { apiError, apiSuccess } from "@/lib/api/response";
import { requireIntegrationsAdmin } from "@/lib/integrations/guard";
import { AppLink, SELF, appsView, hasOwnCard, saveLink } from "@/lib/integrations/apps";
import { appName, cleanAppUrl, cleanKey, isAppId } from "@/lib/integrations/apps-core";

const NOT_ADMIN = "Only the workspace owner and admins can set up integrations.";

/** GET /api/integrations/apps -- Connected apps: every other panel and its link (never the key). */
export async function GET() {
  const auth = await requireIntegrationsAdmin();
  if (!auth) return apiError(NOT_ADMIN, 403);
  await connectToDatabase();
  return apiSuccess(await appsView(auth.workspaceId));
}

/** PUT /api/integrations/apps {app, baseUrl, key?} -- links (or changes) an app and checks it. No key = keep the saved one. */
export async function PUT(request: NextRequest) {
  const auth = await requireIntegrationsAdmin();
  if (!auth) return apiError(NOT_ADMIN, 403);
  const body = (await request.json().catch(() => null)) as { app?: unknown; baseUrl?: unknown; key?: unknown } | null;
  if (!isAppId(body?.app) || body.app === SELF) return apiError("Pick the app to link.");
  const app = body.app;
  if (hasOwnCard(app)) return apiError(`Link the ${appName(app)} on its own card on this page.`, 409);
  const u = cleanAppUrl(typeof body?.baseUrl === "string" ? body.baseUrl : "");
  if ("error" in u) return apiError(u.error);
  const key = cleanKey(body?.key);
  if (body?.key && !key) return apiError("That doesn't look like an API key.");
  await connectToDatabase();
  if (!key && !(await AppLink.exists({ workspaceId: auth.workspaceId, app }))) return apiError(`Paste the ${appName(app)} API key.`);
  const check = await saveLink(auth.workspaceId, auth.userId, app, u.url, key);
  return apiSuccess({ apps: await appsView(auth.workspaceId), check }, check.ok ? `${appName(app)} is connected.` : check.error);
}
