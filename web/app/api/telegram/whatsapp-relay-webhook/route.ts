// Вебхук Telegram-бота заявок WhatsApp (WHATSAPP_TG_BOT_TOKEN): відповіді адмінів клієнтам через Reply.
// Авторизація: секрет у заголовку X-Telegram-Bot-Api-Secret-Token (задається при setWebhook) + перевірка chat id адміна в обробнику.

import { NextRequest, NextResponse } from "next/server";
import { handleAdminCallback, handleAdminTelegramMessage, relayWebhookSecret } from "@/lib/whatsapp/telegram-relay";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

export async function POST(req: NextRequest) {
  const expected = relayWebhookSecret();
  if (!expected || req.headers.get("x-telegram-bot-api-secret-token") !== expected) {
    console.warn("[telegram/whatsapp-relay] Секрет вебхука не зійшовся або бот не налаштований");
    return NextResponse.json({ ok: false }, { status: 403 });
  }
  try {
    const update = (await req.json()) as {
      update_id?: number;
      message?: Parameters<typeof handleAdminTelegramMessage>[0];
      callback_query?: Parameters<typeof handleAdminCallback>[0];
    };
    console.log("[telegram/whatsapp-relay] Оновлення", {
      updateId: update.update_id,
      chatId: update.message?.chat.id,
      hasReply: Boolean(update.message?.reply_to_message),
      callback: update.callback_query?.data || null,
    });
    if (update.callback_query) await handleAdminCallback(update.callback_query);
    else if (update.message?.chat) await handleAdminTelegramMessage(update.message);
  } catch (error) {
    // Telegram повторює запит при не-200 — помилку лише логуємо
    console.error("[telegram/whatsapp-relay] Помилка обробки", error instanceof Error ? error.stack : error);
  }
  return NextResponse.json({ ok: true });
}
