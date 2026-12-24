// KPI майстрів: чисті функції без БД (клієнтська база, консультації, нові, повернення, прогноз).
//
// Візит = усі записи клієнтки за один день: майстри йдуть і паралельно, і поспіль окремими записами.
// Клієнтка належить майстру останнього платного візиту. Якщо майстрів у візиті кілька —
// тому, хто проводив їй консультацію (рішення власника 24.12.2026).

import { ACTIVE_BASE_MAX_DAYS, RETURN_DUE_AFTER_DAYS } from "@/lib/inactive-base/days-since-last-visit";
import { addKyivDays } from "@/lib/inactive-base/lifecycle";

/** Рядок для платних візитів, у яких немає жодного майстра. */
export const NO_MASTER_ID = "none";

/** Корекція вчасно: наступний візит не раніше 4 тижнів (раніше — це переробка) і не пізніше 12. */
export const CORRECTION_MIN_DAYS = 28;
export const CORRECTION_MAX_DAYS = 84;
/** За скільки останніх днів беремо строки корекції: за один місяць їх замало для відсотка. */
const CORRECTION_WINDOW_DAYS = 90;

export type KpiAppointment = {
  clientKey: string;
  kyivDay: string;
  /** мс: порядок записів у межах дня */
  startMs: number;
  attendance: number | null;
  paid: boolean;
  consultation: boolean;
  /** Є нарощування (зняття сюди не входить). */
  hair: boolean;
  /** Лише зняття: це не повернення на корекцію. */
  removalOnly: boolean;
  /** Працівники запису (id картки Команди), основний — перший. */
  staff: string[];
};

export type KpiClientCard = {
  /** Платні візити до поточного запису картки: база з повної історії Altegio. */
  paidRecordsInHistoryCount: number | null;
};

export type KpiVisit = { day: string; startMs: number; owner: string; masters: string[]; staff: string[]; records: number; hair: boolean; removalOnly: boolean };

export type KpiClient = {
  key: string;
  visits: KpiVisit[];
  /** Найближчий платний запис, що ще не відбувся (YYYY-MM-DD). */
  nextBookingDay: string | null;
  /** Є платні візити, старші за журнал. */
  hasOlderHistory: boolean;
};

export type ClientStatus = "active" | "due" | "lost";

export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/** Кому належить клієнтка після візиту. consultStaff — хто проводив її останню консультацію до візиту. */
export function resolveVisitOwner(staff: string[], isMaster: (id: string) => boolean, consultStaff: string[]): string {
  const masters = staff.filter(isMaster);
  if (masters.length === 0) return NO_MASTER_ID;
  if (masters.length === 1) return masters[0];
  // Консультацію міг проводити адміністратор або майстер поза цим візитом — тоді основний учасник
  return consultStaff.find((id) => masters.includes(id)) ?? masters[0];
}

/**
 * Історія клієнтки станом на refDay. includeBookings = false для минулих місяців:
 * які записи існували на ту дату, журнал не знає.
 */
export function buildClient(
  key: string,
  rows: KpiAppointment[],
  isMaster: (id: string) => boolean,
  refDay: string,
  includeBookings: boolean,
  card?: KpiClientCard,
): KpiClient {
  const sorted = [...rows].sort((a, b) => a.kyivDay.localeCompare(b.kyivDay) || a.startMs - b.startMs);
  const consults = sorted.filter((r) => r.consultation && r.attendance === 1);
  const byDay = new Map<string, KpiAppointment[]>();
  for (const row of sorted) {
    if (!row.paid || row.attendance !== 1 || row.kyivDay > refDay) continue;
    byDay.set(row.kyivDay, [...(byDay.get(row.kyivDay) ?? []), row]);
  }
  const visits: KpiVisit[] = [];
  for (const [day, dayRows] of byDay) {
    const staff = [...new Set(dayRows.flatMap((r) => r.staff))];
    const consult = consults.filter((c) => c.kyivDay <= day).pop();
    visits.push({
      day,
      startMs: dayRows[0].startMs,
      owner: resolveVisitOwner(staff, isMaster, consult?.staff ?? []),
      masters: staff.filter(isMaster),
      staff,
      records: dayRows.length,
      hair: dayRows.some((r) => r.hair),
      removalOnly: dayRows.every((r) => r.removalOnly),
    });
  }
  const bookings = sorted.filter((r) => r.paid && r.kyivDay >= refDay && r.attendance !== 1 && r.attendance !== -1);

  // Лічильник картки рахує візити до її поточного запису (найближчий майбутній, інакше останній минулий).
  // Порівнюємо з кількістю записів журналу, а не днів: паралельні записи Altegio міг рахувати окремо.
  const paidRows = sorted.filter((r) => r.paid && r.attendance !== -1);
  const attendedAll = paidRows.filter((r) => r.attendance === 1);
  const current = paidRows.find((r) => r.attendance !== 1 && r.kyivDay >= refDay) ?? attendedAll[attendedAll.length - 1];
  const journalPrior = current ? attendedAll.filter((r) => r.kyivDay < current.kyivDay).length : 0;
  const hasOlderHistory = (card?.paidRecordsInHistoryCount ?? 0) > journalPrior;

  return { key, visits, nextBookingDay: includeBookings ? (bookings[0]?.kyivDay ?? null) : null, hasOlderHistory };
}

