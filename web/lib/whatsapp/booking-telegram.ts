// Сповіщення адмінів у Telegram про заявки з WhatsApp-бота (адміни — у Telegram, клієнти — у WhatsApp).
// Бот і адресати — lib/whatsapp/telegram-relay.ts (окремий бот WHATSAPP_TG_BOT_TOKEN дає відповідати клієнту Reply-єм).

import { downloadWhatsAppMedia } from "@/lib/whatsapp/cloud";
import { saveBookingRequestFromBot } from "@/lib/whatsapp/booking-requests";
import { formatDay, logBookingRequest, type BookingRequest, type BookingState } from "@/lib/whatsapp/booking";
import { offlineSourceForWaId } from "@/lib/lead-sources-offline";
import {
  escapeHtml,
  journalUrl,
  logTelegram,
  messageIds,
  relayBot,
  rememberTgMessages,
  replyButton,
  startHandoff,
  tg,
  waChatUrl,
} from "@/lib/whatsapp/telegram-relay";

type UrlButton = { text: string; url: string } | { text: string; callback_data: string };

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
async function sendToAdmins(
  waId: string,
  text: string,
  photos: Array<{ data: ArrayBuffer; mime: string }>,
  caption: string,
  buttons: UrlButton[] = [],
) {
  const { token, chatIds } = relayBot();
  const delivered: number[] = [];
  const errors: string[] = [];
  if (!token || !chatIds.length) {
    console.error("[whatsapp/booking] Не налаштовано Telegram-адресатів (WHATSAPP_BOOKING_CHAT_IDS / TELEGRAM_ADMIN_CHAT_IDS)");
    return { delivered, errors: ["no telegram target"] };
  }
  for (const chatId of chatIds) {
    try {
      const ids = messageIds(
        await tg(token, "sendMessage", {
          chat_id: chatId,
          text,
          parse_mode: "HTML",
          disable_web_page_preview: true,
          ...(buttons.length ? { reply_markup: { inline_keyboard: buttons.map((b) => [b]) } } : {}),
        }),
      );
      if (photos.length === 1) {
        const fd = new FormData();
        fd.append("chat_id", String(chatId));
        fd.append("caption", caption);
        fd.append("photo", new Blob([photos[0].data], { type: photos[0].mime }), "photo.jpg");
        ids.push(...messageIds(await tg(token, "sendPhoto", fd)));
      } else if (photos.length > 1) {
        const fd = new FormData();
        fd.append("chat_id", String(chatId));
        fd.append(
          "media",
          JSON.stringify(photos.map((_, i) => ({ type: "photo", media: `attach://p${i}`, ...(i === 0 ? { caption } : {}) }))),
        );
        photos.forEach((p, i) => fd.append(`p${i}`, new Blob([p.data], { type: p.mime }), `photo${i}.jpg`));
        ids.push(...messageIds(await tg(token, "sendMediaGroup", fd)));
      }
      // Reply на будь-яке з цих повідомлень (текст заявки чи фото) — відповідь цьому клієнту
      await rememberTgMessages(chatId, ids, waId);
      await logTelegram({ kind: "request", chatId, waId, text: text.slice(0, 500) });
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
  // Сіра заявка в журналі Kresco (план А). Помилка не зупиняє сповіщення в Telegram.
  try {
    await saveBookingRequestFromBot(request);
  } catch (error) {
    console.error("[whatsapp/booking] Не вдалося зберегти заявку для журналу", {
      id: request.id,
      error: error instanceof Error ? error.message : error,
    });
  }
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
    `⚠️ Це заявка, а не запис: у журналі вона сірим блоком у Ірини. Перевірте графік, підтвердіть час клієнту і натисніть «Підтвердити» в заявці.`,
    relayBot().replies
      ? `↩️ Відповісти з Telegram: кнопка нижче або Reply на це повідомлення — клієнт отримає текст з номера бота.`
      : `Відповідати клієнту в WhatsApp англійською.`,
  ]
    .filter((line, i) => !(i === 2 && line === ""))
    .join("\n");
  const greeting =
    `Hi${request.name ? ` ${request.name.split(" ")[0]}` : ""}! This is Home of Beauty 💇‍♀️ ` +
    `About your ${request.service} request for ${formatDay(request.day)}, ${request.time} — `;
  const buttons: UrlButton[] = [
    ...(relayBot().replies ? [replyButton(request.waId)] : []),
    { text: `📅 Журнал на ${request.day.slice(8, 10)}.${request.day.slice(5, 7)}`, url: journalUrl(request.day) },
    { text: "✍️ Написати з WhatsApp салону", url: waChatUrl(request.waId, greeting) },
  ];
  await startHandoff(request.waId, request.name, request.id);
  const result = await sendToAdmins(request.waId, text, photos, `Фото до заявки #${request.id}`, buttons);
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
    relayBot().replies ? `\n↩️ Відповісти з Telegram: кнопка нижче або Reply на це повідомлення.` : "",
  ]
    .filter(Boolean)
    .join("\n");
  await startHandoff(waId, name, null);
  const result = await sendToAdmins(waId, text, [], "", [
    ...(relayBot().replies ? [replyButton(waId)] : []),
    ...(state?.day ? [{ text: `📅 Журнал на ${state.day.slice(8, 10)}.${state.day.slice(5, 7)}`, url: journalUrl(state.day) }] : []),
    { text: "✍️ Написати з WhatsApp салону", url: waChatUrl(waId) },
  ]);
  await logBookingRequest({ kind: "admin-call", waId, name, telegram: result });
}
