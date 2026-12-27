// Продажі майстрів з Altegio за дні до перемикання на Kresco.
//
// Чому не з чеків: в імпортованих чеках товари без майстра, а частина, оплачена завдатком, відпадає
// (web/docs/kresco-cutover-log.md, етап 2.7 крок 2). Оборот і товари — той самий денний payroll,
// що й у статистиці майстрів. Волосся виділяємо з руху складу: продажі (type_id=1) за master.id.
//
// Навантаження: на місяць 1 запит Altegio на майстра + 1 на склад і 1 запит до БД; результат у KV:
// завершений місяць — 7 днів, поточний — 10 хвилин.

import { fetchAltegioStorageTransactions } from "@/lib/altegio/archive";
import { fetchStaffDailyPeriodSplitUAH } from "@/lib/altegio/staff-period-income";
import { resolveJournalCompanyId } from "@/lib/journal/company-id";
import { kvRead, kvWrite } from "@/lib/kv";
import { prisma } from "@/lib/prisma";
import { isHairAccessoryGroupTitle } from "@/lib/warehouse/hair-type";

export type StaffSales = { servicesUah: number; hairUah: number; goodsUah: number };
type Cached = { at: number; to: string; done: boolean; staff: Record<string, StaffSales> };

const PARALLEL = 3;
const TTL_CURRENT_MS = 10 * 60_000;
const TTL_DONE_MS = 7 * 24 * 60 * 60_000;

export type StorageSale = { goodId: number; goodTitle: string; storageTitle: string; masterId: number; sumUah: number };

/** Продажі товарів з руху складу; повернення й видалені операції враховано. */
export function parseStorageSales(rows: Array<Record<string, unknown>>): StorageSale[] {
  const bag = (value: unknown) => (value && typeof value === "object" ? (value as Record<string, unknown>) : {});
  return rows.flatMap((row) => {
    if (Number(row.type_id) !== 1 || row.deleted === true || Number(row.deleted) === 1) return [];
    const good = bag(row.good);
    const storage = bag(row.storage);
    const amount = Number(row.amount) || 0;
    const sum = Math.abs(Number(row.cost) || 0) || Math.abs(amount) * (Number(row.cost_per_unit) || 0);
    return [
      {
        goodId: Number(good.id ?? row.good_id) || 0,
        goodTitle: String(good.title ?? ""),
        storageTitle: String(storage.title ?? ""),
        masterId: Number(bag(row.master).id ?? row.master_id) || 0,
        // Продаж — мінус зі складу; плюс означає повернення товару
        sumUah: amount > 0 ? -sum : sum,
      },
    ];
  });
}

/** Картка складу головна. Проданих давно хвостів у Kresco може не бути: тоді склад, назва або код хвоста (самі цифри). */
export function isHairSale(sale: StorageSale, cardIsHair: boolean | undefined): boolean {
  if (cardIsHair != null) return cardIsHair;
  return /волос/i.test(sale.storageTitle) || isHairAccessoryGroupTitle(sale.goodTitle) || /^\d{3,9}$/.test(sale.goodTitle.trim());
}

async function readHairByStaff(companyId: number, from: string, to: string): Promise<Map<number, number>> {
  const sales = parseStorageSales(await fetchAltegioStorageTransactions(String(companyId), from, to));
  const goodIds = [...new Set(sales.map((s) => s.goodId).filter(Boolean))];
  const cards =
    goodIds.length > 0
      ? await prisma.warehouseProduct.findMany({
          where: { altegioGoodId: { in: goodIds } },
          select: { altegioGoodId: true, isHair: true },
        })
      : [];
  const hairCard = new Map(cards.map((c) => [c.altegioGoodId, c.isHair]));
  const out = new Map<number, number>();
  let withoutMaster = 0;
  for (const sale of sales) {
    if (!isHairSale(sale, hairCard.get(sale.goodId))) continue;
    if (sale.masterId) out.set(sale.masterId, (out.get(sale.masterId) ?? 0) + sale.sumUah);
    else withoutMaster += sale.sumUah;
  }
  console.log(
    `[team/kpi] Склад Altegio ${from}…${to}: продажів ${sales.length}, без картки ${goodIds.length - cards.length}, волосся без майстра ${Math.round(withoutMaster)} грн`,
  );
  return out;
}

async function readCache(key: string, to: string, done: boolean, staffIds: number[]): Promise<Record<string, StaffSales> | null> {
  try {
    const raw = await kvRead.getRaw(key);
    if (!raw) return null;
    const value = (typeof raw === "string" ? JSON.parse(raw) : raw) as Cached;
    // Збережене останнього дня місяця ще неповне — після закінчення місяця перечитуємо
    if (!value?.staff || value.to !== to || value.done !== done) return null;
    if (Date.now() - value.at > (done ? TTL_DONE_MS : TTL_CURRENT_MS)) return null;
    return staffIds.every((id) => value.staff[id]) ? value.staff : null;
  } catch {
    return null;
  }
}

/** Послуги, волосся та інші товари за staff id Altegio. null — Altegio не відповів повністю. */
export async function loadAltegioStaffSales(
  from: string,
  to: string,
  staffIds: number[],
  monthDone: boolean,
): Promise<Map<number, StaffSales> | null> {
  if (staffIds.length === 0) return new Map();
  const key = `team:kpi:altegio-sales:v1:${from}`;
  const cached = await readCache(key, to, monthDone, staffIds);
  if (cached) return new Map(staffIds.map((id) => [id, cached[id]]));
  try {
    const companyId = resolveJournalCompanyId();
    const hair = await readHairByStaff(companyId, from, to);
    const staff: Record<string, StaffSales> = {};
    for (let i = 0; i < staffIds.length; i += PARALLEL) {
      const part = staffIds.slice(i, i + PARALLEL);
      const splits = await Promise.all(part.map((id) => fetchStaffDailyPeriodSplitUAH(companyId, id, from, to)));
      for (const [index, split] of splits.entries()) {
        if (!split) return null;
        const id = part[index];
        const goods = Math.min(split.goodsUah, split.turnoverUah);
        const hairRaw = hair.get(id) ?? 0;
        const hairUah = Math.min(Math.max(0, hairRaw), goods);
        if (hairRaw > goods + 1) {
          console.warn(`[team/kpi] ${from}…${to} staff ${id}: волосся за складом ${hairRaw} більше за товари ${goods}`);
        }
        staff[id] = { servicesUah: split.turnoverUah - goods, hairUah, goodsUah: goods - hairUah };
      }
    }
    await kvWrite.setRaw(key, JSON.stringify({ at: Date.now(), to, done: monthDone, staff } satisfies Cached)).catch((err: unknown) => {
      console.warn("[team/kpi] Не вдалося закешувати продажі Altegio:", err instanceof Error ? err.message : err);
    });
    return new Map(staffIds.map((id) => [id, staff[id]]));
  } catch (err) {
    console.error(`[team/kpi] Продажі Altegio ${from}…${to} недоступні:`, err instanceof Error ? err.message.slice(0, 200) : err);
    return null;
  }
}
