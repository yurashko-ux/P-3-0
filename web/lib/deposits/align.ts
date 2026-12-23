// Вирівнювання реєстру завдатків Kresco за знімком Altegio — крок дня перемикання на Kresco.
// Реєстр не бачить списань завдатку в чеках, закритих в Altegio (Altegio пише їх як звичайні оплати),
// тому до перемикання він розходиться з Altegio. У день перемикання кожному розбіжному клієнту
// дописуємо рядок «adjust», і з цієї точки правдою стає реєстр.
// Сухий прогін — лише читання (1 запит). Застосування — create + update на кожного розбіжного клієнта.

import { prisma } from "@/lib/prisma";
import { kyivCalendarTodayYmd } from "@/lib/direct-kyiv-today";

export const DEPOSIT_ALIGN_COMMENT = "Вирівняно за Altegio при переході на Kresco";
const EPS = 1; // грн
/** Знімок старший за цей час — попереджаємо: вирівнювати варто за свіжим знімком. */
const STALE_SNAPSHOT_MS = 26 * 60 * 60 * 1000;

function money(n: number): number {
  return Math.round(n * 100) / 100;
}

export type DepositAlignRow = {
  accountId: string;
  altegioClientId: number | null;
  clientName: string | null;
  ledger: number;
  altegio: number;
  delta: number;
};

export async function alignDepositLedgerToAltegio(options: { apply?: boolean; actorName?: string } = {}) {
  const accounts = await prisma.clientDepositAccount.findMany({
    where: { isActive: true },
    select: {
      id: true,
      altegioClientId: true,
      balance: true,
      altegioBalance: true,
      altegioBalanceAt: true,
      directClient: { select: { firstName: true, lastName: true, instagramUsername: true } },
    },
  });

  const stamps = accounts.flatMap((a) => (a.altegioBalanceAt ? [a.altegioBalanceAt.getTime()] : []));
  const snapshotAt = stamps.length > 0 ? new Date(Math.max(...stamps)) : null;
  const snapshotStale = !snapshotAt || Date.now() - snapshotAt.getTime() > STALE_SNAPSHOT_MS;

  const rows: DepositAlignRow[] = [];
  let withoutSnapshot = 0;
  for (const a of accounts) {
    if (a.altegioBalance == null) {
      withoutSnapshot += 1;
      continue;
    }
    const delta = money(a.altegioBalance - a.balance);
    if (Math.abs(delta) < EPS) continue;
    const name = a.directClient
      ? [a.directClient.firstName, a.directClient.lastName].filter(Boolean).join(" ") ||
        (a.directClient.instagramUsername ? `@${a.directClient.instagramUsername}` : null)
      : null;
    rows.push({
      accountId: a.id,
      altegioClientId: a.altegioClientId,
      clientName: name,
      ledger: money(a.balance),
      altegio: money(a.altegioBalance),
      delta,
    });
  }
  rows.sort((x, y) => Math.abs(y.delta) - Math.abs(x.delta));

  const totalLedger = money(accounts.reduce((s, a) => s + a.balance, 0));
  const totalAltegio = money(accounts.reduce((s, a) => s + (a.altegioBalance ?? a.balance), 0));

  let applied = 0;
  if (options.apply) {
    if (snapshotStale) throw new Error("Знімок Altegio застарий — спершу оновіть знімок завдатків");
    const kyivDay = kyivCalendarTodayYmd();
    for (const row of rows) {
      await prisma.clientDepositLedgerEntry.create({
        data: {
          accountId: row.accountId,
          kind: "adjust",
          amount: row.delta,
          balanceAfter: row.altegio,
          kyivDay,
          comment: DEPOSIT_ALIGN_COMMENT,
          createdBy: options.actorName || null,
          source: "kresco",
          syncStatus: "synced",
        },
      });
      await prisma.clientDepositAccount.update({
        where: { id: row.accountId },
        data: { balance: row.altegio, syncStatus: "synced", syncError: null },
      });
      applied += 1;
    }
    console.log(`[deposits/align] Вирівняно ${applied} рахунків за знімком Altegio (${options.actorName || "?"})`);
  } else {
    console.log(`[deposits/align] Сухий прогін: ${rows.length} розбіжностей, реєстр ${totalLedger} / Altegio ${totalAltegio}`);
  }

  return {
    wrote: Boolean(options.apply),
    snapshotAt: snapshotAt?.toISOString() ?? null,
    snapshotStale,
    accounts: accounts.length,
    withoutSnapshot,
    totalLedger,
    totalAltegio,
    diffCount: rows.length,
    diffSum: money(rows.reduce((s, r) => s + r.delta, 0)),
    rows,
    applied,
  };
}
