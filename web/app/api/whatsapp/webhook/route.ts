// Вебхук WhatsApp Cloud API (Meta): підтвердження адреси, вхідні повідомлення, статуси доставки.
// Етап 2: заявка на запис у 3 кроки (послуга → фото → день і час), сповіщення адмінам у Telegram — lib/whatsapp/booking.ts.
// Пишемо лише тим, хто написав першим (відповідь у межах 24-годинного вікна).

import { NextRequest, NextResponse } from "next/server";
import {
  rememberWhatsApp,
  sendWhatsAppButtons,
  sendWhatsAppList,
  sendWhatsAppText,
  whatsappMessageSeen,
  whatsappSignatureCheck,
  whatsappWebhookVerifyToken,
} from "@/lib/whatsapp/cloud";
import {
  addBookingPhoto,
  clearBookingPhotos,
  getBookingPhotos,
  handleBookingMessage,
  kyivNow,
  loadBookingState,
  saveBookingState,
  type BookingIO,
} from "@/lib/whatsapp/booking";
import { notifyAdminsAboutBooking, notifyAdminsAboutCall } from "@/lib/whatsapp/booking-telegram";
import { forwardClientMessage, loadHandoff, notifyRelayFailure, saveHandoff } from "@/lib/whatsapp/telegram-relay";
import { parseQrRef, recordQrWhatsApp } from "@/lib/lead-sources-offline";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

/** Старий формат коду готелю (HTL-XXXX) — лише позначка в журналі; нові QR мають код QR-<номер> (офлайн-джерела). */
const HOTEL_CODE_RE = /\bHTL-[A-Z0-9-]{2,30}\b/i;

type IncomingMessage = {
  from?: string;
  id?: string;
  timestamp?: string;
  type?: string;
  text?: { body?: string };
  interactive?: {
    type?: string;
    button_reply?: { id?: string; title?: string };
    list_reply?: { id?: string; title?: string };
    nfm_reply?: { response_json?: string };
  };
  button?: { payload?: string; text?: string };
  image?: { id?: string; caption?: string; mime_type?: string };
};

type StatusItem = {
  id?: string;
  status?: string;
  recipient_id?: string;
  errors?: Array<{ code?: number; title?: string; message?: string }>;
};

type ChangeValue = {
  messaging_product?: string;
  metadata?: { phone_number_id?: string; display_phone_number?: string };
  contacts?: Array<{ wa_id?: string; profile?: { name?: string } }>;
  messages?: IncomingMessage[];
  statuses?: StatusItem[];
};

export async function GET(req: NextRequest) {
  const mode = req.nextUrl.searchParams.get("hub.mode");
  const token = req.nextUrl.searchParams.get("hub.verify_token");
  const challenge = req.nextUrl.searchParams.get("hub.challenge");
  const expected = whatsappWebhookVerifyToken();

  if (mode === "subscribe" && expected && token === expected && challenge) {
    console.log("[whatsapp/webhook] Meta підтвердила адресу");
    return new NextResponse(challenge, { status: 200, headers: { "Content-Type": "text/plain" } });
  }

  console.warn("[whatsapp/webhook] Підтвердження адреси не зійшлося", {
    mode,
    hasToken: Boolean(token),
    hasExpected: Boolean(expected),
  });
  return new NextResponse("Forbidden", { status: 403 });
}

