// Поля Direct, розраховані з журналу Kresco. У картки нічого не пише: поки лише для тіньової звірки.

import { determineStateFromServices, isHairExtensionServiceTitle } from "@/lib/direct-state-helper";
import { isConsultationServiceKind } from "@/lib/journal/altegio-write-gate";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";

export type JournalAppointment = {
  datetime: Date;
  attendance: number | null;
  staffName?: string | null;
  /** Товари чека: додаються лише після візиту, при створенні запису їх немає. */
  goodsTotal?: number;
  /** Коли запис створено і де: справжня дата створення є лише в записів Kresco (імпорт з Altegio має дату імпорту). */
  createdAt?: Date;
  source?: string | null;
  lines: Array<{ title: string; cost: number; kind?: string | null }>;
};

export type JournalDirectFields = {
  consultationBookingDate: Date | null;
  consultationAttended: boolean | null;
  paidServiceDate: Date | null;
  paidServiceAttended: boolean | null;
};

export function isConsultation(appointment: Pick<JournalAppointment, "lines">): boolean {
  return appointment.lines.some(
    (line) => isConsultationServiceKind(line.kind) || /консультаці/i.test(line.title),
  );
}

/** Платний запис — будь-яка послуга, крім консультації. Ціни майбутніх записів у журналі часто ще 0, тому суму не перевіряємо. */
export function isPaid(appointment: Pick<JournalAppointment, "lines">): boolean {
  return appointment.lines.some((line) => {
    if (!line.title.trim() || isConsultationServiceKind(line.kind)) return false;
    return isHairExtensionServiceTitle(line.title) || !/консультаці/i.test(line.title);
  });
}

/** Найближчий майбутній запис, а якщо його немає — останній минулий. */
function currentAppointment(appointments: JournalAppointment[], now: Date): JournalAppointment | null {
  const byDate = [...appointments].sort((a, b) => a.datetime.getTime() - b.datetime.getTime());
  return byDate.find((a) => a.datetime >= now) ?? byDate[byDate.length - 1] ?? null;
}

/** 1 або 2 = прийшов, -1 = не з'явився. На консультації 2 до дати візиту означає лише підтвердження. */
function attendedFromMark(attendance: number | null, confirmedCounts: boolean): boolean | null {
  if (attendance === 1 || (attendance === 2 && confirmedCounts)) return true;
  if (attendance === -1) return false;
  return null;
}

/** Майстер, стан, сума й вогник поточного платного запису. Усі записи клієнта за день — один візит: майстри йдуть і паралельно, і поспіль. */
export function deriveDirectDetailsFromJournal(appointments: JournalAppointment[], now: Date = new Date()) {
  const paidRows = appointments.filter(isPaid);
  const current = currentAppointment(paidRows, now);
  if (!current) return null;
  const kyivDay = (d: Date) => d.toLocaleDateString("sv-SE", { timeZone: "Europe/Kyiv" });
  const visit = paidRows.filter((a) => kyivDay(a.datetime) === kyivDay(current.datetime));
  const goods = Math.max(...visit.map((a) => a.goodsTotal ?? 0));
  const rowTotal = (a: JournalAppointment) => a.lines.reduce((sum, line) => sum + (Number(line.cost) || 0), 0);
  return {
    state: determineStateFromServices(current.lines),
    masters: [...new Set(visit.map((a) => a.staffName?.trim()).filter((name): name is string => !!name))],
    // Рядки дублюються в записах кількох майстрів, тому допускаємо суму одного запису і всього візиту.
    totals: [rowTotal(current), visit.reduce((sum, a) => sum + rowTotal(a), 0)].flatMap((total) => [total, total + goods]),
    hadPaidBefore: paidRows.some((a) => a.datetime < current.datetime && a.attendance === 1),
    paidBeforeDays: new Set(
      paidRows.filter((a) => a.datetime < current.datetime && a.attendance === 1).map((a) => kyivDay(a.datetime)),
    ).size,
  };
}

