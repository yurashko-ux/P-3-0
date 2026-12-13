// WhatsApp Cloud API (Meta): конфіг, перевірка вебхука, відправка повідомлень і журнал у KV.
// Токен і App Secret у логи та у відповіді клієнту не потрапляють.
// Бот пише лише тим, хто написав першим (24-годинне вікно) — ініціативних розсилок тут немає.

import { createHmac, timingSafeEqual } from "crypto";
import { kvRead, kvWrite } from "@/lib/kv";

export const WHATSAPP_WEBHOOK_PATH = "/api/whatsapp/webhook";
export const WHATSAPP_WEBHOOK_URL = `https://p-3-0.vercel.app${WHATSAPP_WEBHOOK_PATH}`;
export const WHATSAPP_LOG_KEY = "whatsapp:log";
const LOG_LIMIT = 200;
const SEEN_IDS_KEY = "whatsapp:seen-message-ids";
const SEEN_IDS_LIMIT = 300;
const GRAPH = "https://graph.facebook.com/v21.0";

/** Тестовий номер Meta (+1 555 632-7144); після переходу на номер салону — змінна WHATSAPP_PHONE_NUMBER_ID. */
const DEFAULT_PHONE_NUMBER_ID = "1509634955563244";

export function whatsappPhoneNumberId(): string {
  return (process.env.WHATSAPP_PHONE_NUMBER_ID || DEFAULT_PHONE_NUMBER_ID).trim();
}

function whatsappAccessToken(): string {
  return (process.env.WHATSAPP_ACCESS_TOKEN || "").trim();
}

function whatsappAppSecret(): string {
  return (process.env.WHATSAPP_APP_SECRET || "").trim();
}

/** Verify token для підтвердження адреси в Meta: явна змінна або похідна від CRON_SECRET. */
export function whatsappWebhookVerifyToken(): string {
  const explicit = (process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN || "").trim();
  if (explicit) return explicit;
  const secret = (process.env.CRON_SECRET || "").trim();
  if (!secret) return "";
  return createHmac("sha256", secret).update("whatsapp-webhook-verify").digest("hex").slice(0, 32);
}

export type SignatureCheck = "ok" | "bad" | "no-secret";

/** Перевірка X-Hub-Signature-256 (HMAC тіла запиту ключем App Secret). */
export function whatsappSignatureCheck(rawBody: string, header: string | null): SignatureCheck {
  const secret = whatsappAppSecret();
  if (!secret) return "no-secret";
  if (!header) return "bad";
  const expected = `sha256=${createHmac("sha256", secret).update(rawBody).digest("hex")}`;
  const left = Buffer.from(header);
  const right = Buffer.from(expected);
  if (left.length !== right.length) return "bad";
  return timingSafeEqual(left, right) ? "ok" : "bad";
}

