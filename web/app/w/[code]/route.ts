// Коротке посилання з QR-етикетки товару: https://p-3-0.vercel.app/w/<номер товару>.
// Публічне, без авторизації: лише редирект у картку товару в адмінці (там уже перевіряється вхід).
// Даних про товар тут не віддаємо.

import { NextRequest, NextResponse } from "next/server";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest, { params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  const sku = /^\d{1,12}$/.test(code) ? code : null;
  const target = new URL(sku ? `/admin/warehouse/p/${sku}` : "/admin/warehouse/catalog", req.nextUrl.origin);
  console.log("[w] Скан етикетки товару", { code, sku });
  const res = NextResponse.redirect(target, 302);
  res.headers.set("Cache-Control", "no-store");
  return res;
}
