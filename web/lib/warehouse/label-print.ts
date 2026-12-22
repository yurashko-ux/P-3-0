// Налаштування друку етикеток з QR (спільні для Каталогу й сторінки /print/labels).

export const WAREHOUSE_LABEL_SELECTION_KEY = "warehouse-label-selection";
export const WAREHOUSE_LABEL_SIZE_KEY = "warehouse-label-size";

export type LabelSizeId = "40x25" | "30x20" | "58x40";

export const LABEL_SIZES: Record<
  LabelSizeId,
  { label: string; widthMm: number; heightMm: number; padMm: number; titlePt: number; metaPt: number; titleLines: number }
> = {
  "40x25": { label: "40 × 25 мм", widthMm: 40, heightMm: 25, padMm: 1.5, titlePt: 7, metaPt: 6, titleLines: 3 },
  "30x20": { label: "30 × 20 мм", widthMm: 30, heightMm: 20, padMm: 1, titlePt: 5.5, metaPt: 5, titleLines: 2 },
  "58x40": { label: "58 × 40 мм", widthMm: 58, heightMm: 40, padMm: 2, titlePt: 10, metaPt: 8, titleLines: 4 },
};

/** Зберігає вибір карток і відкриває сторінку друку в новій вкладці. */
export function openLabelPrint(productIds: string[]): void {
  window.localStorage.setItem(
    WAREHOUSE_LABEL_SELECTION_KEY,
    JSON.stringify({ ids: productIds, savedAt: new Date().toISOString() }),
  );
  window.open("/print/labels?from=selection", "_blank");
}
