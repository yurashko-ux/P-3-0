// Сповіщення адмінів у Telegram про заявки з WhatsApp-бота (адміни — у Telegram, клієнти — у WhatsApp).
// Адресати: WHATSAPP_BOOKING_CHAT_IDS (через кому) або TELEGRAM_ADMIN_CHAT_IDS; бот — TELEGRAM_BOT_TOKEN.

import { TELEGRAM_ENV } from "@/lib/telegram/env";
import { downloadWhatsAppMedia } from "@/lib/whatsapp/cloud";
import { formatDay, logBookingRequest, type BookingRequest, type BookingState } from "@/lib/whatsapp/booking";
import { offlineSourceForWaId } from "@/lib/lead-sources-offline";

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function target(): { token: string; chatIds: number[] } {
  const fromEnv = (process.env.WHATSAPP_BOOKING_CHAT_IDS || "")
    .split(",")
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isFinite(n) && n !== 0);
  return { token: TELEGRAM_ENV.BOT_TOKEN, chatIds: fromEnv.length ? fromEnv : TELEGRAM_ENV.ADMIN_CHAT_IDS };
}

async function tg(token: string, method: string, body: FormData | Record<string, unknown>) {
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: "POST",
    ...(body instanceof FormData
      ? { body }
      : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(20_000),
  });
  const json = (await res.json().catch(() => ({}))) as { ok?: boolean; description?: string };
  if (!json.ok) throw new Error(`Telegram ${method}: ${json.description || res.status}`);
}

const clientLine = (waId: string, name: string | null) =>
  `👤 ${name ? `<b>${escapeHtml(name)}</b> · ` : ""}+${escapeHtml(waId)}`;

/** Рядок «Джерело» для клієнтів, що прийшли з QR на флаєрі (офлайн-джерело). */
async function sourceLine(waId: string): Promise<string> {
  try {
    const source = await offlineSourceForWaId(waId);
    if (!source) return "";
    return `📍 <b>Джерело:</b> QR №${source.qrNumber ?? "?"} — ${escapeHtml(source.name)}`;
  } catch (error) {
    console.warn("[whatsapp/booking] Не вдалося визначити офлайн-джерело", { waId, error: error instanceof Error ? error.message : error });
    return "";
  }
}

/** Текст і фото — кожному адміну; результат (кому дійшло) — у журнал заявок у KV. */
async function sendToAdmins(text: string, photos: Array<{ data: ArrayBuffer; mime: string }>, caption: string) {
  const { token, chatIds } = target();
  const delivered: number[] = [];
  const errors: string[] = [];
  if (!token || !chatIds.length) {
    console.error("[whatsapp/booking] Не налаштовано Telegram-адресатів (WHATSAPP_BOOKING_CHAT_IDS / TELEGRAM_ADMIN_CHAT_IDS)");
    return { delivered, errors: ["no telegram target"] };
  }
  for (const chatId of chatIds) {
    try {
      await tg(token, "sendMessage", { chat_id: chatId, text, parse_mode: "HTML", disable_web_page_preview: true });
      if (photos.length === 1) {
        const fd = new FormData();
        fd.append("chat_id", String(chatId));
        fd.append("caption", caption);
        fd.append("photo", new Blob([photos[0].data], { type: photos[0].mime }), "photo.jpg");
        await tg(token, "sendPhoto", fd);
      } else if (photos.length > 1) {
        const fd = new FormData();
        fd.append("chat_id", String(chatId));
        fd.append(
          "media",
          JSON.stringify(photos.map((_, i) => ({ type: "photo", media: `attach://p${i}`, ...(i === 0 ? { caption } : {}) }))),
        );
        photos.forEach((p, i) => fd.append(`p${i}`, new Blob([p.data], { type: p.mime }), `photo${i}.jpg`));
        await tg(token, "sendMediaGroup", fd);
      }
      delivered.push(chatId);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error("[whatsapp/booking] Не вдалося надіслати адміну в Telegram", { chatId, message });
      errors.push(`${chatId}: ${message}`);
    }
  }
  return { delivered, errors };
}

export async function notifyAdminsAboutBooking(request: BookingRequest): Promise<void> {
  const photos = (await Promise.all(request.photos.map((id) => downloadWhatsAppMedia(id)))).filter(
    (p): p is { data: ArrayBuffer; mime: string } => Boolean(p),
  );
  const text = [
    `💬 <b>Заявка з WhatsApp</b> #${request.id}`,
    clientLine(request.waId, request.name),
    await sourceLine(request.waId),
    ``,
    `💇 <b>Послуга:</b> ${escapeHtml(request.service)}`,
    `🗓 <b>Бажаний час:</b> ${escapeHtml(formatDay(request.day))}, ${request.time}`,
    request.photos.length
      ? `📷 Фото: ${photos.length}${photos.length < request.photos.length ? ` (не вдалося завантажити: ${request.photos.length - photos.length})` : ""}`
      : `📷 Фото: клієнт пропустив — попросіть фото в чаті перед підтвердженням`,
    ``,
    `Клієнт пише з WhatsApp — відповідати англійською, якщо писав англійською.`,
    `⚠️ Це заявка, а не запис: підтвердіть час клієнту і внесіть запис у журнал.`,
  ]
    .filter((line, i) => !(i === 2 && line === ""))
    .join("\n");
  const result = await sendToAdmins(text, photos, `Фото до заявки #${request.id}`);
  console.log("[whatsapp/booking] Заявку надіслано адмінам", { id: request.id, ...result });
  await logBookingRequest({ kind: "request", ...request, telegram: result });
}

export async function notifyAdminsAboutCall(waId: string, name: string | null, state: BookingState | null): Promise<void> {
  const text = [
    `🙋 <b>Клієнт у WhatsApp кличе адміністратора</b>`,
    clientLine(waId, name),
    await sourceLine(waId),
    state?.service ? `💇 Цікавиться: ${escapeHtml(state.service)}` : "",
    state?.day ? `🗓 Обирав: ${escapeHtml(formatDay(state.day))}${state.time ? `, ${state.time}` : ""}` : "",
  ]
    .filter(Boolean)
    .join("\n");
  const result = await sendToAdmins(text, [], "");
  await logBookingRequest({ kind: "admin-call", waId, name, telegram: result });
}
