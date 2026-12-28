// Цифри Google Ads надсилає скрипт із самого кабінету (Google Ads Scripts), раз на день. Токена Google у Kresco немає.
// Денні рядки — у ad_daily_stats (platform=google), стан кампаній і пошукові запити — знімок у KV.

import { createHmac, timingSafeEqual } from "crypto";
import type { AdDayRow } from "@/lib/ads/meta-insights";
import { kvRead, kvWrite } from "@/lib/kv";

const SNAPSHOT_KEY = "ads:google:snapshot";
const MAX_ROWS = 2000;
const MAX_TERMS = 30;

export type GoogleSnapshot = {
  receivedAt: string;
  currency: string | null;
  campaigns: Array<{ name: string; status: string; dailyBudget: number | null; note: string | null }>;
  searchTerms: Array<{ term: string; impressions: number; clicks: number; spend: number }>;
};

/** Ключ скрипта виводимо з CRON_SECRET: окрема змінна не потрібна, а сам CRON_SECRET у Google не потрапляє. */
export function googleIngestKey(): string {
  const secret = (process.env.CRON_SECRET || "").trim();
  return secret ? createHmac("sha256", secret).update("google-ads-ingest-v1").digest("hex") : "";
}

export function isGoogleIngestKey(header: string | null): boolean {
  const expected = Buffer.from(googleIngestKey());
  const actual = Buffer.from(header || "");
  return expected.length > 0 && actual.length === expected.length && timingSafeEqual(actual, expected);
}

type Obj = Record<string, unknown>;
const list = (v: unknown): Obj[] => (Array.isArray(v) ? v.filter((x): x is Obj => !!x && typeof x === "object") : []);
const str = (v: unknown, max = 200) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);
/** Гроші та лічильники: лише скінченні невідʼємні числа, інакше null. */
function amount(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
}
const count = (v: unknown) => Math.min(Math.round(amount(v) ?? 0), 2_000_000_000);

export function parseGooglePayload(
  body: unknown,
  now = new Date(),
): { rows: AdDayRow[]; snapshot: GoogleSnapshot } | { error: string } {
  const data = (body && typeof body === "object" ? body : {}) as Obj;
  const accountId = str(data.accountId).replace(/\D/g, "");
  const currency = str(data.currency, 3).toUpperCase();
  if (!accountId) return { error: "Немає accountId" };
  if (!/^[A-Z]{3}$/.test(currency)) return { error: "Немає валюти кабінету" };
  if (!Array.isArray(data.days) || !Array.isArray(data.campaigns)) return { error: "Потрібні списки days і campaigns" };
  if (data.days.length > MAX_ROWS) return { error: `Рядків більше ніж ${MAX_ROWS}` };

  const rows: AdDayRow[] = [];
  for (const r of list(data.days)) {
    const day = str(r.day, 10);
    const adId = str(r.adId, 40);
    const spend = amount(r.spend);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !adId || spend === null || spend > 9_999_999) {
      return { error: "Рядок days без дня, id оголошення чи витрат" };
    }
    rows.push({
      platform: "google",
      accountId,
      day,
      campaignId: str(r.campaignId, 40),
      campaignName: str(r.campaignName),
      adId,
      adName: str(r.adName),
      currency,
      spend: spend.toFixed(2),
      impressions: count(r.impressions),
      reach: 0,
      linkClicks: count(r.clicks),
      conversations: count(r.conversions),
      landingPageViews: 0,
    });
  }
  return {
    rows,
    snapshot: {
      receivedAt: now.toISOString(),
      currency,
      campaigns: list(data.campaigns)
        .slice(0, 20)
        .map((c) => ({
          name: str(c.name),
          status: str(c.status, 40),
          dailyBudget: amount(c.dailyBudget),
          note: str(c.note, 200) || null,
        })),
      searchTerms: list(data.searchTerms)
        .slice(0, MAX_TERMS)
        .map((t) => ({
          term: str(t.term, 100),
          impressions: count(t.impressions),
          clicks: count(t.clicks),
          spend: amount(t.spend) ?? 0,
        }))
        .filter((t) => t.term),
    },
  };
}

export async function saveGoogleSnapshot(snapshot: GoogleSnapshot): Promise<void> {
  await kvWrite.setRaw(SNAPSHOT_KEY, JSON.stringify(snapshot));
}

export async function readGoogleSnapshot(): Promise<GoogleSnapshot | null> {
  try {
    const raw = await kvRead.getRaw(SNAPSHOT_KEY);
    const value = raw ? (JSON.parse(raw) as GoogleSnapshot) : null;
    return value?.receivedAt && Array.isArray(value.campaigns) && Array.isArray(value.searchTerms) ? value : null;
  } catch (err) {
    console.error("[ads/google] Знімок не прочитано:", err instanceof Error ? err.message : err);
    return null;
  }
}
