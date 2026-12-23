// Переоблік скануванням: облікові залишки складу (опційно — однієї групи), з якими порівнюємо скани.
// GET → активні склади; GET ?storageId=<id>[&groupId=<id>] → склади + групи складу + облікові рядки.
// Тільки читання; проведення — через /api/admin/warehouse/documents/inventory.

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireWarehouseSection } from "@/lib/warehouse/require-warehouse-auth";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const auth = await requireWarehouseSection(req, "view");
  if (auth instanceof NextResponse) return auth;

  try {
    const storageId = String(req.nextUrl.searchParams.get("storageId") || "").trim();
    const groupId = String(req.nextUrl.searchParams.get("groupId") || "").trim();

    const storages = await prisma.warehouseStorage.findMany({
      where: { isActive: true },
      select: { id: true, title: true },
      orderBy: { title: "asc" },
    });
    if (!storageId) return NextResponse.json({ ok: true, storages, groups: [], lines: [] });

    const stocks = await prisma.warehouseStock.findMany({
      where: {
        storageId,
        quantity: { gt: 0 },
        ...(groupId ? { product: { groupId } } : {}),
      },
      select: {
        quantity: true,
        product: {
          select: {
            id: true,
            sku: true,
            title: true,
            isHair: true,
            unit: true,
            lengthCm: true,
            groupId: true,
            group: { select: { title: true } },
          },
        },
      },
    });

    // Групи — з рядків складу (без фільтра групи), щоб вибір показував лише те, що тут лежить
    const groupRows = await prisma.warehouseStock.findMany({
      where: { storageId, quantity: { gt: 0 } },
      select: { product: { select: { groupId: true, group: { select: { title: true } } } } },
    });
    const groupMap = new Map<string, { id: string; title: string; count: number }>();
    for (const row of groupRows) {
      const id = row.product.groupId || "";
      if (!id) continue;
      const g = groupMap.get(id) || { id, title: row.product.group?.title || "—", count: 0 };
      g.count += 1;
      groupMap.set(id, g);
    }

    const lines = stocks
      .map((s) => ({
        productId: s.product.id,
        sku: s.product.sku,
        title: s.product.title,
        isHair: s.product.isHair,
        unit: s.product.unit,
        lengthCm: s.product.lengthCm,
        groupId: s.product.groupId,
        groupTitle: s.product.group?.title || null,
        bookQty: Math.round((Number(s.quantity) || 0) * 1000) / 1000,
      }))
      .sort((a, b) => (a.groupTitle || "").localeCompare(b.groupTitle || "", "uk") || a.title.localeCompare(b.title, "uk"));

    console.log(
      `[api/admin/warehouse/stocktake] Облік для переобліку: storage=${storageId} group=${groupId || "усі"} рядків=${lines.length}`,
    );
    return NextResponse.json({
      ok: true,
      storages,
      groups: Array.from(groupMap.values()).sort((a, b) => a.title.localeCompare(b.title, "uk")),
      lines,
    });
  } catch (err) {
    console.error("[api/admin/warehouse/stocktake] GET error:", err);
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "Помилка завантаження обліку" },
      { status: 500 },
    );
  }
}
