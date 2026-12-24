// KPI майстрів: дані з журналу Kresco (записи з 05.2024), чеків, графіка і планів. Лише читання.
//
// Запити до БД (лише при відкритті сторінки, крону немає):
// 1 команда + сторінки записів журналу (по 1500, зараз ~4) + 1 картки + 1 графік + 1 плани
// + 1 продажі товарів + по 2 на кожен місяць чеків (цей і попередній). Підказки планів додають ще 4.
// База записів кешується в пам'яті інстансу на 2 хвилини — кліки по списках її не перечитують.

import { prisma } from "@/lib/prisma";
import { isConsultation, isPaid } from "@/lib/direct-journal-state";
import { clipToSlots, hmToMin, kyivMinutesOfDay, unionMinutes } from "@/lib/journal/day-workload";
import { isHairExtensionServiceTitle } from "@/lib/direct-state-helper";
import { lineStaffKeys, parseStaffKey } from "@/lib/journal/staff-key";
import { buildPayrollMonth, daysOfMonth } from "@/lib/team/pay-accrual-month";
import {
  buildClient,
  computeBaseKpis,
  emptyBaseKpi,
  forecastMonth,
  median,
  NO_MASTER_ID,
  planTurnover,
  type BaseKpi,
  type KpiAppointment,
  type KpiList,
  type PlanValues,
} from "@/lib/team/kpi/compute";

const PAGE = 1500;
const CACHE_MS = 2 * 60_000;

export type SalesValues = { servicesUah: number; hairUah: number; goodsUah: number; turnoverUah: number };

export type MasterKpiRow = {
  memberId: string;
  name: string;
  /** master — повний рядок; consultant — лише консультації; none — візити без майстра */
  kind: "master" | "consultant" | "none";
  /** Прихований у Команді (звільнений), але за ним є клієнтки або продажі. */
  hidden: boolean;
  total: number;
  counts: Record<KpiList, number>;
  activePct: number | null;
  conversionPct: number | null;
  rebookPct: number | null;
  newCohort: number;
  newReturnPct: number | null;
  sales: SalesValues;
  plan: PlanValues & { totalUah: number | null };
  planPct: { services: number | null; hair: number | null; goods: number | null; turnover: number | null };
  forecast: SalesValues | null;
  workloadPct: number | null;
  goodsSharePct: number | null;
  noShowPct: number | null;
  /** Повернулись на корекцію за 4–12 тижнів, % нарощувань зі строком за останні 90 днів. */
  correctionPct: number | null;
  correctionDue: number;
  /** Послуги за годину графіка у відпрацьовані дні. */
  servicesPerHourUah: number | null;
  /** % візитів, у яких майстер продав товар (без волосся). */
  goodsVisitsPct: number | null;
  /** Активні клієнтки приходять раз на стільки днів (медіана за рік). */
  visitEveryDays: number | null;
  avgCheckUah: number | null;
  prevAvgCheckUah: number | null;
};

export type MasterKpiMonth = {
  month: string;
  refDay: string;
  isCurrent: boolean;
  isFuture: boolean;
  rows: MasterKpiRow[];
  /** Записи без картки клієнтки: у базу не входять. */
  skippedNoClient: number;
};

type Member = { id: string; name: string; altegioStaffId: number | null; salonRole: string; hiddenAt: Date | null };

type Dataset = {
  memberByStaff: Map<number, string>;
  /** Клієнтка і день запису: щоб привʼязати чек до візиту. */
  visitKeyById: Map<string, string>;
  members: Member[];
  appointments: Array<KpiAppointment & { startMin: number; endMin: number }>;
  names: Map<string, string>;
  cards: Map<string, { paidRecordsInHistoryCount: number | null }>;
  skippedNoClient: number;
};

export function kyivToday(): string {
  return new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Kyiv" });
}

function pct(part: number, whole: number): number | null {
  return whole > 0 ? Math.round((part / whole) * 100) : null;
}

function shiftMonth(month: string, delta: number): string {
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1 + delta, 1)).toISOString().slice(0, 7);
}

