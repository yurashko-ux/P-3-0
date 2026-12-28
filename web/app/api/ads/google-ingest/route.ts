// Приймає денні цифри від скрипта Google Ads. Доступ лише за ключем скрипта; змінити рекламу звідси неможливо.
// Запити до БД: 1 читання + до 2 записів, раз на добу.

import { NextRequest, NextResponse } from "next/server";
import { isGoogleIngestKey, parseGooglePayload, saveGoogleSnapshot } from "@/lib/ads/google-ingest";
import { saveAdRows } from "@/lib/ads/sync";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  if (!isGoogleIngestKey(req.headers.get("x-kresco-key"))) {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }
  const parsed = parseGooglePayload(await req.json().catch(() => null));
  if ("error" in parsed) {
    console.warn("[ads/google-ingest] Відхилено:", parsed.error);
    return NextResponse.json({ ok: false, error: parsed.error }, { status: 400 });
  }
  try {
    const { rows, snapshot } = parsed;
    const days = rows.map((r) => r.day).sort();
    const saved = await saveAdRows("google", rows, days[0] ?? "", days[days.length - 1] ?? "");
    await saveGoogleSnapshot(snapshot);
    const result = { rows: rows.length, campaigns: snapshot.campaigns.length, searchTerms: snapshot.searchTerms.length, ...saved };
    console.log("[ads/google-ingest] Прийнято", result);
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    console.error("[ads/google-ingest] Помилка:", err instanceof Error ? err.message : err);
    return NextResponse.json({ ok: false, error: "Не вдалося зберегти" }, { status: 500 });
  }
}
