// Cron: графік змін Altegio → Kresco (поточний і наступний місяці), поки адміни можуть правити його в Altegio.
// Після перемикання — навпаки: Kresco → Altegio (лише дні, що розходяться).

import { NextRequest, NextResponse } from "next/server";
import { pushWorkScheduleToAltegio, syncWorkScheduleFromAltegio } from "@/lib/journal/work-schedule";
import { isKrescoMaster } from "@/lib/kresco-mode";
import { kyivCalendarTodayYmd } from "@/lib/direct-kyiv-today";
import { isAuthorizedCron } from '@/lib/cron-auth';

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function okCron(req: NextRequest): boolean {
  // Vercel Cron: Authorization: Bearer <CRON_SECRET>; також ?secret= для ручного запуску
  return isAuthorizedCron(req);
}

export async function GET(req: NextRequest) {
  if (!okCron(req)) {
    return NextResponse.json({ ok: false, error: "forbidden" }, { status: 403 });
  }
  try {
    const now = new Date();
    const from = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString().slice(0, 10);
    const to = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 2, 0)).toISOString().slice(0, 10);
    if (await isKrescoMaster()) {
      // Після перемикання графік веде Kresco: досилаємо в Altegio дні, що розходяться (для онлайн-запису)
      const stats = await pushWorkScheduleToAltegio(from, to, kyivCalendarTodayYmd());
      console.log("[cron/sync-journal-schedule] Kresco → Altegio:", stats);
      return NextResponse.json({ ok: true, direction: "kresco_to_altegio", from, to, ...stats });
    }
    const stats = await syncWorkScheduleFromAltegio(from, to);
    console.log("[cron/sync-journal-schedule] Готово:", stats);
    return NextResponse.json({ ok: true, from, to, ...stats });
  } catch (err) {
    console.error("[cron/sync-journal-schedule] Помилка:", err);
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status: 500 },
    );
  }
}
