// Вебхук WhatsApp Cloud API (Meta): підтвердження адреси, вхідні повідомлення, статуси доставки.
// Етап 1: журнал у KV і проста відповідь з кнопками — без логіки запису.
// Пишемо лише тим, хто написав першим (відповідь у межах 24-годинного вікна).

import { NextRequest, NextResponse } from "next/server";
import {
  rememberWhatsApp,
  sendWhatsAppButtons,
  sendWhatsAppText,
  whatsappMessageSeen,
  whatsappSignatureCheck,
  whatsappWebhookVerifyToken,
} from "@/lib/whatsapp/cloud";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

/** Код готелю з QR-посилання: wa.me/<номер>?text=...HTL-XXXX */
const HOTEL_CODE_RE = /\bHTL-[A-Z0-9-]{2,30}\b/i;

const BUTTON_BOOK = "book";
const BUTTON_ADMIN = "admin";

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
    console.log("[whatsapp/webhook] Вхідне", { from, type: message.type, id: message.id, hotelCode });
    await rememberWhatsApp({
      at: new Date().toISOString(),
      direction: "incoming",
      waId: from,
      name: names.get(from) ?? null,
      messageId: message.id,
      type: message.type ?? null,
      text: hotelCode ? `${text} {готель: ${hotelCode}}` : text,
    });

    await reply(from, message);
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

/** Етап 1: тестові відповіді, щоб перевірити весь ланцюжок Meta → вебхук → відповідь. */
async function reply(to: string, message: IncomingMessage) {
  const buttonId = message.interactive?.button_reply?.id;

  if (buttonId === BUTTON_BOOK) {
    await sendWhatsAppText(
      to,
      "Онлайн-запис через WhatsApp запрацює найближчим часом.\nOnline booking via WhatsApp is coming soon.",
    );
    return;
  }
  if (buttonId === BUTTON_ADMIN) {
    await sendWhatsAppText(
      to,
      "Адміністратор відповість вам тут найближчим часом.\nOur administrator will reply here shortly.",
    );
    return;
  }
  if (message.type === "image") {
    await sendWhatsAppText(to, "Дякуємо за фото! 📸\nThank you for the photo!");
    return;
  }

  await sendWhatsAppButtons(
    to,
    "Вітаємо в Home Beauty! 👋\nWelcome to Home Beauty!\n\nОберіть, будь ласка / Please choose:",
    [
      { id: BUTTON_BOOK, title: "Записатися / Book" },
      { id: BUTTON_ADMIN, title: "Адмін / Admin" },
    ],
  );
}
