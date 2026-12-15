// Офлайн-джерела лідів: QR-коди на флаєрах (готелі, адміністратори, стенди).
// Ланцюжок: QR → коротке посилання /q/<номер> (рахуємо сканування) → wa.me з готовим текстом «… (QR-<номер>)»
// → WhatsApp-бот знаходить код у першому повідомленні й записує, від якого джерела прийшла людина.
// На флаєрі друкується наше посилання, а не номер WhatsApp: після переходу бота на номер салону
// надруковані коди працюють далі — номер міняється лише в змінній WHATSAPP_PUBLIC_NUMBER.

import QRCode from "qrcode";
import { prisma } from "@/lib/prisma";

/** Домен коротких посилань для QR. Змінювати не можна, поки в обігу є надруковані флаєри зі старим. */
export function qrPublicBaseUrl(): string {
  return (process.env.QR_PUBLIC_BASE_URL || "https://go.homeofbeauty.in.ua").trim().replace(/\/+$/, "");
}

/** Номер WhatsApp, куди веде QR (лише цифри). Поки тестовий номер Meta; після переходу — номер салону. */
export function whatsappPublicNumber(): string {
  return (process.env.WHATSAPP_PUBLIC_NUMBER || "15556327144").replace(/\D/g, "");
}

export function qrLink(qrNumber: number): string {
  return `${qrPublicBaseUrl()}/q/${qrNumber}`;
}

/** Готовий текст першого повідомлення. Код QR-<номер> бот шукає в тексті; «I'd like to book» запускає запис. */
export function qrPrefillText(qrNumber: number): string {
  return `Hi! I'd like to book. (QR-${qrNumber})`;
}

export function qrWhatsAppUrl(qrNumber: number): string {
  return `https://wa.me/${whatsappPublicNumber()}?text=${encodeURIComponent(qrPrefillText(qrNumber))}`;
}

const QR_REF_RE = /\bQR-?(\d{1,4})\b/i;

/** Номер QR з тексту повідомлення («QR-7», «qr7»); null, якщо коду немає. */
export function parseQrRef(text: string): number | null {
  const match = (text || "").match(QR_REF_RE);
  if (!match) return null;
  const n = Number(match[1]);
  return Number.isInteger(n) && n > 0 ? n : null;
}

export async function findOfflineSourceByNumber(qrNumber: number) {
  // qrNumber унікальний — findUnique, тип перевіряємо в коді
  const source = await prisma.leadSource.findUnique({ where: { qrNumber } });
  if (!source) {
    console.warn("[qr] Джерело з таким номером QR не знайдено", { qrNumber });
    return null;
  }
  if (source.kind !== "offline") {
    console.warn("[qr] Номер QR належить не офлайн-джерелу", { qrNumber, kind: source.kind, code: source.code });
    return null;
  }
  return source;
}

export async function nextQrNumber(): Promise<number> {
  const max = await prisma.leadSource.aggregate({ _max: { qrNumber: true } });
  return (max._max.qrNumber || 0) + 1;
}

// Прев'ю посилань у месенджерах і пошукові боти — не сканування людиною
const BOT_UA_RE = /bot|crawl|spider|preview|facebookexternalhit|whatsapp|telegram|slack|discord|vercel/i;

/** Сканування QR: кожне відкриття посилання людиною. Помилка запису не зупиняє редирект. */
export async function recordQrScan(sourceCode: string, userAgent: string | null): Promise<void> {
  if (userAgent && BOT_UA_RE.test(userAgent)) {
    console.log("[qr] Пропускаємо прев'ю/бота", { sourceCode, userAgent: userAgent.slice(0, 120) });
    return;
  }
  try {
    await prisma.leadSourceQrEvent.create({
      data: { sourceCode, type: "scan", userAgent: userAgent ? userAgent.slice(0, 300) : null },
    });
  } catch (error) {
    console.warn("[qr] Не вдалося записати сканування", { sourceCode, error: error instanceof Error ? error.message : error });
  }
}

/** Людина написала в WhatsApp з кодом QR-<номер>. Одна подія на номер WhatsApp і джерело (повтори не рахуємо). */
export async function recordQrWhatsApp(qrNumber: number, waId: string): Promise<{ code: string; name: string } | null> {
  const source = await findOfflineSourceByNumber(qrNumber);
  if (!source) {
    console.warn("[qr] Код QR у повідомленні, але такого офлайн-джерела немає", { qrNumber, waId });
    return null;
  }
  try {
    await prisma.leadSourceQrEvent.upsert({
      where: { type_sourceCode_waId: { type: "whatsapp", sourceCode: source.code, waId } },
      create: { type: "whatsapp", sourceCode: source.code, waId },
      update: {},
    });
    console.log("[qr] Лід з QR у WhatsApp", { qrNumber, sourceCode: source.code, waId });
  } catch (error) {
    console.warn("[qr] Не вдалося записати лід з QR", { qrNumber, error: error instanceof Error ? error.message : error });
  }
  return { code: source.code, name: source.name };
}