async function readAppointments() {
  const query = (cursor?: string) =>
    prisma.salonAppointment.findMany({
      where: { status: { not: "deleted" } },
      orderBy: { id: "asc" },
      take: PAGE,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      select: {
        id: true,
        directClientId: true,
        altegioClientId: true,
        clientName: true,
        datetime: true,
        kyivDay: true,
        seanceLength: true,
        attendance: true,
        altegioStaffId: true,
        teamMemberId: true,
        lines: { select: { title: true, service: { select: { kind: true } } } },
        participants: {
          select: { altegioStaffId: true, teamMemberId: true, isPrimary: true, sortOrder: true },
        },
      },
    });
  // Сторінками: повна історія одним запитом може перевищити ліміт відповіді Accelerate
  const rows: Awaited<ReturnType<typeof query>> = [];
  for (;;) {
    const part = await query(rows[rows.length - 1]?.id);
    rows.push(...part);
    if (part.length < PAGE) return rows;
  }
}

let cache: Promise<Dataset> | null = null;
let cacheAt = 0;

async function readDataset(): Promise<Dataset> {
  const [members, raw, clients] = await Promise.all([
    prisma.teamMember.findMany({
      orderBy: [{ order: "asc" }, { name: "asc" }],
      select: { id: true, name: true, altegioStaffId: true, salonRole: true, hiddenAt: true },
    }),
    readAppointments(),
    prisma.directClient.findMany({
      select: {
        id: true,
        altegioClientId: true,
        firstName: true,
        lastName: true,
        instagramUsername: true,
        paidRecordsInHistoryCount: true,
      },
    }),
  ]);

  const memberIds = new Set(members.map((m) => m.id));
  const memberByStaff = new Map<number, string>();
  for (const m of members) if (m.altegioStaffId) memberByStaff.set(m.altegioStaffId, m.id);
  const memberOf = (row: { altegioStaffId: number | null; teamMemberId: string | null }): string | null => {
    if (row.teamMemberId && memberIds.has(row.teamMemberId)) return row.teamMemberId;
    return row.altegioStaffId ? (memberByStaff.get(row.altegioStaffId) ?? null) : null;
  };

  const names = new Map<string, string>();
  const cards: Dataset["cards"] = new Map();
  const directByAltegio = new Map<number, string>();
  for (const c of clients) {
    names.set(c.id, [c.firstName, c.lastName].filter(Boolean).join(" ").trim() || c.instagramUsername);
    cards.set(c.id, { paidRecordsInHistoryCount: c.paidRecordsInHistoryCount });
    if (c.altegioClientId) directByAltegio.set(c.altegioClientId, c.id);
  }

  let skippedNoClient = 0;
  const appointments: Dataset["appointments"] = [];
  const visitKeyById = new Map<string, string>();
  for (const row of raw) {
    const paid = isPaid({ lines: toLines(row.lines) });
    const consultation = isConsultation({ lines: toLines(row.lines) });
    const clientKey =
      row.directClientId ??
      (row.altegioClientId ? (directByAltegio.get(row.altegioClientId) ?? `altegio:${row.altegioClientId}`) : null);
    if (!clientKey) {
      if (paid || consultation) skippedNoClient += 1;
      continue;
    }
    if (!names.has(clientKey)) names.set(clientKey, row.clientName?.trim() || "Без імені");
    visitKeyById.set(row.id, `${clientKey}|${row.kyivDay}`);
    // Основний учасник — перший: колонка запису, далі решта команди
    const participants = [...row.participants].sort(
      (a, b) => Number(b.isPrimary) - Number(a.isPrimary) || a.sortOrder - b.sortOrder,
    );
    const staff = [memberOf(row), ...participants.map(memberOf)].filter((id): id is string => Boolean(id));
    const startMin = kyivMinutesOfDay(row.datetime);
    appointments.push({
      clientKey,
      kyivDay: row.kyivDay,
      startMs: row.datetime.getTime(),
      attendance: row.attendance,
      paid,
      consultation,
      hair: row.lines.some((l) => isHairExtensionServiceTitle(l.title) || l.service?.kind === "hair"),
      removalOnly: row.lines.length > 0 && row.lines.every((l) => /зняття/i.test(l.title)),
      staff: [...new Set(staff)],
      startMin,
      endMin: startMin + Math.max(0, Math.round((Number(row.seanceLength) || 0) / 60)),
    });
  }
  console.log(
    `[team/kpi] журнал: записів ${raw.length}, карток ${clients.length}, без клієнтки ${skippedNoClient}`,
  );
  return { memberByStaff, visitKeyById, members, appointments, names, cards, skippedNoClient };
}

