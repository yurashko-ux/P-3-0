// Аналіз реклами (Google Ads + Meta), який готує Claude за розкладом.
// Kresco лише доставляє готовий текст Миколаю в бот звітів; інших отримувачів тут немає.

import { getMykolayChatIdsFromAppUsers } from "@/lib/finance/encashment-owner-chats";
import { logReportsOutgoing } from "@/lib/reports/delivery";
import { splitTelegramHtml } from "@/lib/reports/lead-instagram-links";
import { sendMessage } from "@/lib/telegram/api";
import { TELEGRAM_ENV, assertReportsBotToken } from "@/lib/telegram/env";

export const ADS_ANALYSIS_MAX_LENGTH = 12_000;

/** Повертає очищений текст або пояснення, чому його не можна надіслати. */
export function parseAdsAnalysisText(body: unknown): { text: string } | { error: string } {
  const raw = (body as { text?: unknown } | null)?.text;
  if (typeof raw !== "string" || !raw.trim()) return { error: "Порожній текст аналізу" };
  const text = raw.trim();
  if (text.length > ADS_ANALYSIS_MAX_LENGTH) {
    return { error: `Текст довший за ${ADS_ANALYSIS_MAX_LENGTH} символів` };
  }
  return { text };
}

export async function sendAdsAnalysis(text: string): Promise<{ recipients: number; parts: number }> {
  assertReportsBotToken();
  const chatIds = await getMykolayChatIdsFromAppUsers();
  if (chatIds.length === 0) {
    throw new Error("Немає Telegram Миколая в Доступах: надішліть /start боту звітів.");
  }
  const parts = splitTelegramHtml(text);
  for (const chatId of chatIds) {
    try {
      for (const part of parts) {
        // Звичайний текст без HTML: назви кампаній можуть містити < > &.
        await sendMessage(
          chatId,
          part,
          { parse_mode: undefined, link_preview_options: { is_disabled: true } },
          TELEGRAM_ENV.REPORTS_BOT_TOKEN,
        );
      }
      await logReportsOutgoing({ event: "ads_analysis", chatId, ok: true, parts: parts.length });
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      await logReportsOutgoing({ event: "ads_analysis", chatId, ok: false, error });
      throw err;
    }
  }
  return { recipients: chatIds.length, parts: parts.length };
}
