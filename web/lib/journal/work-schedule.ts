// Графік змін: читаємо з Kresco, запис і в Kresco, і в Altegio. Зміни з Altegio підтягує cron.
// Після перемикання на Kresco: спершу Kresco, дубль в Altegio не блокує збереження.

import { altegioFetch } from "@/lib/altegio/client";
import { isKrescoMaster } from "@/lib/kresco-mode";
import { prisma } from "@/lib/prisma";
import { readTeamMemberAvatar } from "@/lib/team/avatar";
import { resolveJournalCompanyId } from "./company-id";
import { hasAssignedPosition, isCalendarMaster, listJournalStaff, type JournalStaff } from "./staff";
import { normalizeStaffKeys, parseStaffKey, staffKeyOf } from "./staff-key";

export type WorkSlot = { from: string; to: string };

export type ScheduleStaff = {
  /** Ключ працівника: номер Altegio рядком або "tm:<id Kresco>" */
  id: string;
  name: string;
  positionTitle: string;
  avatarUrl: string | null;
};

export type WorkSchedule = {
  staff: ScheduleStaff[];
  slots: Record<string, WorkSlot[]>;
};

function unwrapList(raw: unknown): any[] {
  if (Array.isArray(raw)) return raw;
  if (!raw || typeof raw !== "object") return [];
  const data = (raw as { data?: unknown }).data;
  if (Array.isArray(data)) return data;
  return [];
}

function hm(value: unknown): string | null {
  const text = String(value || "").trim();
  const match = text.match(/^(\d{1,2}):(\d{2})/);
  if (!match) return null;
  return `${match[1].padStart(2, "0")}:${match[2]}`;
}

function slotsOf(raw: unknown): WorkSlot[] {
  if (!Array.isArray(raw)) return [];
  const slots: WorkSlot[] = [];
  for (const item of raw) {
    const from = hm(item?.from ?? item?.start ?? item?.time_from);
    const to = hm(item?.to ?? item?.end ?? item?.time_to);
    if (from && to) slots.push({ from, to });
  }
  return slots;
}

