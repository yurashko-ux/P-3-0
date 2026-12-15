// Публічний курс євро для англомовного сайту: https://p-3-0.vercel.app/api/site/fx
// Робочий курс Kresco (DailyFxRate.eurWorking = ceil(monobank rateSell) + 1) за останній зафіксований день.
// Лише читання (один запит до БД), кеш CDN — 30 хв; дозволені сайти — SITE_ORIGINS (через кому).

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";

const DEFAULT_ORIGINS = [
  "https://homeofbeauty.in.ua",
  "https://www.homeofbeauty.in.ua",
  "https://homebeauty-colour.vercel.app",
  "http://localhost:4321",
];

function corsHeaders(req: NextRequest): Record<string, string> {
  const allowed = (process.env.SITE_ORIGINS || "")
    .split(",")
    .map((s) => s.trim().replace(/\/$/, ""))
    .filter(Boolean);
  const origin = req.headers.get("origin") || "";
  const ok = (allowed.length ? allowed : DEFAULT_ORIGINS).includes(origin);
  return { ...(ok ? { "Access-Control-Allow-Origin": origin } : {}), Vary: "Origin" };
}

export async function GET(req: NextRequest) {
  const headers = corsHeaders(req);
  try {
    const row = await prisma.dailyFxRate.findFirst({
      orderBy: { kyivDay: "desc" },
      select: { kyivDay: true, eurWorking: true },
    });
    if (!row || !(row.eurWorking > 0)) {
      console.warn("[api/site/fx] Немає зафіксованого курсу EUR");
      return NextResponse.json({ ok: false, error: "No rate" }, { status: 404, headers });
    }
    return NextResponse.json(
      { ok: true, day: row.kyivDay, eur: row.eurWorking },
      { headers: { ...headers, "Cache-Control": "public, s-maxage=1800, stale-while-revalidate=86400" } },
    );
  } catch (err) {
    console.error("[api/site/fx] Помилка читання курсу", err);
    return NextResponse.json({ ok: false, error: "Rate unavailable" }, { status: 500, headers });
  }
}