export function deriveDirectFieldsFromJournal(
  appointments: JournalAppointment[],
  now: Date = new Date(),
): JournalDirectFields {
  const paid = currentAppointment(appointments.filter(isPaid), now);
  const consultation = currentAppointment(appointments.filter((a) => isConsultation(a) && !isPaid(a)), now);
  return {
    consultationBookingDate: consultation?.datetime ?? null,
    consultationAttended: consultation
      ? attendedFromMark(consultation.attendance, consultation.datetime <= now)
      : null,
    paidServiceDate: paid?.datetime ?? null,
    paidServiceAttended: paid ? attendedFromMark(paid.attendance, true) : null,
  };
}

/** Поля картки, які після перемикання на Kresco пише журнал (раніше — вебхук Altegio). */
export type ExtendedCard = {
  state: string | null;
  consultationBookingDate: Date | null;
  consultationMasterName: string | null;
  consultationRecordCreatedAt: Date | null;
  isOnlineConsultation: boolean;
  signedUpForPaidService: boolean;
  paidServiceRecordCreatedAt: Date | null;
  paidServiceIsRebooking: boolean | null;
  paidServiceVisitBreakdown: unknown;
  serviceMasterName: string | null;
  serviceMasterHistory: string | null;
};

const kyivDayOf = (d: Date) => d.toLocaleDateString("sv-SE", { timeZone: "Europe/Kyiv" });

/**
 * Решта полів картки з журналу — те, що зараз ставить вебхук Altegio. Використовується лише після перемикання.
 * Стан: платний запис → послуги (нарощування / інші); інакше консультація: не прийшла / прийшла / перенесено / записана.
 * Дату створення й «перезапис» беремо лише із записів Kresco: у записів з Altegio журнал знає тільки дату імпорту.
 */
