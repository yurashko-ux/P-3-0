// Заявки на запис з WhatsApp-бота (план А).
// Бот лише зберігає заявку — у журналі вона сірий блок у колонці Ірини: не блокує час,
// не дублюється в Altegio, не потрапляє у фінзвіт і дашборд (окрема таблиця, не SalonAppointment).
// Адміністратор відкриває заявку → форма запису з даними заявки → «Підтвердити» створює звичайний запис.

import { prisma } from "@/lib/prisma";
import { getDirectClient, saveDirectClient } from "@/lib/direct-store";
import { normalizePhone } from "@/lib/binotel/normalize-phone";
import type { DirectClient } from "@/lib/direct-types";
import type { BookingRequest as BotRequest } from "@/lib/whatsapp/booking";

/** Майстер для всіх заявок бота — Ірина (Altegio staff id). Рішення власника 18–20.12.2026. */
export const BOOKING_REQUEST_STAFF_ID = 3156297;

/** Орієнтовна тривалість сірого блоку за послугою бота (адміністратор уточнює під час підтвердження). */
const SERVICE_MINUTES: Array<[RegExp, number]> = [
  [/airtouch|balayage|correction/i, 360],
  [/extension/i, 300],
  [/keratin|restoration/i, 180],
  [/toning|root/i, 120],
  [/haircut|styling/i, 60],
  [/consultation/i, 30],
];

function minutesForOne(service: string): number {
  return SERVICE_MINUTES.find(([re]) => re.test(service))?.[1] ?? 120;
}

/** Кілька послуг бот пише через « + » — тривалість сумуємо, але не довше робочого дня салону (10 год). */
function minutesForService(service: string): number {
  const parts = service.split(" + ").map((x) => x.trim()).filter(Boolean);
  const total = (parts.length ? parts : [service]).reduce((sum, part) => sum + minutesForOne(part), 0);
  return Math.min(total, 600);
}

/** "2026-12-27" + "12:30" (Київ) → момент часу. */
function kyivWallClockToDate(day: string, time: string): Date {
  const [y, m, d] = day.split("-").map(Number);
  const [hh, mm] = time.split(":").map(Number);
  const utcGuess = Date.UTC(y, m - 1, d, hh, mm);
  const fmt = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Europe/Kyiv",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  const want = `${day} ${time}`;
  for (const shiftMin of [120, 180, 0, 240]) {
    const candidate = new Date(utcGuess - shiftMin * 60_000);
    if (fmt.format(candidate).replace(",", "") === want) return candidate;
  }
  return new Date(utcGuess - 120 * 60_000);
}

/** Зберігає заявку бота. Помилка тут не повинна зупиняти сповіщення в Telegram — викликати в try. */
export async function saveBookingRequestFromBot(request: BotRequest): Promise<void> {
  const qr = await prisma.leadSourceQrEvent.findFirst({
    where: { type: "whatsapp", waId: request.waId },
    orderBy: { createdAt: "asc" },
    select: { sourceCode: true },
  });
  const data = {
    waId: request.waId,
    clientName: request.name,
    service: request.service,
    kyivDay: request.day,
    time: request.time,
    datetime: kyivWallClockToDate(request.day, request.time),
    seanceLength: minutesForService(request.service) * 60,
    photoCount: request.photos.length,
    altegioStaffId: BOOKING_REQUEST_STAFF_ID,
    leadSourceCode: qr?.sourceCode ?? null,
  };
  await prisma.bookingRequest.upsert({
    where: { botRequestId: request.id },
    create: { botRequestId: request.id, ...data },
    update: data,
  });
  console.log("[whatsapp/booking-requests] Заявку збережено для журналу", {
    id: request.id,
    day: request.day,
    time: request.time,
    source: data.leadSourceCode,
  });
}

/** Рядки для денної сітки журналу — у форматі запису, статус "request". */
export async function listBookingRequestsForDay(day: string) {
  const rows = await prisma.bookingRequest.findMany({
    where: { kyivDay: day, status: "new" },
    orderBy: { datetime: "asc" },
  });
  return rows.map((r) => ({
    id: `request:${r.id}`,
    requestId: r.id,
    datetime: r.datetime.toISOString(),
    seanceLength: r.seanceLength,
    attendance: 0,
    comment: requestComment(r),
    status: "request",
    syncError: null,
    masterId: null,
    altegioStaffId: r.altegioStaffId ?? BOOKING_REQUEST_STAFF_ID,
    altegioRecordId: null,
    staffName: null,
    clientName: r.clientName || `+${r.waId}`,
    clientPhone: `+${r.waId}`,
    lines: [{ serviceId: null, title: `Заявка · ${r.service}` }],
    checkout: null,
    directClient: null,
  }));
}