export async function POST(req: NextRequest) {
  const raw = await req.text();

  const signature = whatsappSignatureCheck(raw, req.headers.get("x-hub-signature-256"));
  if (signature === "bad") {
    console.warn("[whatsapp/webhook] Підпис Meta не зійшовся");
    return NextResponse.json({ ok: false }, { status: 403 });
  }
  if (signature === "no-secret") {
    if (process.env.NODE_ENV === "production") {
      console.error("[whatsapp/webhook] WHATSAPP_APP_SECRET не задано — запит відхилено");
      return NextResponse.json({ ok: false }, { status: 403 });
    }
    console.warn("[whatsapp/webhook] Локально без WHATSAPP_APP_SECRET — підпис не перевіряємо");
  }

  let body: { object?: string; entry?: Array<{ changes?: Array<{ field?: string; value?: ChangeValue }> }> } = {};
  try {
    body = raw ? JSON.parse(raw) : {};
  } catch {
    console.warn("[whatsapp/webhook] Тіло запиту не JSON", raw.slice(0, 200));
    return NextResponse.json({ ok: true });
  }

  if (body.object !== "whatsapp_business_account") {
    console.warn("[whatsapp/webhook] Невідомий object", body.object);
    return NextResponse.json({ ok: true });
  }

  for (const entry of body.entry ?? []) {
    for (const change of entry.changes ?? []) {
      if (change.field !== "messages" || !change.value) {
        console.log("[whatsapp/webhook] Пропускаємо поле", change.field);
        continue;
      }
      try {
        await handleChange(change.value);
      } catch (error) {
        // Meta повторює запит при не-200, тому помилку лише логуємо.
        console.error("[whatsapp/webhook] Помилка обробки", error instanceof Error ? error.stack : error);
        await rememberWhatsApp({
          at: new Date().toISOString(),
          direction: "error",
          waId: null,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }

  return NextResponse.json({ ok: true });
}

async function handleChange(value: ChangeValue) {
  const names = new Map<string, string>();
  for (const contact of value.contacts ?? []) {
    if (contact.wa_id && contact.profile?.name) names.set(contact.wa_id, contact.profile.name);
  }

  for (const status of value.statuses ?? []) {
    const error = status.errors?.map((e) => `${e.code ?? ""} ${e.title ?? e.message ?? ""}`.trim()).join("; ") || null;
    if (error) console.warn("[whatsapp/webhook] Статус з помилкою", { id: status.id, status: status.status, error });
    await rememberWhatsApp({
      at: new Date().toISOString(),
      direction: "status",
      waId: status.recipient_id ?? null,
      messageId: status.id ?? null,
      type: "status",
      status: status.status ?? null,
      error,
    });
    // Не доставлено повідомлення, яке адмін надіслав з Telegram, — кажемо адміну
    if (status.status === "failed" && status.id) await notifyRelayFailure(status.id, status.recipient_id ?? null, error);
  }

  for (const message of value.messages ?? []) {
    const from = message.from;
    if (!from || !message.id) {
      console.warn("[whatsapp/webhook] Повідомлення без from/id", { type: message.type });
      continue;
    }
    if (await whatsappMessageSeen(message.id)) {
      console.log("[whatsapp/webhook] Дубль повідомлення, пропускаємо", message.id);
      continue;
    }

    const text = incomingText(message);
    const hotelCode = text.match(HOTEL_CODE_RE)?.[0]?.toUpperCase() ?? null;
    // QR з флаєра: «… (QR-7)» → офлайн-джерело №7 (одна подія на номер WhatsApp)
    const qrNumber = message.type === "text" ? parseQrRef(text) : null;
    const qrSource = qrNumber ? await recordQrWhatsApp(qrNumber, from) : null;
    console.log("[whatsapp/webhook] Вхідне", { from, type: message.type, id: message.id, hotelCode, qrNumber });
    await rememberWhatsApp({
      at: new Date().toISOString(),
      direction: "incoming",
      waId: from,
      name: names.get(from) ?? null,
      messageId: message.id,
      type: message.type ?? null,
      mediaId: message.type === "image" ? message.image?.id ?? null : null,
      text: qrSource
        ? `${text} {QR ${qrNumber}: ${qrSource.name}}`
        : hotelCode
          ? `${text} {готель: ${hotelCode}}`
          : text,
    });

    await reply(from, names.get(from) ?? null, message);
  }
}

/** Текст для журналу з будь-якого типу повідомлення. */
function incomingText(message: IncomingMessage): string {
  switch (message.type) {
    case "text":
      return message.text?.body ?? "";
    case "interactive":
      return (
        message.interactive?.button_reply?.title ??
        message.interactive?.list_reply?.title ??
        (message.interactive?.nfm_reply ? "[відповідь форми]" : `[interactive ${message.interactive?.type ?? ""}]`)
      );
    case "button":
      return message.button?.text ?? message.button?.payload ?? "[кнопка]";
    case "image":
      return `[фото]${message.image?.caption ? ` ${message.image.caption}` : ""}`;
    default:
      return `[${message.type ?? "невідомий тип"}]`;
  }
}

/** Слова, якими клієнт посеред живої розмови повертається до меню бота. */
const MENU_RE = /^(menu|start|book|меню|старт|записатися)[.!]?$/i;
const BOOK_PHRASE_RE = /\bi'?d like to book\b/i;

/** Відповідь клієнту: жива розмова з адміном (пересилання в Telegram) або сценарій заявки на запис. */
async function reply(to: string, name: string | null, message: IncomingMessage) {
  const handoff = await loadHandoff(to);
  if (handoff) {
    const text = message.type === "text" ? (message.text?.body ?? "").trim() : "";
    const backToBot = message.type === "interactive" || MENU_RE.test(text) || BOOK_PHRASE_RE.test(text);
    if (!backToBot) {
      console.log("[whatsapp/webhook] Жива розмова — пересилаємо адмінам у Telegram", { from: to, type: message.type });
      await forwardClientMessage(handoff, {
        type: message.type,
        text: incomingText(message),
        imageId: message.type === "image" ? message.image?.id ?? null : null,
        caption: message.image?.caption ?? null,
      });
      return;
    }
    console.log("[whatsapp/webhook] Клієнт повернувся до бота — завершуємо живу розмову", { from: to });
    await saveHandoff(to, null);
  }

  const io: BookingIO = {
    sendText: (body) => sendWhatsAppText(to, body),
    sendButtons: (body, buttons) => sendWhatsAppButtons(to, body, buttons),
    sendList: (body, buttonText, rows) => sendWhatsAppList(to, body, buttonText, rows),
    loadState: () => loadBookingState(to),
    saveState: (state) => saveBookingState(to, state),
    addPhoto: (mediaId) => addBookingPhoto(to, mediaId),
    getPhotos: () => getBookingPhotos(to),
    clearPhotos: () => clearBookingPhotos(to),
    notifyAdmins: (request) => notifyAdminsAboutBooking(request),
    notifyAdminCall: (waId, clientName, state) => notifyAdminsAboutCall(waId, clientName, state),
    now: kyivNow,
  };
  const request = await handleBookingMessage(io, to, name, {
    type: message.type,
    text: message.type === "text" ? message.text?.body : undefined,
    buttonId: message.interactive?.button_reply?.id ?? null,
    listId: message.interactive?.list_reply?.id ?? null,
    imageId: message.type === "image" ? message.image?.id ?? null : null,
  });
  if (request) console.log("[whatsapp/webhook] Заявку на запис підтверджено", { id: request.id, service: request.service });
}