function toLines(lines: Array<{ title: string; service: { kind: string } | null }>) {
  return lines.map((l) => ({ title: l.title, cost: 0, kind: l.service?.kind }));
}

function loadDataset(): Promise<Dataset> {
  if (!cache || Date.now() - cacheAt > CACHE_MS) {
    cacheAt = Date.now();
    const next = readDataset();
    cache = next;
    // Невдале читання не кешуємо
    next.catch(() => {
      if (cache === next) cache = null;
    });
  }
  return cache;
}

function periodOf(month: string) {
  const today = kyivToday();
  const days = daysOfMonth(month);
  if (days.length === 0) throw new Error("Місяць має бути у форматі YYYY-MM");
  const lastDay = days[days.length - 1];
  const isFuture = days[0] > today;
  const isPast = lastDay < today;
  return {
    days,
    today,
    monthStart: days[0],
    lastDay,
    refDay: isPast ? lastDay : today,
    isFuture,
    isPast,
    isCurrent: !isPast && !isFuture,
  };
}

function baseKpis(data: Dataset, month: string, goodsSellers?: Map<string, Set<string>>) {
  const period = periodOf(month);
  const masters = new Set(data.members.filter((m) => m.salonRole === "master").map((m) => m.id));
  const byClient = new Map<string, KpiAppointment[]>();
  for (const row of data.appointments) {
    const list = byClient.get(row.clientKey);
    if (list) list.push(row);
    else byClient.set(row.clientKey, [row]);
  }
  const clients = [...byClient].map(([key, rows]) =>
    buildClient(key, rows, (id) => masters.has(id), period.refDay, !period.isPast, data.cards.get(key)),
  );
  return {
    period,
    masters,
    base: computeBaseKpis({
      clients,
      appointments: data.appointments,
      monthStart: period.monthStart,
      refDay: period.refDay,
      goodsSellers,
    }),
  };
}

/** Продажі місяця як у «Нарахування ЗП»: кожен виконавець отримує повну суму рядка. */
async function salesOfMonth(month: string) {
  const payroll = await buildPayrollMonth(month);
  const sales = new Map<string, SalesValues & { workedDays: Set<string> }>();
  for (const person of payroll.people) {
    const row = { servicesUah: 0, hairUah: 0, goodsUah: 0, turnoverUah: 0, workedDays: new Set<string>() };
    for (const day of payroll.days) {
      const cell = payroll.cells[day]?.[person.id];
      if (!cell) continue;
      row.servicesUah += cell.servicesUah;
      row.hairUah += cell.hairSalesUah;
      row.goodsUah += cell.goodsUah - cell.hairSalesUah;
      if (cell.worked) row.workedDays.add(day);
    }
    row.servicesUah = Math.round(row.servicesUah);
    row.hairUah = Math.round(row.hairUah);
    row.goodsUah = Math.round(row.goodsUah);
    row.turnoverUah = row.servicesUah + row.hairUah + row.goodsUah;
    sales.set(person.id, row);
  }
  return sales;
}

/** Чеки місяця з товарами без волосся. Продавець, як у ЗП: вказаний у рядку товару, інакше всі учасники запису. */
function readGoodsSales(from: string, to: string) {
  return prisma.salonCheckout.findMany({
    where: {
      kyivDay: { gte: from, lte: to },
      status: { not: "void" },
      appointment: { status: { not: "deleted" } },
      goodLines: { some: { quantity: { gt: 0 }, product: { isHair: false } } },
    },
    select: {
      appointmentId: true,
      goodLines: { where: { quantity: { gt: 0 }, product: { isHair: false } }, select: { productId: true } },
      appointment: {
        select: {
          participants: { select: { altegioStaffId: true, teamMemberId: true } },
          goodLines: { select: { productId: true, staffIdsJson: true, teamMemberIdsJson: true } },
        },
      },
    },
  });
}

