// Доставка готового аналізу реклами Миколаю в Telegram (бот звітів).
// Суперадмін або посада з правом edit на налагодження: без винятку для preview-хостів, бо запит надсилає повідомлення.

import { NextRequest, NextResponse } from "next/server";
import { getAuthContext } from "@/lib/auth-rbac";
import { parseAdsAnalysisText, sendAdsAnalysis } from "@/lib/reports/ads-analysis";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  const auth = await getAuthContext(req);
  const allowed = auth && (auth.type === "superadmin" || auth.permissions.debugSection === "edit");
  if (!allowed) {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }
  if (!(req.headers.get("content-type") || "").includes("application/json")) {
    return NextResponse.json({ ok: false, error: "Потрібен JSON" }, { status: 415 });
  }

  const parsed = parseAdsAnalysisText(await req.json().catch(() => null));
  if ("error" in parsed) {
    return NextResponse.json({ ok: false, error: parsed.error }, { status: 400 });
  }

  try {
    const sent = await sendAdsAnalysis(parsed.text);
    console.log("[api/admin/reports/ads-analysis] Надіслано", sent);
    return NextResponse.json({ ok: true, ...sent });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("[api/admin/reports/ads-analysis]", message);
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}
