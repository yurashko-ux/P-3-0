"use client";

// Етикетки з QR для термопринтера. Відкривається з Каталогу («Друк етикеток») або з картки товару.
// /print/labels?skus=<номер>,<номер>, ?doc=<id прийомки> (кількість = к-сть у рядках)
// або вибір із localStorage (WAREHOUSE_LABEL_SELECTION_KEY).
// Одна етикетка = одна сторінка друку розміром з етикетку; друк через драйвер принтера (⌘P / Ctrl+P).
// Сторінка поза /admin, щоб без панелі розділів; дані — з API Складу (потрібна авторизація в Креско).

import { useEffect, useMemo, useState } from "react";
import QRCode from "qrcode";
import { productLabelUrl } from "@/lib/warehouse/label-code";
import {
  LABEL_SIZES,
  WAREHOUSE_LABEL_SELECTION_KEY,
  WAREHOUSE_LABEL_SIZE_KEY,
  type LabelSizeId,
} from "@/lib/warehouse/label-print";
import "./labels.css";

type LabelProduct = {
  id: string;
  sku: number | null;
  title: string;
  isHair: boolean;
  lengthCm: number | null;
  color: string | null;
  weightGrams: number | null;
  unit: string;
  stockTotal: number;
};

/** Кількість етикеток за замовчуванням: волосся — 1 (картка = одна одиниця), товари — скільки штук на складі. */
function defaultCopies(p: LabelProduct): number {
  if (p.isHair) return 1;
  const qty = Number(p.stockTotal) || 0;
  if (qty >= 1 && Number.isInteger(qty)) return Math.min(qty, 200);
  return 1;
}

/** QR як SVG-шлях: чіткі квадрати (crispEdges), біле поле 2 модулі — край етикетки теж білий. */
function qrSvg(text: string): string {
  const qr = QRCode.create(text, { errorCorrectionLevel: "M" });
  const size = qr.modules.size;
  const quiet = 2;
  const total = size + quiet * 2;
  let d = "";
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (qr.modules.get(x, y)) d += `M${x + quiet} ${y + quiet}h1v1h-1z`;
    }
  }
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" preserveAspectRatio="xMidYMid meet">` +
    `<rect width="${total}" height="${total}" fill="#fff"/>` +
    `<path d="${d}" fill="#000" shape-rendering="crispEdges"/></svg>`
  );
}

function metaLine(p: LabelProduct): string {
  const parts: string[] = [];
  if (p.lengthCm) parts.push(`${p.lengthCm} см`);
  if (p.color) parts.push(p.color);
  if (p.isHair && p.weightGrams && p.weightGrams > 0) parts.push(`${Math.round(p.weightGrams)} г`);
  return parts.join(" · ");
}

function Label({ product, sizeId, svg }: { product: LabelProduct; sizeId: LabelSizeId; svg: string }) {
  const size = LABEL_SIZES[sizeId];
  const pad = size.padMm;
  const qrSide = size.heightMm - pad * 2;
  const meta = metaLine(product);
  return (
    <div
      className="lb-label"
      style={{ width: `${size.widthMm}mm`, height: `${size.heightMm}mm`, padding: `${pad}mm`, gap: `${pad}mm` }}
    >
      <div className="lb-qr" style={{ width: `${qrSide}mm`, height: `${qrSide}mm` }} dangerouslySetInnerHTML={{ __html: svg }} />
      <div className="lb-text">
        <div className="lb-title" style={{ fontSize: `${size.titlePt}pt`, WebkitLineClamp: size.titleLines }}>
          {product.title}
        </div>
        {meta ? (
          <div className="lb-meta" style={{ fontSize: `${size.metaPt}pt` }}>
            {meta}
          </div>
        ) : null}
        <div className="lb-sku" style={{ fontSize: `${size.metaPt}pt` }}>
          №{product.sku}
        </div>
      </div>
    </div>
  );
}

function readSelection(): { ids: string[]; skus: number[]; documentId?: string } {
  const params = new URLSearchParams(window.location.search);
  const documentId = (params.get("doc") || "").trim();
  if (documentId) return { ids: [], skus: [], documentId };
  const skus = (params.get("skus") || "")
    .split(",")
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isSafeInteger(n) && n > 0);
  if (skus.length) return { ids: [], skus };
  if (params.get("from") === "selection") {
    try {
      const saved = JSON.parse(window.localStorage.getItem(WAREHOUSE_LABEL_SELECTION_KEY) || "null") as { ids?: string[] } | null;
      return { ids: Array.isArray(saved?.ids) ? saved!.ids.filter(Boolean) : [], skus: [] };
    } catch {
      return { ids: [], skus: [] };
    }
  }
  return { ids: [], skus: [] };
}