function goodsSellersOf(data: Dataset, checkouts: Awaited<ReturnType<typeof readGoodsSales>>) {
  const memberOf = (ref: { altegioStaffId: number | null; teamMemberId: string | null }) =>
    (ref.altegioStaffId ? data.memberByStaff.get(ref.altegioStaffId) : null) ?? ref.teamMemberId;
  const out = new Map<string, Set<string>>();
  for (const checkout of checkouts) {
    const key = data.visitKeyById.get(checkout.appointmentId);
    if (!key) continue;
    const sellers = out.get(key) ?? new Set<string>();
    for (const good of checkout.goodLines) {
      const explicit = checkout.appointment.goodLines
        .filter((line) => line.productId === good.productId)
        .flatMap((line) => lineStaffKeys(line).map(parseStaffKey));
      for (const ref of explicit.length > 0 ? explicit : checkout.appointment.participants) {
        const id = memberOf(ref);
        if (id) sellers.add(id);
      }
    }
    out.set(key, sellers);
  }
  return out;
}

function parseSlots(raw: unknown): Array<[number, number]> {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((slot): Array<[number, number]> => {
    const from = hmToMin(String(slot?.from ?? ""));
    const to = hmToMin(String(slot?.to ?? ""));
    return from != null && to != null && to > from ? [[from, to]] : [];
  });
}

