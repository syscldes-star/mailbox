import { NextRequest, NextResponse } from "next/server";
import { emailKeyAuth } from "@/lib/integrations/guard";
import { loadSenderDomains } from "@/lib/bulk-email/access";

/** GET /api/v1/senders -- the addresses this workspace can send from:
 * each domain that's ready to send, with its webmail mailboxes (e.g. for
 * the CRM's Email account to pick a From address). */
export async function GET(req: NextRequest) {
  const k = await emailKeyAuth(req);
  if (!k) return NextResponse.json({ error: "Invalid API key." }, { status: 401 });
  const domains = await loadSenderDomains(k.key.workspaceId);
  return NextResponse.json({
    data: domains.map((d) => ({
      domain: d.domain,
      // null: the mailbox server couldn't be reached just now.
      mailboxes: d.mailboxes?.map((m) => `${m}@${d.domain}`) ?? null,
    })),
    canSend: !!k.key.canSend,
  });
}