/** 0–60 днів — активна; 61–100 без запису — час повертатись (ще активна); понад 100 без запису — втрачена. */
export function clientStatus(lastVisitDay: string, nextBookingDay: string | null, refDay: string): ClientStatus {
  if (nextBookingDay) return "active";
  const days = daysBetween(lastVisitDay, refDay);
  if (days > ACTIVE_BASE_MAX_DAYS) return "lost";
  return days > RETURN_DUE_AFTER_DAYS ? "due" : "active";
}

export const KPI_LISTS = [
  "active",
  "due",
  "lost",
  "lostMonth",
  "new",
  "moved",
  "movedMonth",
  "consultations",
  "converted",
  "rebooked",
  "notRebooked",
] as const;
export type KpiList = (typeof KPI_LISTS)[number];

export type KpiListItem = {
  clientKey: string;
  /** Дата, про яку список: останній візит, перший візит або консультація. */
  day: string;
  daysAgo: number;
  nextBookingDay: string | null;
  /** Для «пішли до іншого»: до кого. */
  toMemberId?: string;
};

export type BaseKpi = {
  /** Усі клієнтки, що належать майстру. */
  total: number;
  lists: Record<KpiList, KpiListItem[]>;
  /** Клієнтки майстра з візитом цього місяця. */
  servedMonth: number;
  /** Візити місяця, у яких брав участь (для середнього чека). */
  visitsMonth: number;
  /** Повернення нових: перший візит 101–200 днів тому і другий до цього ж майстра за 100 днів. */
  newCohort: number;
  newCohortReturned: number;
  /** Візити місяця, у яких майстер продав товар (без волосся). */
  visitsWithGoods: number;
  /** Нарощування, строк корекції яких минув за останні 90 днів, і скільки з них повернулись вчасно до цього ж майстра. */
  correctionDue: number;
  correctionOnTime: number;
  /** Дні між сусідніми візитами активних клієнток за останній рік. */
  visitGaps: number[];
};

export function emptyBaseKpi(): BaseKpi {
  return {
    total: 0,
    lists: Object.fromEntries(KPI_LISTS.map((k) => [k, []])) as unknown as Record<KpiList, KpiListItem[]>,
    servedMonth: 0,
    visitsMonth: 0,
    newCohort: 0,
    newCohortReturned: 0,
    visitsWithGoods: 0,
    correctionDue: 0,
    correctionOnTime: 0,
    visitGaps: [],
  };
}

