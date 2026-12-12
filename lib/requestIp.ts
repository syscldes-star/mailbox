import type { NextRequest } from "next/server";

/** How many proxies we run in front of the app (Vercel, or nginx: 1;
 * Cloudflare in front of nginx: 2). Each one adds the address it saw to
 * the END of x-forwarded-for. */
const HOPS = Math.max(1, Math.floor(Number(process.env.TRUSTED_PROXY_HOPS)) || 1);

/** The caller's IP, for rate limits and the activity log.
 *
 * x-forwarded-for reads "what the visitor sent, ..., what our proxies
 * added", so only the entries on the right can be trusted: the first
 * entry is whatever the visitor typed. We take the entry our outermost
 * proxy added (HOPS from the right). The app must run behind a proxy
 * that sets x-forwarded-for (Vercel does; nginx with
 * proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for).
 * "unknown" when there is none, e.g. local dev. */
export function getRequestIp(request: NextRequest | Request): string {
  return clientIp(request.headers);
}

export function clientIp(headers: Headers): string {
  const hops = (headers.get("x-forwarded-for") ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  // Fewer entries than proxies: take the leftmost one there is.
  if (hops.length) return hops[Math.max(0, hops.length - HOPS)];
  return headers.get("x-real-ip")?.trim() || "unknown";
}
