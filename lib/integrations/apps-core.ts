// Connected apps: this panel's links to our other panels (and "Other
// app"), like the CRM's Settings → API & Integrations → Connected apps.
// A link is an address + a key made in that app, checked with the app's
// GET /api/v1/me (every panel answers it with its name). The same file is
// in each panel; only SELF differs.

export type AppId = "crm" | "email" | "messaging" | "website" | "whatsapp" | "other";

export const ALL_APPS: { id: AppId; name: string; keyHelp: string; placeholder: string }[] = [
  { id: "crm", name: "CRM", keyHelp: "In the CRM: Settings → Sales Configuration → API & Integrations → New API key.", placeholder: "crmk_…" },
  { id: "email", name: "Email", keyHelp: "In Email: Integrations → API keys for our other apps → New key.", placeholder: "emlk_…" },
  { id: "messaging", name: "Messaging", keyHelp: "In Messaging: API access → new API key.", placeholder: "sk_live_…" },
  { id: "website", name: "Website", keyHelp: "In Website: Integrations → API keys for our other apps → New key.", placeholder: "webk_…" },
  { id: "whatsapp", name: "WhatsApp", keyHelp: "In WhatsApp: Settings › API & webhooks → New key.", placeholder: "wak_…" },
  { id: "other", name: "Other app", keyHelp: "A key made in that app. It must answer GET /api/v1/me with that key.", placeholder: "API key" },
];

export const appName = (id: string) => ALL_APPS.find((a) => a.id === id)?.name ?? id;
export const isAppId = (v: unknown): v is AppId => typeof v === "string" && ALL_APPS.some((a) => a.id === v);

/** The app's address without a trailing slash, or what's wrong with it. http only for localhost (local testing). */
export function cleanAppUrl(raw: string): { url: string } | { error: string } {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return { error: "Enter the app's full address, e.g. https://app.example.com" };
  }
  const local = ["localhost", "127.0.0.1"].includes(u.hostname);
  if (u.protocol !== "https:" && !(u.protocol === "http:" && local)) return { error: "Use an https:// address." };
  if (u.username || u.password) return { error: "Leave the user name and password out of the address." };
  return { url: `${u.origin}${u.pathname.replace(/\/+$/, "")}` };
}

/** A pasted key: printable, no spaces. */
export const cleanKey = (raw: unknown) => (typeof raw === "string" && /^[\x21-\x7e]{8,500}$/.test(raw.trim()) ? raw.trim() : "");

export type CheckResult = { ok: boolean; error: string; workspace: string; scope: string };

/**
 * GET <address>/api/v1/me with the key. Wrong app at that address, wrong key, or no answer → not ok, in plain words.
 * `fetcher` lets a panel use its own safe fetch.
 */
export async function checkApp(app: AppId, baseUrl: string, key: string, fetcher: typeof fetch = fetch): Promise<CheckResult> {
  const name = appName(app);
  try {
    const res = await fetcher(`${baseUrl}/api/v1/me`, { headers: { Authorization: `Bearer ${key}`, Accept: "application/json" }, signal: AbortSignal.timeout(8000), redirect: "manual" });
    const body = (await res.json().catch(() => null)) as { app?: string; workspace?: { name?: string }; key?: { scope?: string }; error?: string; message?: string } | null;
    if (res.ok) {
      if (app !== "other" && body?.app !== app) {
        return { ok: false, error: body?.app && isAppId(body.app) ? `That address is the ${appName(body.app)} panel, not ${name}.` : `That address isn't the ${name} panel.`, workspace: "", scope: "" };
      }
      return { ok: true, error: "", workspace: String(body?.workspace?.name ?? "").slice(0, 120), scope: String(body?.key?.scope ?? "").slice(0, 20) };
    }
    const why = body?.error ?? body?.message;
    if (res.status === 401 || res.status === 403) return { ok: false, error: `${name} refused the key${why ? `: ${String(why).slice(0, 160)}` : "."} Check it, or make a new one there.`, workspace: "", scope: "" };
    if (res.status === 404) return { ok: false, error: `That address isn't the ${name} panel.`, workspace: "", scope: "" };
    return { ok: false, error: `${name} answered HTTP ${res.status}.`, workspace: "", scope: "" };
  } catch (e) {
    const err = e as Error;
    return { ok: false, error: err.name === "TimeoutError" ? `${name} didn't answer in 8 seconds.` : `Couldn't reach ${name}${err.message && !/fetch failed/i.test(err.message) ? `: ${err.message.slice(0, 120)}` : "."}`, workspace: "", scope: "" };
  }
}
