// Контроль медіаплану Instagram: 3–4 Reels на тиждень, тобто через день.
// Якщо два повні дні поспіль (Kyiv) немає Reels — на третій день бот звітів пише Миколаю.
//
// Запускається з /api/cron/reports-daily (*/5), нового cron немає. Перевірка один раз на день.
// Запити до БД: 0 у звичайний день, 1 findMany (AppUser) — лише коли є що надіслати.
// Reels читаємо офіційним Meta Graph API, без входу в акаунт і скрейпінгу.

import { toKyivDay } from "@/lib/direct-stats-config";
import { getMykolayChatIdsFromAppUsers } from "@/lib/finance/encashment-owner-chats";
import { graphCall, graphCallFailed, loadInstagramPageToken, sanitizeMeta } from "@/lib/instagram-webhook";
import { kvRead, kvWrite } from "@/lib/kv";
import { logReportsOutgoing } from "@/lib/reports/delivery";
import { sendMessage } from "@/lib/telegram/api";
import { TELEGRAM_ENV, assertReportsBotToken } from "@/lib/telegram/env";

const CHECK_MINUTES = 10 * 60;
const MAX_DAYS_WITHOUT_REELS = 2;
const MEDIA_LIMIT = 50;
const RETRY_MS = 30 * 60 * 1000;
const STATE_KEY = "reports:media-plan:state";

type MediaPlanState = {
  /** День Kyiv, коли перевірка успішно завершилась. */
  checkedDay?: string;
  /** Reels, після якого вже попередили про паузу: одна пауза — одне повідомлення. */
  alertedFor?: string;
  failedAt?: string;
  /** Про поточний збій уже написали; скидається після успішної перевірки. */
  failureNotified?: boolean;
};

export type InstagramReel = { id: string; timestamp: string; permalink: string | null };

export type MediaPlanResult = {
  ok: boolean;
  skipped?: string;
  alerted?: boolean;
  lastReelDay?: string | null;
  daysWithout?: number | null;
  error?: string;
};

/** Скільки повних днів без Reels минуло між днем останнього Reels і сьогодні. */
export function fullDaysWithoutReels(lastReelDay: string, today: string): number {
  const days = Math.round((Date.parse(today) - Date.parse(lastReelDay)) / 86_400_000);
  return Math.max(0, days - 1);
}

function formatDay(day: string): string {
  return day.split("-").reverse().join(".");
}

export function formatMediaPlanAlert(params: {
  lastReel: InstagramReel | null;
  lastReelDay: string | null;
  daysWithout: number | null;
}): string {
  const lines = ["⚠️ <b>Медіаплан порушено</b>"];
  if (params.lastReelDay && params.daysWithout != null) {
    lines.push(`Днів поспіль без Reels: <b>${params.daysWithout}</b>.`);
    const day = formatDay(params.lastReelDay);
    const link = params.lastReel?.permalink;
    lines.push(`Останній Reels: ${link ? `<a href="${encodeURI(link)}">${day}</a>` : day}.`);
  } else {
    lines.push(`Серед останніх ${MEDIA_LIMIT} публікацій немає жодного Reels.`);
  }
  lines.push("План: 3–4 Reels на тиждень, тобто через день.");
  return lines.join("\n");
}

async function readState(): Promise<MediaPlanState> {
  const raw = await kvRead.getRaw(STATE_KEY);
  if (!raw) return {};
  try {
    return (JSON.parse(raw) as MediaPlanState) || {};
  } catch {
    return {};
  }
}

async function writeState(state: MediaPlanState) {
  await kvWrite.setRaw(STATE_KEY, JSON.stringify(state));
}

