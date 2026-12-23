// Пошук картки складу за сканом: QR-етикетка Kresco (/w/<номер>), номер товару або штрихкод виробника (EAN).

import { prisma } from "@/lib/prisma";
import { parseScannedCode } from "./label-code";

/** Штрихкод виробника: лише цифри, 6–14 знаків (EAN-8/13, UPC-A, ITF-14). */
export function normalizeBarcode(value: unknown): string | null {
  const digits = String(value ?? "").replace(/\s+/g, "");
  return /^\d{6,14}$/.test(digits) ? digits : null;
}

const productSelect = {
  id: true,
  sku: true,
  title: true,
  isHair: true,
  isActive: true,
  groupId: true,
  costPerUnit: true,
  costUsd: true,
  salePrice: true,
  barcode: true,
  altegioGoodId: true,
  unit: true,
  lengthCm: true,
  group: { select: { title: true } },
  // Залишки по складах — переоблік відрізняє «зайве» від «лежить на іншому складі»
  stocks: { where: { quantity: { gt: 0 } }, select: { storageId: true, quantity: true, storage: { select: { title: true } } } },
} as const;

export type ScanLookupResult = {
  /** Що розпізнали: номер товару з QR / цифри (номер або EAN) / текст */
  kind: "sku" | "digits" | "text";
  /** Як знайшли картку */
  matchedBy: "sku" | "barcode" | null;
  /** Штрихкод виробника, якщо скан схожий на EAN і картку за ним не знайшли — можна прив'язати до картки */
  barcode: string | null;
  product: Awaited<ReturnType<typeof findBySku>> | null;
};

/** Номер товару в БД — Int (32 біти); довші числа (EAN-13) номером бути не можуть. */
const MAX_SKU = 2147483647;

async function findBySku(sku: number) {
  if (!Number.isSafeInteger(sku) || sku <= 0 || sku > MAX_SKU) return null;
  return prisma.warehouseProduct.findFirst({
    where: { OR: [{ sku }, { altegioGoodId: sku }] },
    select: productSelect,
    orderBy: { isActive: "desc" },
  });
}

export async function lookupScannedProduct(raw: string): Promise<ScanLookupResult> {
  const parsed = parseScannedCode(raw);
  if (parsed.kind === "sku") {
    const product = await findBySku(parsed.sku);
    return { kind: "sku", matchedBy: product ? "sku" : null, barcode: null, product };
  }
  if (parsed.kind === "digits") {
    const barcode = normalizeBarcode(parsed.digits);
    // Спершу штрихкод виробника, потім номер товару (його теж можна набрати цифрами)
    const byBarcode = barcode
      ? await prisma.warehouseProduct.findUnique({ where: { barcode }, select: productSelect })
      : null;
    if (byBarcode) return { kind: "digits", matchedBy: "barcode", barcode, product: byBarcode };
    const asNumber = Number(parsed.digits);
    const bySku = await findBySku(asNumber);
    if (bySku) return { kind: "digits", matchedBy: "sku", barcode: null, product: bySku };
    return { kind: "digits", matchedBy: null, barcode, product: null };
  }
  return { kind: "text", matchedBy: null, barcode: null, product: null };
}

/**
 * Прив'язує штрихкод виробника до картки. Один штрихкод — одна картка:
 * якщо він уже в іншої картки, кидаємо зрозумілу помилку, а не тихо переносимо.
 */
export async function assignProductBarcode(productId: string, rawBarcode: unknown): Promise<void> {
  const barcode = normalizeBarcode(rawBarcode);
  if (!barcode) return;
  const owner = await prisma.warehouseProduct.findUnique({ where: { barcode }, select: { id: true, title: true, sku: true } });
  if (owner && owner.id !== productId) {
    throw new Error(`Штрихкод ${barcode} уже прив'язаний до «${owner.title}» (№${owner.sku ?? "—"})`);
  }
  if (owner?.id === productId) return;
  await prisma.warehouseProduct.update({ where: { id: productId }, data: { barcode } });
  console.log(`[warehouse/scan] Штрихкод ${barcode} прив'язано до картки ${productId}`);
}
