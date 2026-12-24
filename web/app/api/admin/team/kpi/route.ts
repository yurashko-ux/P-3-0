// KPI майстрів за місяць разом з автоматичним планом (середнє за 3 місяці + % зростання).

import { NextRequest, NextResponse } from "next/server";
import { canEdit } from "@/lib/auth-rbac";
import { requireTeamSection } from "@/lib/team/require-team-auth";
import { loadMasterKpiMonth } from "@/lib/team/kpi/load";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

export async function GET(req: NextRequest) {
  const auth = await requireTeamSection(req, "view");
  if (auth instanceof NextResponse) return auth;
  const month = String(req.nextUrl.searchParams.get("month") || "").trim();
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
    return NextResponse.json({ ok: false, error: "Місяць має бути у форматі YYYY-MM" }, { status: 400 });
  }
  try {
    const kpi = await loadMasterKpiMonth(month);
    const canEditPlans = auth.type === "superadmin" || canEdit(auth.permissions, "teamSection");
    return NextResponse.json({ ok: true, ...kpi, canEditPlans });
  } catch (err) {
    console.error("[api/admin/team/kpi] GET error:", err);
    return NextResponse.json({ ok: false, error: "Не вдалося порахувати KPI" }, { status: 500 });
  }
}
