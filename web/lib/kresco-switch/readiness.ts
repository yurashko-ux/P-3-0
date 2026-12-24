// Список готовності до перемикання на Kresco (сторінка /admin/kresco-switch).
// Лише читання. Швидкі перевірки тут; порівняння доходів (№118) і карток Direct (№110) сторінка запускає сама.

import { prisma } from "@/lib/prisma";
import { altegioFetch } from "@/lib/altegio/client";
import { resolveJournalCompanyId } from "@/lib/journal/company-id";
import { ALTEGIO_DELETE_PENDING, ALTEGIO_MIRROR_PENDING } from "@/lib/journal/altegio-mirror";
import { alignDepositLedgerToAltegio } from "@/lib/deposits/align";
import { getKrescoModeState, type KrescoModeState } from "@/lib/kresco-mode";
import { compareWorkScheduleWithAltegio } from "@/lib/journal/work-schedule";
import { kyivCalendarTodayYmd } from "@/lib/direct-kyiv-today";

export type ReadinessStatus = "ok" | "fail" | "warn";

export type ReadinessCheck = {
  key: string;
  title: string;
  status: ReadinessStatus;
  detail: string;
  /** Ручна позначка (ставить людина на сторінці). */
  manual?: boolean;
};

const MANUAL_KEY = "kresco_switch_checklist";

export type ManualChecklist = Record<string, { done: boolean; by: string; at: string }>;

export const MANUAL_ITEMS: Array<{ key: string; title: string }> = [
  { key: "warehouseStocktake", title: "Склад переоблікований, штрих-коди надруковано" },
  { key: "pilotRun", title: "Пробний прогін на тестовому клієнті пройдено" },
  { key: "adminsBriefed", title: "Адміністраторів попереджено: з моменту перемикання працюємо лише в журналі Kresco" },
];

export async function loadManualChecklist(): Promise<ManualChecklist> {
  const row = await prisma.appSetting.findUnique({ where: { key: MANUAL_KEY }, select: { value: true } });
  const value = row?.value;
  return value && typeof value === "object" && !Array.isArray(value) ? (value as ManualChecklist) : {};
}

export async function setManualChecklistItem(key: string, done: boolean, byName: string): Promise<ManualChecklist> {
  if (!MANUAL_ITEMS.some((item) => item.key === key)) throw new Error("Невідомий пункт списку");
  const current = await loadManualChecklist();
  const next: ManualChecklist = { ...current, [key]: { done, by: byName, at: new Date().toISOString() } };
  await prisma.appSetting.upsert({
    where: { key: MANUAL_KEY },
    create: { key: MANUAL_KEY, value: next, updatedByName: byName },
    update: { value: next, updatedByName: byName },
  });
  console.log(`[kresco-switch] Пункт «${key}» = ${done} (${byName})`);
  return next;
}

async function checkAltegioToken(): Promise<ReadinessCheck> {
  const title = "Токен Altegio дійсний (для дубля)";
  try {
    const companyId = resolveJournalCompanyId();
    // Записи вимагають токен користувача — саме він протухає («No user ID specified»).
    await altegioFetch(`/records/${companyId}?count=1&page=1`, {}, 1, 0, 15000);
    return { key: "altegioToken", title, status: "ok", detail: "Altegio відповідає" };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { key: "altegioToken", title, status: "fail", detail: message.slice(0, 200) };
  }
}

