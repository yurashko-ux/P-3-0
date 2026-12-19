// Платежі з ФОП Ореховська у формулі інкасації фінзвіту.
// З 01.10.2026 статтю прибрано і суму більше не додаємо до інкасації.
import { expenseCategoryLabel } from "@/lib/finance/expense-category-aliases";

export const FOP_OREKHOVSKA_ENCASHMENT_CUTOFF = { year: 2026, month: 10 } as const;

export function shouldIncludeFopOrekhovskaInEncashment(year: number, month: number): boolean {
  if (!Number.isFinite(year) || !Number.isFinite(month)) return false;
  if (year < FOP_OREKHOVSKA_ENCASHMENT_CUTOFF.year) return true;
  if (year > FOP_OREKHOVSKA_ENCASHMENT_CUTOFF.year) return false;
  return month < FOP_OREKHOVSKA_ENCASHMENT_CUTOFF.month;
}

export function isFopOrekhovskaTransaction(transaction: {
  account?: { title?: string | null; name?: string | null } | null;
  comment?: string | null;
  expense?: { title?: string | null; name?: string | null } | null;
}): boolean {
  const accountTitle = (transaction.account?.title || "").toLowerCase();
  const accountName = (transaction.account?.name || "").toLowerCase();
  const comment = (transaction.comment || "").toLowerCase();
  const expenseTitle = (transaction.expense?.title || transaction.expense?.name || "").toLowerCase();

  if (
    accountTitle.includes("фоп ореховська") ||
    accountTitle.includes("фоп ореховская") ||
    accountTitle.includes("ореховська") ||
    accountTitle.includes("ореховская")
  ) {
    return true;
  }

  const searchText = `${accountName} ${comment} ${expenseTitle}`;
  return (
    searchText.includes("ореховська") ||
    searchText.includes("ореховская") ||
    searchText.includes("фоп ореховська") ||
    searchText.includes("фоп ореховская")
  );
}

export function sumFopOrekhovskaPayments(
  expenses: { transactions?: Array<Parameters<typeof isFopOrekhovskaTransaction>[0] & { amount?: number | string | null }> } | null | undefined,
  year: number,
  month: number,
): number {
  if (!shouldIncludeFopOrekhovskaInEncashment(year, month)) return 0;
  if (!expenses?.transactions || !Array.isArray(expenses.transactions)) return 0;

  return expenses.transactions
    .filter((t) => isFopOrekhovskaTransaction(t))
    .reduce((sum, t) => sum + Math.abs(Number(t.amount) || 0), 0);
}

// З 11.2026: витрати, які власниця оплатила сама, проводяться з рахунку «ФОП Ореховська» (оренда теж)
// і повертаються їй в інкасації одним рядком «Оплачено власницею» з переліком платежів.
// Окремого «+ Оренда» тоді немає — інакше оренда з цього рахунку врахувалась би двічі.
export const OWNER_PAID_ENCASHMENT_FROM = { year: 2026, month: 11 } as const;

export function isOwnerPaidEncashmentMode(year: number, month: number): boolean {
  if (!Number.isFinite(year) || !Number.isFinite(month)) return false;
  if (year !== OWNER_PAID_ENCASHMENT_FROM.year) return year > OWNER_PAID_ENCASHMENT_FROM.year;
  return month >= OWNER_PAID_ENCASHMENT_FROM.month;
}

export type OwnerPaidItem = { date: string; purpose: string; comment: string; amount: number };

type OwnerPaidTransaction = Parameters<typeof isFopOrekhovskaTransaction>[0] & {
  amount?: number | string | null;
  date?: string | null;
};

/** Витрати з «ФОП Ореховська» за місяць; переміщення (відшкодування) й інкасацію не рахуємо. */
export function listOwnerPaidTransactions(
  expenses: { transactions?: OwnerPaidTransaction[] } | null | undefined,
): OwnerPaidItem[] {
  if (!expenses?.transactions || !Array.isArray(expenses.transactions)) return [];
  return expenses.transactions
    .filter((t) => {
      const accountTitle = (t.account?.title || t.account?.name || "").toLowerCase();
      if (!accountTitle.includes("ореховськ") && !accountTitle.includes("ореховск")) return false;
      if (!(Number(t.amount) < 0)) return false;
      const purpose = (t.expense?.title || t.expense?.name || "").toLowerCase();
      return !purpose.startsWith("переміщення") && !purpose.includes("інкасац");
    })
    .map((t) => ({
      date: String(t.date || "").slice(0, 10),
      purpose: expenseCategoryLabel(t.expense?.title || t.expense?.name || "Без статті"),
      comment: String(t.comment || "").split("\n")[0].trim(),
      amount: Math.round(Math.abs(Number(t.amount) || 0) * 100) / 100,
    }))
    .sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * Що з оренди й платежів власниці йде в інкасацію за місяць:
 * - з 11.2026 — лише «Оплачено власницею» (усі витрати з «ФОП Ореховська»), оренда окремо не додається;
 * - 10.2026 — оренда окремо, ФОП Ореховська ні;
 * - до 10.2026 — оренда і платежі з ФОП Ореховська, як було.
 */
export function encashmentOwnerParts(
  expenses: { transactions?: OwnerPaidTransaction[] } | null | undefined,
  rent: number,
  year: number,
  month: number,
): { rentInEncashment: number; ownerPaid: number; ownerPaidItems: OwnerPaidItem[]; ownerMode: boolean } {
  if (isOwnerPaidEncashmentMode(year, month)) {
    const ownerPaidItems = listOwnerPaidTransactions(expenses);
    const ownerPaid = Math.round(ownerPaidItems.reduce((sum, item) => sum + item.amount, 0) * 100) / 100;
    return { rentInEncashment: 0, ownerPaid, ownerPaidItems, ownerMode: true };
  }
  return {
    rentInEncashment: rent,
    ownerPaid: sumFopOrekhovskaPayments(expenses, year, month),
    ownerPaidItems: [],
    ownerMode: false,
  };
}
