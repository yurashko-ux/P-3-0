"use client";

// Картка товару за номером — сюди веде скан QR-етикетки (/w/<номер> → /admin/warehouse/p/<номер>).
// Показує дані картки й залишки по складах; звідси ж друкується етикетка.

import { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import Link from "next/link";
import { Banner, cardClass, tintButtonClass } from "../../_components/warehouse-ui";

type ProductCard = {
  id: string;
  sku: number | null;
  title: string;
  isHair: boolean;
  isActive: boolean;
  lengthCm: number | null;
  color: string | null;
  weightGrams: number | null;
  unit: string;
  salePrice: number;
  costPerUnit: number;
  costUsd: number;
  groupTitle: string | null;
  stocks: Array<{ storageId: string; storageTitle: string; quantity: number }>;
  stockTotal: number;
};

function money(value: number): string {
  return new Intl.NumberFormat("uk-UA", { maximumFractionDigits: 0 }).format(Math.round(value || 0));
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[130px_1fr] gap-2 border-t border-gray-100 py-1.5 text-sm first:border-t-0">
      <span className="text-gray-500">{label}</span>
      <span className="text-gray-900">{children}</span>
    </div>
  );
}

export default function WarehouseProductCardPage() {
  const params = useParams<{ sku: string }>();
  const sku = Number(params?.sku);
  const [product, setProduct] = useState<ProductCard | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!Number.isSafeInteger(sku) || sku <= 0) {
      setError("Невірний номер товару");
      setLoading(false);
      return;
    }
    void (async () => {
      try {
        const res = await fetch("/api/admin/warehouse/labels", {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ skus: [sku] }),
        });
        const json = (await res.json().catch(() => null)) as { ok?: boolean; products?: ProductCard[]; error?: string } | null;
        if (!res.ok || !json?.ok) throw new Error(json?.error || `Помилка ${res.status}`);
        const found = (json.products || [])[0] || null;
        if (!found) setError(`Товар №${sku} не знайдено`);
        setProduct(found);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setLoading(false);
      }
    })();
  }, [sku]);

  return (
    <main className="mx-auto max-w-xl space-y-3 p-3">
      <Link href="/admin/warehouse/catalog" className="text-xs text-blue-700 hover:underline">
        ← Каталог товарів
      </Link>
      {loading && <p className="py-6 text-center text-sm text-gray-500">Завантаження…</p>}
      {error && <Banner tone="error">{error}</Banner>}
      {product && (
        <>
          <div className={`${cardClass} p-3`}>
            <div className="mb-2 flex items-start justify-between gap-2">
              <div>
                <h2 className="text-lg font-semibold leading-tight">{product.title}</h2>
                <p className="text-xs text-gray-500">
                  №{product.sku}
                  {product.groupTitle ? ` · ${product.groupTitle}` : ""}
                  {product.isHair ? " · волосся" : ""}
                </p>
              </div>
              {product.sku ? (
                <a
                  className={tintButtonClass()}
                  style={{ background: "#e8f5e9" }}
                  href={`/print/labels?skus=${product.sku}`}
                  target="_blank"
                  rel="noreferrer"
                >
                  Друк етикетки
                </a>
              ) : null}
            </div>
            {!product.isActive && <Banner tone="warning">Картка прихована (немає залишку або вимкнена).</Banner>}
            {product.lengthCm ? <Row label="Довжина">{product.lengthCm} см</Row> : null}
            {product.color ? <Row label="Колір">{product.color}</Row> : null}
            {product.weightGrams ? <Row label="Вага">{product.weightGrams} г</Row> : null}
            <Row label="Ціна продажу">{product.salePrice > 0 ? `${money(product.salePrice)} грн` : "—"}</Row>
            <Row label="Собівартість">
              {product.isHair && product.costUsd > 0
                ? `$${product.costUsd.toFixed(2)}`
                : product.costPerUnit > 0
                  ? `${money(product.costPerUnit)} грн`
                  : "—"}
            </Row>
          </div>

          <div className={`${cardClass} p-3`}>
            <h3 className="mb-1 text-sm font-semibold">Залишок: {product.stockTotal.toLocaleString("uk-UA")} {product.unit}</h3>
            {product.stocks.length === 0 ? (
              <p className="text-sm text-gray-500">На складах немає.</p>
            ) : (
              product.stocks.map((s) => (
                <Row key={s.storageId} label={s.storageTitle}>
                  {s.quantity.toLocaleString("uk-UA")} {product.unit}
                </Row>
              ))
            )}
          </div>
        </>
      )}
    </main>
  );
}