export function computeBaseKpis(input: {
  clients: KpiClient[];
  appointments: KpiAppointment[];
  /** YYYY-MM-01 */
  monthStart: string;
  /** Сьогодні або останній день минулого місяця. */
  refDay: string;
  /** Хто продав товар (без волосся): `${clientKey}|${день}` → id людей Команди. */
  goodsSellers?: Map<string, Set<string>>;
}): Map<string, BaseKpi> {
  const { monthStart, refDay } = input;
  const out = new Map<string, BaseKpi>();
  const of = (id: string) => {
    let row = out.get(id);
    if (!row) out.set(id, (row = emptyBaseKpi()));
    return row;
  };
  const inMonth = (day: string) => day >= monthStart && day <= refDay;

  for (const client of input.clients) {
    const { visits, nextBookingDay } = client;
    if (visits.length === 0) continue;
    const first = visits[0];
    const last = visits[visits.length - 1];
    const item = (day: string, extra?: Partial<KpiListItem>): KpiListItem => ({
      clientKey: client.key,
      day,
      daysAgo: daysBetween(day, refDay),
      nextBookingDay,
      ...extra,
    });

    // База: рівно один власник
    const own = of(last.owner);
    own.total += 1;
    const status = clientStatus(last.day, nextBookingDay, refDay);
    if (status === "lost") {
      own.lists.lost.push(item(last.day));
      if (inMonth(addKyivDays(last.day, ACTIVE_BASE_MAX_DAYS + 1))) own.lists.lostMonth.push(item(last.day));
    } else {
      own.lists.active.push(item(last.day));
      if (status === "due") own.lists.due.push(item(last.day));
      for (let i = 1; i < visits.length; i++) {
        if (daysBetween(visits[i].day, refDay) <= 365) own.visitGaps.push(daysBetween(visits[i - 1].day, visits[i].day));
      }
    }

    for (const visit of visits) {
      if (!visit.hair) continue;
      const overdue = daysBetween(visit.day, refDay) - CORRECTION_MAX_DAYS;
      if (overdue <= 0 || overdue > CORRECTION_WINDOW_DAYS) continue;
      const row = of(visit.owner);
      row.correctionDue += 1;
      const onTime = visits.some((v) => {
        const gap = daysBetween(visit.day, v.day);
        return gap >= CORRECTION_MIN_DAYS && gap <= CORRECTION_MAX_DAYS && !v.removalOnly && v.masters.includes(visit.owner);
      });
      if (onTime) row.correctionOnTime += 1;
    }

    if (!client.hasOlderHistory) {
      if (inMonth(first.day)) of(first.owner).lists.new.push(item(first.day));
      const age = daysBetween(first.day, refDay);
      if (age > ACTIVE_BASE_MAX_DAYS && age <= ACTIVE_BASE_MAX_DAYS * 2) {
        const row = of(first.owner);
        row.newCohort += 1;
        const back = visits.some(
          (v, i) => i > 0 && daysBetween(first.day, v.day) <= ACTIVE_BASE_MAX_DAYS && v.masters.includes(first.owner),
        );
        if (back) row.newCohortReturned += 1;
      }
    }

    // Пішли до іншого: раніше була клієнткою майстра, а в останньому візиті його взагалі не було
    const previousOwners = new Set(visits.slice(0, -1).map((v) => v.owner));
    for (const owner of previousOwners) {
      if (owner === NO_MASTER_ID || owner === last.owner || last.masters.includes(owner)) continue;
      if (last.owner === NO_MASTER_ID) continue;
      const row = of(owner);
      const lastOwnIndex = visits.map((v) => v.owner === owner || v.masters.includes(owner)).lastIndexOf(true);
      const lastOwn = visits[lastOwnIndex];
      const moved = item(lastOwn.day, { toMemberId: last.owner });
      row.lists.moved.push(moved);
      if (inMonth(visits[lastOwnIndex + 1].day)) row.lists.movedMonth.push(moved);
    }

    // Наступний візит: клієнтки цього місяця, які після візиту вже мають запис або прийшли знову
    const monthOwners = new Map<string, KpiVisit>();
    for (const visit of visits) {
      if (!inMonth(visit.day)) continue;
      const sellers = input.goodsSellers?.get(`${client.key}|${visit.day}`);
      for (const id of visit.staff) {
        of(id).visitsMonth += 1;
        if (sellers?.has(id)) of(id).visitsWithGoods += 1;
      }
      if (!monthOwners.has(visit.owner)) monthOwners.set(visit.owner, visit);
    }
    for (const [owner, visit] of monthOwners) {
      const row = of(owner);
      row.servedMonth += 1;
      const again = nextBookingDay != null || last.day > visit.day;
      row.lists[again ? "rebooked" : "notRebooked"].push(item(visit.day));
    }
  }

  // Консультації: кожен, на кому запис у день візиту (адміністратор — це норма), один раз на клієнтку за день
  const paidByClient = new Map<string, KpiAppointment[]>();
  for (const row of input.appointments) {
    if (!row.paid || row.attendance === -1) continue;
    const list = paidByClient.get(row.clientKey);
    if (list) list.push(row);
    else paidByClient.set(row.clientKey, [row]);
  }
  const seen = new Set<string>();
  for (const row of input.appointments) {
    if (!row.consultation || row.paid || row.attendance !== 1 || !inMonth(row.kyivDay)) continue;
    const who = row.staff[0] ?? NO_MASTER_ID;
    const key = `${who}|${row.clientKey}|${row.kyivDay}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const kpi = of(who);
    const next = (paidByClient.get(row.clientKey) ?? [])
      .filter((p) => p.kyivDay > row.kyivDay || (p.kyivDay === row.kyivDay && p.startMs >= row.startMs))
      .sort((a, b) => a.startMs - b.startMs)[0];
    const entry: KpiListItem = {
      clientKey: row.clientKey,
      day: row.kyivDay,
      daysAgo: daysBetween(row.kyivDay, refDay),
      nextBookingDay: next?.kyivDay ?? null,
    };
    kpi.lists.consultations.push(entry);
    if (next) kpi.lists.converted.push(entry);
  }
  return out;
}

export function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

/** Факт / робочі дні, що минули × усі робочі дні місяця. Без графіка прогнозу немає. */
export function forecastMonth(fact: number, elapsedDays: number, totalDays: number): number | null {
  if (elapsedDays <= 0 || totalDays <= 0) return null;
  return Math.round((fact / elapsedDays) * Math.max(totalDays, elapsedDays));
}

export type SalesValues = { servicesUah: number; hairUah: number; goodsUah: number; turnoverUah: number };

export const DEFAULT_GROWTH_PCT = 10;

/** Середнє за місяці, коли майстер мав продажі: місяці до початку роботи його не занижують. */
export function averageSales(months: SalesValues[]): SalesValues | null {
  const active = months.filter((m) => m.turnoverUah > 0);
  if (active.length === 0) return null;
  const avg = (key: "servicesUah" | "hairUah" | "goodsUah") =>
    Math.round(active.reduce((sum, m) => sum + m[key], 0) / active.length);
  const parts = { servicesUah: avg("servicesUah"), hairUah: avg("hairUah"), goodsUah: avg("goodsUah") };
  return { ...parts, turnoverUah: parts.servicesUah + parts.hairUah + parts.goodsUah };
}

/** План = середнє + відсоток, кожна частина до сотень; оборот — сума частин. */
export function planFromAverage(average: SalesValues | null, growthPct: number): SalesValues | null {
  if (!average) return null;
  const grow = (value: number) => Math.max(0, Math.round((value * (1 + growthPct / 100)) / 100) * 100);
  const parts = {
    servicesUah: grow(average.servicesUah),
    hairUah: grow(average.hairUah),
    goodsUah: grow(average.goodsUah),
  };
  return { ...parts, turnoverUah: parts.servicesUah + parts.hairUah + parts.goodsUah };
}

/** Менша база дає випадкову цифру: одна клієнтка змінює результат на десятки відсотків. */
export const MIN_BASE_FOR_TARGET = 10;

/**
 * Оборот на одну активну клієнтку за місяць: сума обороту / сума активних баз на кінець тих самих місяців.
 * Уже враховує, що частина бази цього місяця не приходить. null — база замала.
 */
export function turnoverPerActive(months: Array<{ turnoverUah: number; active: number }>): number | null {
  const used = months.filter((m) => m.turnoverUah > 0 && m.active > 0);
  const active = used.reduce((sum, m) => sum + m.active, 0);
  if (used.length === 0 || active / used.length < MIN_BASE_FOR_TARGET) return null;
  return used.reduce((sum, m) => sum + m.turnoverUah, 0) / active;
}

/** Скільки активних клієнток треба, щоб вийшов план обороту. */
export function neededBase(planUah: number | null | undefined, perActiveUah: number | null): number | null {
  return planUah && perActiveUah ? Math.ceil(planUah / perActiveUah - 1e-9) : null;
}
