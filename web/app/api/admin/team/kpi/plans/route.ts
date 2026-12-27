// Збереження відсотка зростання для плану майстрів. Самі суми рахуються автоматично.

import { NextRequest, NextResponse } from "next/server";
import { teamActor } from "@/lib/team/actor";
import { requireTeamSection } from "@/lib/team/require-team-auth";
import { saveGrowth, type GrowthInput } from "@/lib/team/kpi/load";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const MIN_PCT = -100;
const MAX_PCT = 500;
const bad = (error: string) => NextResponse.json({ ok: false, error }, { status: 400 });

export async function PUT(req: NextRequest) {
  const auth = await requireTeamSection(req, "edit");
  if (auth instanceof NextResponse) return auth;
  const body = (await req.json().catch(() => null)) as { month?: unknown; plans?: unknown } | null;
  const month = String(body?.month ?? "");
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return bad("Місяць має бути у форматі YYYY-MM");
  if (!Array.isArray(body?.plans) || body.plans.length === 0 || body.plans.length > 100) return bad("Немає планів");

  const items: GrowthInput[] = [];
  for (const raw of body.plans as Array<Record<string, unknown> | null>) {
    const memberId = String(raw?.memberId ?? "");
    const growthPct = raw?.growthPct;
    if (!memberId) return bad("Не вказано майстра");
    if (typeof growthPct !== "number" || !Number.isFinite(growthPct) || growthPct < MIN_PCT || growthPct > MAX_PCT) {
      return bad(`Зростання має бути числом від ${MIN_PCT} до ${MAX_PCT}`);
    }
    items.push({ memberId, growthPct: Math.round(growthPct * 10) / 10 });
  }
  try {
    const saved = await saveGrowth(month, items, teamActor(auth).name);
    if (!saved) return bad("План можна поставити лише майстру з Команди, по одному рядку на людину");
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("[api/admin/team/kpi/plans] PUT error:", err);
    return NextResponse.json({ ok: false, error: "Не вдалося зберегти плани" }, { status: 500 });
  }
}
