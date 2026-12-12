// app/api/email/mailboxes/route.ts
//
// Session-cookie protected. GET ?domain=x lists mailboxes; POST creates
// an additional mailbox on a domain that's already been provisioned
// (i.e. already has a row in EmailProvisioning for this workspace).

import { NextRequest } from "next/server";
import { hasMinimumRole, requireAuth, type AuthContext } from "@/lib/api/requireAuth";
import { logWork } from "@/lib/activity";
import { apiSuccess, apiError } from "@/lib/api/response";
import {
  mailcowListMailboxes,
  mailcowAddMailbox,
  mailcowEditMailboxName,
  mailcowDeleteMailbox,
  mailcowResetMailboxPassword,
  mailcowSetRecoveryEmail,
} from "@/lib/email-provisioning/mailcow-client";
import { loadState } from "@/lib/email-provisioning/state-store";
import { LOCAL_PART_PATTERN } from "@/lib/bulk-email/access";

/** Creating, renaming, deleting a mailbox, resetting its password or
 * changing its recovery email: the workspace owner and admins only. */
const MANAGE_ROLE = "admin";
const canManage = (auth: AuthContext) => hasMinimumRole(auth.membership.role, MANAGE_ROLE);
const NOT_ALLOWED = "Only the workspace owner and admins can manage mailboxes.";

/** `username` (the full address) if it's a mailbox on `domain`, else
 * null. Mailcow acts on the address alone, so without this check a
 * workspace could name another customer's mailbox alongside a domain of
 * its own. */
async function mailboxOnDomain(domain: string, username: unknown): Promise<string | null> {
  const u = String(username ?? "").trim().toLowerCase();
  const at = u.lastIndexOf("@");
  if (at < 1 || u.slice(at + 1) !== domain || !LOCAL_PART_PATTERN.test(u.slice(0, at))) return null;
  const list = (await mailcowListMailboxes(domain)) as { username?: string; local_part?: string }[];
  return list.some((m) => String(m.username ?? `${m.local_part}@${domain}`).toLowerCase() === u) ? u : null;
}

const cleanDomain = (d: unknown) => String(d ?? "").trim().toLowerCase();

/** Confirms the domain actually belongs to this workspace before touching
 * Mailcow on its behalf -- without this, any logged-in user could list or
 * create mailboxes on any domain by guessing it in the query string. */
async function assertWorkspaceOwnsDomain(domain: string, workspaceId: string) {
  if (!domain) return false;
  const state = await loadState(domain);
  return state?.customerId === workspaceId;
}

export async function GET(req: NextRequest) {
  const auth = await requireAuth();
  if (!auth) return apiError("Not authenticated.", 401);

  const domain = cleanDomain(req.nextUrl.searchParams.get("domain"));
  if (!domain) return apiError("domain query param required.", 400);

  if (!(await assertWorkspaceOwnsDomain(domain, auth.workspaceId))) {
    return apiError("Domain not found for this workspace.", 404);
  }

  const mailboxes = await mailcowListMailboxes(domain);
  return apiSuccess(mailboxes);
}

export async function POST(req: NextRequest) {
  const auth = await requireAuth();
  if (!auth) return apiError("Not authenticated.", 401);

  if (!canManage(auth)) return apiError(NOT_ALLOWED, 403);
  const body = await req.json().catch(() => null);
  if (!body) return apiError("Request body must be valid JSON.", 400);
  const domain = cleanDomain(body.domain);
  const localPart = String(body.localPart ?? "").trim().toLowerCase();
  const { password, fullName } = body;
  if (!domain || !localPart || !password) {
    return apiError("domain, localPart, and password are required.", 400);
  }
  if (!LOCAL_PART_PATTERN.test(localPart)) return apiError("The mailbox name can only use letters, numbers and . _ - +", 400);

  if (!(await assertWorkspaceOwnsDomain(domain, auth.workspaceId))) {
    return apiError("Domain not found for this workspace.", 404);
  }

  const result = await mailcowAddMailbox({
    domain,
    localPart,
    password,
    fullName: fullName || `${localPart}@${domain}`,
  });
  await logWork(auth, "email_mailbox_created", `${localPart}@${domain}`);
  return apiSuccess(result);
}

