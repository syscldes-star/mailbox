// app/api/email/bulk/route.ts
//
// Session-cookie protected. GET lists this workspace's bulk sends (with
// their running totals) plus the domains it can send from. POST creates a
// send in "preparing" state; Compose then uploads recipients in batches
// (POST /api/email/bulk/[id]/recipients) and starts it with
// PATCH {action: "start"} -- batching keeps each request small enough for
// any reverse proxy's body-size limit, even for very large lists.

import { NextRequest } from "next/server";
import mongoose from "mongoose";
import { requireAuth, hasMinimumRole } from "@/lib/api/requireAuth";
import { workVisibleTo } from "@/lib/visibility";
import { logWork } from "@/lib/activity";
import { apiSuccess, apiError, readJsonObject } from "@/lib/api/response";
import { BulkEmailJob } from "@/lib/models/BulkEmailJob";
import { User } from "@/lib/models/User";
import { isValidEmail } from "@/lib/bulk-email/recipients";
import { resumeStaleJobs } from "@/lib/bulk-email/process-job";
import { getEmailSettings } from "@/lib/bulk-email/settings";
import { resolveAttachments } from "@/lib/bulk-email/attachments";
import { findCampaign } from "@/lib/bulk-email/campaigns";
import { Campaign } from "@/lib/models/Campaign";
import { LOCAL_PART_PATTERN, MIN_SEND_ROLE, loadSenderDomains, publicBaseUrl, senderProblem } from "@/lib/bulk-email/access";

export async function GET() {
  const auth = await requireAuth();
  if (!auth) return apiError("Not authenticated.", 401);

  await resumeStaleJobs(auth.workspaceId);

  const [senders, settings, jobs] = await Promise.all([
    loadSenderDomains(auth.workspaceId),
    getEmailSettings(auth.workspaceId),
    // Owner: every send. Member: their own + sends in campaigns they can see.
    BulkEmailJob.find({ ...(await workVisibleTo(auth)), status: { $ne: "preparing" } })
      .sort({ createdAt: -1 })
      .limit(50)
      .select("fromDomain fromLocalPart fromName subject campaignId status error createdAt completedAt scheduledAt counts trackOpens trackClicks createdBy")
      .lean(),
  ]);

  // Names of the people who created each send (users live in the main database).
  const creatorIds = [...new Set(jobs.map((j) => j.createdBy).filter((id) => mongoose.isValidObjectId(id)))];
  const creators = new Map(
    (await User.find({ _id: { $in: creatorIds } }).select("firstName lastName email").lean()).map((u) => [
      String(u._id),
      `${u.firstName ?? ""} ${u.lastName ?? ""}`.trim() || u.email,
    ])
  );

  const campaignIds = [...new Set(jobs.map((j) => j.campaignId).filter((id): id is string => !!id && mongoose.isValidObjectId(id)))];
  const campaignNames = new Map(
    (await Campaign.find({ _id: { $in: campaignIds }, workspaceId: auth.workspaceId }).select("name").lean()).map((c) => [String(c._id), c.name])
  );

  return apiSuccess({
    senders,
    canSend: hasMinimumRole(auth.membership.role, MIN_SEND_ROLE),
    settings,
    jobs: jobs.map(({ _id, counts, ...rest }) => ({
      id: String(_id),
      ...rest,
      ...counts,
      createdByName: creators.get(rest.createdBy) ?? "Unknown",
      campaignName: rest.campaignId ? campaignNames.get(rest.campaignId) : undefined,
    })),
  });
}

/** Trims UTM values to safe, short strings; no tags if all are empty. */
function cleanUtm(utm?: { source?: string; medium?: string; campaign?: string }) {
  if (!utm) return undefined;
  const clean = (v?: string) => String(v ?? "").trim().slice(0, 100);
  const out = { source: clean(utm.source), medium: clean(utm.medium), campaign: clean(utm.campaign) };
  return out.source || out.medium || out.campaign ? out : undefined;
}

