// Звіт про рекламу Миколаю в Telegram о 9:01 за Києвом, один раз на день.
// Запити до БД: до 9 за відправлений звіт, 0 — якщо сьогодні вже надіслано або ще рано.

import { NextRequest, NextResponse } from "next/server";
import { hasCronSecret } from "@/lib/ads/cron-auth";
import { deliverAdsReport } from "@/lib/ads/report";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 300;

export async function GET(req: NextRequest) {
  if (!hasCronSecret(req)) {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }
  try {
    const result = await deliverAdsReport();
    console.log("[cron/ads-report]", result);
    return NextResponse.json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("[cron/ads-report] Помилка:", message);
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}
