// Завдатки в інкасації.
// З 11.2026: завдаток іде в інкасацію в місяці візиту — послуга, оплачена завдатком, потрапляє в «Послуги»,
// тож окремо його не додаємо й не віднімаємо. Додаємо:
// - завдатки клієнтів, які не прийшли (стаття Altegio «Завдатки клієнтів які не прийшли») — послуги під них не буде;
// - листопадові завдатки, які в листопадовій інкасації помилково відняли (стара формула), — у місяці візиту
//   клієнтки, по факту запису: інакше власниця їх так і не отримає.
// До 11.2026: як рахували тоді — мінус завдатки місяця, не списані в місяці.

import type { DepositAttributedItem } from "@/lib/altegio/deposit-attribution";
import { prisma } from "@/lib/prisma";

type Attributed = { total: number; items: DepositAttributedItem[] };

export type EncashmentDepositLine = { label: string; amount: number };

export type EncashmentDeposits = {
  /** Зі знаком: додатне додається до інкасації, відʼємне віднімається */
  amount: number;
  /** Рядки розшифровки інкасації (без знака; знак — за amount) */
  lines: EncashmentDepositLine[];
};

export const DEPOSITS_IN_VISIT_MONTH_FROM = { year: 2026, month: 11 } as const;
/** Місяць, у якому завдатки ще віднімали, а власниці їх треба повернути в місяці візиту. */
const SUBTRACTED_MONTH = { year: 2026, month: 11 } as const;

function money(n: number): number {
  return Math.round(n * 100) / 100;
}

function monthKey(year: number, month: number): string {
  return `${year}-${String(month).padStart(2, "0")}`;
}

export function isVisitMonthMode(year: number, month: number): boolean {
  if (year !== DEPOSITS_IN_VISIT_MONTH_FROM.year) return year > DEPOSITS_IN_VISIT_MONTH_FROM.year;
  return month >= DEPOSITS_IN_VISIT_MONTH_FROM.month;
}

function kyivDay(iso: string): string {
  return new Date(iso).toLocaleDateString("sv-SE", { timeZone: "Europe/Kyiv" });
}

/** Один запит: залишені салону завдатки неявок за місяць (дохідна стаття, сума додатна). */
async function forfeitedDepositsForMonth(year: number, month: number): Promise<number> {
  const key = monthKey(year, month);
  const rows = await prisma.altegioFinanceTransaction.findMany({
    where: {
      kyivDay: { gte: `${key}-01`, lte: `${key}-31` },
      deletedInAltegio: false,
      amountKopiykas: { gt: 0 },
      paymentPurpose: { startsWith: "Завдатки клієнтів" },
    },
    select: { amountKopiykas: true },
  });
  return money(rows.reduce((sum, row) => sum + Number(row.amountKopiykas) / 100, 0));
}

export async function getEncashmentDeposits(params: {
  year: number;
  month: number;
  /** Завдатки місяця, не списані в місяці (getDepositsAttributedToMonth) — для місяців до 11.2026 */
  attributed: Attributed;
  /** Та сама атрибуція за інший місяць — для листопадових завдатків у місяці візиту */
  loadAttributed: (year: number, month: number) => Promise<Attributed>;
}): Promise<EncashmentDeposits> {
  const { year, month, attributed } = params;
  if (!isVisitMonthMode(year, month)) {
    const amount = -money(attributed.total);
    return { amount, lines: [{ label: "Завдатки, отримані і не списані в місяці", amount }] };
  }

  const lines: EncashmentDepositLine[] = [];
  const forfeited = await forfeitedDepositsForMonth(year, month).catch((err) => {
    console.warn("[encashment-deposits] Не пораховано завдатки неявок:", err);
    return 0;
  });
  if (forfeited > 0) lines.push({ label: "Завдатки клієнтів, які не прийшли", amount: forfeited });

  // Листопадові завдатки — у місяці, коли відбувся візит (лише вже минулі дні)
  const key = monthKey(year, month);
  if (key > monthKey(SUBTRACTED_MONTH.year, SUBTRACTED_MONTH.month)) {
    const subtracted = await params.loadAttributed(SUBTRACTED_MONTH.year, SUBTRACTED_MONTH.month).catch((err) => {
      console.warn("[encashment-deposits] Не завантажено листопадові завдатки:", err);
      return null;
    });
    const today = new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Kyiv" });
    const returned = (subtracted?.items || []).filter((item) => {
      if (!item.appointmentDate) return false;
      const day = kyivDay(item.appointmentDate);
      return day.startsWith(key) && day <= today;
    });
    const amount = money(returned.reduce((sum, item) => sum + item.amount, 0));
    if (amount > 0) lines.push({ label: "Завдатки, відняті в листопаді, — візит у цьому місяці", amount });
  }

  return { amount: money(lines.reduce((sum, line) => sum + line.amount, 0)), lines };
}