type RequestRow = {
  service: string;
  photoCount: number;
  waId: string;
  botRequestId: string;
};

function requestComment(r: RequestRow): string {
  return [
    `Заявка з WhatsApp-бота #${r.botRequestId}: ${r.service}`,
    r.photoCount ? `фото: ${r.photoCount} (у Telegram)` : "фото не надіслано",
    `WhatsApp: +${r.waId}`,
  ].join(" · ");
}

/** Картка клієнта для заявки: шукаємо за телефоном, інакше створюємо ліда (WhatsApp, без Instagram). */
async function ensureDirectClientForWaId(waId: string, name: string | null): Promise<DirectClient> {
  const phoneNorm = normalizePhone(waId);
  const tail = phoneNorm.slice(-9);
  if (tail.length === 9) {
    const candidates = await prisma.directClient.findMany({
      where: { phone: { contains: tail } },
      select: { id: true, phone: true },
      take: 20,
    });
    const hit = candidates.find((c) => normalizePhone(c.phone) === phoneNorm);
    if (hit) {
      const existing = await getDirectClient(hit.id);
      if (existing) return existing;
    }
  }
  const parts = (name || "").trim().split(/\s+/).filter(Boolean);
  const now = new Date().toISOString();
  const client: DirectClient = {
    id: `direct_${Date.now()}_${Math.random().toString(36).slice(2, 11)}`,
    // Плейсхолдер, як у інших клієнтів без Instagram (no_instagram_…)
    instagramUsername: `no_instagram_wa${phoneNorm || waId}`,
    firstName: parts[0] || undefined,
    lastName: parts.slice(1).join(" ") || undefined,
    phone: phoneNorm || waId,
    source: "other",
    state: "message" as DirectClient["state"],
    firstContactDate: now,
    statusId: "lead",
    visitedSalon: false,
    signedUpForPaidService: false,
    createdAt: now,
    updatedAt: now,
  };
  await saveDirectClient(client, "whatsapp-booking-request", { source: "whatsapp-bot" }, { touchUpdatedAt: false });
  console.log("[whatsapp/booking-requests] Створено картку клієнта з WhatsApp", { id: client.id, waId });
  return client;
}

/** Дані для форми запису («Підтвердити»): клієнт (знайдений або створений), майстер, час, коментар. */
export async function openBookingRequest(id: string) {
  const r = await prisma.bookingRequest.findUnique({ where: { id } });
  if (!r) throw new Error("Заявку не знайдено");
  if (r.status !== "new") throw new Error("Заявку вже оброблено");
  const client = await ensureDirectClientForWaId(r.waId, r.clientName);
  if (r.directClientId !== client.id) {
    await prisma.bookingRequest.update({ where: { id }, data: { directClientId: client.id } });
  }
  return {
    request: {
      id: r.id,
      botRequestId: r.botRequestId,
      service: r.service,
      kyivDay: r.kyivDay,
      time: r.time,
      seanceLength: r.seanceLength,
      altegioStaffId: r.altegioStaffId ?? BOOKING_REQUEST_STAFF_ID,
      comment: requestComment(r),
    },
    client: {
      id: client.id,
      label:
        [client.lastName, client.firstName].filter(Boolean).join(" ") || r.clientName || `+${r.waId}`,
      phone: client.phone || `+${r.waId}`,
      instagram: client.instagramUsername || null,
      altegioClientId: client.altegioClientId ?? null,
      spent: client.spent ?? null,
      visits: client.visits ?? null,
    },
  };
}

/** Після створення запису з форми — заявка стає підтвердженою. */
export async function markBookingRequestConfirmed(id: string, appointmentId: string, actor: string) {
  await prisma.bookingRequest.updateMany({
    where: { id, status: "new" },
    data: { status: "confirmed", appointmentId, handledBy: actor, handledAt: new Date() },
  });
  console.log("[whatsapp/booking-requests] Заявку підтверджено", { id, appointmentId, actor });
}

export async function cancelBookingRequest(id: string, actor: string) {
  const res = await prisma.bookingRequest.updateMany({
    where: { id, status: "new" },
    data: { status: "cancelled", handledBy: actor, handledAt: new Date() },
  });
  if (res.count === 0) throw new Error("Заявку не знайдено або вже оброблено");
  console.log("[whatsapp/booking-requests] Заявку скасовано", { id, actor });
}
