import { RateLimit } from "@/lib/models/RateLimit";

/** Counts one hit against `key` and says whether it's still within
 * `limit` hits per `windowMs` (a fixed window from the first hit). One
 * atomic step, so hits arriving at the same moment are all counted. */
export async function hitRateLimit(key: string, limit: number, windowMs: number): Promise<boolean> {
  const now = new Date();
  // Start a fresh window if the old one has ended (TTL cleanup can lag).
  await RateLimit.updateOne({ key, resetAt: { $lte: now } }, { count: 0, resetAt: new Date(now.getTime() + windowMs) });
  const increment = () =>
    RateLimit.findOneAndUpdate(
      { key },
      { $inc: { count: 1 }, $setOnInsert: { resetAt: new Date(now.getTime() + windowMs) } },
      { upsert: true, returnDocument: "after" }
    );
  let entry;
  try {
    entry = await increment();
  } catch (err) {
    // Two first hits at once can both try to insert; the loser retries
    // as a plain increment.
    if ((err as { code?: number }).code !== 11000) throw err;
    entry = await increment();
  }
  return !!entry && entry.count <= limit;
}