async function checkPendingMirrors(): Promise<ReadinessCheck> {
  const pendingWhere = {
    OR: [
      { status: "sync_error", syncError: { startsWith: ALTEGIO_MIRROR_PENDING } },
      { status: "deleted", syncError: { startsWith: ALTEGIO_DELETE_PENDING } },
    ],
  };
  const [appointments, checkouts, documents, ledger, warehouse] = await Promise.all([
    // Записи: дубль не пройшов, не видалено в Altegio, або проведено лише в Kresco
    // (позначка «не продубльовано» зі статусом synced — працівник без номера Altegio)
    prisma.salonAppointment.count({
      where: {
        OR: [
          ...pendingWhere.OR,
          { status: "synced", syncError: { startsWith: ALTEGIO_MIRROR_PENDING } },
        ],
      },
    }),
    prisma.salonCheckout.count({ where: { status: "sync_error", syncError: { startsWith: ALTEGIO_MIRROR_PENDING } } }),
    prisma.financeDocument.count({ where: { syncStatus: "error", status: { not: "void" } } }),
    prisma.clientDepositLedgerEntry.count({ where: { syncStatus: "sync_error" } }),
    // Склад: помилка запису в Altegio або документ, проведений лише в Kresco (позначка «не продубльовано»)
    prisma.warehouseDocument.count({
      where: {
        source: "kresco",
        OR: [{ status: "sync_error" }, { syncError: { startsWith: "Altegio: не продубльовано" } }],
      },
    }),
  ]);
  const total = appointments + checkouts + documents + ledger + warehouse;
  return {
    key: "pendingMirrors",
    title: "Немає непройдених дублів в Altegio",
    status: total === 0 ? "ok" : "fail",
    detail:
      total === 0
        ? "Записи, чеки, документи, завдатки й склад продубльовано"
        : `Записи: ${appointments}, чеки: ${checkouts}, документи: ${documents}, завдатки: ${ledger}, склад: ${warehouse}`,
  };
}

async function checkDeposits(): Promise<ReadinessCheck> {
  const title = "Реєстр завдатків дорівнює Altegio (№116)";
  try {
    const r = await alignDepositLedgerToAltegio({});
    if (r.snapshotStale) {
      return { key: "deposits", title, status: "fail", detail: `Знімок Altegio застарий (${r.snapshotAt || "немає"})` };
    }
    return {
      key: "deposits",
      title,
      status: r.diffCount === 0 ? "ok" : "fail",
      detail:
        r.diffCount === 0
          ? `Реєстр ${r.totalLedger} = Altegio ${r.totalAltegio}`
          : `Розбіжностей: ${r.diffCount} на ${r.diffSum} (реєстр ${r.totalLedger}, Altegio ${r.totalAltegio}). У день перемикання — №117.`,
    };
  } catch (err) {
    return { key: "deposits", title, status: "fail", detail: err instanceof Error ? err.message : String(err) };
  }
}

/** Графік Kresco = Altegio на поточний і наступний місяць (від сьогодні). Після перемикання — чи доходить дубль. */
async function checkSchedule(): Promise<ReadinessCheck> {
  const title = "Графік роботи Kresco = Altegio (поточний і наступний місяць)";
  try {
    const today = kyivCalendarTodayYmd();
    const [y, m] = today.split("-").map(Number);
    const to = new Date(Date.UTC(y, m + 1, 0)).toISOString().slice(0, 10);
    const { compared, diffs } = await compareWorkScheduleWithAltegio(today, to, today);
    if (diffs.length === 0) {
      return { key: "schedule", title, status: "ok", detail: `Збігається (${compared} робочих днів майстрів)` };
    }
    const sample = diffs
      .slice(0, 3)
      .map((d) => `${d.kyivDay} #${d.altegioStaffId}: Kresco ${d.kresco.map((x) => `${x.from}-${x.to}`).join(",") || "вихідний"}, Altegio ${d.altegio.map((x) => `${x.from}-${x.to}`).join(",") || "вихідний"}`)
      .join("; ");
    return {
      key: "schedule",
      title,
      status: "fail",
      detail: `Розходиться ${diffs.length} з ${compared}: ${sample}`,
    };
  } catch (err) {
    // У помилок Prisma суть у кінці повідомлення
    const message = err instanceof Error ? err.message.replace(/\s+/g, " ") : String(err);
    console.warn("[kresco-switch] Звірка графіка не вдалася:", message);
    return { key: "schedule", title, status: "fail", detail: message.slice(-200) };
  }
}

/** Активні послуги лише в Kresco мають «В Altegio як…» — інакше рядок випаде з дубля запису. */
async function checkServicesAltegioPair(): Promise<ReadinessCheck> {
  const title = "Усі активні послуги мають пару в Altegio (Каталог послуг → «В Altegio як…»)";
  const missing = await prisma.salonService.findMany({
    where: { isActive: true, altegioWriteAsServiceId: null, altegioLinks: { none: {} } },
    select: { title: true },
    orderBy: { title: "asc" },
  });
  return {
    key: "servicesPair",
    title,
    status: missing.length === 0 ? "ok" : "fail",
    detail:
      missing.length === 0
        ? "Кожна послуга дублюється в Altegio"
        : `Без пари ${missing.length}: ${missing.map((m) => m.title).join(", ")}`.slice(0, 400),
  };
}

