import { lookup } from "node:dns/promises";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP, type LookupFunction } from "node:net";

/** IPv4 text → 4 bytes, or null. Only plain dotted decimal (URL parsing already turns 0x7f.1 etc. into this form). */
function v4Bytes(ip: string): number[] | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  const b = parts.map((p) => (/^\d{1,3}$/.test(p) ? Number(p) : NaN));
  return b.every((n) => n >= 0 && n <= 255) ? b : null;
}

/** IPv6 text → 16 bytes, or null. Handles "::", zone ids and a trailing dotted IPv4 part. */
function v6Bytes(ip: string): number[] | null {
  let s = ip.toLowerCase().split("%")[0];
  const tail: number[] = [];
  const lastColon = s.lastIndexOf(":");
  if (s.slice(lastColon + 1).includes(".")) {
    const v4 = v4Bytes(s.slice(lastColon + 1));
    if (!v4) return null;
    tail.push(...v4);
    s = s.slice(0, lastColon + 1) + "0:0"; // placeholder groups, replaced below
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const groups = (h: string) => (h ? h.split(":") : []);
  const head = groups(halves[0]);
  const rest = halves.length === 2 ? groups(halves[1]) : [];
  const fill = 8 - head.length - rest.length;
  if (halves.length === 2 ? fill < 1 : fill !== 0) return null;
  const all = [...head, ...Array(halves.length === 2 ? fill : 0).fill("0"), ...rest];
  if (all.length !== 8 || !all.every((g) => /^[0-9a-f]{1,4}$/.test(g))) return null;
  const bytes = all.flatMap((g) => [parseInt(g, 16) >> 8, parseInt(g, 16) & 255]);
  if (tail.length) bytes.splice(12, 4, ...tail);
  return bytes;
}

function privateV4([a, b, c]: number[]): boolean {
  return (
    a === 0 || a === 10 || a === 127 ||
    (a === 100 && b >= 64 && b <= 127) || // CGNAT
    (a === 169 && b === 254) || // link-local + cloud metadata
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0 && (c === 0 || c === 2)) || // IETF protocol, documentation
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) || // benchmarking
    (a === 198 && b === 51 && c === 100) || (a === 203 && b === 0 && c === 113) || // documentation
    a >= 224 // multicast, reserved, broadcast
  );
}

const startsWith = (b: number[], prefix: number[]) => prefix.every((x, i) => b[i] === x);

/**
 * True for addresses a customer-supplied URL must never reach (SSRF): loopback, private, link-local, metadata, CGNAT,
 * multicast, and every IPv6 form that wraps an IPv4 address (mapped, compatible, NAT64, 6to4, Teredo).
 * Anything that can't be parsed counts as private.
 */
export function isPrivateAddress(ip: string): boolean {
  const kind = isIP(ip.split("%")[0]);
  if (kind === 4) {
    const b = v4Bytes(ip);
    return !b || privateV4(b);
  }
  if (kind !== 6) return true;
  const b = v6Bytes(ip);
  if (!b) return true;
  const embedded = (from: number) => privateV4(b.slice(from, from + 4));
  if (b.slice(0, 10).every((x) => x === 0)) {
    // ::/80 — "::", "::1", IPv4-compatible ::a.b.c.d and IPv4-mapped ::ffff:a.b.c.d
    if (b[10] === 0xff && b[11] === 0xff) return embedded(12);
    if (b[10] === 0 && b[11] === 0) return true; // unspecified, loopback, deprecated IPv4-compatible
    return true; // ::ffff:0:a.b.c.d (SIIT) and other odd forms
  }
  if (startsWith(b, [0x00, 0x64, 0xff, 0x9b])) return true; // NAT64 64:ff9b::/96 and 64:ff9b:1::/48
  if (startsWith(b, [0x01, 0x00, 0, 0, 0, 0, 0, 0])) return true; // discard 100::/64
  if (startsWith(b, [0x20, 0x01, 0x00, 0x00])) return true; // Teredo 2001::/32
  if (startsWith(b, [0x20, 0x01, 0x0d, 0xb8])) return true; // documentation 2001:db8::/32
  if (startsWith(b, [0x20, 0x02])) return embedded(2); // 6to4 2002:a.b.c.d::/48
  if ((b[0] & 0xfe) === 0xfc) return true; // unique local fc00::/7
  if (b[0] === 0xfe && (b[1] & 0xc0) === 0x80) return true; // link-local fe80::/10
  if (b[0] === 0xfe && (b[1] & 0xc0) === 0xc0) return true; // site-local fec0::/10 (deprecated)
  if (b[0] === 0xff) return true; // multicast
  return false;
}

/** `timeoutMs`: default 10 s, at most 60 s (AI providers can take a while to answer). */
/** `allowHttp`: also plain http:// (public addresses still only), for checking links people put on pages.
 * `maxBytes`: how much of the answer to keep (default 1 MB, at most 50 MB), e.g. for images. */
export type SafeInit = { method?: string; headers?: Record<string, string>; body?: string; timeoutMs?: number; allowHttp?: boolean; maxBytes?: number };

const MAX_BODY = 1024 * 1024; // the callers only need the status and a short error text

/**
 * fetch() for URLs typed by customers (flow webhooks, CRM). https only, public addresses only, no redirects, 10 s timeout.
 * The connection goes to the exact address that was checked (no second DNS lookup), so DNS rebinding can't slip through.
 * TLS still checks the certificate against the host name.
 */
