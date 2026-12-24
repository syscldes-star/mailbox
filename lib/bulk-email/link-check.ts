// lib/bulk-email/link-check.ts
//
// Server-side broken-link check for the pre-send checklist. Because the
// server fetches URLs a user typed, every hop is guarded against SSRF:
// only http(s) on the standard ports, and the host must resolve to a
// public address (no localhost, private ranges, link-local/metadata
// endpoints). Redirects are followed by hand so each hop is re-checked.

import { safeFetch } from "@/lib/integrations/safe-fetch";

const TIMEOUT_MS = 6000;
const MAX_REDIRECTS = 4;

/** Standard ports only; safeFetch checks the rest (public addresses only, connects to the exact address checked). */
function assertPort(url: URL) {
  if (url.port && url.port !== "80" && url.port !== "443") throw new Error("non-standard port");
}

export interface LinkResult {
  url: string;
  ok: boolean;
  status?: number;
  error?: string;
}

async function checkOne(original: string): Promise<LinkResult> {
  let current: URL;
  try {
    current = new URL(original);
  } catch {
    return { url: original, ok: false, error: "not a valid URL" };
  }
  try {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      assertPort(current);
      const res = await safeFetch(current.toString(), { method: "GET", allowHttp: true, timeoutMs: TIMEOUT_MS, maxBytes: 16 * 1024, headers: { "User-Agent": "Mozilla/5.0 (link check)" } });
      if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
        current = new URL(res.headers.get("location")!, current);
        continue;
      }
      // Some sites refuse automated requests (403/405/429) but work in a
      // browser -- report them as reachable rather than broken.
      const ok = res.status < 400 || [401, 403, 405, 429].includes(res.status);
      return { url: original, ok, status: res.status };
    }
    return { url: original, ok: false, error: "too many redirects" };
  } catch (err) {
    const msg = err instanceof Error ? (err.name === "TimeoutError" ? "timed out" : /private network/i.test(err.message) ? "points to a private or internal address" : err.message) : String(err);
    return { url: original, ok: false, error: msg };
  }
}

export async function checkLinks(urls: string[]): Promise<LinkResult[]> {
  const unique = [...new Set(urls)];
  const results: LinkResult[] = [];
  for (let i = 0; i < unique.length; i += 5) {
    results.push(...(await Promise.all(unique.slice(i, i + 5).map(checkOne))));
  }
  return results;
}
