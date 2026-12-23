// Порівняння залишків складу Kresco із залишками Altegio. Лише читання: 1 запит до Altegio, 2 до БД.
// Після перемикання на Kresco склад Kresco — головний, і нічне дзеркало (sync-warehouse-mirror)
// замість перезапису залишків лише показує розбіжності. Порівнюємо суму по товару (усі склади разом),
// бо склади Kresco і Altegio зіставлені не один до одного (напр. «Волосся» лише в Kresco).

import { prisma } from "@/lib/prisma";
import { fetchWarehouseCatalogForImport } from "@/lib/altegio";

const EPS = 0.001;

export type WarehouseCompareRow = {
  productId: string | null;
  altegioGoodId: number;
  title: string;
  kresco: number;
  altegio: number;
  diff: number;
};

export async function compareWarehouseWithAltegio(limit = 100) {
  const [snapshot, products, stocks] = await Promise.all([
    fetchWarehouseCatalogForImport(),
    prisma.warehouseProduct.findMany({
      where: { altegioGoodId: { not: null } },
      select: { id: true, altegioGoodId: true, title: true },
    }),
    prisma.warehouseStock.groupBy({ by: ["productId"], _sum: { quantity: true } }),
  ]);
  const productByGood = new Map(products.map((p) => [p.altegioGoodId as number, p]));
  const krescoQty = new Map(stocks.map((s) => [s.productId, Number(s._sum.quantity) || 0]));

  const rows: WarehouseCompareRow[] = [];
  const seen = new Set<string>();
  for (const good of snapshot.goods) {
    const altegio = good.stocks.reduce((sum, s) => sum + (Number(s.quantity) || 0), 0);
    const product = productByGood.get(good.altegioGoodId);
    if (product) seen.add(product.id);
    const kresco = product ? krescoQty.get(product.id) ?? 0 : 0;
    if (Math.abs(kresco - altegio) < EPS) continue;
    rows.push({
      productId: product?.id ?? null,
      altegioGoodId: good.altegioGoodId,
      title: product?.title || good.title,
      kresco: Math.round(kresco * 1000) / 1000,
      altegio: Math.round(altegio * 1000) / 1000,
      diff: Math.round((kresco - altegio) * 1000) / 1000,
    });
  }
  // Товари з залишком у Kresco, яких Altegio не віддав зовсім
  for (const product of products) {
    if (seen.has(product.id)) continue;
    const kresco = krescoQty.get(product.id) ?? 0;
    if (Math.abs(kresco) < EPS) continue;
    rows.push({
      productId: product.id,
      altegioGoodId: product.altegioGoodId as number,
      title: product.title,
      kresco,
      altegio: 0,
      diff: kresco,
    });
  }
  rows.sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff));
  const result = {
    goodsAltegio: snapshot.goods.length,
    productsKresco: products.length,
    diffCount: rows.length,
    notInKresco: rows.filter((r) => !r.productId).length,
    rows: rows.slice(0, limit),
  };
  console.log("[warehouse/compare-altegio] Порівняння залишків", { ...result, rows: undefined });
  return result;
}
