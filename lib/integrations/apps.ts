// lib/integrations/apps.ts
//
// Integrations → Connected apps: the Email panel's links to our other
// panels. The CRM keeps its own card (signups, engagement) and shows here
// as linked there. On the email database (emailDb).

import { Schema, type Model } from "mongoose";
import { emailModel } from "../db/mongodb";
import { ALL_APPS, checkApp, type AppId } from "./apps-core";
import { CrmLink } from "./models";
import { decryptSecret, encryptSecret } from "./secret";
import { linkFetch } from "./safe-fetch";

export const SELF: AppId = "email";

/** Link checks go through linkFetch: public https addresses only. */
const appFetch: typeof fetch = (input, init) => linkFetch(input, init, 8000);

export interface IAppLink {
  _id: unknown;
  workspaceId: string;
  app: AppId;
  baseUrl: string;
  keyEnc: string;
  keyHint: string;
  status: "ok" | "failed";
  lastCheckedAt: Date | null;
  lastError: string;
  /** The other app's workspace name and the key's access, as it said. */
  remoteWorkspace: string;
  scope: string;
  createdBy: string;
  createdAt: Date;
  updatedAt: Date;
}

const AppLinkSchema = new Schema<IAppLink>(
  {
    workspaceId: { type: String, required: true },
    app: { type: String, required: true },
    baseUrl: { type: String, required: true },
    keyEnc: { type: String, required: true },
    keyHint: { type: String, default: "" },
    status: { type: String, enum: ["ok", "failed"], default: "failed" },
    lastCheckedAt: { type: Date, default: null },
    lastError: { type: String, default: "" },
    remoteWorkspace: { type: String, default: "" },
    scope: { type: String, default: "" },
    createdBy: { type: String, required: true },
  },
  { timestamps: true }
);
AppLinkSchema.index({ workspaceId: 1, app: 1 }, { unique: true });

export const AppLink: Model<IAppLink> = emailModel<IAppLink>("AppLink", AppLinkSchema);

type BuiltIn = { status: "ok" | "failed"; baseUrl: string; workspace: string; where: string };

/** Links made on their own card on this page (not here). */
async function builtIns(workspaceId: string): Promise<Partial<Record<AppId, BuiltIn>>> {
  const crm = await CrmLink.findOne({ workspaceId }).select("status baseUrl crmWorkspace").lean();
  return crm ? { crm: { status: crm.status, baseUrl: crm.baseUrl, workspace: crm.crmWorkspace, where: "the CRM card on this page" } } : {};
}

export const hasOwnCard = (app: AppId) => app === "crm";

/** Every other app: its own-card link, this page's link (never the key), or nothing yet. */
export async function appsView(workspaceId: string) {
  const [links, own] = await Promise.all([AppLink.find({ workspaceId }).lean(), builtIns(workspaceId)]);
  return ALL_APPS.filter((a) => a.id !== SELF).map((a) => {
    const l = links.find((x) => x.app === a.id);
    return {
      ...a,
      ownCard: hasOwnCard(a.id),
      builtIn: own[a.id] ?? null,
      link: l ? { baseUrl: l.baseUrl, keyHint: l.keyHint, status: l.status, lastCheckedAt: l.lastCheckedAt, lastError: l.lastError, workspace: l.remoteWorkspace, scope: l.scope } : null,
    };
  });
}

/** Saves (or changes) a link and checks it at once. No key = keep the saved one. */
export async function saveLink(workspaceId: string, userId: string, app: AppId, baseUrl: string, key: string) {
  const had = await AppLink.findOne({ workspaceId, app }).lean();
  const plain = key || (had ? decryptSecret(had.keyEnc) : "");
  const check = await checkApp(app, baseUrl, plain, appFetch);
  await AppLink.updateOne(
    { workspaceId, app },
    {
      $set: {
        baseUrl, keyEnc: key ? encryptSecret(key) : had!.keyEnc, keyHint: key ? key.slice(-4) : had!.keyHint,
        status: check.ok ? "ok" : "failed", lastCheckedAt: new Date(), lastError: check.error, remoteWorkspace: check.workspace, scope: check.scope,
      },
      $setOnInsert: { createdBy: userId },
    },
    { upsert: true }
  );
  return check;
}

/** Checks a saved link again. */
export async function testLink(workspaceId: string, app: AppId) {
  const l = await AppLink.findOne({ workspaceId, app }).lean();
  if (!l) return null;
  const check = await checkApp(app, l.baseUrl, decryptSecret(l.keyEnc), appFetch);
  await AppLink.updateOne({ _id: l._id }, { $set: { status: check.ok ? "ok" : "failed", lastCheckedAt: new Date(), lastError: check.error, ...(check.ok ? { remoteWorkspace: check.workspace, scope: check.scope } : {}) } });
  return check;
}
