// Дані для етикеток з QR і для картки товару за сканом.
// POST { ids?: string[], skus?: number[], documentId?: string } → картки з залишками по складах.
// documentId — прийомка: картки її рядків і copies = кількість у рядку (етикетки на всю прийомку).
// Один запит до БД (картки + залишки + група), без звернень до Altegio.

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireWarehouseSection } from "@/lib/warehouse/require-warehouse-auth";

export const dynamic = "force-dynamic";

const MAX_PRODUCTS = 2000;

export async function POST(req: NextRequest) {
  const auth = await requireWarehouseSection(req, "view");
  if (auth instanceof NextResponse) return auth;

  try {
    const body = (await req.json().catch(() => ({}))) as { ids?: unknown; skus?: unknown; documentId?: unknown };
    const documentId = typeof body.documentId === "string" ? body.documentId.trim() : "";
    let copies: Record<string, number> | null = null;
    let docIds: string[] = [];
    if (documentId) {
      const lines = await prisma.warehouseDocumentLine.findMany({
        where: { documentId },
        select: { productId: true, quantity: true },
      });
      copies = {};
      for (const line of lines) {
        const qty = Math.max(0, Math.round(Number(line.quantity) || 0));
        copies[line.productId] = (copies[line.productId] || 0) + Math.max(qty, 1);
      }
      docIds = Object.keys(copies);
      if (docIds.length === 0) {
        return NextResponse.json({ ok: false, error: "У документі немає рядків" }, { status: 400 });
      }
    }
    const ids = Array.isArray(body.ids)
      ? body.ids.map((v) => String(v || "").trim()).filter(Boolean).slice(0, MAX_PRODUCTS)
      : [];
    const skus = Array.isArray(body.skus)
      ? body.skus.map((v) => Number(v)).filter((n) => Number.isSafeInteger(n) && n > 0 && n <= 2147483647).slice(0, MAX_PRODUCTS)
      : [];
    ids.push(...docIds);
    if (ids.length === 0 && skus.length === 0) {
      return NextResponse.json({ ok: false, error: "Не вибрано жодної картки" }, { status: 400 });
    }

    const rows = await prisma.warehouseProduct.findMany({
      where: {
        OR: [
          ...(ids.length ? [{ id: { in: ids } }] : []),
          // Номер товару = sku; для старих карток Altegio він збігається з altegioGoodId
          ...(skus.length ? [{ sku: { in: skus } }, { altegioGoodId: { in: skus } }] : []),
        ],
      },
      select: {
        id: true,
        sku: true,
        title: true,
        isHair: true,
        isActive: true,
        lengthCm: true,
        color: true,
        weightGrams: true,
        unit: true,
        salePrice: true,
        costPerUnit: true,
        costUsd: true,
        group: { select: { title: true } },
        stocks: {
          select: { quantity: true, storage: { select: { id: true, title: true, isActive: true } } },
        },
      },
      orderBy: [{ sku: "asc" }, { title: "asc" }],
    });

    const products = rows.map((p) => {
      const stocks = p.stocks
        .map((s) => ({ storageId: s.storage.id, storageTitle: s.storage.title, quantity: Number(s.quantity) || 0 }))
        .filter((s) => s.quantity !== 0);
      const stockTotal = Math.round(stocks.reduce((sum, s) => sum + s.quantity, 0) * 1000) / 1000;
      return {
        id: p.id,
        sku: p.sku,
        title: p.title,
        isHair: p.isHair,
        isActive: p.isActive,
        lengthCm: p.lengthCm,
        color: p.color,
        weightGrams: p.weightGrams,
        unit: p.unit,
        salePrice: p.salePrice,
        costPerUnit: p.costPerUnit,
        costUsd: p.costUsd,
        groupTitle: p.group?.title || null,
        stocks,
        stockTotal,
      };
    });

    console.log(
      `[api/admin/warehouse/labels] Запит етикеток: ids=${ids.length} skus=${skus.length} doc=${documentId || "—"} знайдено=${products.length}`,
    );
    return NextResponse.json({ ok: true, products, copies });
  } catch (err) {
    console.error("[api/admin/warehouse/labels] POST error:", err);
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "Помилка завантаження карток" },
      { status: 500 },
    );
  }
}