/** Попередження (не блокує): активні послуги з нульовою ціною Kresco. */
async function checkServicesPrice(): Promise<ReadinessCheck> {
  const zero = await prisma.salonService.findMany({
    where: { isActive: true, salePrice: { lte: 0 } },
    select: { title: true },
    orderBy: { title: "asc" },
  });
  return {
    key: "servicesPrice",
    title: "Активні послуги мають ціну (не блокує)",
    status: zero.length === 0 ? "ok" : "warn",
    detail: zero.length === 0 ? "Усі з ціною" : `Без ціни ${zero.length}: ${zero.map((z) => z.title).join(", ")}`.slice(0, 400),
  };
}

/**
 * Після перемикання: оборот дня Kresco (чеки) = Altegio (аналітика) за дні з перемикання до вчора (до 7 днів).
 * Розбіжність — запис/чек лишився лише в Kresco або аналітика Altegio рахує інакше.
 */
export async function checkReportsAfterSwitch(state: KrescoModeState, maxDays = 7): Promise<ReadinessCheck | null> {
  if (state.mode === "altegio" || !state.changedAt) return null;
  const title = "Оборот дня Kresco = Altegio (після перемикання, до 7 днів)";
  const switchDay = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Kyiv" }).format(new Date(state.changedAt));
  const today = kyivCalendarTodayYmd();
  const days: string[] = [];
  for (let i = 1; i <= maxDays; i++) {
    const [y, m, d] = today.split("-").map(Number);
    const day = new Date(Date.UTC(y, m - 1, d - i)).toISOString().slice(0, 10);
    if (day < switchDay) break;
    days.push(day);
  }
  if (days.length === 0) return { key: "reportsAfterSwitch", title, status: "ok", detail: "Ще немає повних днів після перемикання" };
  try {
    const { fetchFinanceSummary } = await import("@/lib/altegio/analytics");
    const { fetchKrescoFinanceSummary } = await import("@/lib/finance/report-kresco");
    const diffs: string[] = [];
    for (const day of days) {
      const [a, k] = [
        await fetchFinanceSummary({ date_from: day, date_to: day }),
        await fetchKrescoFinanceSummary(day, day),
      ];
      const diff = Math.round((k.totals.total - a.totals.total) * 100) / 100;
      if (Math.abs(diff) >= 1) diffs.push(`${day}: Kresco ${k.totals.total}, Altegio ${a.totals.total}`);
    }
    return {
      key: "reportsAfterSwitch",
      title,
      status: diffs.length === 0 ? "ok" : "warn",
      detail: diffs.length === 0 ? `Збігається (${days.length} дн.)` : `Розходиться ${diffs.length} з ${days.length}: ${diffs.join("; ")}`.slice(0, 400),
    };
  } catch (err) {
    const message = err instanceof Error ? err.message.replace(/\s+/g, " ") : String(err);
    return { key: "reportsAfterSwitch", title, status: "warn", detail: message.slice(-200) };
  }
}

/**
 * Архів Altegio (для вимкнення 2.11, перемикання не блокує): звірка кожного місяця
 * (записи / фінанси / склад) з Altegio, свіжість звірки, історія рахунків клієнтів.
 */
