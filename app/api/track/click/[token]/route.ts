// app/api/track/click/[token]/route.ts
//
// Public (no session) -- every tracked link in a bulk email points here.
// Records the click, then redirects to the real destination. The token's
// signature covers the destination URL, so a tampered or made-up link
// gets an error page instead of a redirect (no open redirect).

import { NextRequest, NextResponse } from "next/server";
import { connectToDatabase } from "@/lib/db/mongodb";
import { incCounts } from "@/lib/models/BulkEmailJob";
import { BulkRecipient } from "@/lib/models/BulkRecipient";
import { verifyClickToken } from "@/lib/bulk-email/tracking";
import { queueEngagement } from "@/lib/integrations/crm";
import { recipientHook } from "@/lib/integrations/email-hooks";

export async function GET(req: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const url = req.nextUrl.searchParams.get("u") ?? "";
  const parsed = verifyClickToken(token, url);
  if (!parsed) {
    return new NextResponse("This link is invalid or has been modified.", {
      status: 400,
      headers: { "Content-Type": "text/plain; charset=utf-8" },
    });
  }

  try {
    await connectToDatabase();
    const now = new Date();
    const sent = { jobId: parsed.jobId, index: parsed.index, status: "sent" as const };
    await BulkRecipient.updateOne(sent, {
      $inc: { clickCount: 1 },
      $set: { lastClickedAt: now },
      $addToSet: { clickedLinks: url.slice(0, 2000) },
    });
    const firstClick = await BulkRecipient.updateOne({ ...sent, clickedAt: null }, { $set: { clickedAt: now } });
    // A click proves the email was opened, even when the mail app
    // blocked the tracking pixel.
    const firstOpen = await BulkRecipient.updateOne({ ...sent, openedAt: null }, { $set: { openedAt: now } });
    await incCounts(parsed.jobId, { clicked: firstClick.modifiedCount, opened: firstOpen.modifiedCount });
    // The first click goes in the CRM lead's history (Integrations → CRM).
    if (firstClick.modifiedCount === 1) {
      await queueEngagement("click", parsed.jobId, parsed.index, url.slice(0, 500));
      await recipientHook("email.clicked", parsed.jobId, parsed.index, url.slice(0, 2000));
    }
    // A click without a counted open counts as the open too.
    if (firstOpen.modifiedCount === 1) await recipientHook("email.opened", parsed.jobId, parsed.index);
  } catch (err) {
    // Never block the person from reaching the link over a tracking error.
    console.error("[bulk-email] failed to record click", err);
  }

  return NextResponse.redirect(url, 302);
}