async function loadLastReel(): Promise<InstagramReel | null> {
  const userToken = (process.env.INSTAGRAM_ACCESS_TOKEN || "").trim();
  const pageId = (process.env.INSTAGRAM_PAGE_ID || "").trim();
  if (!userToken || !pageId) throw new Error("Instagram не підключений.");

  const page = await loadInstagramPageToken(userToken, pageId);
  if (graphCallFailed(page)) throw new Error(page.message);
  if (!page.igId) throw new Error("Немає ідентифікатора Instagram салону.");

  const media = await graphCall(`${page.igId}/media`, page.pageToken, {
    fields: "id,media_product_type,timestamp,permalink",
    limit: String(MEDIA_LIMIT),
  });
  if (graphCallFailed(media)) throw new Error(media.message);
  const rows = Array.isArray(media.data.data) ? (media.data.data as Array<Record<string, unknown>>) : [];
  // Порожній список для живої сторінки — це збій доступу, а не порушення плану.
  if (rows.length === 0) throw new Error("Meta не повернула публікацій.");

  const reels = rows
    .filter((row) => row.media_product_type === "REELS" && typeof row.timestamp === "string")
    .map((row) => ({
      id: String(row.id),
      timestamp: String(row.timestamp),
      permalink: typeof row.permalink === "string" ? row.permalink : null,
    }))
    .sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp));
  return reels[0] ?? null;
}

async function notify(event: string, text: string) {
  assertReportsBotToken();
  const chatIds = await getMykolayChatIdsFromAppUsers();
  if (chatIds.length === 0) {
    throw new Error("Немає Telegram Миколая в Доступах: надішліть /start боту звітів.");
  }
  for (const chatId of chatIds) {
    await sendMessage(
      chatId,
      text,
      { parse_mode: "HTML", link_preview_options: { is_disabled: true } },
      TELEGRAM_ENV.REPORTS_BOT_TOKEN,
    );
    await logReportsOutgoing({ event, chatId, ok: true });
  }
}

export async function checkMediaPlan(options: {
  today: string;
  nowMinutes: number;
}): Promise<MediaPlanResult> {
  if (options.nowMinutes < CHECK_MINUTES) return { ok: true, skipped: "not-time" };

  const state = await readState();
  if (state.checkedDay === options.today) return { ok: true, skipped: "already-checked" };
  if (state.failedAt && Date.now() - Date.parse(state.failedAt) < RETRY_MS) {
    return { ok: false, skipped: "retry-later" };
  }

  let readOk = false;
  try {
    const lastReel = await loadLastReel();
    readOk = true;
    const lastReelDay = lastReel ? toKyivDay(new Date(lastReel.timestamp).toISOString()) : null;
    const daysWithout = lastReelDay ? fullDaysWithoutReels(lastReelDay, options.today) : null;
    const broken = daysWithout == null || daysWithout >= MAX_DAYS_WITHOUT_REELS;
    const gapKey = lastReel?.id ?? "none";
    const alerted = broken && state.alertedFor !== gapKey;
    // Спершу запис, потім відправка: якщо KV недоступний, повідомлення не повторюватиметься кожні 5 хв.
    await writeState({
      checkedDay: options.today,
      alertedFor: alerted ? gapKey : state.alertedFor,
    });
    if (alerted) {
      await notify("media_plan_broken", formatMediaPlanAlert({ lastReel, lastReelDay, daysWithout }));
    }
    console.log("[reports/media-plan] Перевірено", { today: options.today, lastReelDay, daysWithout, alerted });
    return { ok: true, alerted, lastReelDay, daysWithout };
  } catch (err) {
    const message = sanitizeMeta(err instanceof Error ? err.message : String(err));
    console.error("[reports/media-plan] Перевірка не вдалася:", message);
    const notifyFailure = !readOk && !state.failureNotified;
    // Без checkedDay і з попереднім alertedFor: через 30 хв перевірка й відправка повторяться.
    await writeState({
      ...state,
      failedAt: new Date().toISOString(),
      failureNotified: state.failureNotified || notifyFailure,
    });
    if (notifyFailure) {
      await notify(
        "media_plan_check_failed",
        "⚠️ Не вдалося перевірити Reels в Instagram, тому медіаплан зараз не контролюється. Повторюю спроби автоматично.",
      );
    }
    return { ok: false, error: message };
  }
}
