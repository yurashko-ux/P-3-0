// Сповіщення керівнику в Telegram (бот звітів @ZVITY_HoB_bot) про перевищення лімітів токенами.

import { kvWrite } from "@/lib/kv";
import { prisma } from "@/lib/prisma";
import { sendMessage } from "@/lib/telegram/api";
import { TELEGRAM_ENV } from "@/lib/telegram/env";
import { readMcpAccess } from "./roles";

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Не кидає помилок: збій Telegram не має впливати на блокування токена. */
export async function alertMcpOwners(text: string): Promise<void> {
  try {
    const users = await prisma.appUser.findMany({
      where: { isActive: true, telegramChatId: { not: null } },
      select: { telegramChatId: true, function: { select: { permissions: true } } },
    });
    const chatIds = users
      .filter((u) => readMcpAccess(u.function?.permissions) === "owner")
      .map((u) => Number(u.telegramChatId));
    if (!chatIds.length || !TELEGRAM_ENV.REPORTS_BOT_TOKEN) {
      console.error("[mcp/alerts] Немає кому або чим надіслати сповіщення", {
        recipients: chatIds.length,
        hasBotToken: Boolean(TELEGRAM_ENV.REPORTS_BOT_TOKEN),
      });
      return;
    }
    const results = await Promise.allSettled(
      chatIds.map((id) => sendMessage(id, escapeHtml(text), {}, TELEGRAM_ENV.REPORTS_BOT_TOKEN)),
    );
    const failed = results.filter((r) => r.status === "rejected").length;
    if (failed) console.error(`[mcp/alerts] Не надіслано: ${failed} з ${chatIds.length}`);
    await kvWrite.lpush(
      "mcp:telegram:outgoing",
      JSON.stringify({ at: new Date().toISOString(), text, sent: chatIds.length - failed, failed }),
    );
    await kvWrite.ltrim("mcp:telegram:outgoing", 0, 99);
  } catch (err) {
    console.error("[mcp/alerts] Помилка сповіщення:", err);
  }
}
