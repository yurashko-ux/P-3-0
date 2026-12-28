// Доставка готового аналізу реклами Миколаю в Telegram (бот звітів).
// Суперадмін або посада з правом edit на налагодження: без винятку для preview-хостів, бо запит надсилає повідомлення.

import { NextRequest, NextResponse } from "next/server";
import { getAuthContext } from "@/lib/auth-rbac";
import { buildAdsReport } from "@/lib/ads/report";
import { listPendingAdsReplies, markAdsRepliesHandled } from "@/lib/reports/ads-replies";
import { parseAdsAnalysisText, sendAdsAnalysis } from "@/lib/reports/ads-analysis";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 300;

async function isAllowed(req: NextRequest): Promise<boolean> {
  const auth = await getAuthContext(req);
  return Boolean(auth && (auth.type === "superadmin" || auth.permissions.debugSection === "edit"));
}

/** Нові відповіді Миколая з Telegram, на які ще не відповіли. ?preview=1 — текст автоматичного звіту без відправки. */
export async function GET(req: NextRequest) {
  if (!(await isAllowed(req))) {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }
  try {
    if (req.nextUrl.searchParams.get("preview") === "1") {
      return NextResponse.json({ ok: true, text: await buildAdsReport() });
    }
    return NextResponse.json({ ok: true, replies: await listPendingAdsReplies() });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("[api/admin/reports/ads-analysis] GET", message);
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}

/** Тіло: { text, handledUpTo? } — handledUpTo позначає відповіді до цього id опрацьованими. */
export async function POST(req: NextRequest) {
  if (!(await isAllowed(req))) {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }
  if (!(req.headers.get("content-type") || "").includes("application/json")) {
    return NextResponse.json({ ok: false, error: "Потрібен JSON" }, { status: 415 });
  }

  const body = await req.json().catch(() => null);
  const parsed = parseAdsAnalysisText(body);
  if ("error" in parsed) {
    return NextResponse.json({ ok: false, error: parsed.error }, { status: 400 });
  }
  const handledUpTo = (body as { handledUpTo?: unknown }).handledUpTo;
  if (handledUpTo !== undefined && !(Number.isSafeInteger(handledUpTo) && (handledUpTo as number) > 0)) {
    return NextResponse.json({ ok: false, error: "handledUpTo має бути id відповіді" }, { status: 400 });
  }

  try {
    const sent = await sendAdsAnalysis(parsed.text);
    if (typeof handledUpTo === "number") await markAdsRepliesHandled(handledUpTo);
    console.log("[api/admin/reports/ads-analysis] Надіслано", sent);
    return NextResponse.json({ ok: true, ...sent });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("[api/admin/reports/ads-analysis]", message);
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}
