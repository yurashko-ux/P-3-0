// Цифри щоденного звіту про рекламу. Усе рахує код: модель отримує готові підсумки без імен, телефонів і переписок.
// Запити до БД: 5 читань за звіт (реклама, джерела, ліди, їхні повідомлення, записи).

import { readGoogleSnapshot, type GoogleSnapshot } from "@/lib/ads/google-ingest";
import { shiftDay } from "@/lib/ads/sync";
import { META_AD_ACCOUNTS } from "@/lib/ads/meta-insights";
import { clientCountsTowardNewLeadsKpi, getKyivDayUtcBounds, toKyivDay } from "@/lib/direct-stats-config";
import { prisma } from "@/lib/prisma";

/** Кабінет Meta, витрати якого відповідають джерелу лідів. Для інших джерел витрати невідомі. */
const SPEND_ACCOUNT_BY_SOURCE: Record<string, string> = { src_mve65mhs: "2306594003067721" };
const SPAM_SOURCE = "src_mvzmtm9f";
/** Запис людини, яка вперше написала раніше, — повторна клієнтка, а не результат свіжої реклами. */
const NEW_CLIENT_DAYS = 60;

export type Money = { spend: number; conversations: number; costPerConversation: number | null; impressions: number };
/** running: чи показується зараз; null — стан не прочитано. */
export type CampaignFigures = Money & { campaign: string; video: string; running: boolean | null };
export type SourceFigures = {
  source: string;
  leads: number;
  wroteOwnText: number;
  noReply: number;
  consultationsDue: number;
  consultationsCame: number;
  paidNewClients: number;
  paidNewSumUah: number;
  paidReturning: number;
  costPerLead: number | null;
  costPerPaid: number | null;
};
export type WindowFigures = {
  from: string;
  to: string;
  accounts: Array<Money & { id: string; label: string; currency: string | null; campaigns: CampaignFigures[] }>;
  sources: SourceFigures[];
  totalLeads: number;
  spam: number;
  /** За скільки днів вікна є рядки реклами: неповне вікно не можна порівнювати. */
  adDays: number;
};
export type AdsReportData = {
  day: string;
  weekly: boolean;
  yesterday: WindowFigures;
  week: WindowFigures;
  previousWeek: WindowFigures;
  noReplyLeads: Array<{ source: string; at: string }>;
  /** null — скрипт Google Ads ще жодного разу не надсилав цифр. */
  google: GoogleFigures | null;
};

/** conversions — натискання WhatsApp на сайті (конверсії Google Ads). */
export type GoogleTotals = { spend: number; clicks: number; costPerClick: number | null; impressions: number; conversions: number };
export type GoogleFigures = {
  currency: string | null;
  receivedAt: string;
  /** Скрипт не надсилав цифр понад добу: дані за вчора неповні. */
  stale: boolean;
  campaigns: GoogleSnapshot["campaigns"];
  yesterday: GoogleTotals;
  week: GoogleTotals;
  previousWeek: GoogleTotals;
  searchTerms: GoogleSnapshot["searchTerms"];
};

type AdRow = {
  platform: string;
  accountId: string;
  day: string;
  campaignId: string;
  campaignName: string;
  adName: string;
  currency: string;
  spend: { toString(): string };
  impressions: number;
  linkClicks: number;
  conversations: number;
};
type LeadRow = { source: string; day: string; ownText: boolean; replied: boolean };
type EventRow = {
  source: string;
  consultationDay: string;
  attended: boolean | null;
  paidDay: string;
  paidUah: number;
  isNew: boolean;
};

/** Готова кнопка з реклами закінчується позначкою джерела; медіа й реакції власним текстом не вважаємо. */
export function isOwnText(text: string): boolean {
  const t = text.trim();
  if (!/[\p{L}\p{N}]/u.test(t)) return false;
  if (/^(\(без тексту\)|🎬|📷|🎤|❤️? реакція)/u.test(t)) return false;
  return !/(🤍|💸|⭐️?|♥️?|💙|🌸)\s*$/u.test(t);
}

const cents = (v: { toString(): string }) => Math.round(Number(v.toString()) * 100);
const ratio = (totalCents: number, count: number) => (count > 0 ? Math.round(totalCents / count) / 100 : null);

