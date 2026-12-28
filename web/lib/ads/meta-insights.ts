// Денна статистика оголошень із Meta Marketing API. Лише читання: токен має право ads_read.
// Токен не логуємо й не віддаємо на клієнт.

import { graphCall, graphCallFailed } from "@/lib/instagram-webhook";

/** Кабінети бізнес-портфоліо салону. Кабінетів інших портфоліо тут бути не повинно. */
export const META_AD_ACCOUNTS = [
  { id: "2306594003067721", label: "Нарощування (Наталя)" },
  { id: "1906192523995340", label: "Англійський сайт" },
] as const;

const PAGE_LIMIT = 500;
const MAX_PAGES = 20;

export type AdDayRow = {
  platform: string;
  accountId: string;
  day: string;
  campaignId: string;
  campaignName: string;
  adId: string;
  adName: string;
  currency: string;
  /** Рядок із двома знаками: гроші не зберігаємо як float. */
  spend: string;
  impressions: number;
  reach: number;
  linkClicks: number;
  conversations: number;
  landingPageViews: number;
};

export function metaAdsToken(): string {
  return (process.env.META_ADS_TOKEN || "").trim();
}

/** Версії Marketing API живуть близько року; змінна дає перейти на нову без зміни коду. */
function adsGraphBase(): string {
  const version = (process.env.META_ADS_GRAPH_VERSION || "").trim();
  return `https://graph.facebook.com/${/^v\d+\.\d+$/.test(version) ? version : "v25.0"}`;
}

function toInt(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n) : 0;
}

function actionCount(actions: unknown, type: string): number {
  if (!Array.isArray(actions)) return 0;
  const row = actions.find((a) => (a as { action_type?: unknown } | null)?.action_type === type);
  return toInt((row as { value?: unknown } | undefined)?.value);
}

/** Рядок insights → рядок таблиці. null, якщо немає дня або id оголошення. */
export function parseInsightRow(accountId: string, raw: unknown): AdDayRow | null {
  const row = (raw || {}) as Record<string, unknown>;
  const day = String(row.date_start || "");
  const adId = String(row.ad_id || "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !adId) return null;
  const spend = Number(row.spend);
  return {
    platform: "meta",
    accountId,
    day,
    campaignId: String(row.campaign_id || ""),
    campaignName: String(row.campaign_name || ""),
    adId,
    adName: String(row.ad_name || ""),
    currency: String(row.account_currency || ""),
    spend: (Number.isFinite(spend) ? spend : 0).toFixed(2),
    impressions: toInt(row.impressions),
    reach: toInt(row.reach),
    linkClicks: toInt(row.inline_link_clicks),
    conversations: actionCount(row.actions, "onsite_conversion.messaging_conversation_started_7d"),
    landingPageViews: actionCount(row.actions, "landing_page_view"),
  };
}

/** Які кампанії зараз показуються: id → true/false. Без цього легко порадити вимкнути вже вимкнене. */
export async function fetchMetaCampaignActivity(accountId: string, token: string): Promise<Map<string, boolean>> {
  const result = await graphCall(
    `act_${accountId}/campaigns`,
    token,
    { fields: "id,effective_status", limit: String(PAGE_LIMIT) },
    "GET",
    adsGraphBase(),
  );
  if (graphCallFailed(result)) throw new Error(`Meta ${accountId}, стан кампаній: ${result.message}`);
  const rows = Array.isArray(result.data.data) ? (result.data.data as Array<Record<string, unknown>>) : [];
  return new Map(rows.map((r) => [String(r.id), r.effective_status === "ACTIVE"]));
}

/** Кидає помилку, якщо Meta не відповіла повністю: часткові цифри гірші за чесний збій. */
export async function fetchMetaAdDays(
  accountId: string,
  since: string,
  until: string,
  token: string,
): Promise<AdDayRow[]> {
  const rows: AdDayRow[] = [];
  let after = "";
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const params: Record<string, string> = {
      level: "ad",
      time_increment: "1",
      time_range: JSON.stringify({ since, until }),
      // Як у Ads Manager: атрибуція з налаштувань набору реклами.
      use_unified_attribution_setting: "true",
      fields:
        "campaign_id,campaign_name,ad_id,ad_name,account_currency,spend,impressions,reach,inline_link_clicks,actions",
      limit: String(PAGE_LIMIT),
    };
    if (after) params.after = after;
    const result = await graphCall(`act_${accountId}/insights`, token, params, "GET", adsGraphBase());
    if (graphCallFailed(result)) {
      throw new Error(`Meta ${accountId}: ${result.message}${result.code != null ? ` (код ${result.code})` : ""}`);
    }
    const data = Array.isArray(result.data.data) ? result.data.data : null;
    if (!data) throw new Error(`Meta ${accountId}: відповідь без даних`);
    for (const raw of data) {
      const row = parseInsightRow(accountId, raw);
      if (row) rows.push(row);
    }
    const paging = result.data.paging as { next?: string; cursors?: { after?: string } } | undefined;
    if (!paging?.next || !paging.cursors?.after) return rows;
    after = paging.cursors.after;
  }
  throw new Error(`Meta ${accountId}: забагато сторінок статистики`);
}
