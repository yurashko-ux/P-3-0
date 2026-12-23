// Каси й рахунки для оплати — з власного довідника Kresco (finance_accounts), без запиту в Altegio.

import { prisma } from "@/lib/prisma";

export type PaymentAccount = { id: number; title: string; type: string | null; financeAccountId: string };

/**
 * Рахунки для чека й поповнення завдатку. id — номер рахунку Altegio: на перехідний період
 * ним досі позначені платежі чеків і дубль оплати в Altegio.
 */
export async function listPaymentAccounts(): Promise<PaymentAccount[]> {
  const rows = await prisma.financeAccount.findMany({
    where: { altegioAccountId: { not: null }, archivedAt: null },
    select: { id: true, altegioAccountId: true, title: true, kind: true, currencyCode: true },
  });
  // Порядок плиток: гривнева каса, банківські рахунки, валютні каси.
  const rank = (row: (typeof rows)[number]) =>
    row.kind === "cash" ? (row.currencyCode === "UAH" ? 0 : 2) : 1;
  return rows
    .sort((a, b) => rank(a) - rank(b) || a.title.localeCompare(b.title, "uk"))
    .map((row) => ({ id: Number(row.altegioAccountId), title: row.title, type: row.kind, financeAccountId: row.id }));
}

/** Рахунок із власного довідника Kresco. Номер Altegio — лише посилання для дубля, може бути відсутній. */
export type OwnAccount = {
  financeAccountId: string;
  altegioAccountId: number | null;
  title: string;
  kind: string;
  currencyCode: string;
  archived: boolean;
};

function toOwnAccount(row: {
  id: string;
  altegioAccountId: number | null;
  title: string;
  kind: string;
  currencyCode: string;
  archivedAt: Date | null;
}): OwnAccount {
  return {
    financeAccountId: row.id,
    altegioAccountId: row.altegioAccountId ?? null,
    title: row.title,
    kind: row.kind,
    currencyCode: row.currencyCode,
    archived: row.archivedAt != null,
  };
}

const OWN_ACCOUNT_SELECT = {
  id: true,
  altegioAccountId: true,
  title: true,
  kind: true,
  currencyCode: true,
  archivedAt: true,
} as const;

/**
 * Рахунок за вибором користувача: власний id Kresco (головний) або, для старих викликів, номер Altegio.
 * Один запит до БД.
 */
export async function resolveOwnAccount(input: {
  financeAccountId?: unknown;
  accountId?: unknown;
}): Promise<OwnAccount | null> {
  const financeAccountId = typeof input.financeAccountId === "string" ? input.financeAccountId.trim() : "";
  if (financeAccountId) {
    const row = await prisma.financeAccount.findUnique({ where: { id: financeAccountId }, select: OWN_ACCOUNT_SELECT });
    return row ? toOwnAccount(row) : null;
  }
  const altegioAccountId = Number(input.accountId) || 0;
  if (!(altegioAccountId > 0)) return null;
  const row = await prisma.financeAccount.findUnique({ where: { altegioAccountId }, select: OWN_ACCOUNT_SELECT });
  return row ? toOwnAccount(row) : null;
}

/** Власні id рахунків для номерів Altegio (один запит). Номер без рахунку в довіднику — пропускаємо. */
export async function financeAccountIdsByAltegio(altegioIds: number[]): Promise<Map<number, string>> {
  const ids = [...new Set(altegioIds.filter((id) => Number(id) > 0))];
  if (ids.length === 0) return new Map();
  const rows = await prisma.financeAccount.findMany({
    where: { altegioAccountId: { in: ids } },
    select: { id: true, altegioAccountId: true },
  });
  return new Map(rows.map((row) => [row.altegioAccountId as number, row.id]));
}