interface CreateBody {
  fromDomain?: string;
  fromLocalPart?: string;
  fromName?: string;
  replyTo?: string;
  subject?: string;
  bodyHtml?: string;
  trackOpens?: boolean;
  trackClicks?: boolean;
  preheader?: string;
  scheduledAt?: string;
  utm?: { source?: string; medium?: string; campaign?: string };
  attachmentIds?: string[];
  campaignId?: string;
}

export async function POST(req: NextRequest) {
  const auth = await requireAuth();
  if (!auth) return apiError("Not authenticated.", 401);
  if (!hasMinimumRole(auth.membership.role, MIN_SEND_ROLE)) {
    return apiError("Only managers, admins, and owners can send bulk email.", 403);
  }

  const jsonBody = await readJsonObject<any>(req);
  if (!jsonBody) return apiError("Request body must be valid JSON.", 400);
  const body = jsonBody as CreateBody;
  const fromDomain = body.fromDomain?.trim().toLowerCase();
  const fromLocalPart = body.fromLocalPart?.trim().toLowerCase();
  const subject = body.subject?.trim();
  const bodyHtml = body.bodyHtml?.trim();
  const replyTo = body.replyTo?.trim() || undefined;
  const preheader = body.preheader?.trim().slice(0, 300) || undefined;

  let scheduledAt: Date | undefined;
  if (body.scheduledAt) {
    scheduledAt = new Date(body.scheduledAt);
    const now = Date.now();
    if (Number.isNaN(scheduledAt.getTime())) return apiError("Scheduled time isn't a valid date.", 400);
    if (scheduledAt.getTime() < now + 60_000) return apiError("Pick a scheduled time at least a minute from now.", 400);
    if (scheduledAt.getTime() > now + 90 * 24 * 60 * 60 * 1000) {
      return apiError("Sends can be scheduled up to 90 days ahead.", 400);
    }
  }

  if (!fromDomain || !fromLocalPart || !subject || !bodyHtml) {
    return apiError("fromDomain, fromLocalPart, subject, and bodyHtml are required.", 400);
  }
  if (!LOCAL_PART_PATTERN.test(fromLocalPart)) {
    return apiError("From address contains invalid characters.", 400);
  }
  if (replyTo && !isValidEmail(replyTo)) {
    return apiError("Reply-to must be a valid email address.", 400);
  }

  const problem = await senderProblem(auth.workspaceId, fromDomain, fromLocalPart);
  if (problem) return apiError(problem, 403);

  // Optional: added to the footer when set.
  const settings = await getEmailSettings(auth.workspaceId);
  let campaignId: string | undefined;
  if (body.campaignId) {
    if (!(await findCampaign(auth, body.campaignId))) return apiError("That campaign no longer exists.", 400);
    campaignId = body.campaignId;
  }
  const attached = await resolveAttachments(auth.workspaceId, body.attachmentIds);
  if ("error" in attached) return apiError(attached.error!, 400);

  const job = await BulkEmailJob.create({
    workspaceId: auth.workspaceId,
    createdBy: auth.userId,
    fromDomain,
    fromLocalPart,
    fromName: body.fromName?.trim() || undefined,
    replyTo,
    subject,
    campaignId,
    preheader,
    bodyHtml,
    trackOpens: body.trackOpens !== false,
    trackClicks: body.trackClicks !== false,
    utm: cleanUtm(body.utm),
    attachmentIds: attached.attachments!.length ? attached.attachments!.map((a) => a.id) : undefined,
    publicBaseUrl: publicBaseUrl(req),
    postalAddress: settings.postalAddress,
    status: "preparing",
    scheduledAt,
  });

  await logWork(auth, "email_campaign_created", subject);

  return apiSuccess({ id: String(job._id) }, "Send created -- upload recipients, then start it.", 201);
}
