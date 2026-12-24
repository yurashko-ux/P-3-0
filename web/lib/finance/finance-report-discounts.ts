import { ALTEGIO_ENV } from "@/lib/altegio";
import { fetchMtdDiscountSourcesByStaffId } from "@/lib/altegio/mtd-discount";
import {
  fetchServiceDiscountVisitDetails,
  type DiscountVisitDetail,
} from "@/lib/altegio/records";
import {
  fetchZReportDiscountVisitDetails,
  fetchZReportMtdTurnoverByMasterId,
} from "@/lib/altegio/z-report-turnover";

function formatDateISO(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function monthRange(year: number, month: number): {
  from: string;
  to: string;
} {
  const fromDate = new Date(year, month - 1, 1);
  const toDate = new Date(year, month, 0);
  return {
    from: formatDateISO(fromDate),
    to: formatDateISO(toDate),
  };
}

function sumMoneyMapValues(values: Map<number, number>): number {
  let total = 0;
  for (const value of values.values()) {
    total += Number(value) || 0;
  }
  return Math.round(total * 100) / 100;
}

export function resolveAltegioLocationIdForFinanceReport(): number | null {
  const raw =
    process.env.ALTEGIO_COMPANY_ID?.trim() ||
    ALTEGIO_ENV.PARTNER_ID ||
    ALTEGIO_ENV.APPLICATION_ID ||
    "";
  const locationId = Number(raw);
  return Number.isFinite(locationId) && locationId > 0 ? locationId : null;
}

function getTodayKyivDayForFinanceReport(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Kyiv",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

export function getFinanceReportDiscountPeriod(year: number, month: number): { start: string; end: string } | null {
  const { from, to } = monthRange(year, month);
  const reportMonth = `${year}-${String(month).padStart(2, "0")}`;
  const todayKyivDay = getTodayKyivDayForFinanceReport();
  const todayMonth = todayKyivDay.slice(0, 7);

  if (reportMonth > todayMonth) return null;

  return {
    start: from,
    end: reportMonth === todayMonth ? todayKyivDay : to,
  };
}

export async function fetchDiscountTotalForDateRange(dateFrom: string, dateTo: string): Promise<number> {
  const locationId = resolveAltegioLocationIdForFinanceReport();
  if (!locationId) {
    console.warn("[finance-report] Не вдалося отримати знижку: ALTEGIO_COMPANY_ID не налаштовано або невалідний");
    return 0;
  }

  try {
    const zDiscountSrc = await fetchZReportMtdTurnoverByMasterId(locationId, dateFrom, dateTo);
    if (zDiscountSrc.ok) {
      const totalDiscount = sumMoneyMapValues(zDiscountSrc.discountByMasterId);
      console.log("[finance-report] 📊 Знижка за період із Z-звіту:", {
        locationId,
        dateFrom,
        dateTo,
        totalDiscount,
        zDaysSucceeded: zDiscountSrc.daysSucceeded,
      });
      return totalDiscount;
    }

    const discounts = await fetchMtdDiscountSourcesByStaffId(locationId, dateFrom, dateTo, {
      countPerPage: 1000,
      delayMs: 80,
      maxPages: 80,
    });
    const servicesDiscount = sumMoneyMapValues(discounts.servicesDiscountByStaffId);
    const storageDiscount = sumMoneyMapValues(discounts.storageDiscountByStaffId);
    const totalDiscount = Math.round((servicesDiscount + storageDiscount) * 100) / 100;
    console.log("[finance-report] 📊 Знижка за період fallback із records:", {
      locationId,
      dateFrom,
      dateTo,
      zReason: zDiscountSrc.ok === false ? zDiscountSrc.reason : "unknown",
      servicesDiscount,
      storageDiscount,
      totalDiscount,
      recordsOk: discounts.recordsOk,
      recordsScanned: discounts.recordsScanned,
      recordsReason: discounts.recordsReason,
    });
    return totalDiscount;
  } catch (err) {
    console.warn(
      "[finance-report] Не вдалося отримати суму знижки за період:",
      err instanceof Error ? err.message : err,
    );
    return 0;
  }
}

export async function fetchFinanceReportDiscountTotal(year: number, month: number): Promise<number> {
  const period = getFinanceReportDiscountPeriod(year, month);
  if (!period) {
    console.warn("[finance-report] Знижка зі статистики не рахується для майбутнього звітного місяця", {
      year,
      month,
    });
    return 0;
  }

  const split = await splitDiscountPeriodBySwitch(period.start, period.end);
  let total = 0;
  if (split.altegio) total += await fetchDiscountTotalForDateRange(split.altegio.start, split.altegio.end);
  if (split.kresco) {
    const details = await fetchKrescoDiscountDetails(split.kresco.start, split.kresco.end);
    total += details.reduce((sum, row) => sum + row.discount, 0);
  }
  return Math.round(total * 100) / 100;
}

/** День перемикання на Kresco ділить період знижок: до нього — Altegio (Z-звіт), з нього — чеки Kresco. */
async function splitDiscountPeriodBySwitch(
  start: string,
  end: string,
): Promise<{ altegio: { start: string; end: string } | null; kresco: { start: string; end: string } | null }> {
  const { getKrescoModeState } = await import("@/lib/kresco-mode");
  const state = await getKrescoModeState();
  const switchDay =
    state.mode !== "altegio" && state.changedAt
      ? new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Kyiv" }).format(new Date(state.changedAt))
      : "";
  if (!switchDay || switchDay > end) return { altegio: { start, end }, kresco: null };
  if (switchDay <= start) return { altegio: null, kresco: { start, end } };
  const [y, m, d] = switchDay.split("-").map(Number);
  const dayBefore = new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10);
  return { altegio: { start, end: dayBefore }, kresco: { start: switchDay, end } };
}

/**
 * Знижки з чеків Kresco: по рядку послуги базова ціна × кількість − сума рядка;
 * по товару (базова ціна з картки − ціна продажу) × кількість, якщо базову ціну записано (чеки Kresco).
 */
export async function fetchKrescoDiscountDetails(start: string, end: string): Promise<DiscountVisitDetail[]> {
  const { prisma } = await import("@/lib/prisma");
  const checkouts = await prisma.salonCheckout.findMany({
    where: { kyivDay: { gte: start, lte: end }, status: { not: "void" }, appointment: { status: { not: "deleted" } } },
    select: {
      kyivDay: true,
      goodLines: { select: { title: true, quantity: true, salePrice: true, basePrice: true } },
      appointment: {
        select: {
          altegioRecordId: true,
          altegioVisitId: true,
          altegioStaffId: true,
          staffName: true,
          clientName: true,
          lines: { select: { title: true, amount: true, cost: true, firstCost: true } },
        },
      },
    },
  });
  const rows: DiscountVisitDetail[] = [];
  for (const c of checkouts) {
    const a = c.appointment;
    if (!a) continue;
    for (const line of a.lines) {
      const discount =
        Math.round(((Number(line.firstCost) || 0) * (Number(line.amount) || 0) - (Number(line.cost) || 0)) * 100) / 100;
      if (discount < 0.01) continue;
      const [first, ...rest] = (a.clientName || "").trim().split(/\s+/);
      rows.push({
        clientId: null,
        clientName: first || "Клієнт",
        clientLastName: rest.join(" "),
        visitDate: c.kyivDay,
        recordId: a.altegioRecordId,
        visitId: a.altegioVisitId,
        staffId: a.altegioStaffId,
        staffName: a.staffName || "",
        serviceTitle: line.title,
        discount,
      });
    }
    for (const good of c.goodLines) {
      if (good.basePrice == null) continue;
      const discount =
        Math.round(((Number(good.basePrice) || 0) - (Number(good.salePrice) || 0)) * (Number(good.quantity) || 0) * 100) / 100;
      if (discount < 0.01) continue;
      const [first, ...rest] = (a.clientName || "").trim().split(/\s+/);
      rows.push({
        clientId: null,
        clientName: first || "Клієнт",
        clientLastName: rest.join(" "),
        visitDate: c.kyivDay,
        recordId: a.altegioRecordId,
        visitId: a.altegioVisitId,
        staffId: a.altegioStaffId,
        staffName: a.staffName || "",
        serviceTitle: `Товар: ${good.title}`,
        discount,
      });
    }
  }
  console.log("[finance-report] Знижки з чеків Kresco", {
    start,
    end,
    checkouts: checkouts.length,
    rows: rows.length,
    total: Math.round(rows.reduce((s, r) => s + r.discount, 0) * 100) / 100,
  });
  return rows;
}

export async function fetchFinanceReportDiscountDetails(year: number, month: number): Promise<DiscountVisitDetail[]> {
  const period = getFinanceReportDiscountPeriod(year, month);
  if (!period) return [];
  const split = await splitDiscountPeriodBySwitch(period.start, period.end);
  const rows: DiscountVisitDetail[] = [];
  if (split.altegio) rows.push(...(await fetchAltegioDiscountDetails(year, month, split.altegio)));
  if (split.kresco) rows.push(...(await fetchKrescoDiscountDetails(split.kresco.start, split.kresco.end)));
  return rows;
}

async function fetchAltegioDiscountDetails(
  year: number,
  month: number,
  period: { start: string; end: string },
): Promise<DiscountVisitDetail[]> {
  const locationId = resolveAltegioLocationIdForFinanceReport();
  if (!locationId) return [];

  const zDetails = await fetchZReportDiscountVisitDetails(locationId, period.start, period.end, {
    delayMsBetweenDays: 80,
  });
  if (zDetails.ok && zDetails.details.length > 0) {
    console.log("[finance-report] 📊 Деталізація знижок із Z-звіту:", {
      year,
      month,
      rows: zDetails.details.length,
      total: zDetails.total,
      daysSucceeded: zDetails.daysSucceeded,
    });
    return zDetails.details;
  }

  if (zDetails.ok === false) {
    console.warn("[finance-report] Не вдалося отримати деталізацію знижок із Z-звіту, fallback на records:", {
      year,
      month,
      reason: zDetails.reason,
      partialTotal: zDetails.total,
      partialRows: zDetails.details.length,
    });
  }

  const result = await fetchServiceDiscountVisitDetails(locationId, period.start, period.end, {
    countPerPage: 1000,
    delayMs: 80,
    maxPages: 80,
  });

  if (result.ok === false) {
    console.warn("[finance-report] Не вдалося отримати деталізацію знижок по візитах:", {
      year,
      month,
      reason: result.reason,
      partialDetails: result.details.length,
      partialTotal: result.total,
    });
  }

  return result.details;
}