/** Update an existing mailbox's display name and/or recovery email --
 * lets the owner set these themselves without needing Mailcow admin
 * access. The recovery email is what Mailcow's own self-service
 * "Forgot Password" page (mail.<domain>/reset-password) sends the reset
 * link to -- it's required for that flow to do anything at all. */
export async function PATCH(req: NextRequest) {
  const auth = await requireAuth();
  if (!auth) return apiError("Not authenticated.", 401);

  if (!canManage(auth)) return apiError(NOT_ALLOWED, 403);
  const body = await req.json().catch(() => null);
  if (!body) return apiError("Request body must be valid JSON.", 400);
  const domain = cleanDomain(body.domain);
  const { name, recoveryEmail } = body;
  if (!domain || !body.username) {
    return apiError("domain and username are required.", 400);
  }
  if (name === undefined && recoveryEmail === undefined) {
    return apiError("Provide name and/or recoveryEmail to update.", 400);
  }
  if (recoveryEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recoveryEmail)) {
    return apiError("recoveryEmail must be a valid email address.", 400);
  }

  if (!(await assertWorkspaceOwnsDomain(domain, auth.workspaceId))) {
    return apiError("Domain not found for this workspace.", 404);
  }

  const username = await mailboxOnDomain(domain, body.username);
  if (!username) return apiError("Mailbox not found on this domain.", 404);

  let result: unknown = null;
  if (name !== undefined) {
    result = await mailcowEditMailboxName(username, name ?? "");
  }
  if (recoveryEmail !== undefined) {
    result = await mailcowSetRecoveryEmail(username, recoveryEmail ?? "");
  }
  return apiSuccess(result);
}

/** Permanently deletes a mailbox. */
export async function DELETE(req: NextRequest) {
  const auth = await requireAuth();
  if (!auth) return apiError("Not authenticated.", 401);

  if (!canManage(auth)) return apiError(NOT_ALLOWED, 403);
  const domain = cleanDomain(req.nextUrl.searchParams.get("domain"));
  const requested = req.nextUrl.searchParams.get("username");
  if (!domain || !requested) {
    return apiError("domain and username query params are required.", 400);
  }

  if (!(await assertWorkspaceOwnsDomain(domain, auth.workspaceId))) {
    return apiError("Domain not found for this workspace.", 404);
  }
  const username = await mailboxOnDomain(domain, requested);
  if (!username) return apiError("Mailbox not found on this domain.", 404);

  const result = await mailcowDeleteMailbox(username);
  return apiSuccess(result);
}

/** Resets a mailbox's password to a freshly generated one and returns it
 * once. There's no self-service "forgot password" flow yet, so this is
 * the admin-triggered path: the password is generated server-side (never
 * accepted from the client) and is not persisted anywhere -- the caller
 * must copy it from this response, same as the one-time reveal at
 * provisioning time. */
export async function PUT(req: NextRequest) {
  const auth = await requireAuth();
  if (!auth) return apiError("Not authenticated.", 401);

  if (!canManage(auth)) return apiError(NOT_ALLOWED, 403);
  const body = await req.json().catch(() => null);
  if (!body) return apiError("Request body must be valid JSON.", 400);
  const domain = cleanDomain(body.domain);
  if (!domain || !body.username) {
    return apiError("domain and username are required.", 400);
  }

  if (!(await assertWorkspaceOwnsDomain(domain, auth.workspaceId))) {
    return apiError("Domain not found for this workspace.", 404);
  }
  const username = await mailboxOnDomain(domain, body.username);
  if (!username) return apiError("Mailbox not found on this domain.", 404);

  const password = await mailcowResetMailboxPassword(username);
  return apiSuccess({ username, password });
}
