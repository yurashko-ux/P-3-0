// Готовий текст скрипта для Google Ads. У ньому ключ, тому без винятку для preview-хостів.

import { NextRequest, NextResponse } from "next/server";
import { googleIngestKey } from "@/lib/ads/google-ingest";
import { googleAdsScript } from "@/lib/ads/google-script";
import { getAuthContext } from "@/lib/auth-rbac";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  const auth = await getAuthContext(req);
  if (!auth || (auth.type !== "superadmin" && auth.permissions.debugSection !== "edit")) {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }
  const key = googleIngestKey();
  if (!key) return NextResponse.json({ ok: false, error: "Немає CRON_SECRET" }, { status: 500 });
  return new NextResponse(googleAdsScript(key), {
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
  });
}