export function planExtendedCardChanges(
  card: ExtendedCard,
  appointments: JournalAppointment[],
  journal: JournalDirectFields,
  now: Date = new Date(),
): CardChange[] {
  const changes: CardChange[] = [];
  const set = (field: keyof ExtendedCard, to: unknown) => {
    const from = card[field];
    // Розбиття сум: порядок майстрів і полів не важливий
    const norm = (v: unknown) =>
      field === "paidServiceVisitBreakdown" && Array.isArray(v)
        ? JSON.stringify(
            (v as Array<{ masterName?: string; sumUAH?: number }>)
              .map((b) => [String(b.masterName ?? ""), Math.round(Number(b.sumUAH) || 0)])
              .sort(),
          )
        : JSON.stringify(v ?? null);
    const same =
      from instanceof Date && to instanceof Date
        ? Math.abs(from.getTime() - to.getTime()) < 60_000
        : norm(from) === norm(to);
    if (!same) changes.push({ field, from, to });
  };
  const paidRows = appointments.filter(isPaid);
  const consultRows = appointments.filter((a) => isConsultation(a) && !isPaid(a));
  const paid = currentAppointment(paidRows, now);
  const consultation = currentAppointment(consultRows, now);

  // Консультація: онлайн, майстер(и) дня консультації, дата створення (лише Kresco)
  if (consultation) {
    const day = kyivDayOf(consultation.datetime);
    const sameDay = consultRows.filter((a) => kyivDayOf(a.datetime) === day);
    set("isOnlineConsultation", sameDay.some((a) => a.lines.some((l) => /консультаці/i.test(l.title) && /онлайн|online/i.test(l.title))));
    const masters = [...new Set(sameDay.map((a) => a.staffName?.trim()).filter((n): n is string => !!n))];
    if (masters.length > 0) set("consultationMasterName", masters.join(", "));
    if (consultation.source === "kresco" && consultation.createdAt) set("consultationRecordCreatedAt", consultation.createdAt);
  }

  // Платний запис: «записався», розбиття сум по майстрах, дата створення й перезапис (лише Kresco)
  if (paid && paid.attendance !== -1) {
    set("signedUpForPaidService", true);
    const day = kyivDayOf(paid.datetime);
    const visit = paidRows.filter((a) => kyivDayOf(a.datetime) === day);
    const byMaster = new Map<string, number>();
    for (const a of visit) {
      const name = a.staffName?.trim();
      if (!name) continue;
      // Послуги запису + товари з його чека (як у розбитті Altegio)
      const sum = a.lines.reduce((acc, l) => acc + (Number(l.cost) || 0), 0) + (Number(a.goodsTotal) || 0);
      byMaster.set(name, (byMaster.get(name) || 0) + sum);
    }
    // Майстра без суми (напр. безкоштовне капсулювання хвоста) у розбиття не пишемо — як вебхук
    const breakdown = [...byMaster]
      .map(([masterName, sumUAH]) => ({ masterName, sumUAH: Math.round(sumUAH) }))
      .filter((b) => b.sumUAH > 0);
    if (breakdown.length > 0) set("paidServiceVisitBreakdown", breakdown);
    if (paid.source === "kresco" && paid.createdAt) {
      set("paidServiceRecordCreatedAt", paid.createdAt);
      const previous = paidRows
        .filter((a) => a.datetime < paid.datetime && a.attendance === 1 && kyivDayOf(a.datetime) !== day)
        .sort((a, b) => b.datetime.getTime() - a.datetime.getTime())[0];
      set("paidServiceIsRebooking", previous ? kyivDayOf(previous.datetime) === kyivDayOf(paid.createdAt) : false);
    }
  }

  // Стан. Неактивну базу (lifecycle) не чіпаємо, доки немає майбутнього запису.
  let state: string | null = null;
  // Стан — з пізнішої події: майбутній платний завжди головний; давній платний не перекриває нову консультацію
  const paidLeads = paid != null && (consultation == null || paid.datetime >= now || paid.datetime >= consultation.datetime);
  if (paid && paidLeads) {
    state = determineStateFromServices(paid.lines) || "other-services";
  } else if (consultation) {
    const attended = journal.consultationAttended;
    if (attended === false) state = "consultation-no-show";
    else if (attended === true) state = "consultation";
    else {
      const prev = card.consultationBookingDate;
      const moved = prev != null && !sameMinute(prev, consultation.datetime) && !sameKyivDay(prev, consultation.datetime);
      const wasBooked = card.state === "consultation-booked" || card.state === "consultation-rescheduled";
      state = moved && wasBooked ? "consultation-rescheduled" : card.state === "consultation-rescheduled" ? "consultation-rescheduled" : "consultation-booked";
    }
  }
  const hasFuture = appointments.some((a) => a.datetime >= now);
  if (state && !(card.state === "inactive" && !hasFuture)) set("state", state);

  // Історія майстрів: дописуємо, коли змінюється майстер платного запису
  const master = paid
    ? [...new Set(paidRows.filter((a) => kyivDayOf(a.datetime) === kyivDayOf(paid.datetime)).map((a) => a.staffName?.trim()).filter((n): n is string => !!n))]
    : [];
  if (master.length > 0 && !master.some((n) => (card.serviceMasterName ?? "").includes(n))) {
    let history: unknown[] = [];
    try {
      const parsed = card.serviceMasterHistory ? JSON.parse(card.serviceMasterHistory) : [];
      if (Array.isArray(parsed)) history = parsed;
    } catch {
      history = [];
    }
    history.push({ kyivDay: kyivDayOf(paid!.datetime), masterName: master.join(", "), source: "journal", recordedAt: now.toISOString() });
    set("serviceMasterHistory", JSON.stringify(history.slice(-50)));
  }
  return changes;
}

type FieldDiff = "journalNewer" | "cardNewer" | "attendance";

/** Вебхук зберігає салонний час із позначкою UTC, журнал — справжній UTC: різниця 2 або 3 години не є розбіжністю. */
function sameMinute(card: Date, journal: Date): boolean {
  const diff = card.getTime() - journal.getTime();
  return [0, 2, 3].some((hours) => Math.abs(diff - hours * 3_600_000) < 60_000);
}

