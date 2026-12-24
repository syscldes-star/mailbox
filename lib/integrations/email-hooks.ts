// The Email panel's webhook events that need a bulk email's recipient or job.

import { BulkEmailJob } from "../models/BulkEmailJob";
import { BulkRecipient } from "../models/BulkRecipient";
import { emitHook } from "./hooks";

const campaignOf = (job: { _id: unknown; subject?: string; campaignId?: unknown } | null) => (job ? { id: String(job._id), subject: job.subject ?? "", campaign_id: job.campaignId ? String(job.campaignId) : null } : null);

/** email.opened / email.clicked for a bulk email's recipient (by job and position). Never throws. */
export async function recipientHook(event: "email.opened" | "email.clicked", jobId: string, index: number, link = "") {
  try {
    const r = await BulkRecipient.findOne({ jobId, index }).select("workspaceId email name openedAt clickedAt").lean();
    if (!r) return;
    await emitHook(r.workspaceId, event, async () => {
      const job = await BulkEmailJob.findById(jobId).select("subject campaignId").lean();
      return { email: r.email, name: r.name ?? "", bulk_email: campaignOf(job), ...(event === "email.clicked" ? { link } : {}), at: new Date().toISOString() };
    });
  } catch (e) {
    console.error(`[webhooks] ${event} failed`, e);
  }
}

/** campaign.finished: a bulk email has gone to everyone (or stopped with an error). Never throws. */
export async function jobFinishedHook(jobId: string) {
  try {
    const job = await BulkEmailJob.findById(jobId).select("workspaceId subject campaignId status counts completedAt error").lean();
    if (!job || !["completed", "failed"].includes(job.status)) return;
    await emitHook(job.workspaceId, "campaign.finished", { ...campaignOf(job), status: job.status, error: job.status === "failed" ? job.error ?? "" : "", counts: job.counts, finished_at: job.completedAt });
  } catch (e) {
    console.error("[webhooks] campaign.finished failed", e);
  }
}
