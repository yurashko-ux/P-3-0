// Щоденна фіксація курсу USD/EUR о 09:00 за Києвом: курс дня однаковий для чеків, складу й фінзвіту.
// Vercel Cron працює в UTC, тому запуск о 06:00 і 07:00 UTC: влітку 09:00 Києва — це 06:00 UTC, взимку — 07:00 UTC.
// До 09:00 за Києвом пропускаємо; до цієї години getOrFixDailyFxRates теж не фіксує день, тож курс дня — ранковий.

import { NextRequest, NextResponse } from "next/server";
import { kyivCalendarTodayYmd } from "@/lib/direct-kyiv-today";
import { FX_FIX_HOUR_KYIV, getOrFixDailyFxRates, kyivHourNow } from "@/lib/fx/daily-rates";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function isAuthorized(req: NextRequest): boolean {
  const cronSecret = process.env.CRON_SECRET || "";
  const authHeader = req.headers.get("authorization");
  const secretParam = req.nextUrl.searchParams.get("secret");
  const isVercelCron = req.headers.get("x-vercel-cron") === "1";
  return Boolean(
    isVercelCron ||
      (cronSecret && (authHeader === `Bearer ${cronSecret}` || secretParam === cronSecret)),
  );
}

export async function GET(req: NextRequest) {
  if (!isAuthorized(req)) {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }
  const hour = kyivHourNow();
  const day = kyivCalendarTodayYmd();
  if (hour < FX_FIX_HOUR_KYIV) {
    console.log(`[cron/fix-daily-fx-rates] ${day}: зараз ${hour}:00 за Києвом — фіксуємо о ${FX_FIX_HOUR_KYIV}:00, пропускаємо`);
    return NextResponse.json({ ok: true, skipped: true, kyivHour: hour });
  }
  try {
    const rates = await getOrFixDailyFxRates(day);
    if (!rates) {
      console.warn(`[cron/fix-daily-fx-rates] ${day}: Monobank не віддав курс — не зафіксовано`);
      return NextResponse.json({ ok: false, error: "Monobank не віддав курс" }, { status: 502 });
    }
    console.log(`[cron/fix-daily-fx-rates] ✅ ${day}: USD ${rates.usdSell}/${rates.usdWorking}, EUR ${rates.eurSell}/${rates.eurWorking}`);
    return NextResponse.json({ ok: true, rates });
  } catch (err) {
    console.error("[cron/fix-daily-fx-rates] Помилка:", err);
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "Помилка фіксації курсу" },
      { status: 500 },
    );
  }
}