function compareBlock(
  card: { date: Date | null; attended: boolean | null },
  journal: { date: Date | null; attended: boolean | null },
): FieldDiff | null {
  if (!journal.date) return null;
  if (!card.date) return "journalNewer";
  if (!sameMinute(card.date, journal.date)) {
    return journal.date > card.date ? "journalNewer" : "cardNewer";
  }
  return (card.attended ?? null) === journal.attended ? null : "attendance";
}

/** Картка тримає салонний час із позначкою UTC. */
function toCardDate(date: Date): string {
  return `${date.toLocaleString("sv-SE", { timeZone: "Europe/Kyiv" }).replace(" ", "T")}.000Z`;
}

function sameKyivDay(a: Date, b: Date): boolean {
  const day = (d: Date) => d.toISOString().slice(0, 10);
  return day(a) === day(new Date(toCardDate(b)));
}

type CardChange = { field: string; from: unknown; to: unknown };

/** Що записав би крок 4. Той самий день не чіпаємо: це перенесення в межах дня або два записи одного візиту. */
function planCardChanges(
  card: {
    consultationBookingDate: Date | null;
    consultationAttended: boolean | null;
    paidServiceDate: Date | null;
    paidServiceAttended: boolean | null;
    consultationCancelled: boolean;
    paidServiceCancelled: boolean;
    paidServiceTotalCost: number | null;
    serviceMasterName: string | null;
    paidRecordsInHistoryCount: number | null;
  },
  journal: JournalDirectFields,
  detail: ReturnType<typeof deriveDirectDetailsFromJournal>,
): CardChange[] {
  const changes: CardChange[] = [];
  const date = (
    field: string,
    current: Date | null,
    next: Date | null,
    attendedField: string,
    attended: boolean | null,
    nextAttended: boolean | null,
  ) => {
    if (!next) return;
    if (current && sameMinute(current, next)) {
      if (attended !== true && nextAttended !== null && attended !== nextAttended) {
        changes.push({ field: attendedField, from: attended, to: nextAttended });
      }
      return;
    }
    if (current && sameKyivDay(current, next)) return;
    // Минулу дату назад не рухаємо: картка могла бачити запис, який журнал рахує інакше.
    if (current && next < current && next < new Date()) return;
    changes.push({ field, from: current, to: toCardDate(next) });
    // Новий запис — нова відмітка: «прийшов» минулого запису до нього не стосується.
    if (attended !== nextAttended) changes.push({ field: attendedField, from: attended, to: nextAttended });
  };
  date("consultationBookingDate", card.consultationBookingDate, journal.consultationBookingDate, "consultationAttended", card.consultationCancelled ? false : card.consultationAttended, journal.consultationAttended);
  date("paidServiceDate", card.paidServiceDate, journal.paidServiceDate, "paidServiceAttended", card.paidServiceCancelled ? false : card.paidServiceAttended, journal.paidServiceAttended);
  if (detail) {
    const total = Math.round(detail.totals[3]);
    if (total > 0 && total !== card.paidServiceTotalCost) {
      changes.push({ field: "paidServiceTotalCost", from: card.paidServiceTotalCost, to: total });
    }
    // Вогник: лічильник картки — база з повної історії Altegio, журнал лише знімає «перший платний».
    if (card.paidRecordsInHistoryCount === 0 && detail.paidBeforeDays > 0) {
      changes.push({ field: "paidRecordsInHistoryCount", from: 0, to: detail.paidBeforeDays });
    }
    const master = card.serviceMasterName ?? "";
    if (detail.masters.length > 0 && !detail.masters.some((name) => master.includes(name))) {
      changes.push({ field: "serviceMasterName", from: card.serviceMasterName, to: detail.masters.join(", ") });
    }
  }
  return changes;
}

