// Завдатки в інкасації за рухом грошей: кожна гривня завдатку — рівно один раз, у місяці надходження.
// Послуга, оплачена завдатком, і так іде в «Послуги», тож завдаток не можна рахувати вдруге в місяці візиту.
// - Є знімки залишку на 1-ше число (з 01.01.2027): + (залишок на кінець − залишок на початок).
// - Грудень 2026 (перехід): + завдатки грудня, не списані в грудні, − листопадові, списані в грудні
//   (листопад уже додав їх в інкасацію).
// - Листопад 2026 і раніше: + завдатки місяця, не списані в місяці.

import type { DepositAttributedItem } from "@/lib/altegio/deposit-attribution";
import { kvRead, kvWrite } from "@/lib/kv";
import { prisma } from "@/lib/prisma";

type Attributed = { total: number; items: DepositAttributedItem[] };

export type EncashmentDeposits = {
  amount: number;
  /** Рядок розшифровки інкасації без знака і суми */
  label: string;
};

function monthKey(year: number, month: number): string {
  return `${year}-${String(month).padStart(2, "0")}`;
}

function depositMonthStartKey(year: number, month: number): string {
  return `deposits:monthStart:${monthKey(year, month)}`;
}

function money(n: number): number {
  return Math.round(n * 100) / 100;
}

function nextMonth(year: number, month: number): { year: number; month: number } {
  return month === 12 ? { year: year + 1, month: 1 } : { year, month: month + 1 };
}

function kyivToday(): string {
  return new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Kyiv" });
}

/** Знімок 1-го числа: залишок «Рахунки клієнта» на початок місяця. Пишемо лише раз за місяць. */
export async function saveDepositMonthStartIfFirstDay(total: number, capturedAt: Date): Promise<boolean> {
  const day = capturedAt.toLocaleDateString("sv-SE", { timeZone: "Europe/Kyiv" });
  if (!day.endsWith("-01")) return false;
  const [year, month] = day.split("-").map(Number);
  const key = depositMonthStartKey(year, month);
  if (await kvRead.getRaw(key)) return false;
  await kvWrite.setRaw(key, JSON.stringify({ total: money(total), capturedAt: capturedAt.toISOString() }));
  console.log(`[encashment-deposits] ✅ Залишок завдатків на 01.${String(month).padStart(2, "0")}.${year}: ${money(total)} грн`);
  return true;
}

async function readDepositMonthStart(year: number, month: number): Promise<number | null> {
  try {
    const raw = await kvRead.getRaw(depositMonthStartKey(year, month));
    if (!raw) return null;
    const total = Number((JSON.parse(raw) as { total?: unknown }).total);
    return Number.isFinite(total) ? total : null;
  } catch (err) {
    console.warn(`[encashment-deposits] Не прочитано залишок на початок ${monthKey(year, month)}:`, err);
    return null;
  }
}

/** Поточний залишок з останнього нічного знімка (як плитка «Завдатки» в Касі). */
async function currentDepositTotal(): Promise<number> {
  const result = await prisma.clientDepositAccount.aggregate({
    where: { altegioBalance: { gt: 0 } },
    _sum: { altegioBalance: true },
  });
  return money(result._sum.altegioBalance ?? 0);
}

export async function getEncashmentDeposits(params: {
  year: number;
  month: number;
  /** Завдатки місяця, не списані в місяці (getDepositsAttributedToMonth) */
  attributed: Attributed;
  /** Завантажити ту саму атрибуцію за інший місяць (потрібна лише для грудня 2026) */
  loadAttributed: (year: number, month: number) => Promise<Attributed>;
}): Promise<EncashmentDeposits> {
  const { year, month, attributed } = params;

  const start = await readDepositMonthStart(year, month);
  if (start != null) {
    const next = nextMonth(year, month);
    const isOpenMonth = monthKey(year, month) >= kyivToday().slice(0, 7);
    const end = (await readDepositMonthStart(next.year, next.month)) ?? (isOpenMonth ? await currentDepositTotal() : null);
    if (end != null) {
      return {
        amount: money(end - start),
        label: `Зміна залишку завдатків (${money(start)} → ${money(end)})`,
      };
    }
  }

  if (year === 2026 && month === 12) {
    const november = await params.loadAttributed(2026, 11);
    // Лише візити, що вже відбулись: майбутній візит ще не потрапив у «Послуги» грудня.
    const today = kyivToday();
    const spentInDecember = november.items.filter((item) => {
      if (!item.appointmentDate) return false;
      const day = new Date(item.appointmentDate).toLocaleDateString("sv-SE", { timeZone: "Europe/Kyiv" });
      return day.startsWith("2026-12") && day <= today;
    });
    const spent = money(spentInDecember.reduce((sum, item) => sum + item.amount, 0));
    return {
      amount: money(attributed.total - spent),
      label: `Завдатки грудня, не списані в грудні (${money(attributed.total)}) − листопадові, списані в грудні (${spent})`,
    };
  }

  return { amount: money(attributed.total), label: "Завдатки, отримані і не списані в місяці" };
}