export async function safeFetch(url: string, init: SafeInit = {}): Promise<Response> {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new Error("Not a valid URL");
  }
  const plain = u.protocol === "http:" && init.allowHttp === true;
  if (u.protocol !== "https:" && !plain) throw new Error(init.allowHttp ? "Only http:// and https:// URLs are allowed" : "Only https:// URLs are allowed");
  if (u.username || u.password) throw new Error("URLs with a username/password aren't allowed");
  const host = u.hostname.replace(/^\[|\]$/g, "");
  const literal = isIP(host);
  const addrs = literal ? [{ address: host, family: literal }] : await lookup(host, { all: true, verbatim: true });
  if (!addrs.length || addrs.some((x) => isPrivateAddress(x.address))) throw new Error("That address isn't reachable from here (private network)");
  const pinned = addrs[0];

  const pinnedLookup = ((_h: string, opts: { all?: boolean }, cb: (...a: unknown[]) => void) => {
    if (opts?.all) cb(null, [{ address: pinned.address, family: pinned.family }]);
    else cb(null, pinned.address, pinned.family);
  }) as unknown as LookupFunction;

  const body = init.body ?? "";
  const ms = Math.min(60_000, Math.max(1_000, init.timeoutMs ?? 10_000));
  const limit = Math.min(50 * 1024 * 1024, Math.max(1, init.maxBytes ?? MAX_BODY));
  const request = plain ? httpRequest : httpsRequest;
  return new Promise<Response>((resolve, reject) => {
    const req = request(
      {
        host: host,
        servername: literal || plain ? undefined : host,
        port: u.port || (plain ? 80 : 443),
        path: u.pathname + u.search,
        method: init.method ?? "GET",
        headers: { ...init.headers, ...(body ? { "Content-Length": String(Buffer.byteLength(body)) } : {}) },
        lookup: pinnedLookup,
        signal: AbortSignal.timeout(ms),
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("data", (c: Buffer) => {
          if (size >= limit) return;
          chunks.push(c);
          size += c.length;
          if (size >= limit) res.destroy();
        });
        const done = () => {
          const headers = new Headers();
          for (const [k, v] of Object.entries(res.headers)) {
            if (v === undefined) continue;
            for (const one of Array.isArray(v) ? v : [v]) headers.append(k, one);
          }
          const status = res.statusCode ?? 502;
          const nullBody = status === 204 || status === 205 || status === 304;
          resolve(new Response(nullBody ? null : Buffer.concat(chunks).subarray(0, limit), { status: status < 200 || status > 599 ? 502 : status, headers }));
        };
        res.on("end", done);
        res.on("close", done); // also after destroy() at the size cap; resolve() ignores the second call
        res.on("error", reject);
      },
    );
    req.on("error", (e) => {
      if (e.name !== "AbortError" && e.name !== "TimeoutError") return reject(e);
      const t = new Error(`No answer in ${Math.round(ms / 1000)} seconds (timeout)`);
      t.name = "TimeoutError";
      reject(t);
    });
    req.end(body || undefined);
  });
}

/**
 * A fetch() for links to our other panels (Connected apps, the CRM card): through safeFetch, so an address
 * an admin types can't reach this server or the private network. http://localhost / 127.0.0.1 only with
 * WEBHOOKS_ALLOW_LOCAL=1 (local testing). A timeout throws an error named "TimeoutError", like fetch().
 */
export async function linkFetch(input: string | URL | Request, init: RequestInit = {}, timeoutMs = 8000): Promise<Response> {
  const url = input instanceof Request ? input.url : String(input);
  const u = new URL(url);
  if (u.protocol === "http:" && ["localhost", "127.0.0.1"].includes(u.hostname)) {
    if (process.env.WEBHOOKS_ALLOW_LOCAL === "1") return fetch(url, { ...init, redirect: "manual", signal: AbortSignal.timeout(timeoutMs) });
    throw new Error("use an https:// address");
  }
  let headers: Record<string, string> | undefined;
  if (init.headers) {
    headers = {};
    new Headers(init.headers).forEach((v, k) => (headers![k] = v));
  }
  if (init.body !== undefined && init.body !== null && typeof init.body !== "string") throw new Error("linkFetch: body must be a string");
  try {
    return await safeFetch(url, { method: init.method, headers, body: init.body ?? undefined, timeoutMs });
  } catch (e) {
    const err = e as Error;
    if (/timeout/i.test(err.message)) err.name = "TimeoutError";
    else if (/private network/i.test(err.message)) err.message = "that address is on a private network";
    throw err;
  }
}

/**
 * safeFetch that follows up to `maxRedirects` redirects by hand, checking every new address again (public only).
 * Returns the last answer and its address. Used for links and images people put on their pages.
 */
export async function followFetch(url: string, init: SafeInit & { maxRedirects?: number } = {}): Promise<{ response: Response; url: string }> {
  let current = url;
  const hops = init.maxRedirects ?? 4;
  for (let hop = 0; ; hop++) {
    const response = await safeFetch(current, init);
    const location = response.headers.get("location");
    if (response.status >= 300 && response.status < 400 && location) {
      if (hop >= hops) throw new Error("Too many redirects");
      current = new URL(location, current).toString();
      continue;
    }
    return { response, url: current };
  }
}
