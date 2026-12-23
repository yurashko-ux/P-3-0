// Розрахунки із зарплати: залишки, журнал виплат, неприв'язані виплати ЗП.

import { NextRequest, NextResponse } from "next/server";
import { canEdit } from "@/lib/auth-rbac";
import { requireTeamSection } from "@/lib/team/require-team-auth";
import {
  buildPayLedger,
  createPayEntry,
  linkPayout,
  listPayoutAccounts,
  voidPayEntry,
  type PayActor,
} from "@/lib/team/pay-ledger";

export const dynamic = "force-dynamic";

function canEditPayouts(auth: Exclude<Awaited<ReturnType<typeof requireTeamSection>>, NextResponse>): boolean {
  return auth.type === "superadmin" || canEdit(auth.permissions, "teamPayouts");
}

export async function GET(req: NextRequest) {
  const auth = await requireTeamSection(req, "view");
  if (auth instanceof NextResponse) return auth;
  try {
    const editable = canEditPayouts(auth);
    const [ledger, accounts] = await Promise.all([
      buildPayLedger(),
      editable ? listPayoutAccounts().catch(() => []) : Promise.resolve([]),
    ]);
    return NextResponse.json({ ok: true, canEdit: editable, accounts, ...ledger });
  } catch (err) {
    console.error("[api/admin/team/payouts] GET error:", err);
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "Помилка розрахунків" },
      { status: 500 },
    );
  }
}

export async function POST(req: NextRequest) {
  const auth = await requireTeamSection(req, "view");
  if (auth instanceof NextResponse) return auth;
  if (!canEditPayouts(auth)) {
    return NextResponse.json({ ok: false, error: "Немає права вносити виплати ЗП" }, { status: 403 });
  }
  const actor: PayActor =
    auth.type === "user" ? { userId: auth.userId, name: auth.userName } : { userId: null, name: "Суперадмін" };
  try {
    const body = await req.json().catch(() => ({}));
    const action = String(body?.action || "");
    if (action === "create") {
      const entry = await createPayEntry(body, actor);
      return NextResponse.json({ ok: true, id: entry.id });
    }
    if (action === "link") {
      const entry = await linkPayout(body, actor);
      return NextResponse.json({ ok: true, id: entry.id });
    }
    if (action === "void") {
      await voidPayEntry(body?.id, actor);
      return NextResponse.json({ ok: true });
    }
    return NextResponse.json({ ok: false, error: "Невідома дія" }, { status: 400 });
  } catch (err) {
    console.error("[api/admin/team/payouts] POST error:", err);
    const message = err instanceof Error ? err.message : "Помилка";
    const duplicate = /Unique constraint/i.test(message);
    return NextResponse.json(
      { ok: false, error: duplicate ? "Ця виплата вже прив'язана" : message },
      { status: duplicate ? 409 : 400 },
    );
  }
}
