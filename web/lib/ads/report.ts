// Щоденний звіт про рекламу Миколаю в Telegram о 9:01 (Київ). Цифри пише код, висновки — Claude.

import { loadAdsReportData, type AdsReportData, type GoogleTotals, type Money, type WindowFigures } from "@/lib/ads/report-data";
import { askAdsInsights, type AdsInsights } from "@/lib/ads/report-insights";
import { META_AD_ACCOUNTS, fetchMetaCampaignActivity, metaAdsToken } from "@/lib/ads/meta-insights";
import { syncMetaAds } from "@/lib/ads/sync";
import { getPreviousKyivDay, getTodayKyiv } from "@/lib/direct-stats-config";
import { kvRead, kvWrite } from "@/lib/kv";
import { sendAdsAnalysis } from "@/lib/reports/ads-analysis";

const LAST_SENT_KEY = "reports:ads-analysis:auto-sent-day";
/** Щоб попередній тиждень теж був повний. */
const SYNC_DAYS = 14;
const SEND_FROM_HOUR = 9;

const num = (value: number, digits = 2) =>
  value.toFixed(digits).replace(/\.00$/, "").replace(".", ",").replace(/\B(?=(\d{3})+(?!\d))/g, " ");
const cash = (value: number, currency: string | null) =>
  `${num(value)} ${currency === "USD" ? "$" : currency === "UAH" || !currency ? "грн" : currency}`;
const shortDay = (day: string) => `${day.slice(8)}.${day.slice(5, 7)}`;

/** 1 розмова, 2 розмови, 5 розмов */
export function plural(n: number, one: string, few: string, many: string): string {
  const a = n % 100;
  const b = n % 10;
  const word = a > 10 && a < 20 ? many : b === 1 ? one : b >= 2 && b <= 4 ? few : many;
  return `${n} ${word}`;
}

function talks(m: Money, currency: string | null): string {
  const base = `${cash(m.spend, currency)}, ${plural(m.conversations, "розмова", "розмови", "розмов")}`;
  return m.costPerConversation === null ? base : `${base} по ${cash(m.costPerConversation, currency)}`;
}

/** «TOF | Inst | direct | wide | case | 16.12.26» → «wide case 16.12.26» */
function campaignName(name: string): string {
  const short = name
    .split("|")
    .map((p) => p.trim())
    .filter((p) => p && !/^(TOF|Inst|direct)$/i.test(p))
    .join(" ");
  return short || name;
}

function leadsLines(current: WindowFigures, previous: WindowFigures | null): string[] {
  const names = new Set([...current.sources, ...(previous?.sources ?? [])].map((s) => s.source));
  return [...names].flatMap((name) => {
    const now = current.sources.find((s) => s.source === name);
    const before = previous?.sources.find((s) => s.source === name);
    if (!now?.leads && !before?.leads) return [];
    const compare = previous ? ` / ${before?.leads ?? 0}` : "";
    return [`• ${name}: ${now?.leads ?? 0}${compare} (${now?.wroteOwnText ?? 0})`];
  });
}

const GOOGLE_STATUS: Record<string, string> = { ENABLED: "увімкнена", PAUSED: "на паузі" };

function googleTotalsLine(t: GoogleTotals, currency: string | null): string {
  const click = t.costPerClick === null ? "" : ` по ${cash(t.costPerClick, currency)}`;
  return `${cash(t.spend, currency)}, показів: ${num(t.impressions, 0)}, ${plural(t.clicks, "клік", "кліки", "кліків")}${click}, натискань WhatsApp: ${t.conversions}`;
}

function googleLines({ google, weekly }: AdsReportData): string[] {
  if (!google) return ["Ще не під'єднано до Kresco, цифр немає."];
  const lines = google.campaigns.map(
    (c) =>
      `${c.name}: ${GOOGLE_STATUS[c.status] ?? c.status}${c.dailyBudget === null ? "" : `, ${cash(c.dailyBudget, google.currency)} на день`}`,
  );
  if (google.stale) lines.push(`⚠️ Скрипт давно не надсилав цифр, востаннє ${shortDay(google.receivedAt.slice(0, 10))}.`);
  lines.push(`Учора: ${googleTotalsLine(google.yesterday, google.currency)}`);
  lines.push(`7 днів: ${googleTotalsLine(google.week, google.currency)}`);
  if (weekly) lines.push(`Попередні 7 днів: ${googleTotalsLine(google.previousWeek, google.currency)}`);
  if (weekly && google.searchTerms.length) {
    lines.push("Що шукали:");
    lines.push(
      ...google.searchTerms
        .slice(0, 7)
        .map((t) => `• ${t.term}: показів ${t.impressions}, кліків ${t.clicks}, ${cash(t.spend, google.currency)}`),
    );
  }
  return lines;
}

