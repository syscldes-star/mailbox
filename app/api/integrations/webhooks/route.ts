import { NextRequest } from "next/server";
import { connectToDatabase } from "@/lib/db/mongodb";
import { apiError, apiSuccess } from "@/lib/api/response";
import { requireIntegrationsAdmin } from "@/lib/integrations/guard";
import { encryptSecret } from "@/lib/integrations/secret";
import { HOOK_EVENTS, HOOK_LIMIT, Webhook, cleanHookUrl, hookViews, isHookEvent, newHookSecret } from "@/lib/integrations/hooks";

const NOPE = "Only the workspace owner and admins can set up integrations.";

/** GET /api/integrations/webhooks -- this workspace's webhooks (never their secrets) and the events. */
export async function GET() {
  const auth = await requireIntegrationsAdmin();
  if (!auth) return apiError(NOPE, 403);
  await connectToDatabase();
  return apiSuccess({ events: HOOK_EVENTS, items: await hookViews(String(auth.workspaceId)) });
}

/** POST /api/integrations/webhooks {name, url, events} -- its signing secret is shown once. */
export async function POST(req: NextRequest) {
  const auth = await requireIntegrationsAdmin();
  if (!auth) return apiError(NOPE, 403);
  const body = (await req.json().catch(() => null)) as { name?: unknown; url?: unknown; events?: unknown } | null;
  const name = typeof body?.name === "string" ? body.name.trim().slice(0, 60) : "";
  if (!name) return apiError("Name the webhook (e.g. CRM).");
  const u = cleanHookUrl(body?.url);
  if ("error" in u) return apiError(u.error);
  const events = Array.isArray(body?.events) ? [...new Set(body.events.filter(isHookEvent))] : [];
  if (!events.length) return apiError("Choose at least one event.");
  await connectToDatabase();
  const workspaceId = String(auth.workspaceId);
  if ((await Webhook.countDocuments({ workspaceId })) >= HOOK_LIMIT) return apiError(`Up to ${HOOK_LIMIT} webhooks.`);
  const secret = newHookSecret();
  await Webhook.create({ workspaceId, name, url: u.url, events, secretEnc: encryptSecret(secret), createdBy: String(auth.userId) });
  return apiSuccess({ secret, items: await hookViews(workspaceId) }, "Copy the secret now: it won't be shown again.", 201);
}