/**
 * Оновлює картку одного клієнта після зміни запису в Kresco. Три запити до БД, четвертий — лише якщо є зміни.
 * Правила ті самі, що в №111. Помилка не має ламати збереження запису — її ловить той, хто викликає.
 */
export async function syncDirectCardFromJournal(appointmentId: string, options?: { cancelled?: boolean }) {
  const appointment = await prisma.salonAppointment.findUnique({
    where: { id: appointmentId },
    select: { directClientId: true, datetime: true },
  });
  const directClientId = appointment?.directClientId;
  if (!directClientId) return { changes: [] as CardChange[] };
  const [rows, client] = await Promise.all([
    prisma.salonAppointment.findMany({
      where: {
        directClientId,
        status: { not: "deleted" },
      },
      select: {
        datetime: true,
        attendance: true,
        staffName: true,
        createdAt: true,
        source: true,
        checkout: { select: { totalGoods: true, status: true } },
        lines: { select: { title: true, cost: true, service: { select: { kind: true } } } },
      },
    }),
    prisma.directClient.findUnique({
      where: { id: directClientId },
      select: {
        state: true,
        consultationMasterName: true,
        consultationRecordCreatedAt: true,
        isOnlineConsultation: true,
        signedUpForPaidService: true,
        paidServiceRecordCreatedAt: true,
        paidServiceIsRebooking: true,
        paidServiceVisitBreakdown: true,
        serviceMasterHistory: true,
        consultationBookingDate: true,
        consultationAttended: true,
        paidServiceDate: true,
        paidServiceAttended: true,
        consultationCancelled: true,
        paidServiceCancelled: true,
        paidServiceTotalCost: true,
        serviceMasterName: true,
        paidRecordsInHistoryCount: true,
        updatedAt: true,
      },
    }),
  ]);
  if (!client) return { changes: [] as CardChange[] };
  const journalRows: JournalAppointment[] = rows.map((a) => ({
    datetime: a.datetime,
    attendance: a.attendance,
    staffName: a.staffName,
    createdAt: a.createdAt,
    source: a.source,
    goodsTotal: a.checkout && a.checkout.status !== "void" ? Number(a.checkout.totalGoods) || 0 : 0,
    lines: a.lines.map((l) => ({ title: l.title, cost: l.cost, kind: l.service?.kind })),
  }));
  const journal = deriveDirectFieldsFromJournal(journalRows);
  // Скасовано саме той запис, що в картці: блок будуємо заново, інакше захист від руху дати назад лишить його.
  const cancelledAt = appointment!.datetime;
  const cancelledPaid =
    options?.cancelled === true && client.paidServiceDate != null && sameMinute(client.paidServiceDate, cancelledAt);
  const cancelledConsultation =
    options?.cancelled === true &&
    client.consultationBookingDate != null &&
    sameMinute(client.consultationBookingDate, cancelledAt);
  const card = {
    ...client,
    ...(cancelledPaid ? { paidServiceDate: null, paidServiceAttended: null, paidServiceCancelled: false } : {}),
    ...(cancelledConsultation
      ? { consultationBookingDate: null, consultationAttended: null, consultationCancelled: false }
      : {}),
  };
  const changes = planCardChanges(card, journal, deriveDirectDetailsFromJournal(journalRows));
  if (cancelledPaid && !journal.paidServiceDate) {
    changes.push(
      { field: "paidServiceDate", from: client.paidServiceDate, to: null },
      { field: "paidServiceAttended", from: client.paidServiceAttended, to: null },
      { field: "paidServiceTotalCost", from: client.paidServiceTotalCost, to: null },
      { field: "signedUpForPaidService", from: true, to: false },
      { field: "paidServiceVisitId", from: null, to: null },
      { field: "paidServiceRecordId", from: null, to: null },
      // Json-поле очищається лише через DbNull.
      { field: "paidServiceVisitBreakdown", from: null, to: Prisma.DbNull },
    );
  }
  if (cancelledConsultation && !journal.consultationBookingDate) {
    changes.push(
      { field: "consultationBookingDate", from: client.consultationBookingDate, to: null },
      { field: "consultationAttended", from: client.consultationAttended, to: null },
    );
  }
  if (cancelledPaid) changes.push({ field: "paidServiceCancelled", from: client.paidServiceCancelled, to: false });
  if (cancelledConsultation) {
    changes.push({ field: "consultationCancelled", from: client.consultationCancelled, to: false });
  }
  // Після перемикання на Kresco журнал — єдине джерело картки: дописуємо поля, які раніше ставив вебхук Altegio.
  // До перемикання — без змін (ці поля пише вебхук).
  const { isKrescoMaster } = await import("@/lib/kresco-mode");
  let stateChange: CardChange | undefined;
  if (await isKrescoMaster()) {
    const taken = new Set(changes.map((c) => c.field));
    for (const change of planExtendedCardChanges(card as ExtendedCard, journalRows, journal)) {
      if (taken.has(change.field)) continue;
      // Скасовано платний запис і іншого немає — «записався» не повертаємо
      if (change.field === "signedUpForPaidService" && cancelledPaid && !journal.paidServiceDate) continue;
      changes.push(change);
      if (change.field === "state") stateChange = change;
    }
  }
  if (changes.length === 0) return { changes };
  const data: Record<string, unknown> = { updatedAt: client.updatedAt };
  for (const change of changes) data[change.field] = change.to;
  console.log("[direct-journal-state] Автооновлення картки з журналу", directClientId, JSON.stringify(changes));
  await prisma.directClient.update({ where: { id: directClientId }, data });
  if (stateChange) {
    // Історія станів (для статистики й KPI) — як робив вебхук
    const { logStateChange } = await import("@/lib/direct-state-log");
    await logStateChange(directClientId, String(stateChange.to), (stateChange.from as string | null) ?? null, "journal", {
      appointmentId,
    });
  }
  return { changes };
}

