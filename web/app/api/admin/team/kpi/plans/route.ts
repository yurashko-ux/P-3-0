// Збереження місячних планів майстрів.

import { NextRequest, NextResponse } from "next/server";
import { teamActor } from "@/lib/team/actor";
import { requireTeamSection } from "@/lib/team/require-team-auth";
import { saveMasterPlans, type PlanInput } from "@/lib/team/kpi/load";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const MAX_UAH = 100_000_000;
const bad = (error: string) => NextResponse.json({ ok: false, error }, { status: 400 });

export async function PUT(req: NextRequest) {
  const auth = await requireTeamSection(req, "edit");
  if (auth instanceof NextResponse) return auth;
  const body = (await req.json().catch(() => null)) as { month?: unknown; plans?: unknown } | null;
  const month = String(body?.month ?? "");
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return bad("Місяць має бути у форматі YYYY-MM");
  if (!Array.isArray(body?.plans) || body.plans.length === 0 || body.plans.length > 100) return bad("Немає планів");

  const plans: PlanInput[] = [];
  for (const raw of body.plans as Array<Record<string, unknown> | null>) {
    const plan: PlanInput = {
      memberId: String(raw?.memberId ?? ""),
      servicesUah: null,
      hairUah: null,
      goodsUah: null,
      turnoverUah: null,
    };
    for (const key of ["servicesUah", "hairUah", "goodsUah", "turnoverUah"] as const) {
      const value = raw?.[key];
      if (value == null || value === "") continue;
      if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > MAX_UAH) {
        return bad("Сума плану має бути числом від 0");
      }
      plan[key] = Math.round(value);
    }
    if (!plan.memberId) return bad("Не вказано майстра");
    plans.push(plan);
  }
  try {
    const saved = await saveMasterPlans(month, plans, teamActor(auth).name);
    if (!saved) return bad("План можна поставити лише майстру з Команди, по одному рядку на людину");
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("[api/admin/team/kpi/plans] PUT error:", err);
    return NextResponse.json({ ok: false, error: "Не вдалося зберегти плани" }, { status: 500 });
  }
}
