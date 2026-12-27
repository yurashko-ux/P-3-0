// Відповіді Миколая на аналіз реклами в боті звітів.
// Webhook зберігає текст, Claude за розкладом забирає його й відповідає в той самий чат.
// Приймаємо лише справжні запити Telegram (секретний заголовок) і лише від Миколая.

import { createHmac, timingSafeEqual } from "crypto";
import { getMykolayChatIdsFromAppUsers } from "@/lib/finance/encashment-owner-chats";
import { kvRead, kvWrite } from "@/lib/kv";
import { TELEGRAM_ENV } from "@/lib/telegram/env";
import type { TelegramMessage } from "@/lib/telegram/types";

const REPLIES_KEY = "reports:ads-analysis:replies";
const HANDLED_KEY = "reports:ads-analysis:replies-handled";
const KEEP = 100;
const MAX_TEXT = 4000;

export type AdsReply = { id: number; at: string; text: string; replyTo: string | null };

/** Секрет webhook виводимо з токена бота: нова змінна середовища не потрібна. */
export function reportsWebhookSecret(botToken = TELEGRAM_ENV.REPORTS_BOT_TOKEN): string {
  if (!botToken) return "";
  return createHmac("sha256", botToken).update("reports-webhook-v1").digest("hex");
}

export function isTrustedReportsWebhook(header: string | null, secret = reportsWebhookSecret()): boolean {
  if (!secret || !header) return false;
  const a = Buffer.from(header);
  const b = Buffer.from(secret);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Звичайний текст з особистого чату: не команда, не бот. */
export function adsReplyFromMessage(updateId: number, message: TelegramMessage | undefined): AdsReply | null {
  const text = message?.text?.trim();
  if (!message || !text || text.startsWith("/")) return null;
  if (message.chat.type !== "private" || message.from?.is_bot || message.from?.id !== message.chat.id) return null;
  return {
    id: updateId,
    at: new Date(message.date * 1000).toISOString(),
    text: text.slice(0, MAX_TEXT),
    replyTo: message.reply_to_message?.text?.slice(0, 500) ?? null,
  };
}

export async function saveAdsReply(reply: AdsReply, chatId: number): Promise<boolean> {
  const allowed = await getMykolayChatIdsFromAppUsers();
  if (!allowed.includes(chatId)) return false;
  await kvWrite.lpush(REPLIES_KEY, JSON.stringify(reply));
  await kvWrite.ltrim(REPLIES_KEY, 0, KEEP - 1);
  return true;
}

/** KV може повернути рядок, обʼєкт або обгортку { value }. */
export function parseStoredReply(raw: unknown): AdsReply | null {
  let value: unknown = raw;
  for (let i = 0; i < 4; i += 1) {
    if (typeof value === "string") {
      try {
        value = JSON.parse(value);
      } catch {
        return null;
      }
    } else if (value && typeof value === "object" && "value" in value && !("id" in value)) {
      value = (value as { value: unknown }).value;
    } else break;
  }
  const row = value as Partial<AdsReply> | null;
  if (!row || typeof row !== "object" || !Number.isSafeInteger(row.id) || typeof row.text !== "string") return null;
  return { id: row.id as number, at: String(row.at || ""), text: row.text, replyTo: row.replyTo ?? null };
}

/** Нові відповіді від старої до нової, без повторів. */
export function pendingReplies(rows: unknown[], handledUpTo: number): AdsReply[] {
  const byId = new Map<number, AdsReply>();
  for (const raw of rows) {
    const row = parseStoredReply(raw);
    if (row && row.id > handledUpTo) byId.set(row.id, row);
  }
  return [...byId.values()].sort((a, b) => a.id - b.id);
}

async function readHandled(): Promise<number> {
  const n = Number(await kvRead.getRaw(HANDLED_KEY));
  return Number.isSafeInteger(n) && n > 0 ? n : 0;
}

export async function listPendingAdsReplies(): Promise<AdsReply[]> {
  const [rows, handled] = await Promise.all([kvRead.lrange(REPLIES_KEY, 0, KEEP - 1), readHandled()]);
  return pendingReplies(rows, handled);
}

export async function markAdsRepliesHandled(id: number): Promise<void> {
  if (id > (await readHandled())) await kvWrite.setRaw(HANDLED_KEY, String(id));
}