/** Для маршрутів журналу: запис уже збережено, тому збій картки лише логуємо. */
export async function refreshDirectCardAfterJournalChange(appointmentId: string, options?: { cancelled?: boolean }) {
  try {
    await syncDirectCardFromJournal(appointmentId, options);
  } catch (err) {
    console.error("[direct-journal-state] Не вдалось оновити картку після зміни запису", appointmentId, err);
  }
}

/** Два запити до БД на весь запуск. Лише читання. */
export async function compareDirectWithJournal(
  days: number,
  sampleLimit = 40,
  /** applyExtended — разом з датами/сумами записати й поля вебхука (стан з історією тощо). Лише після перемикання. */
  options?: { apply?: boolean; applyExtended?: boolean },
) {
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  const appointments = await prisma.salonAppointment.findMany({
    where: { datetime: { gte: since }, status: { not: "deleted" }, directClientId: { not: null } },
    select: {
      directClientId: true,
      datetime: true,
      attendance: true,
      staffName: true,
      createdAt: true,
      source: true,
      checkout: { select: { totalGoods: true, status: true } },
      lines: { select: { title: true, cost: true, service: { select: { kind: true } } } },
    },
  });
  const byClient = new Map<string, JournalAppointment[]>();
  for (const a of appointments) {
    const list = byClient.get(a.directClientId!) ?? [];
    list.push({
      datetime: a.datetime,
      attendance: a.attendance,
      staffName: a.staffName,
      createdAt: a.createdAt,
      source: a.source,
      goodsTotal: a.checkout && a.checkout.status !== "void" ? Number(a.checkout.totalGoods) || 0 : 0,
      lines: a.lines.map((l) => ({ title: l.title, cost: l.cost, kind: l.service?.kind })),
    });
    byClient.set(a.directClientId!, list);
  }
  const clients = await prisma.directClient.findMany({
    where: { id: { in: [...byClient.keys()] } },
    select: {
      id: true,
      instagramUsername: true,
      firstName: true,
      lastName: true,
      consultationBookingDate: true,
      consultationAttended: true,
      paidServiceDate: true,
      paidServiceAttended: true,
      consultationCancelled: true,
      paidServiceCancelled: true,
      serviceMasterName: true,
      paidServiceTotalCost: true,
      paidRecordsInHistoryCount: true,
      metricsBaseVisits: true,
      state: true,
      consultationMasterName: true,
      consultationRecordCreatedAt: true,
      isOnlineConsultation: true,
      signedUpForPaidService: true,
      paidServiceRecordCreatedAt: true,
      paidServiceIsRebooking: true,
      paidServiceVisitBreakdown: true,
      serviceMasterHistory: true,

      updatedAt: true,
    },
  });

  const counts = {
    consultation: { journalNewer: 0, cardNewer: 0, attendance: 0 },
    paid: { journalNewer: 0, cardNewer: 0, attendance: 0 },
  };
  const samples: Array<Record<string, unknown>> = [];
  const details = {
    compared: 0,
    masterDiff: 0,
    totalDiff: 0,
    totalJournalZero: 0,
    /** Картка каже «перший платний» (вогник), а база на дату переходу або журнал кажуть, що вже були візити. */
    fireDiff: 0,
    /** Навпаки: картка знає попередні платні, а база й журнал порожні. */
    fireMissing: 0,
    /** Пари «стан картки → стан із журналу»: стан картки має проміжні значення, тому без оцінки. */
    statePairs: {} as Record<string, number>,
  };
  const detailSamples: Array<Record<string, unknown>> = [];
  const plan = { clients: 0, byField: {} as Record<string, number>, rows: [] as Array<Record<string, unknown>> };
  /** Тінь: що журнал дописав би в картки після перемикання (поля вебхука). Нічого не пише. */
  const extended = { clients: 0, byField: {} as Record<string, number>, statePairs: {} as Record<string, number>, rows: [] as Array<Record<string, unknown>> };
  const toApply: Array<{ id: string; updatedAt: Date; changes: CardChange[] }> = [];
  let matched = 0;
  for (const client of clients) {
    const journal = deriveDirectFieldsFromJournal(byClient.get(client.id) ?? []);
    const consultation = compareBlock(
      { date: client.consultationBookingDate, attended: client.consultationCancelled ? false : client.consultationAttended },
      { date: journal.consultationBookingDate, attended: journal.consultationAttended },
    );
    const paid = compareBlock(
      { date: client.paidServiceDate, attended: client.paidServiceCancelled ? false : client.paidServiceAttended },
      { date: journal.paidServiceDate, attended: journal.paidServiceAttended },
    );
    // -1 до дати візиту картка тримає як «скасовано», а не «не з'явився».
    const detail = deriveDirectDetailsFromJournal(byClient.get(client.id) ?? []);
    const changes = planCardChanges(client, journal, detail);
    const ext = planExtendedCardChanges(client as ExtendedCard, byClient.get(client.id) ?? [], journal);
    if (options?.applyExtended) {
      const taken = new Set(changes.map((c) => c.field));
      const extra = ext.filter((c) => !taken.has(c.field));
      if (extra.length > 0) {
        const existing = toApply.find((t) => t.id === client.id);
        if (existing) existing.changes.push(...extra);
        else if (changes.length === 0) toApply.push({ id: client.id, updatedAt: client.updatedAt, changes: [...extra] });
        else changes.push(...extra);
      }
    }
    if (ext.length > 0) {
      extended.clients += 1;
      for (const change of ext) {
        extended.byField[change.field] = (extended.byField[change.field] || 0) + 1;
        if (change.field === "state") {
          const key = `${change.from ?? "—"} → ${change.to}`;
          extended.statePairs[key] = (extended.statePairs[key] || 0) + 1;
        }
      }
      if (extended.rows.length < 200) {
        extended.rows.push({
          client: [client.lastName, client.firstName].filter(Boolean).join(" ") || client.instagramUsername,
          changes: ext.filter((c) => c.field !== "serviceMasterHistory"),
        });
      }
    }
    if (changes.length > 0) {
      plan.clients += 1;
      toApply.push({ id: client.id, updatedAt: client.updatedAt, changes });
      for (const change of changes) plan.byField[change.field] = (plan.byField[change.field] || 0) + 1;
      if (plan.rows.length < 200) {
        plan.rows.push({
          client: [client.lastName, client.firstName].filter(Boolean).join(" ") || client.instagramUsername,
          changes,
        });
      }
    }
    if (detail && !paid) {
      details.compared += 1;
      const stateKey = `${client.state ?? "—"} → ${detail.state ?? "—"}`;
      details.statePairs[stateKey] = (details.statePairs[stateKey] || 0) + 1;
      const cardMaster = client.serviceMasterName ?? "";
      const masterDiff = detail.masters.length > 0 && !detail.masters.some((name) => cardMaster.includes(name));
      const hasJournalTotal = detail.totals[0] > 0;
      const totalDiff =
        hasJournalTotal && client.paidServiceTotalCost != null && !detail.totals.includes(client.paidServiceTotalCost);
      const paidBefore = detail.hadPaidBefore || (client.metricsBaseVisits ?? 0) > 0;
      const fireDiff = client.paidRecordsInHistoryCount === 0 && paidBefore;
      if ((client.paidRecordsInHistoryCount ?? 0) > 0 && !paidBefore) details.fireMissing += 1;
      if (masterDiff) details.masterDiff += 1;
      if (totalDiff) details.totalDiff += 1;
      if (!hasJournalTotal) details.totalJournalZero += 1;
      if (fireDiff) details.fireDiff += 1;
      if ((masterDiff || totalDiff || fireDiff) && detailSamples.length < sampleLimit) {
        detailSamples.push({
          client: [client.lastName, client.firstName].filter(Boolean).join(" ") || client.instagramUsername,
          masterDiff,
          totalDiff,
          fireDiff,
          card: {
            master: client.serviceMasterName,
            total: client.paidServiceTotalCost,
            paidBefore: client.paidRecordsInHistoryCount,
          },
          journal: detail,
        });
      }
    }
    if (consultation) counts.consultation[consultation] += 1;
    if (paid) counts.paid[paid] += 1;
    if (!consultation && !paid) {
      matched += 1;
      continue;
    }
    if (samples.length < sampleLimit) {
      samples.push({
        client: [client.lastName, client.firstName].filter(Boolean).join(" ") || client.instagramUsername,
        consultation,
        paid,
        card: {
          consultationBookingDate: client.consultationBookingDate,
          consultationAttended: client.consultationAttended,
          paidServiceDate: client.paidServiceDate,
          paidServiceAttended: client.paidServiceAttended,
        },
        journal,
        journalRows: (byClient.get(client.id) ?? []).map((a) => ({
          datetime: a.datetime,
          state: determineStateFromServices(a.lines),
          lines: a.lines.map((l) => `${l.title}: ${l.cost}`),
        })),
      });
    }
  }
  let applied = 0;
  if (options?.apply) {
    for (const item of toApply) {
      const data: Record<string, unknown> = { updatedAt: item.updatedAt };
      for (const change of item.changes) data[change.field] = change.to;
      // Попередні значення в логах: за ними зміну можна відкотити.
      console.log("[direct-journal-state] Оновлення картки з журналу", item.id, JSON.stringify(item.changes));
      await prisma.directClient.update({ where: { id: item.id }, data });
      const stateChange = item.changes.find((c) => c.field === "state");
      if (stateChange) {
        const { logStateChange } = await import("@/lib/direct-state-log");
        await logStateChange(item.id, String(stateChange.to), (stateChange.from as string | null) ?? null, "journal-nightly");
      }
      applied += 1;
    }
  }
  return { applied, days, compared: clients.length, matched, counts, samples, details, detailSamples, plan, extended };
}