export default function PrintLabelsPage() {
  const [products, setProducts] = useState<LabelProduct[] | null>(null);
  const [copies, setCopies] = useState<Record<string, number>>({});
  const [sizeId, setSizeId] = useState<LabelSizeId>("40x25");
  const [error, setError] = useState("");

  useEffect(() => {
    const saved = window.localStorage.getItem(WAREHOUSE_LABEL_SIZE_KEY) as LabelSizeId | null;
    if (saved && saved in LABEL_SIZES) setSizeId(saved);
    const selection = readSelection();
    if (!selection.ids.length && !selection.skus.length && !selection.documentId) {
      setError("Не вибрано жодної картки. Відкрийте Склад → Каталог товарів, позначте картки й натисніть «Друк етикеток».");
      setProducts([]);
      return;
    }
    void (async () => {
      try {
        const res = await fetch("/api/admin/warehouse/labels", {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(selection),
        });
        const json = (await res.json().catch(() => null)) as {
          ok?: boolean;
          products?: LabelProduct[];
          copies?: Record<string, number> | null;
          error?: string;
        } | null;
        if (!res.ok || !json?.ok) throw new Error(json?.error || `Помилка ${res.status}`);
        const list = json.products || [];
        console.log("[print/labels] Картки для етикеток", list.length);
        setProducts(list);
        // З прийомки — стільки етикеток, скільки штук прийшло; інакше — за залишком
        const fromDoc = json.copies || null;
        setCopies(Object.fromEntries(list.map((p) => [p.id, fromDoc?.[p.id] ?? defaultCopies(p)])));
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
        setProducts([]);
      }
    })();
  }, []);

  const printable = useMemo(() => (products || []).filter((p) => p.sku != null && p.sku > 0), [products]);
  const withoutSku = (products?.length || 0) - printable.length;
  const svgs = useMemo(
    () => Object.fromEntries(printable.map((p) => [p.id, qrSvg(productLabelUrl(p.sku as number))])),
    [printable],
  );
  const totalLabels = printable.reduce((sum, p) => sum + (copies[p.id] || 0), 0);
  const size = LABEL_SIZES[sizeId];

  const changeSize = (next: LabelSizeId) => {
    setSizeId(next);
    window.localStorage.setItem(WAREHOUSE_LABEL_SIZE_KEY, next);
  };

  return (
    <div className="lb-root">
      {/* Розмір сторінки друку = розмір етикетки, без полів */}
      <style>{`@page { size: ${size.widthMm}mm ${size.heightMm}mm; margin: 0; } @media print { html, body { margin: 0 !important; padding: 0 !important; background: #fff !important; } }`}</style>

      <div className="lb-toolbar">
        <b>Етикетки з QR</b>
        <label>
          Розмір:{" "}
          <select value={sizeId} onChange={(e) => changeSize(e.target.value as LabelSizeId)}>
            {Object.entries(LABEL_SIZES).map(([id, s]) => (
              <option key={id} value={id}>
                {s.label}
              </option>
            ))}
          </select>
        </label>
        <span>
          {products ? `${printable.length} карток · ${totalLabels} етикеток` : "Завантаження…"}
        </span>
        <button type="button" className="lb-primary" disabled={totalLabels === 0} onClick={() => window.print()}>
          Друкувати
        </button>
        <span className="lb-hint">
          У вікні друку: принтер етикеток, розмір паперу як у етикетки ({size.label}), масштаб 100%, поля «Немає».
          Кількість під кожною етикеткою: з прийомки — скільки штук прийшло; інакше волосся — 1, товари — скільки на складі.
        </span>
        {withoutSku > 0 ? (
          <span className="lb-warn">
            Карток без номера: {withoutSku} — для них етикетку не друкуємо. Нові картки прийомки отримують номер після проведення.
          </span>
        ) : null}
        {error ? <span className="lb-warn">{error}</span> : null}
      </div>

      <div className="lb-grid">
        {printable.map((p) => {
          const n = copies[p.id] || 0;
          return (
            <div key={p.id} className={`lb-item${n === 0 ? " lb-off" : ""}`}>
              <Label product={p} sizeId={sizeId} svg={svgs[p.id]} />
              <div className="lb-item-ctl">
                <span>Етикеток:</span>
                <input
                  type="number"
                  min={0}
                  max={500}
                  value={n}
                  onChange={(e) => {
                    const v = Math.max(0, Math.min(500, Math.floor(Number(e.target.value) || 0)));
                    setCopies((prev) => ({ ...prev, [p.id]: v }));
                  }}
                />
                {p.isHair ? null : <span style={{ color: "#6b7280" }}>на складі {p.stockTotal}</span>}
              </div>
            </div>
          );
        })}
      </div>

      <div className="lb-print">
        {printable.flatMap((p) =>
          Array.from({ length: copies[p.id] || 0 }, (_, i) => (
            <Label key={`${p.id}-${i}`} product={p} sizeId={sizeId} svg={svgs[p.id]} />
          )),
        )}
      </div>
    </div>
  );
}
