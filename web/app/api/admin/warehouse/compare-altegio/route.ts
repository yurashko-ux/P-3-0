// Порівняння залишків складу Kresco з Altegio (лише читання). Кнопка №120 в AdminToolsModal.
// GET https://p-3-0.vercel.app/api/admin/warehouse/compare-altegio

import { NextRequest, NextResponse } from "next/server";
import { requireWarehouseSection } from "@/lib/warehouse/require-warehouse-auth";
import { compareWarehouseWithAltegio } from "@/lib/warehouse/compare-altegio";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

export async function GET(req: NextRequest) {
  const auth = await requireWarehouseSection(req, "view");
  if (auth instanceof NextResponse) return auth;
  try {
    return NextResponse.json({ ok: true, ...(await compareWarehouseWithAltegio(200)) });
  } catch (err) {
    console.error("[api/admin/warehouse/compare-altegio] Помилка:", err);
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "Не вдалося порівняти склад" },
      { status: 500 },
    );
  }
}
