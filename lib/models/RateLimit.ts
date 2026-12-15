// lib/models/RateLimit.ts
//
// One counter per key (e.g. "signup:ip:1.2.3.4") for a fixed time window.
// Kept in MongoDB rather than memory so limits hold across restarts and
// serverless instances (as main's login limit does).

import { Schema, type Model } from "mongoose";
import { emailModel } from "../db/mongodb";

export interface IRateLimit {
  key: string;
  count: number;
  resetAt: Date;
}

const RateLimitSchema = new Schema<IRateLimit>({
  key: { type: String, required: true, unique: true },
  count: { type: Number, required: true, default: 0 },
  // MongoDB deletes the counter once its window is over.
  resetAt: { type: Date, required: true, index: { expires: 0 } },
});

export const RateLimit: Model<IRateLimit> = emailModel<IRateLimit>("RateLimit", RateLimitSchema);