/** Офлайн-джерело, з якого людина вперше написала в WhatsApp (для заявки адмінам). */
export async function offlineSourceForWaId(waId: string): Promise<{ qrNumber: number | null; name: string } | null> {
  const event = await prisma.leadSourceQrEvent.findFirst({
    where: { type: "whatsapp", waId },
    orderBy: { createdAt: "asc" },
    select: { sourceCode: true },
  });
  if (!event) return null;
  const source = await prisma.leadSource.findUnique({ where: { code: event.sourceCode }, select: { qrNumber: true, name: true } });
  return source ? { qrNumber: source.qrNumber, name: source.name } : null;
}

export type QrEventCounts = { scans: number; chats: number; totalEvents: number };

/** Сканування і перші повідомлення в WhatsApp за місяць (Київ) + усього подій за весь час (для заборони видалення). */
export async function qrEventCounts(monthKey: string): Promise<Map<string, QrEventCounts>> {
  const [y, m] = monthKey.split("-").map(Number);
  // Межі місяця за Києвом: беремо з запасом ±1 день і фільтруємо за київською датою
  const from = new Date(Date.UTC(y, m - 1, 1) - 86_400_000);
  const to = new Date(Date.UTC(y, m, 1) + 86_400_000);
  const [rows, totals] = await Promise.all([
    prisma.leadSourceQrEvent.findMany({
      where: { createdAt: { gte: from, lt: to } },
      select: { sourceCode: true, type: true, createdAt: true },
    }),
    prisma.leadSourceQrEvent.groupBy({ by: ["sourceCode"], _count: { _all: true } }),
  ]);
  const kyivMonth = (d: Date) => d.toLocaleDateString("en-CA", { timeZone: "Europe/Kyiv" }).slice(0, 7);
  const result = new Map<string, QrEventCounts>();
  const get = (code: string) => {
    let row = result.get(code);
    if (!row) {
      row = { scans: 0, chats: 0, totalEvents: 0 };
      result.set(code, row);
    }
    return row;
  };
  for (const row of rows) {
    if (kyivMonth(row.createdAt) !== monthKey) continue;
    if (row.type === "scan") get(row.sourceCode).scans += 1;
    else if (row.type === "whatsapp") get(row.sourceCode).chats += 1;
  }
  for (const total of totals) get(total.sourceCode).totalEvents = total._count._all;
  return result;
}

/**
 * SVG для друку: QR з посиланням /q/<номер> і великим номером у центрі.
 * Корекція помилок H (до 30% коду можна закрити) — білий квадрат з номером займає ~9% площі,
 * решта запасу лишається на неідеальний друк і подряпини. Шрифт — Arial (є на кожному комп'ютері в друкарні).
 */
export function buildQrSvg(qrNumber: number): string {
  const qr = QRCode.create(qrLink(qrNumber), { errorCorrectionLevel: "H" });
  const size = qr.modules.size;
  const quiet = 4; // біле поле навколо коду, у модулях (вимога стандарту)
  const total = size + quiet * 2;
  let modules = "";
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (qr.modules.get(x, y)) modules += `M${x + quiet} ${y + quiet}h1v1h-1z`;
    }
  }
  const digits = String(qrNumber);
  // Білий квадрат по центру; непарна сторона — щоб центр збігся з центральним модулем
  const box = Math.max(7, Math.round(size * 0.3)) | 1;
  const bx = quiet + (size - box) / 2;
  const center = quiet + size / 2;
  const fontSize = box * (digits.length >= 3 ? 0.5 : digits.length === 2 ? 0.66 : 0.78);
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" width="${total * 4}" height="${total * 4}">` +
    `<title>QR ${qrNumber} — ${qrLink(qrNumber)}</title>` +
    `<rect width="${total}" height="${total}" fill="#fff"/>` +
    `<path d="${modules}" fill="#000" shape-rendering="crispEdges"/>` +
    `<rect x="${bx}" y="${bx}" width="${box}" height="${box}" rx="${(box * 0.18).toFixed(2)}" fill="#fff"/>` +
    `<text x="${center}" y="${center}" dy="0.36em" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-weight="700" font-size="${fontSize.toFixed(2)}" fill="#000">${digits}</text>` +
    `</svg>`
  );
}