export async function checkAltegioArchive(): Promise<ReadinessCheck> {
  const title = "Архів Altegio повний (перед вимкненням 2.11)";
  try {
    const { eachMonth } = await import("@/lib/altegio/archive");
    const companyId = String(resolveJournalCompanyId());
    const [earliest, checks, cursors] = await Promise.all([
      prisma.altegioArchiveCursor.findUnique({ where: { companyId_syncKey: { companyId, syncKey: "earliest" } }, select: { cursor: true } }),
      prisma.altegioArchiveMonthCheck.findMany({ where: { companyId } }),
      prisma.altegioArchiveCursor.findMany({ where: { companyId }, select: { syncKey: true, status: true } }),
    ]);
    if (!earliest?.cursor) return { key: "altegioArchive", title, status: "warn", detail: "Архів ще не заливали" };
    const thisMonth = kyivCalendarTodayYmd().slice(0, 7);
    const months = eachMonth(earliest.cursor, kyivCalendarTodayYmd()).map((m) => m.key).filter((k) => k < thisMonth);
    const byKey = new Map(checks.map((c) => [`${c.kyivMonth}:${c.kind}`, c]));
    const problems: string[] = [];
    for (const month of months) {
      for (const kind of ["records", "finance", "storage"]) {
        const c = byKey.get(`${month}:${kind}`);
        if (!c) problems.push(`${month} ${kind}: не звірено`);
        else if (c.apiCount !== c.dbCount || (c.note || "").includes("≠") || (c.note || "").includes("не відповів")) {
          problems.push(`${month} ${kind}: Altegio ${c.apiCount}, архів ${c.dbCount}`);
        }
      }
    }
    const notDone = cursors.filter((c) => c.status !== "success").map((c) => c.syncKey);
    const lastCheck = checks.reduce((max, c) => (c.checkedAt > max ? c.checkedAt : max), new Date(0));
    const ageDays = Math.floor((Date.now() - lastCheck.getTime()) / 86400000);
    const parts = [
      problems.length === 0 ? `Місяців звірено: ${months.length}, розбіжностей немає` : `Розбіжності: ${problems.slice(0, 5).join("; ")}${problems.length > 5 ? ` (+${problems.length - 5})` : ""}`,
      notDone.length ? `Не завершено: ${notDone.join(", ")}` : null,
      `Остання звірка ${ageDays} дн. тому — перед 2.11 фінальна заливка`,
      "Історія рахунків клієнтів не залита: потрібні права мережі в Altegio",
    ].filter(Boolean);
    return { key: "altegioArchive", title, status: "warn", detail: parts.join(". ").slice(0, 500) };
  } catch (err) {
    const message = err instanceof Error ? err.message.replace(/\s+/g, " ") : String(err);
    return { key: "altegioArchive", title, status: "warn", detail: message.slice(-200) };
  }
}

async function checkAltegioCreatedAfterSwitch(state: KrescoModeState): Promise<ReadinessCheck | null> {
  if (state.mode === "altegio" || !state.changedAt) return null;
  const count = await prisma.salonAppointment.count({
    where: { source: "altegio", createdAt: { gte: new Date(state.changedAt) }, status: { not: "deleted" } },
  });
  return {
    key: "altegioCreated",
    title: "Записи, створені прямо в Altegio після перемикання",
    status: count === 0 ? "ok" : "warn",
    detail: count === 0 ? "Немає" : `${count} — хтось працює в Altegio (або онлайн-запис)`,
  };
}

export async function buildReadiness() {
  const state = await getKrescoModeState();
  const [token, mirrors, deposits, manual, altegioCreated] = await Promise.all([
    checkAltegioToken(),
    checkPendingMirrors(),
    checkDeposits(),
    loadManualChecklist(),
    checkAltegioCreatedAfterSwitch(state),
  ]);
  // Графік і послуги — після решти: менше одночасних з'єднань з базою
  const schedule = await checkSchedule();
  const servicesPair = await checkServicesAltegioPair();
  const servicesPrice = await checkServicesPrice();
  const reportsAfterSwitch = await checkReportsAfterSwitch(state);
  const altegioArchive = await checkAltegioArchive();
  const manualChecks: ReadinessCheck[] = MANUAL_ITEMS.map((item) => {
    const mark = manual[item.key];
    return {
      key: item.key,
      title: item.title,
      status: mark?.done ? "ok" : "fail",
      detail: mark?.done
        ? `Позначив ${mark.by}, ${new Date(mark.at).toLocaleString("uk-UA", { timeZone: "Europe/Kyiv" })}`
        : "Не позначено",
      manual: true,
    };
  });
  const checks = [token, mirrors, deposits, schedule, servicesPair, servicesPrice, altegioArchive, ...manualChecks];
  return {
    state,
    checks,
    monitor: [altegioCreated, reportsAfterSwitch].filter((c): c is ReadinessCheck => Boolean(c)),
    // «warn» — попередження, не блокує
    ready: checks.every((c) => c.status !== "fail"),
  };
}
