// Комісії адміністраторам готелів (офлайн-джерела QR).
// GET — донарахувати нові комісії і віддати зведення; PATCH — відсоток і отримувач джерела; POST — виплата.
import { NextRequest, NextResponse } from "next/server";
import { getAuthContext, type AuthContext } from "@/lib/auth-rbac";
import { isPreviewDeploymentHost } from "@/lib/auth-preview";
import { DEFAULT_PERMISSIONS } from "@/lib/permissions-default";
import {
  hotelCommissionsOverview,
  payHotelCommissions,
  payoutAccounts,
  syncHotelCommissions,
  updateSourceCommissionSettings,
} from "@/lib/hotel-commissions";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Need = "view" | "edit" | "pay";

async function authorize(req: NextRequest, need: Need): Promise<AuthContext | null> {
  // Як і решта адмінки (Джерела, Журнал): адреси окремих збірок *.vercel.app — без логіну
  if (isPreviewDeploymentHost(req.headers.get("host") || "")) {
    return { type: "superadmin", userId: null, permissions: { ...DEFAULT_PERMISSIONS } };
  }
  const auth = await getAuthContext(req);
  if (!auth) return null;
  if (auth.type === "superadmin") return auth;
  const sources = auth.permissions.leadsSourcesSection || auth.permissions.statsSection;
  if (need === "view") return sources === "view" || sources === "edit" ? auth : null;
  if (sources !== "edit") return null;
  // Виплата — це гроші: ще й право на фінансові документи
  if (need === "pay" && auth.permissions.financeDocsSection !== "edit") return null;
  return auth;
}

function actorOf(auth: AuthContext): string {
  return auth.type === "user" ? auth.login : "superadmin";
}

export async function GET(req: NextRequest) {
  const auth = await authorize(req, "view");
  if (!auth) return NextResponse.json({ ok: false, error: "Немає доступу" }, { status: 401 });
  try {
    const sync = await syncHotelCommissions();
    const [overview, accounts] = await Promise.all([
      hotelCommissionsOverview(),
      payoutAccounts().catch((err) => {
        console.warn("[hotel-commissions] Не вдалося отримати рахунки:", err instanceof Error ? err.message : err);
        return [];
      }),
    ]);
    return NextResponse.json({ ok: true, sync, accounts, ...overview });
  } catch (err) {
    console.error("[api/admin/direct/hotel-commissions] GET error:", err);
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : "Помилка" }, { status: 500 });
  }
}

export async function PATCH(req: NextRequest) {
  const auth = await authorize(req, "edit");
  if (!auth) return NextResponse.json({ ok: false, error: "Немає права редагувати" }, { status: 403 });
  try {
    const body = await req.json().catch(() => ({}));
    await updateSourceCommissionSettings(String(body.id || ""), body);
    console.log("[hotel-commissions] Налаштування джерела", { id: body.id, percent: body.commissionPercent, by: actorOf(auth) });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : "Помилка" }, { status: 400 });
  }
}

export async function POST(req: NextRequest) {
  const auth = await authorize(req, "pay");
  if (!auth) return NextResponse.json({ ok: false, error: "Немає права на виплату" }, { status: 403 });
  try {
    const body = await req.json().catch(() => ({}));
    const payout = await payHotelCommissions({
      sourceCode: String(body.sourceCode || ""),
      accountId: Number(body.accountId) || 0,
      financeAccountId: typeof body.financeAccountId === "string" ? body.financeAccountId : null,
      comment: typeof body.comment === "string" ? body.comment : undefined,
      actor: actorOf(auth),
    });
    return NextResponse.json({ ok: true, payout });
  } catch (err) {
    console.error("[api/admin/direct/hotel-commissions] POST error:", err);
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : "Помилка виплати" }, { status: 400 });
  }
}
