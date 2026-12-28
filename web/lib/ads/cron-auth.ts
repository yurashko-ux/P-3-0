import { timingSafeEqual } from "crypto";
import type { NextRequest } from "next/server";

/** Лише секрет: Vercel сам додає його до запусків cron. Заголовку x-vercel-cron не довіряємо. */
export function hasCronSecret(req: NextRequest): boolean {
  const secret = (process.env.CRON_SECRET || "").trim();
  if (!secret) return false;
  const expected = Buffer.from(`Bearer ${secret}`);
  const actual = Buffer.from(req.headers.get("authorization") || "");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}