/** Прибирає з тексту помилки Meta все, що схоже на токен. */
function sanitize(text: string): string {
  return text.replace(/access_token=[^&\s"]+/gi, "access_token=***").replace(/EAA[A-Za-z0-9]{20,}/g, "EAA***");
}

export type WhatsAppLogEntry = {
  at: string;
  direction: "incoming" | "outgoing" | "status" | "error";
  /** Номер клієнта (wa_id), без «+». */
  waId: string | null;
  name?: string | null;
  messageId?: string | null;
  /** text | interactive | button | image | ... | status */
  type?: string | null;
  text?: string | null;
  status?: string | null;
  error?: string | null;
};

export async function rememberWhatsApp(entry: WhatsAppLogEntry): Promise<void> {
  try {
    await kvWrite.lpush(WHATSAPP_LOG_KEY, JSON.stringify(entry));
    await kvWrite.ltrim(WHATSAPP_LOG_KEY, 0, LOG_LIMIT - 1);
  } catch (error) {
    console.error("[whatsapp] Не вдалося записати журнал у KV", error instanceof Error ? error.message : error);
  }
}

/**
 * Meta може надіслати те саме повідомлення повторно (ретраї вебхука).
 * Повертає true, якщо id уже бачили; інакше запам'ятовує його.
 */
export async function whatsappMessageSeen(messageId: string): Promise<boolean> {
  try {
    const rows = await kvRead.lrange(SEEN_IDS_KEY, 0, SEEN_IDS_LIMIT - 1);
    if (rows.some((row) => row === messageId || (typeof row === "string" && row.includes(messageId)))) return true;
    await kvWrite.lpush(SEEN_IDS_KEY, messageId);
    await kvWrite.ltrim(SEEN_IDS_KEY, 0, SEEN_IDS_LIMIT - 1);
  } catch (error) {
    console.error("[whatsapp] Перевірка дублів у KV не вдалася", error instanceof Error ? error.message : error);
  }
  return false;
}

export type WhatsAppSendResult = { ok: true; messageId: string | null } | { ok: false; error: string };

/** Довільне тіло повідомлення Cloud API (без messaging_product і to — їх додаємо тут). */
type OutgoingPayload =
  | { type: "text"; text: { body: string; preview_url?: boolean } }
  | { type: "interactive"; interactive: Record<string, unknown> };

async function sendWhatsAppPayload(to: string, payload: OutgoingPayload, logText: string): Promise<WhatsAppSendResult> {
  const token = whatsappAccessToken();
  if (!token) {
    console.error("[whatsapp] WHATSAPP_ACCESS_TOKEN не задано — відповідь не надіслано");
    await rememberWhatsApp({ at: new Date().toISOString(), direction: "error", waId: to, text: logText, error: "Немає WHATSAPP_ACCESS_TOKEN" });
    return { ok: false, error: "Немає WHATSAPP_ACCESS_TOKEN" };
  }

  let response: Response;
  try {
    response = await fetch(`${GRAPH}/${whatsappPhoneNumberId()}/messages`, {
      method: "POST",
      cache: "no-store",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ messaging_product: "whatsapp", recipient_type: "individual", to, ...payload }),
      signal: AbortSignal.timeout(12_000),
    });
  } catch (error) {
    const message = sanitize(error instanceof Error ? error.message : String(error));
    console.error("[whatsapp] Мережева помилка при відправці", { to, message });
    await rememberWhatsApp({ at: new Date().toISOString(), direction: "error", waId: to, text: logText, error: message });
    return { ok: false, error: message };
  }

  const raw = await response.text();
  let data: { messages?: Array<{ id?: string }>; error?: { message?: string; code?: number } } = {};
  try {
    data = raw ? JSON.parse(raw) : {};
  } catch {
    data = {};
  }

  if (!response.ok || data.error) {
    const message = sanitize(
      data.error ? `${data.error.code ?? ""} ${data.error.message ?? ""}`.trim() : raw.slice(0, 300) || `HTTP ${response.status}`,
    );
    console.error("[whatsapp] Meta відхилила повідомлення", { to, status: response.status, message });
    await rememberWhatsApp({ at: new Date().toISOString(), direction: "error", waId: to, text: logText, error: message });
    return { ok: false, error: message };
  }

  const messageId = data.messages?.[0]?.id ?? null;
  console.log("[whatsapp] Надіслано", { to, messageId, type: payload.type });
  await rememberWhatsApp({
    at: new Date().toISOString(),
    direction: "outgoing",
    waId: to,
    messageId,
    type: payload.type,
    text: logText,
  });
  return { ok: true, messageId };
}

export function sendWhatsAppText(to: string, body: string): Promise<WhatsAppSendResult> {
  return sendWhatsAppPayload(to, { type: "text", text: { body } }, body);
}

/** Повідомлення з кнопками (до 3 кнопок, назва кнопки до 20 символів). */
export function sendWhatsAppButtons(
  to: string,
  body: string,
  buttons: Array<{ id: string; title: string }>,
): Promise<WhatsAppSendResult> {
  return sendWhatsAppPayload(
    to,
    {
      type: "interactive",
      interactive: {
        type: "button",
        body: { text: body },
        action: {
          buttons: buttons.slice(0, 3).map((b) => ({ type: "reply", reply: { id: b.id, title: b.title.slice(0, 20) } })),
        },
      },
    },
    `${body} [${buttons.map((b) => b.title).join(" | ")}]`,
  );
}