function remember(
  map: Map<string, WorkSlot[]>,
  staffId: number,
  date: string,
  slots: WorkSlot[],
) {
  if (!(staffId > 0) || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return;
  map.set(`${staffId}|${date}`, slots);
}

function collectSlots(raw: unknown): Map<string, WorkSlot[]> {
  const map = new Map<string, WorkSlot[]>();
  for (const item of unwrapList(raw)) {
    const staffId = Number(item?.staff_id ?? item?.team_member_id ?? item?.staff?.id ?? 0);
    const nested = item?.days || item?.dates || item?.schedule;
    if (Array.isArray(nested)) {
      for (const day of nested) {
        const date = String(day?.date || "").slice(0, 10);
        remember(map, staffId, date, slotsOf(day?.slots ?? day?.intervals ?? day?.seances));
      }
      continue;
    }
    const date = String(item?.date || "").slice(0, 10);
    remember(map, staffId, date, slotsOf(item?.slots ?? item?.intervals));
  }
  return map;
}

async function readSchedule(companyId: number, from: string, to: string): Promise<Map<string, WorkSlot[]>> {
  const query = `start_date=${encodeURIComponent(from)}&end_date=${encodeURIComponent(to)}`;
  const paths = [
    `/company/${companyId}/staff/schedule?${query}`,
    `/locations/${companyId}/team_members/schedule?${query}`,
  ];
  let lastError: unknown = null;
  for (const path of paths) {
    try {
      const raw = await altegioFetch<unknown>(path);
      const map = collectSlots(raw);
      console.log(`[journal/schedule] Прочитано графік ${from}…${to}: ${map.size} днів (${path})`);
      return map;
    } catch (err) {
      lastError = err;
      console.warn(
        `[journal/schedule] Не вдалося прочитати ${path}:`,
        err instanceof Error ? err.message : err,
      );
    }
  }
  throw lastError instanceof Error ? lastError : new Error("Altegio не віддав графік роботи");
}

async function readStoredSchedule(from: string, to: string): Promise<Map<string, WorkSlot[]>> {
  const rows = await prisma.teamWorkDay.findMany({
    where: { kyivDay: { gte: from, lte: to } },
    select: { altegioStaffId: true, teamMemberId: true, kyivDay: true, slots: true },
  });
  // Ключ слота: `${ключ працівника}|${день}`; для майстра з номером Altegio — як і раніше `${номер}|${день}`
  return new Map(rows.map((r) => [`${staffKeyOf(r)}|${r.kyivDay}`, r.slots as WorkSlot[]]));
}

async function importedSchedule(from: string, to: string): Promise<Map<string, WorkSlot[]>> {
  const fromAltegio = await readSchedule(resolveJournalCompanyId(), from, to);
  await storeSchedule(fromAltegio, from, to);
  return fromAltegio;
}

/** Пише лише змінені дні. Порожню відповідь Altegio не вважаємо «усі вихідні». */
async function storeSchedule(incoming: Map<string, WorkSlot[]>, from: string, to: string) {
  const working = new Map([...incoming].filter(([, slots]) => slots.length > 0));
  // Графік з Altegio стосується лише майстрів з номером Altegio: дні працівників лише в Kresco не чіпаємо
  const existing = await prisma.teamWorkDay.findMany({
    where: { kyivDay: { gte: from, lte: to }, altegioStaffId: { not: null } },
    select: { id: true, altegioStaffId: true, kyivDay: true, slots: true },
  });
  if (working.size === 0 && existing.length > 0) {
    console.warn(`[journal/schedule] Altegio повернув порожній графік ${from}…${to} — Kresco не чіпаємо`);
    return { written: 0, removed: 0 };
  }
  const byKey = new Map(existing.map((r) => [`${r.altegioStaffId}|${r.kyivDay}`, r]));
  const removedIds = existing
    .filter((r) => !working.has(`${r.altegioStaffId}|${r.kyivDay}`))
    .map((r) => r.id);
  if (removedIds.length > 0) {
    await prisma.teamWorkDay.deleteMany({ where: { id: { in: removedIds } } });
  }
  let written = 0;
  for (const [key, slots] of working) {
    if (JSON.stringify(byKey.get(key)?.slots) === JSON.stringify(slots)) continue;
    const [staffId, kyivDay] = key.split("|");
    await upsertDay(Number(staffId), kyivDay, slots);
    written += 1;
  }
  return { written, removed: removedIds.length };
}

async function upsertDay(altegioStaffId: number, kyivDay: string, slots: WorkSlot[]) {
  await prisma.teamWorkDay.upsert({
    where: { altegioStaffId_kyivDay: { altegioStaffId, kyivDay } },
    create: { altegioStaffId, kyivDay, slots },
    update: { slots },
  });
}

export type ScheduleDiff = { altegioStaffId: number; kyivDay: string; kresco: WorkSlot[]; altegio: WorkSlot[] };

function slotsKey(slots: WorkSlot[] | undefined): string {
  // Порівнюємо лише час (порядок полів у JSON бази й Altegio різний)
  return [...(slots || [])]
    .map((x) => `${x.from}-${x.to}`)
    .sort()
    .join(",");
}

/**
 * Звірка графіка Kresco з Altegio (лише читання): майстри Команди з номером Altegio, дні від today.
 * Вихідний = порожні слоти з обох боків.
 */
export async function compareWorkScheduleWithAltegio(from: string, to: string, today: string) {
  const start = from > today ? from : today;
  if (start > to) return { compared: 0, diffs: [] as ScheduleDiff[] };
  const [altegio, rows, members] = await Promise.all([
    readSchedule(resolveJournalCompanyId(), start, to),
    prisma.teamWorkDay.findMany({
      where: { kyivDay: { gte: start, lte: to }, altegioStaffId: { not: null } },
      select: { altegioStaffId: true, kyivDay: true, slots: true },
    }),
    prisma.teamMember.findMany({
      where: { isActive: true, hiddenAt: null, altegioStaffId: { not: null } },
      select: { altegioStaffId: true },
    }),
  ]);
  const staffIds = new Set(members.map((m) => Number(m.altegioStaffId)));
  const kresco = new Map(rows.map((r) => [`${r.altegioStaffId}|${r.kyivDay}`, r.slots as WorkSlot[]]));
  const keys = new Set<string>();
  for (const key of [...kresco.keys(), ...altegio.keys()]) {
    if (staffIds.has(Number(key.split("|")[0]))) keys.add(key);
  }
  const diffs: ScheduleDiff[] = [];
  for (const key of keys) {
    const k = kresco.get(key) || [];
    const a = altegio.get(key) || [];
    if (slotsKey(k) === slotsKey(a)) continue;
    const [staffId, kyivDay] = key.split("|");
    diffs.push({ altegioStaffId: Number(staffId), kyivDay, kresco: k, altegio: a });
  }
  diffs.sort((x, y) => x.kyivDay.localeCompare(y.kyivDay) || x.altegioStaffId - y.altegioStaffId);
  return { compared: keys.size, diffs };
}

/** Після перемикання: досилає в Altegio дні, де графік відрізняється від Kresco (Kresco головний). */
export async function pushWorkScheduleToAltegio(from: string, to: string, today: string) {
  const { compared, diffs } = await compareWorkScheduleWithAltegio(from, to, today);
  // Групуємо: один майстер + однакові слоти → один запит з кількома датами
  const groups = new Map<string, { staffId: number; slots: WorkSlot[]; dates: string[] }>();
  for (const d of diffs) {
    const key = `${d.altegioStaffId}|${slotsKey(d.kresco)}`;
    const g = groups.get(key) || { staffId: d.altegioStaffId, slots: d.kresco, dates: [] };
    g.dates.push(d.kyivDay);
    groups.set(key, g);
  }
  let pushed = 0;
  const errors: string[] = [];
  for (const g of groups.values()) {
    try {
      await pushScheduleToAltegio(resolveJournalCompanyId(), [g.staffId], g.dates, g.slots, g.slots.length === 0);
      pushed += g.dates.length;
    } catch (err) {
      errors.push(`${g.staffId}: ${err instanceof Error ? err.message : String(err)}`.slice(0, 200));
    }
  }
  console.log(`[journal/schedule] Kresco → Altegio: порівняно ${compared}, розбіжностей ${diffs.length}, дослано ${pushed}`);
  return { compared, diffs: diffs.length, pushed, errors };
}

export async function syncWorkScheduleFromAltegio(from: string, to: string) {
  const fromAltegio = await readSchedule(resolveJournalCompanyId(), from, to);
  const stats = await storeSchedule(fromAltegio, from, to);
  return { days: fromAltegio.size, ...stats };
}

export async function loadWorkSchedule(from: string, to: string): Promise<WorkSchedule> {
  const [staff, stored] = await Promise.all([listJournalStaff({ withKrescoOnly: true }), readStoredSchedule(from, to)]);
  // Місяць ще не імпортовано: забираємо з Altegio і зберігаємо (лише до перемикання; після — графік веде Kresco).
  const slots = stored.size > 0 || (await isKrescoMaster()) ? stored : await importedSchedule(from, to);
  const masters = staff.filter((row) => isCalendarMaster(row) && hasAssignedPosition(row));
  const photos = await Promise.all(
    masters.map((row) => (row.teamMemberId ? readTeamMemberAvatar(row.teamMemberId).catch(() => null) : null)),
  );
  return {
    staff: masters.map((row, i) =>
      toScheduleStaff(photos[i] ? { ...row, avatarUrl: `/api/admin/team/members/${row.teamMemberId}/avatar` } : row),
    ),
    slots: Object.fromEntries(slots),
  };
}

function toScheduleStaff(row: JournalStaff): ScheduleStaff {
  return {
    id: row.id,
    name: row.name,
    positionTitle: row.positionTitle,
    avatarUrl: row.avatarUrl || null,
  };
}

export function slotsForShift(from: string, to: string, breakFrom?: string, breakTo?: string): WorkSlot[] {
  if (breakFrom && breakTo && breakFrom > from && breakTo < to && breakFrom < breakTo) {
    return [
      { from, to: breakFrom },
      { from: breakTo, to },
    ];
  }
  return [{ from, to }];
}

export async function saveWorkSchedule(input: {
  /** Ключі працівників: номери Altegio або "tm:<id Kresco>" (старий формат — числа) */
  staffIds: Array<number | string>;
  dates: string[];
  slots?: WorkSlot[];
  off?: boolean;
}): Promise<{ altegioWarning?: string }> {
  const companyId = resolveJournalCompanyId();
  const keys = normalizeStaffKeys(input.staffIds);
  const staffIds = keys.map((key) => parseStaffKey(key).altegioStaffId || 0).filter((id) => id > 0);
  // Працівники лише в Kresco (після перемикання): графік зберігаємо тільки в Kresco
  const krescoOnlyIds = keys.map((key) => parseStaffKey(key).teamMemberId).filter((id): id is string => Boolean(id));
  const dates = input.dates.filter((day) => /^\d{4}-\d{2}-\d{2}$/.test(day));
  if (keys.length === 0 || dates.length === 0) {
    throw new Error("Оберіть майстра і день");
  }
  if (krescoOnlyIds.length > 0) {
    if (input.off) {
      await prisma.teamWorkDay.deleteMany({ where: { teamMemberId: { in: krescoOnlyIds }, kyivDay: { in: dates } } });
    } else {
      for (const teamMemberId of krescoOnlyIds) {
        for (const day of dates) {
          await prisma.teamWorkDay.upsert({
            where: { teamMemberId_kyivDay: { teamMemberId, kyivDay: day } },
            create: { teamMemberId, kyivDay: day, slots: input.slots || [] },
            update: { slots: input.slots || [] },
          });
        }
      }
    }
    console.log(
      `[journal/schedule] Графік лише в Kresco ${input.off ? "вихідний" : "зміна"} ` +
        `працівники=${krescoOnlyIds.join(",")} days=${dates.join(",")}`,
    );
  }
  if (staffIds.length === 0) return {};
  if (await isKrescoMaster()) {
    // Kresco головний: графік зберігаємо в Kresco завжди, Altegio — дубль (для онлайн-запису, поки він живий)
    await storeKrescoDays(staffIds, dates, input.slots || [], Boolean(input.off));
    try {
      await pushScheduleToAltegio(companyId, staffIds, dates, input.slots || [], Boolean(input.off));
      return {};
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.warn(`[journal/schedule] Графік збережено в Kresco, дубль в Altegio не пройшов: ${message}`);
      return { altegioWarning: `Графік збережено. В Altegio не продубльовано (${message.slice(0, 120)}) — крон дошле протягом години.` };
    }
  }
  await pushScheduleToAltegio(companyId, staffIds, dates, input.slots || [], Boolean(input.off));
  await storeKrescoDays(staffIds, dates, input.slots || [], Boolean(input.off));
  return {};
}

/** Дні майстрів з номером Altegio в Kresco: вихідний — рядок видаляємо, зміна — upsert. */
async function storeKrescoDays(staffIds: number[], dates: string[], slots: WorkSlot[], off: boolean) {
  if (off) {
    await prisma.teamWorkDay.deleteMany({
      where: { altegioStaffId: { in: staffIds }, kyivDay: { in: dates } },
    });
    return;
  }
  for (const staffId of staffIds) {
    for (const day of dates) await upsertDay(staffId, day, slots);
  }
}

/** Запис графіка в Altegio (два шляхи API). Кидає помилку, якщо жоден не прийняв. */
export async function pushScheduleToAltegio(
  companyId: number,
  staffIds: number[],
  dates: string[],
  slots: WorkSlot[],
  off: boolean,
): Promise<void> {
  const input = { off, slots };
  const body = input.off
    ? {
        schedules_to_delete: staffIds.map((staff_id) => ({ staff_id, dates })),
      }
    : {
        schedules_to_set: staffIds.map((staff_id) => ({
          staff_id,
          dates,
          slots: input.slots || [],
        })),
      };
  const paths = [
    `/company/${companyId}/staff/schedule`,
    `/locations/${companyId}/team_members/schedule`,
  ];
  let lastError: unknown = null;
  for (const path of paths) {
    try {
      await altegioFetch(path, { method: "PUT", body: JSON.stringify(body) });
      console.log(
        `[journal/schedule] Збережено графік в Altegio ${input.off ? "вихідний" : "зміна"} ` +
          `staff=${staffIds.join(",")} days=${dates.join(",")}`,
      );
      return;
    } catch (err) {
      lastError = err;
      console.warn(
        `[journal/schedule] Не вдалося зберегти ${path}:`,
        err instanceof Error ? err.message : err,
      );
    }
  }
  throw lastError instanceof Error ? lastError : new Error("Altegio не зберіг графік");
}
