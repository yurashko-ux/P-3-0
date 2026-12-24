// Невикористані завдатки місяця з реєстру завдатків Kresco (після перемикання).
// Поповнення місяця мінус фактичні списання в чеки того ж місяця; при змішаній оплаті списання = лише частина,
// оплачена завдатком (так його пише реєстр). Списання гасять гроші рахунку за порядком надходження:
// спершу залишок на початок періоду, потім поповнення по черзі.

import { prisma } from "@/lib/prisma";
import type { DepositAttributedItem } from "@/lib/altegio/deposit-attribution";

function money(n: number): number {
  return Math.round(n * 100) / 100;
}

export type LedgerMove = {
  id: string;
  accountId: string;
  kind: string;
  amount: number;
  balanceAfter: number;
  kyivDay: string;
  createdAt: Date;
};

/**
 * Чиста частина розрахунку: для кожного поповнення в [from, to] — скільки з нього не списано до `to`.
 * `before` — останній рух кожного рахунку до `from` (його balanceAfter — залишок на початок).
 */
export function unusedTopupsFifo(
  before: Map<string, number>,
  moves: LedgerMove[],
): Array<{ move: LedgerMove; unused: number }> {
  const byAccount = new Map<string, LedgerMove[]>();
  for (const m of moves) byAccount.set(m.accountId, [...(byAccount.get(m.accountId) || []), m]);
  const out: Array<{ move: LedgerMove; unused: number }> = [];
  for (const [accountId, list] of byAccount) {
    list.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    // Черга грошей рахунку: залишок на початок (не рахується як поповнення місяця) + поповнення
    const queue: Array<{ left: number; topup?: LedgerMove }> = [];
    const opening = Math.max(0, before.get(accountId) ?? 0);
    if (opening > 0) queue.push({ left: opening });
    for (const m of list) {
      if (m.kind === "topup" && m.amount > 0) {
        queue.push({ left: m.amount, topup: m });
      } else if (m.kind === "spend" || (m.kind === "adjust" && m.amount < 0)) {
        let need = Math.abs(m.amount);
        while (need > 0.001 && queue.length > 0) {
          const head = queue[0];
          const take = Math.min(head.left, need);
          head.left -= take;
          need -= take;
          if (head.left <= 0.001) queue.shift();
        }
      } else if (m.kind === "adjust" && m.amount > 0) {
        queue.push({ left: m.amount });
      }
    }
    for (const q of queue) if (q.topup && q.left > 0.009) out.push({ move: q.topup, unused: money(q.left) });
  }
  return out;
}

/** Невикористані поповнення за [from, to] (Kyiv) у формі рядків «Деталізації» Фінзвіту. */
export async function getLedgerUnusedDeposits(
  from: string,
  to: string,
  year: number,
  month: number,
): Promise<{ total: number; items: DepositAttributedItem[] }> {
  const select = {
    id: true,
    accountId: true,
    kind: true,
    amount: true,
    balanceAfter: true,
    kyivDay: true,
    createdAt: true,
  } as const;
  const moves = await prisma.clientDepositLedgerEntry.findMany({
    where: { kyivDay: { gte: from, lte: to }, kind: { in: ["topup", "spend", "adjust"] } },
    select,
  });
  const accountIds = [...new Set(moves.map((m) => m.accountId))];
  const [lastBefore, accounts] = await Promise.all([
    accountIds.length
      ? prisma.clientDepositLedgerEntry.findMany({
          where: { accountId: { in: accountIds }, kyivDay: { lt: from } },
          orderBy: { createdAt: "desc" },
          distinct: ["accountId"],
          select: { accountId: true, balanceAfter: true },
        })
      : Promise.resolve([]),
    accountIds.length
      ? prisma.clientDepositAccount.findMany({
          where: { id: { in: accountIds } },
          select: { id: true, altegioClientId: true, directClientId: true },
        })
      : Promise.resolve([]),
  ]);
  const directIds = accounts.map((a) => a.directClientId).filter((id): id is string => !!id);
  const clients = directIds.length
    ? await prisma.directClient.findMany({
        where: { id: { in: directIds } },
        select: { id: true, firstName: true, lastName: true, instagramUsername: true },
      })
    : [];
  const nameByClient = new Map(
    clients.map((c) => [c.id, [c.firstName, c.lastName].filter(Boolean).join(" ") || c.instagramUsername]),
  );
  const accountById = new Map(accounts.map((a) => [a.id, a]));

  const unused = unusedTopupsFifo(new Map(lastBefore.map((r) => [r.accountId, r.balanceAfter])), moves);
  const items: DepositAttributedItem[] = unused.map(({ move, unused: amount }) => {
    const account = accountById.get(move.accountId);
    return {
      transactionId: 0,
      amount,
      paymentDate: move.createdAt.toISOString(),
      clientId: account?.altegioClientId ?? 0,
      payerName: (account?.directClientId && nameByClient.get(account.directClientId)) || "Клієнт",
      appointmentDate: "",
      attributedYear: year,
      attributedMonth: month,
    };
  });
  const total = money(items.reduce((s, i) => s + i.amount, 0));
  console.log("[finance/deposits-unused-ledger] Невикористані завдатки з реєстру", {
    from,
    to,
    moves: moves.length,
    topupsUnused: items.length,
    total,
  });
  return { total, items };
}
