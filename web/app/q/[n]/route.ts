// Коротке посилання з QR на флаєрі: https://go.homeofbeauty.in.ua/q/<номер>.
// Рахує сканування офлайн-джерела і відкриває WhatsApp з готовим текстом «… (QR-<номер>)».
// Публічне, без авторизації: лише редирект. Невідомий номер теж веде в WhatsApp (без коду), щоб клієнт не загубився.

import { NextRequest, NextResponse } from "next/server";
import {
  findOfflineSourceByNumber,
  qrWhatsAppUrl,
  recordQrScan,
  whatsappPublicNumber,
} from "@/lib/lead-sources-offline";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(req: NextRequest, { params }: { params: Promise<{ n: string }> }) {
  const { n } = await params;
  const qrNumber = /^\d{1,4}$/.test(n) ? Number(n) : null;
  const source = qrNumber ? await findOfflineSourceByNumber(qrNumber) : null;
  if (!qrNumber || !source) {
    console.warn("[qr] Невідомий номер QR — ведемо в WhatsApp без коду", { n });
    return NextResponse.redirect(`https://wa.me/${whatsappPublicNumber()}`, 302);
  }
  await recordQrScan(source.code, req.headers.get("user-agent"));
  console.log("[qr] Сканування", { qrNumber, sourceCode: source.code });
  const res = NextResponse.redirect(qrWhatsAppUrl(qrNumber), 302);
  res.headers.set("Cache-Control", "no-store");
  return res;
}
