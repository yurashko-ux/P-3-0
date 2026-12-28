// Щоденний збір статистики реклами Meta за останні 8 днів, до вчора включно.
// Запити до БД: 1 читання + до 2 записів (транзакція), раз на добу. Реклами не змінює.
// Вручну: ?days=30 — довше вікно (до 90), ?dry=1 — показати цифри без запису в БД.

import { NextRequest, NextResponse } from "next/server";
import { hasCronSecret } from "@/lib/ads/cron-auth";
import { ADS_SYNC_DEFAULT_DAYS, ADS_SYNC_MAX_DAYS, syncMetaAds } from "@/lib/ads/sync";
import { getPreviousKyivDay } from "@/lib/direct-stats-config";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

export async function GET(req: NextRequest) {
  if (!hasCronSecret(req)) {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }
  const daysParam = req.nextUrl.searchParams.get("days");
  const days = daysParam === null ? ADS_SYNC_DEFAULT_DAYS : Number(daysParam);
  if (!Number.isInteger(days) || days < 1 || days > ADS_SYNC_MAX_DAYS) {
    return NextResponse.json({ ok: false, error: `days має бути від 1 до ${ADS_SYNC_MAX_DAYS}` }, { status: 400 });
  }
  try {
    const result = await syncMetaAds({
      until: getPreviousKyivDay(),
      days,
      dryRun: req.nextUrl.searchParams.get("dry") === "1",
    });
    console.log("[cron/sync-ads-stats] Статистика Meta", result);
    return NextResponse.json(result, { status: result.ok ? 200 : 502 });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("[cron/sync-ads-stats] Помилка:", message);
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}