export async function loadMasterKpiMonth(month: string): Promise<MasterKpiMonth> {
  const { monthStart, lastDay } = periodOf(month);
  const [data, sales, prevSales, workDays, plans, goodsSales] = await Promise.all([
    loadDataset(),
    salesOfMonth(month),
    salesOfMonth(shiftMonth(month, -1)),
    prisma.teamWorkDay.findMany({
      where: { kyivDay: { gte: monthStart, lte: lastDay } },
      select: { altegioStaffId: true, teamMemberId: true, kyivDay: true, slots: true },
    }),
    prisma.teamMasterPlan.findMany({ where: { month } }),
    readGoodsSales(monthStart, lastDay),
  ]);
  const { period, masters, base } = baseKpis(data, month, goodsSellersOf(data, goodsSales));
  const { base: prevBase } = baseKpis(data, shiftMonth(month, -1));
  const planByMember = new Map(plans.map((p) => [p.teamMemberId, p]));

  const memberByStaff = new Map(data.members.filter((m) => m.altegioStaffId).map((m) => [m.altegioStaffId!, m.id]));
  const schedule = new Map<string, Map<string, Array<[number, number]>>>();
  for (const day of workDays) {
    const id = day.teamMemberId ?? (day.altegioStaffId ? memberByStaff.get(day.altegioStaffId) : null);
    const slots = parseSlots(day.slots);
    if (!id || slots.length === 0) continue;
    const own = schedule.get(id) ?? new Map<string, Array<[number, number]>>();
    own.set(day.kyivDay, slots);
    schedule.set(id, own);
  }

  // Записи місяця по працівнику і дню: завантаженість і неявки (лише дні, що вже минули, та сьогодні)
  const busy = new Map<string, Array<[number, number]>>();
  const marks = new Map<string, { all: number; missed: number }>();
  for (const row of data.appointments) {
    if (row.kyivDay < monthStart || row.kyivDay > period.refDay) continue;
    for (const id of row.staff) {
      if (row.attendance === 1 || row.attendance === -1) {
        const mark = marks.get(id) ?? { all: 0, missed: 0 };
        mark.all += 1;
        if (row.attendance === -1) mark.missed += 1;
        marks.set(id, mark);
      }
      if (row.attendance === -1) continue;
      const key = `${id}|${row.kyivDay}`;
      const list = busy.get(key) ?? [];
      list.push([row.startMin, row.endMin]);
      busy.set(key, list);
    }
  }

  const toRow = (memberId: string, name: string, kind: MasterKpiRow["kind"], hidden: boolean): MasterKpiRow => {
    const kpi: BaseKpi = base.get(memberId) ?? emptyBaseKpi();
    const sold = sales.get(memberId);
    const prevSold = prevSales.get(memberId);
    const plan = planByMember.get(memberId);
    const planValues: PlanValues = {
      servicesUah: plan?.servicesUah ?? null,
      hairUah: plan?.hairUah ?? null,
      goodsUah: plan?.goodsUah ?? null,
      turnoverUah: plan?.turnoverUah ?? null,
    };
    const planTotal = planTurnover(planValues);
    const fact: SalesValues = {
      servicesUah: sold?.servicesUah ?? 0,
      hairUah: sold?.hairUah ?? 0,
      goodsUah: sold?.goodsUah ?? 0,
      turnoverUah: sold?.turnoverUah ?? 0,
    };
    const planPct = (value: number, target: number | null) => (target ? pct(value, target) : null);

    const own = schedule.get(memberId);
    let working = 0;
    let booked = 0;
    let elapsed = 0;
    let elapsedMinutes = 0;
    for (const [day, slots] of own ?? []) {
      if (day > period.refDay) continue;
      working += unionMinutes(slots);
      booked += unionMinutes((busy.get(`${memberId}|${day}`) ?? []).flatMap(([a, b]) => clipToSlots(a, b, slots)));
      // Сьогодні рахуємо відпрацьованим лише коли вже є чек — інакше прогноз занижений зранку
      if (day < period.today || sold?.workedDays.has(day)) {
        elapsed += 1;
        elapsedMinutes += unionMinutes(slots);
      }
    }
    const predict = (value: number) => (period.isCurrent ? forecastMonth(value, elapsed, own?.size ?? 0) : null);
    const servicesForecast = predict(fact.servicesUah);
    const mark = marks.get(memberId);
    const counts = Object.fromEntries(
      Object.entries(kpi.lists).map(([list, items]) => [list, items.length]),
    ) as Record<KpiList, number>;
    const prevVisits = prevBase.get(memberId)?.visitsMonth ?? 0;

    return {
      memberId,
      name,
      kind,
      hidden,
      total: kpi.total,
      counts,
      activePct: pct(counts.active, kpi.total),
      conversionPct: pct(counts.converted, counts.consultations),
      rebookPct: pct(counts.rebooked, kpi.servedMonth),
      newCohort: kpi.newCohort,
      newReturnPct: pct(kpi.newCohortReturned, kpi.newCohort),
      sales: fact,
      plan: { ...planValues, totalUah: planTotal },
      planPct: {
        services: planPct(fact.servicesUah, planValues.servicesUah),
        hair: planPct(fact.hairUah, planValues.hairUah),
        goods: planPct(fact.goodsUah, planValues.goodsUah),
        turnover: planPct(fact.turnoverUah, planTotal),
      },
      forecast:
        servicesForecast == null
          ? null
          : {
              servicesUah: servicesForecast,
              hairUah: predict(fact.hairUah) ?? 0,
              goodsUah: predict(fact.goodsUah) ?? 0,
              turnoverUah: predict(fact.turnoverUah) ?? 0,
            },
      workloadPct: pct(booked, working),
      goodsSharePct: pct(fact.goodsUah, fact.servicesUah),
      noShowPct: mark ? pct(mark.missed, mark.all) : null,
      correctionPct: pct(kpi.correctionOnTime, kpi.correctionDue),
      correctionDue: kpi.correctionDue,
      servicesPerHourUah: elapsedMinutes > 0 ? Math.round((fact.servicesUah / elapsedMinutes) * 60) : null,
      goodsVisitsPct: pct(kpi.visitsWithGoods, kpi.visitsMonth),
      visitEveryDays: median(kpi.visitGaps),
      avgCheckUah: kpi.visitsMonth > 0 ? Math.round(fact.turnoverUah / kpi.visitsMonth) : null,
      prevAvgCheckUah: prevSold && prevVisits > 0 ? Math.round(prevSold.turnoverUah / prevVisits) : null,
    };
  };

  const rows: MasterKpiRow[] = [];
  for (const member of data.members) {
    const kpi = base.get(member.id);
    const hidden = member.hiddenAt != null;
    if (masters.has(member.id)) {
      if (!hidden || (kpi?.total ?? 0) > 0) rows.push(toRow(member.id, member.name, "master", hidden));
    } else if ((kpi?.lists.consultations.length ?? 0) > 0) {
      rows.push(toRow(member.id, member.name, "consultant", hidden));
    }
  }
  rows.sort((a, b) => rank(a) - rank(b));
  const orphan = base.get(NO_MASTER_ID);
  if (orphan && (orphan.total > 0 || orphan.lists.consultations.length > 0)) {
    rows.push(toRow(NO_MASTER_ID, "Без майстра", "none", false));
  }
  return {
    month,
    refDay: period.refDay,
    isCurrent: period.isCurrent,
    isFuture: period.isFuture,
    rows,
    skippedNoClient: data.skippedNoClient,
  };
}

