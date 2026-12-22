// web/app/api/admin/direct/stats/footer-today/route.ts
// Футер таблиці Direct: записи й консультації за сьогодні (Kyiv) з журналу Kresco.
// Один SQL-запит до БД; відповідь кешується в памʼяті на 30 с.

import { NextRequest, NextResponse } from "next/server";
import { verifyUserToken } from "@/lib/auth-rbac";
import { isPreviewDeploymentHost } from "@/lib/auth-preview";
import { computeDirectFooterToday, type DirectFooterToday } from "@/lib/direct-footer-today";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const ADMIN_PASS = process.env.ADMIN_PASS || "";
const CRON_SECRET = process.env.CRON_SECRET || "";
const CACHE_TTL_MS = 30_000;
const cache = new Map<string, { expiresAt: number; payload: DirectFooterToday }>();

function isAuthorized(req: NextRequest): boolean {
  if (isPreviewDeploymentHost(req.headers.get("host") || "")) return true;

  const adminToken = req.cookies.get("admin_token")?.value || "";
  if (ADMIN_PASS && adminToken === ADMIN_PASS) return true;
  if (verifyUserToken(adminToken)) return true;

  if (CRON_SECRET) {
    const authHeader = req.headers.get("authorization");
    if (authHeader === `Bearer ${CRON_SECRET}`) return true;
    const secret = req.nextUrl.searchParams.get("secret");
    if (secret === CRON_SECRET) return true;
  }
  if (!ADMIN_PASS && !CRON_SECRET) return true;
  return false;
}

export async function GET(req: NextRequest) {
  if (!isAuthorized(req)) {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }

  const dayParam = req.nextUrl.searchParams.get("day") || "";
  const cacheKey = dayParam || "today";
  const cached = cache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return NextResponse.json({ ok: true, ...cached.payload }, { headers: { "X-Footer-Cache": "HIT" } });
  }

  try {
    const payload = await computeDirectFooterToday(dayParam);
    cache.set(cacheKey, { expiresAt: Date.now() + CACHE_TTL_MS, payload });
    console.log("[direct/stats/footer-today] Підсумки дня:", payload);
    return NextResponse.json({ ok: true, ...payload }, { headers: { "X-Footer-Cache": "MISS" } });
  } catch (err) {
    console.error("[direct/stats/footer-today] Помилка підрахунку:", err);
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "Не вдалося порахувати підсумки дня" },
      { status: 500 },
    );
  }
}
