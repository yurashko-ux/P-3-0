// Перемикач переходу на Kresco: стан, список готовності, перемикання.
// GET  https://p-3-0.vercel.app/api/admin/kresco-switch
// POST https://p-3-0.vercel.app/api/admin/kresco-switch  { action: "set_mode", mode, note?, override? } | { action: "set_manual", key, done }
// Доступ: лише суперадмін (одноразова дія власника, окремого права в «Доступах» немає).

import { NextRequest, NextResponse } from "next/server";
import { getAuthContext, type AuthContext } from "@/lib/auth-rbac";
import { KRESCO_MODE_LABELS, KRESCO_MODES, KRESCO_MODES_AVAILABLE, setKrescoMode, type KrescoMode } from "@/lib/kresco-mode";
import { buildReadiness, MANUAL_ITEMS, setManualChecklistItem } from "@/lib/kresco-switch/readiness";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const ACTOR_NAME = "Суперадмін";

async function requireAccess(req: NextRequest): Promise<AuthContext | NextResponse> {
  const auth = await getAuthContext(req);
  if (!auth) return NextResponse.json({ ok: false, error: "Не авторизовано" }, { status: 401 });
  if (auth.type !== "superadmin") {
    return NextResponse.json({ ok: false, error: "Перемикач доступний лише суперадміну" }, { status: 403 });
  }
  return auth;
}

export async function GET(req: NextRequest) {
  const auth = await requireAccess(req);
  if (auth instanceof NextResponse) return auth;
  try {
    const readiness = await buildReadiness();
    return NextResponse.json({
      ok: true,
      ...readiness,
      canEdit: true,
      modes: KRESCO_MODES.map((mode) => ({
        mode,
        label: KRESCO_MODE_LABELS[mode],
        available: KRESCO_MODES_AVAILABLE.includes(mode),
      })),
      manualItems: MANUAL_ITEMS,
    });
  } catch (err) {
    console.error("[kresco-switch] GET помилка:", err);
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : "Помилка" }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const auth = await requireAccess(req);
  if (auth instanceof NextResponse) return auth;
  const body = (await req.json().catch(() => ({}))) as {
    action?: string;
    mode?: string;
    note?: string;
    override?: boolean;
    key?: string;
    done?: boolean;
  };
  const byName = ACTOR_NAME;
  try {
    if (body.action === "set_manual") {
      await setManualChecklistItem(String(body.key || ""), Boolean(body.done), byName);
      return NextResponse.json({ ok: true, ...(await buildReadiness()) });
    }
    if (body.action === "set_mode") {
      const mode = String(body.mode || "") as KrescoMode;
      if (!KRESCO_MODES.includes(mode)) {
        return NextResponse.json({ ok: false, error: "Невідомий режим" }, { status: 400 });
      }
      // Повернення на Altegio — завжди без перевірок (відкат при збої).
      if (mode !== "altegio") {
        const readiness = await buildReadiness();
        const failing = readiness.checks.filter((c) => c.status !== "ok");
        if (failing.length > 0 && !body.override) {
          return NextResponse.json(
            { ok: false, error: "Список готовності не зелений", failing, ...readiness },
            { status: 409 },
          );
        }
      }
      const note = String(body.note || "").trim().slice(0, 300) || null;
      await setKrescoMode(mode, byName, body.override ? `${note ? `${note}; ` : ""}попри незелений список` : note);
      return NextResponse.json({ ok: true, ...(await buildReadiness()) });
    }
    return NextResponse.json({ ok: false, error: "Невідома дія" }, { status: 400 });
  } catch (err) {
    console.error("[kresco-switch] POST помилка:", err);
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : "Помилка" }, { status: 500 });
  }
}
