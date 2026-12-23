// Cron (щоночі): доведення карток Direct за журналом Kresco — дати, суми, майстри, стан з історією.
// Працює лише після перемикання на Kresco (картку веде журнал). До перемикання нічого не пише.

import { NextRequest, NextResponse } from "next/server";
import { isAuthorizedCron } from "@/lib/cron-auth";
import { isKrescoMaster } from "@/lib/kresco-mode";
import { compareDirectWithJournal } from "@/lib/direct-journal-state";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 300;

/** Клієнти з записами за останні 90 днів: решта карток від журналу не змінюється. */
const DAYS = 90;

export async function GET(req: NextRequest) {
  if (!isAuthorizedCron(req)) {
    return NextResponse.json({ ok: false, error: "forbidden" }, { status: 403 });
  }
  try {
    if (!(await isKrescoMaster())) {
      console.log("[cron/sync-direct-cards-from-journal] Режим altegio — картки веде вебхук, пропускаємо");
      return NextResponse.json({ ok: true, skipped: "altegio_mode" });
    }
    const result = await compareDirectWithJournal(DAYS, 0, { apply: true, applyExtended: true });
    console.log(
      `[cron/sync-direct-cards-from-journal] Оновлено карток: ${result.applied} з ${result.compared}`,
      JSON.stringify(result.plan.byField),
    );
    return NextResponse.json({ ok: true, applied: result.applied, compared: result.compared, byField: result.plan.byField });
  } catch (err) {
    console.error("[cron/sync-direct-cards-from-journal] Помилка:", err);
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}