export function formatAdsReport(data: AdsReportData, insights: AdsInsights | null, notes: string[]): string {
  const { yesterday, week, previousWeek, weekly } = data;
  const canCompare = previousWeek.adDays === 7;
  const out: string[] = [
    weekly
      ? `📊 Аналіз реклами · тиждень ${shortDay(week.from)}–${shortDay(week.to)}`
      : `📊 Аналіз реклами · за ${shortDay(data.day)}`,
  ];
  if (insights) out.push("", "ГОЛОВНЕ", insights.headline);

  for (const account of week.accounts) {
    const day = yesterday.accounts.find((a) => a.id === account.id);
    const before = previousWeek.accounts.find((a) => a.id === account.id);
    out.push("", `META · ${account.label}`);
    if (account.spend === 0 && !before?.spend) {
      out.push("Реклама не показується, витрат немає.");
      continue;
    }
    if (day) out.push(`Учора: ${talks(day, account.currency)}, показів: ${num(day.impressions, 0)}`);
    out.push(`7 днів: ${talks(account, account.currency)}`);
    if (before && canCompare) out.push(`Попередні 7 днів: ${talks(before, before.currency)}`);
    for (const c of account.campaigns) {
      const old = canCompare
        ? before?.campaigns.find((b) => b.campaign === c.campaign && b.video === c.video)?.costPerConversation
        : null;
      out.push(
        `• ${campaignName(c.campaign)}, «${c.video}»${c.running === false ? " [вимкнена]" : ""}: ${talks(c, account.currency)}${old ? ` (було ${cash(old, account.currency)})` : ""}`,
      );
    }
  }
  out.push("", "GOOGLE ADS · Англійський сайт", ...googleLines(data));

  if (weekly) {
    out.push("", `ЛІДИ: ${week.totalLeads} проти ${previousWeek.totalLeads} тижнем раніше`);
    out.push("Тиждень / попередній (написали самі)", ...leadsLines(week, previousWeek));
  } else {
    out.push("", `ЛІДИ ВЧОРА: ${yesterday.totalLeads} (за 7 днів ${week.totalLeads}, перед тим ${previousWeek.totalLeads})`);
    const lines = leadsLines(yesterday, null);
    if (lines.length) out.push("Учора (написали самі)", ...lines);
  }

  const main = weekly ? week : yesterday;
  const results = main.sources.flatMap((s) => {
    const parts: string[] = [];
    if (s.consultationsDue) parts.push(`консультацій ${s.consultationsDue}, прийшли ${s.consultationsCame}`);
    if (s.paidNewClients) parts.push(`нові платні записи: ${s.paidNewClients} на ${num(s.paidNewSumUah, 0)} грн`);
    if (s.paidReturning) parts.push(`записи давніх клієнток: ${s.paidReturning}`);
    return parts.length ? [`• ${s.source}: ${parts.join("; ")}`] : [];
  });
  out.push("", "ЗАПИСИ", ...(results.length ? results : ["З позначених джерел немає."]));
  if (weekly) {
    for (const s of week.sources) {
      if (s.costPerLead === null) continue;
      const paid = s.costPerPaid === null ? "" : `, на платний запис ${cash(s.costPerPaid, "USD")}`;
      out.push(`Витрати (${s.source}): на ліда ${cash(s.costPerLead, "USD")}${paid}`);
    }
  }

  if (data.noReplyLeads.length) {
    out.push("", "БЕЗ ВІДПОВІДІ В KRESCO (14 днів)");
    out.push(...data.noReplyLeads.slice(0, 5).map((l) => `• ${l.source}, ${l.at}`));
    if (data.noReplyLeads.length > 5) out.push(`…і ще ${data.noReplyLeads.length - 5}`);
  }
  if (insights?.problems.length) out.push("", "ПРОБЛЕМИ", ...insights.problems.map((p) => `• ${p}`));
  if (insights?.advice.length) out.push("", "ЩО РАДЖУ", ...insights.advice.map((a, i) => `${i + 1}. ${a}`));
  const limits = [...notes, ...(insights ? [] : ["Висновки Claude сьогодні недоступні, тут лише цифри."])];
  if (limits.length) out.push("", ...limits.map((n) => `⚠️ ${n}`));
  out.push("", "Без вашого «так» нічого в рекламі не змінюю.");
  return out.join("\n");
}

/** Оновлює цифри Meta й складає текст. Нічого не надсилає. */
export async function buildAdsReport(day = getPreviousKyivDay()): Promise<string> {
  const notes: string[] = [];
  try {
    const sync = await syncMetaAds({ until: day, days: SYNC_DAYS });
    const failed = sync.accounts.filter((a) => !a.ok);
    if (failed.length) notes.push(`Meta не відповіла (${failed.map((a) => a.label).join(", ")}): цифри можуть бути неповні.`);
  } catch (err) {
    console.error("[ads/report] Оновлення Meta:", err instanceof Error ? err.message : err);
    notes.push("Не вдалося оновити цифри Meta: вони можуть бути неповні.");
  }
  const activity = new Map<string, boolean>();
  try {
    const maps = await Promise.all(META_AD_ACCOUNTS.map((a) => fetchMetaCampaignActivity(a.id, metaAdsToken())));
    for (const map of maps) for (const [id, on] of map) activity.set(id, on);
  } catch (err) {
    console.error("[ads/report] Стан кампаній:", err instanceof Error ? err.message : err);
    notes.push("Не вдалося прочитати, які кампанії зараз увімкнені.");
  }
  const data = await loadAdsReportData(day, activity);
  return formatAdsReport(data, await askAdsInsights(data, notes), notes);
}

function kyivHour(now: Date): number {
  return Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Kyiv", hour: "2-digit", hourCycle: "h23" }).format(now));
}

/** Один звіт на день. Cron приходить щогодини 6–8 UTC: перший о 9:01 за Києвом надсилає, наступний — запас на випадок збою. */
export async function deliverAdsReport(now = new Date()) {
  const today = getTodayKyiv();
  if (kyivHour(now) < SEND_FROM_HOUR) return { ok: true, skipped: "ще не 9:00" };
  if ((await kvRead.getRaw(LAST_SENT_KEY))?.includes(today)) return { ok: true, skipped: "сьогодні вже надіслано" };
  const text = await buildAdsReport();
  const sent = await sendAdsAnalysis(text);
  await kvWrite.setRaw(LAST_SENT_KEY, today);
  return { ok: true, length: text.length, ...sent };
}