function money(rows: AdRow[]): Money {
  const total = rows.reduce((sum, r) => sum + cents(r.spend), 0);
  const conversations = rows.reduce((sum, r) => sum + r.conversations, 0);
  return {
    spend: total / 100,
    conversations,
    costPerConversation: ratio(total, conversations),
    impressions: rows.reduce((sum, r) => sum + r.impressions, 0),
  };
}

export function buildWindow(
  from: string,
  to: string,
  ads: AdRow[],
  leads: LeadRow[],
  events: EventRow[],
  sourceNames: Map<string, string>,
  activity: Map<string, boolean>,
): WindowFigures {
  const inside = (day: string) => day >= from && day <= to;
  const adRows = ads.filter((r) => r.platform === "meta" && inside(r.day));
  const accounts = META_AD_ACCOUNTS.map(({ id, label }) => {
    const rows = adRows.filter((r) => r.accountId === id);
    const groups = new Map<string, AdRow[]>();
    for (const r of rows) {
      const key = JSON.stringify([r.campaignId, r.adName]);
      groups.set(key, [...(groups.get(key) ?? []), r]);
    }
    const campaigns = [...groups.values()]
      .map((g) => ({
        campaign: g[0].campaignName,
        video: g[0].adName,
        running: activity.get(g[0].campaignId) ?? null,
        ...money(g),
      }))
      .filter((c) => c.spend > 0 || c.conversations > 0)
      .sort((a, b) => (a.costPerConversation ?? Infinity) - (b.costPerConversation ?? Infinity) || b.spend - a.spend);
    return { id, label, currency: rows[0]?.currency ?? null, ...money(rows), campaigns };
  });

  const windowLeads = leads.filter((l) => inside(l.day));
  const consults = events.filter((e) => inside(e.consultationDay));
  const paid = events.filter((e) => inside(e.paidDay));
  const codes = new Set([...windowLeads, ...consults, ...paid].map((r) => r.source));
  codes.delete(SPAM_SOURCE);
  const sources = [...codes]
    .map((code) => {
      const own = windowLeads.filter((l) => l.source === code);
      const due = consults.filter((e) => e.source === code);
      const paidNew = paid.filter((e) => e.source === code && e.isNew);
      const spend = accounts.find((a) => a.id === SPEND_ACCOUNT_BY_SOURCE[code])?.spend ?? null;
      return {
        source: sourceNames.get(code) ?? code,
        leads: own.length,
        wroteOwnText: own.filter((l) => l.ownText).length,
        noReply: own.filter((l) => !l.replied).length,
        consultationsDue: due.length,
        consultationsCame: due.filter((e) => e.attended === true).length,
        paidNewClients: paidNew.length,
        paidNewSumUah: paidNew.reduce((sum, e) => sum + e.paidUah, 0),
        paidReturning: paid.filter((e) => e.source === code && !e.isNew).length,
        costPerLead: spend === null ? null : ratio(Math.round(spend * 100), own.length),
        costPerPaid: spend === null ? null : ratio(Math.round(spend * 100), paidNew.length),
      };
    })
    .sort((a, b) => b.leads - a.leads || a.source.localeCompare(b.source, "uk"));
  return {
    from,
    to,
    accounts,
    sources,
    totalLeads: sources.reduce((sum, s) => sum + s.leads, 0),
    spam: windowLeads.filter((l) => l.source === SPAM_SOURCE).length,
    adDays: new Set(adRows.map((r) => r.day)).size,
  };
}

function googleTotals(ads: AdRow[], from: string, to: string): GoogleTotals {
  const rows = ads.filter((r) => r.platform === "google" && r.day >= from && r.day <= to);
  const total = rows.reduce((sum, r) => sum + cents(r.spend), 0);
  const clicks = rows.reduce((sum, r) => sum + r.linkClicks, 0);
  return {
    spend: total / 100,
    clicks,
    costPerClick: ratio(total, clicks),
    impressions: rows.reduce((sum, r) => sum + r.impressions, 0),
    conversions: rows.reduce((sum, r) => sum + r.conversations, 0),
  };
}

