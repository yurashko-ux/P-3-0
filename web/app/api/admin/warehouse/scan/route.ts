// Пошук картки за сканом (сканер-клавіатура або камера): GET ?code=<те, що прочитав сканер>.
// Розуміє QR-етикетку Kresco за будь-якої розкладки, номер товару й штрихкод виробника.

import { NextRequest, NextResponse } from "next/server";
import { requireWarehouseSection } from "@/lib/warehouse/require-warehouse-auth";
import { lookupScannedProduct } from "@/lib/warehouse/scan-lookup";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const auth = await requireWarehouseSection(req, "view");
  if (auth instanceof NextResponse) return auth;

  const code = String(req.nextUrl.searchParams.get("code") || "").slice(0, 300);
  if (!code.trim()) return NextResponse.json({ ok: false, error: "Порожній скан" }, { status: 400 });
  try {
    const result = await lookupScannedProduct(code);
    console.log("[api/admin/warehouse/scan] Скан", {
      kind: result.kind,
      matchedBy: result.matchedBy,
      productId: result.product?.id || null,
    });
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    console.error("[api/admin/warehouse/scan] error:", err);
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "Помилка пошуку за сканом" },
      { status: 500 },
    );
  }
}
