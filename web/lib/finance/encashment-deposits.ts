// Завдатки в інкасації.
// З 11.2026: завдаток іде в інкасацію в місяці візиту — послуга, оплачена завдатком, потрапляє в «Послуги»,
// тож окремо його не додаємо й не віднімаємо. Додаємо лише завдатки клієнтів, які не прийшли
// (стаття Altegio «Завдатки клієнтів які не прийшли»): послуги під них не буде, тож інакше власниця їх не отримає.
// До 11.2026: як рахували тоді — мінус завдатки місяця, не списані в місяці.

import type { DepositAttributedItem } from "@/lib/altegio/deposit-attribution";
import { prisma } from "@/lib/prisma";

type Attributed = { total: number; items: DepositAttributedItem[] };

export type EncashmentDeposits = {
  /** Зі знаком: додатне додається до інкасації, відʼємне віднімається */
  amount: number;
  /** Рядок розшифровки інкасації без знака і суми */
  label: string;
};

export const DEPOSITS_IN_VISIT_MONTH_FROM = { year: 2026, month: 11 } as const;

function money(n: number): number {
  return Math.round(n * 100) / 100;
}

function isVisitMonthMode(year: number, month: number): boolean {
  if (year !== DEPOSITS_IN_VISIT_MONTH_FROM.year) return year > DEPOSITS_IN_VISIT_MONTH_FROM.year;
  return month >= DEPOSITS_IN_VISIT_MONTH_FROM.month;
}

/** Один запит: залишені салону завдатки неявок за місяць (дохідна стаття, сума додатна). */
async function forfeitedDepositsForMonth(year: number, month: number): Promise<number> {
  const key = `${year}-${String(month).padStart(2, "0")}`;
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
  /** Завдатки місяця, не списані в місяці (getDepositsAttributedToMonth) — лише для місяців до 11.2026 */
  attributed: Attributed;
}): Promise<EncashmentDeposits> {
  const { year, month, attributed } = params;
  if (!isVisitMonthMode(year, month)) {
    return { amount: -money(attributed.total), label: "Завдатки, отримані і не списані в місяці" };
  }
  const forfeited = await forfeitedDepositsForMonth(year, month).catch((err) => {
    console.warn("[encashment-deposits] Не пораховано завдатки неявок:", err);
    return 0;
  });
  return { amount: forfeited, label: "Завдатки клієнтів, які не прийшли" };
}
