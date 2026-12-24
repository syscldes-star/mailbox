import { NextRequest, NextResponse } from "next/server";
import { emailKeyAuth } from "@/lib/integrations/guard";
import { ContactList } from "@/lib/models/ContactList";

/** GET /api/v1/lists -- this workspace's contact lists {id, name, contacts}
 * (for another app's "add to an Email list" choice). Any key. */
export async function GET(req: NextRequest) {
  const k = await emailKeyAuth(req);
  if (!k) return NextResponse.json({ error: "Invalid API key." }, { status: 401 });
  const lists = await ContactList.aggregate<{ _id: unknown; name: string; contacts: number }>([
    { $match: { workspaceId: k.key.workspaceId } },
    { $project: { name: 1, contacts: { $size: "$contacts" } } },
    { $sort: { name: 1 } },
  ]);
  return NextResponse.json({ data: lists.map((l) => ({ id: String(l._id), name: l.name, contacts: l.contacts })), canAddContacts: !!k.key.canAddContacts });
}