/** day — останній завершений день (вчора). Понеділковий звіт (day = неділя) — тижневий. */
export async function loadAdsReportData(
  day: string,
  activity: Map<string, boolean> = new Map(),
): Promise<AdsReportData> {
  const weekFrom = shiftDay(day, -6);
  const previousFrom = shiftDay(day, -13);
  const range = { gte: getKyivDayUtcBounds(previousFrom).startUtc, lt: getKyivDayUtcBounds(day).endUtc };

  const [ads, sources, clients, eventRows, google] = await Promise.all([
    prisma.adDailyStat.findMany({
      where: { day: { gte: previousFrom, lte: day } },
      select: {
        platform: true, accountId: true, day: true, campaignId: true, campaignName: true, adName: true,
        currency: true, spend: true, impressions: true, linkClicks: true, conversations: true,
      },
    }),
    prisma.leadSource.findMany({ select: { code: true, name: true } }),
    prisma.directClient.findMany({
      where: { firstContactDate: range, leadAgency: { not: null }, includeInNewLeadsKpi: true },
      select: {
        id: true, leadAgency: true, firstContactDate: true,
        includeInNewLeadsKpi: true, state: true, instagramUsername: true,
      },
    }),
    prisma.directClient.findMany({
      where: {
        leadAgency: { not: null },
        OR: [{ consultationBookingDate: range }, { paidServiceRecordCreatedAt: range }],
      },
      select: {
        leadAgency: true, firstContactDate: true, consultationBookingDate: true, consultationAttended: true,
        paidServiceRecordCreatedAt: true, paidServiceTotalCost: true,
      },
    }),
    readGoogleSnapshot(),
  ]);

  const kpiClients = clients.filter(clientCountsTowardNewLeadsKpi);
  const messages = kpiClients.length
    ? await prisma.directMessage.findMany({
        where: { clientId: { in: kpiClients.map((c) => c.id) } },
        select: { clientId: true, direction: true, source: true, text: true },
      })
    : [];
  const replied = new Set(messages.filter((m) => m.direction === "outgoing").map((m) => m.clientId));
  const wrote = new Set(
    messages
      .filter((m) => m.direction === "incoming" && m.source === "instagram_graph" && isOwnText(m.text))
      .map((m) => m.clientId),
  );

  const names = new Map(sources.map((s) => [s.code, s.name]));
  const leads = kpiClients.map((c) => ({
    source: c.leadAgency as string,
    at: c.firstContactDate,
    day: toKyivDay(c.firstContactDate.toISOString()),
    ownText: wrote.has(c.id),
    replied: replied.has(c.id),
  }));
  const events: EventRow[] = eventRows.map((c) => ({
    source: c.leadAgency as string,
    consultationDay: toKyivDay(c.consultationBookingDate?.toISOString()),
    attended: c.consultationAttended,
    paidDay: toKyivDay(c.paidServiceRecordCreatedAt?.toISOString()),
    paidUah: c.paidServiceTotalCost ?? 0,
    isNew: c.firstContactDate.getTime() >= range.lt.getTime() - NEW_CLIENT_DAYS * 86_400_000,
  }));
  const window = (from: string, to: string) => buildWindow(from, to, ads, leads, events, names, activity);
  return {
    day,
    weekly: new Date(`${day}T00:00:00Z`).getUTCDay() === 0,
    yesterday: window(day, day),
    week: window(weekFrom, day),
    previousWeek: window(previousFrom, shiftDay(weekFrom, -1)),
    noReplyLeads: leads
      .filter((l) => !l.replied && l.source !== SPAM_SOURCE)
      .sort((a, b) => b.at.getTime() - a.at.getTime())
      .map((l) => ({
        source: names.get(l.source) ?? l.source,
        at: new Intl.DateTimeFormat("uk-UA", {
          timeZone: "Europe/Kyiv", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit",
        }).format(l.at),
      })),
    google: google && {
      currency: google.currency,
      receivedAt: google.receivedAt,
      stale: toKyivDay(google.receivedAt) <= day,
      campaigns: google.campaigns,
      yesterday: googleTotals(ads, day, day),
      week: googleTotals(ads, weekFrom, day),
      previousWeek: googleTotals(ads, previousFrom, shiftDay(weekFrom, -1)),
      searchTerms: google.searchTerms,
    },
  };
}