function rank(row: MasterKpiRow): number {
  if (row.kind === "consultant") return 1;
  return row.hidden ? 2 : 0;
}

export async function loadMasterKpiClients(month: string, memberId: string, list: KpiList) {
  const data = await loadDataset();
  const { base, period } = baseKpis(data, month);
  const memberNames = new Map(data.members.map((m) => [m.id, m.name]));
  const items = base.get(memberId)?.lists[list] ?? [];
  // «Час повертатись»: спершу ті, хто найближче до втрати; решта — від найсвіжіших
  const sorted = [...items].sort((a, b) => (list === "due" ? b.daysAgo - a.daysAgo : a.daysAgo - b.daysAgo));
  return {
    refDay: period.refDay,
    clients: sorted.map((item) => ({
      directClientId: item.clientKey.startsWith("altegio:") ? null : item.clientKey,
      name: data.names.get(item.clientKey) ?? "Без імені",
      day: item.day,
      daysAgo: item.daysAgo,
      nextBookingDay: item.nextBookingDay,
      toMaster: item.toMemberId ? (memberNames.get(item.toMemberId) ?? null) : null,
    })),
  };
}

/** Середнє за 3 місяці перед місяцем плану; місяці без продажів (ще не працював) не рахуємо. */
export async function loadPlanSuggestions(month: string): Promise<Record<string, SalesValues>> {
  const current = kyivToday().slice(0, 7);
  // Для майбутнього місяця останні три завершені: поточний ще неповний і занизив би підказку
  const anchor = month > current ? current : month;
  const months = await Promise.all([1, 2, 3].map((n) => salesOfMonth(shiftMonth(anchor, -n))));
  const out: Record<string, SalesValues> = {};
  for (const id of new Set(months.flatMap((m) => [...m.keys()]))) {
    const active = months.map((m) => m.get(id)).filter((s): s is NonNullable<typeof s> => !!s && s.turnoverUah > 0);
    if (active.length === 0) continue;
    const avg = (key: keyof SalesValues) => Math.round(active.reduce((sum, s) => sum + s[key], 0) / active.length);
    out[id] = {
      servicesUah: avg("servicesUah"),
      hairUah: avg("hairUah"),
      goodsUah: avg("goodsUah"),
      turnoverUah: avg("turnoverUah"),
    };
  }
  return out;
}

export type PlanInput = { memberId: string } & PlanValues;

/** Перевірка людей + два запити в транзакції: старі плани цих людей за місяць замінюються новими. false — є не майстер. */
export async function saveMasterPlans(month: string, plans: PlanInput[], updatedByName: string): Promise<boolean> {
  const ids = plans.map((p) => p.memberId);
  const known = await prisma.teamMember.count({ where: { id: { in: ids }, salonRole: "master" } });
  if (known !== ids.length) return false;
  const filled = plans.filter((p) => planTurnover(p) != null);
  await prisma.$transaction([
    prisma.teamMasterPlan.deleteMany({ where: { month, teamMemberId: { in: ids } } }),
    prisma.teamMasterPlan.createMany({
      data: filled.map((p) => ({
        teamMemberId: p.memberId,
        month,
        servicesUah: p.servicesUah,
        hairUah: p.hairUah,
        goodsUah: p.goodsUah,
        turnoverUah: p.turnoverUah,
        updatedByName,
      })),
    }),
  ]);
  console.log(`[team/kpi] Плани ${month}: збережено ${filled.length}, прибрано ${plans.length - filled.length}`);
  return true;
}
