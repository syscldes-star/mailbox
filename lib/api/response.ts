import { NextResponse } from "next/server";

export function apiSuccess<T>(data: T, message = "Success", status = 200) {
  return NextResponse.json({ success: true, message, data }, { status });
}

export function apiError(message: string, status = 400) {
  return NextResponse.json({ success: false, message }, { status });
}

/** The request's JSON body when it's an object; null when it isn't valid
 * JSON or isn't an object (routes answer 400 instead of failing). */
export async function readJsonObject<T = Record<string, unknown>>(req: Request): Promise<T | null> {
  try {
    const value: unknown = await req.json();
    return value && typeof value === "object" && !Array.isArray(value) ? (value as T) : null;
  } catch {
    return null;
  }
}
