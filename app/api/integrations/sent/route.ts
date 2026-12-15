import { connectToDatabase } from "@/lib/db/mongodb";
import { apiError, apiSuccess } from "@/lib/api/response";
import { requireIntegrationsAdmin } from "@/lib/integrations/guard";
import { ApiEmail } from "@/lib/integrations/models";

/** GET /api/integrations/sent -- the latest 50 emails other apps (the
 * CRM) sent through this panel, and this month's totals. */
export async function GET() {
  const auth = await requireIntegrationsAdmin();
  if (!auth) return apiError("Only the workspace owner and admins can set up integrations.", 403);
  await connectToDatabase();
  const monthStart = new Date();
  monthStart.setUTCDate(1);
  monthStart.setUTCHours(0, 0, 0, 0);
  const [list, month] = await Promise.all([
    ApiEmail.find({ workspaceId: auth.workspaceId }).sort({ createdAt: -1 }).limit(50).lean(),
    ApiEmail.aggregate<{ _id: string; n: number }>([{ $match: { workspaceId: auth.workspaceId, createdAt: { $gte: monthStart } } }, { $group: { _id: "$status", n: { $sum: 1 } } }]),
  ]);
  const count = (s: string) => month.find((m) => m._id === s)?.n ?? 0;
  return apiSuccess({
    month: { sent: count("sent"), skipped: count("skipped"), failed: count("failed") },
    list: list.map((e) => ({ id: String(e._id), source: e.source, from: e.from, to: e.to, subject: e.subject, bulk: e.bulk, status: e.status, reason: e.reason, createdAt: e.createdAt })),
  });
}
