// Зберігає денну статистику реклами. Meta кілька днів уточнює цифри, тому щоразу перечитуємо вікно.
// Запити до БД за запуск: 1 findMany + (лише якщо є зміни) транзакція deleteMany + createMany. Без циклів по рядках.

import { randomUUID } from "crypto";
import {
  META_AD_ACCOUNTS,
  fetchMetaAdDays,
  metaAdsToken,
  type AdDayRow,
} from "@/lib/ads/meta-insights";
import { prisma } from "@/lib/prisma";

export const ADS_SYNC_DEFAULT_DAYS = 8;
export const ADS_SYNC_MAX_DAYS = 90;

type StoredRow = Omit<AdDayRow, "spend"> & { id: string; spend: { toString(): string } };

export type AdsAccountResult = {
  accountId: string;
  label: string;
  ok: boolean;
  error?: string;
  rows: number;
  spend: string;
  currency: string | null;
  conversations: number;
};

const COMPARED = [
  "campaignId",
  "campaignName",
  "adName",
  "currency",
  "impressions",
  "reach",
  "linkClicks",
  "conversations",
  "landingPageViews",
] as const;

const keyOf = (r: { platform: string; accountId: string; day: string; adId: string }) =>
  [r.platform, r.accountId, r.day, r.adId].join("|");

/** Що дописати і які старі рядки замінити. Рядків, яких Meta не повернула, не чіпаємо. */
export function diffAdRows(fetched: AdDayRow[], stored: StoredRow[]): { create: AdDayRow[]; replaceIds: string[] } {
  const byKey = new Map(stored.map((r) => [keyOf(r), r]));
  const unique = new Map(fetched.map((r) => [keyOf(r), r]));
  const create: AdDayRow[] = [];
  const replaceIds: string[] = [];
  for (const [key, row] of unique) {
    const old = byKey.get(key);
    if (!old) {
      create.push(row);
      continue;
    }
    const same = Number(old.spend.toString()) === Number(row.spend) && COMPARED.every((f) => old[f] === row[f]);
    if (same) continue;
    create.push(row);
    replaceIds.push(old.id);
  }
  return { create, replaceIds };
}

export function shiftDay(day: string, delta: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + delta * 86_400_000).toISOString().slice(0, 10);
}

/** Дописує нове й замінює змінене. Запити: 1 findMany + (лише за змін) транзакція з двох записів. */
export async function saveAdRows(platform: "meta" | "google", rows: AdDayRow[], since: string, until: string) {
  if (rows.length === 0) return { created: 0, updated: 0 };
  const stored = await prisma.adDailyStat.findMany({ where: { platform, day: { gte: since, lte: until } } });
  const { create, replaceIds } = diffAdRows(rows, stored);
  if (create.length > 0) {
    await prisma.$transaction([
      prisma.adDailyStat.deleteMany({ where: { id: { in: replaceIds } } }),
      prisma.adDailyStat.createMany({ data: create.map((r) => ({ id: randomUUID(), ...r })) }),
    ]);
  }
  return { created: create.length - replaceIds.length, updated: replaceIds.length };
}

export async function syncMetaAds(params: { until: string; days: number; dryRun?: boolean }) {
  const token = metaAdsToken();
  if (!token) throw new Error("Немає META_ADS_TOKEN: додайте токен системного користувача Meta на Vercel.");
  const { until, days, dryRun = false } = params;
  const since = shiftDay(until, -(days - 1));

  const fetched: AdDayRow[] = [];
  // Збій одного кабінету не зупиняє інший.
  const accounts: AdsAccountResult[] = await Promise.all(
    META_AD_ACCOUNTS.map(async ({ id, label }) => {
      const base = { accountId: id, label, rows: 0, spend: "0.00", currency: null, conversations: 0 };
      try {
        const rows = await fetchMetaAdDays(id, since, until, token);
        fetched.push(...rows);
        return {
          ...base,
          ok: true,
          rows: rows.length,
          spend: (rows.reduce((sum, r) => sum + Math.round(Number(r.spend) * 100), 0) / 100).toFixed(2),
          currency: rows[0]?.currency ?? null,
          conversations: rows.reduce((sum, r) => sum + r.conversations, 0),
        };
      } catch (err) {
        return { ...base, ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    }),
  );

  const { created, updated } = dryRun ? { created: 0, updated: 0 } : await saveAdRows("meta", fetched, since, until);
  return { ok: accounts.every((a) => a.ok), since, until, dryRun, created, updated, accounts };
}
