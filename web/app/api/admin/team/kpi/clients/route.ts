// Список клієнток за показником KPI майстра (без телефонів).

import { NextRequest, NextResponse } from "next/server";
import { requireTeamSection } from "@/lib/team/require-team-auth";
import { KPI_LISTS, type KpiList } from "@/lib/team/kpi/compute";
import { loadMasterKpiClients } from "@/lib/team/kpi/load";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

export async function GET(req: NextRequest) {
  const auth = await requireTeamSection(req, "view");
  if (auth instanceof NextResponse) return auth;
  const params = req.nextUrl.searchParams;
  const month = String(params.get("month") || "").trim();
  const memberId = String(params.get("memberId") || "").trim();
  const list = String(params.get("list") || "") as KpiList;
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month) || !memberId || !KPI_LISTS.includes(list)) {
    return NextResponse.json({ ok: false, error: "Потрібні місяць, майстер і показник" }, { status: 400 });
  }
  try {
    return NextResponse.json({ ok: true, ...(await loadMasterKpiClients(month, memberId, list)) });
  } catch (err) {
    console.error("[api/admin/team/kpi/clients] GET error:", err);
    return NextResponse.json({ ok: false, error: "Не вдалося завантажити список" }, { status: 500 });
  }
}
