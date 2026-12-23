import { NextRequest, NextResponse } from "next/server";
import { DEPOSIT_SNAPSHOT_LAST_RUN_KEY } from "@/lib/deposits/snapshot";
import { kvRead } from "@/lib/kv";
import { prisma } from "@/lib/prisma";
import { requireFinanceDocsSection } from "@/lib/finance/require-finance-docs-auth";

import { isKrescoMaster } from "@/lib/kresco-mode";

export const dynamic = "force-dynamic";
export const revalidate = 0;

/** Плитка «Завдатки» в Касі: сума залишків клієнтів > 0 з останнього знімка «Рахунки клієнта» Altegio (один запит). */
export async function GET(req: NextRequest) {
  const auth = await requireFinanceDocsSection(req, "view");
  if (auth instanceof NextResponse) return auth;
  try {
    if (await isKrescoMaster()) {
      // Після перемикання на Kresco — залишки реєстру завдатків Kresco.
      const ledger = await prisma.clientDepositAccount.aggregate({
        where: { isActive: true, balance: { gt: 0 } },
        _sum: { balance: true },
        _count: { _all: true },
      });
      return NextResponse.json({
        ok: true,
        total: Math.round((ledger._sum.balance ?? 0) * 100) / 100,
        clients: ledger._count._all,
        snapshotAt: new Date().toISOString(),
        source: "kresco_ledger",
      });
    }
    const [result, lastRunAt] = await Promise.all([
      prisma.clientDepositAccount.aggregate({
        where: { altegioBalance: { gt: 0 } },
        _sum: { altegioBalance: true },
        _count: { _all: true },
        _max: { altegioBalanceAt: true },
      }),
      // Час запуску знімка; до першого запуску після цієї зміни — час останньої зміни залишку
      kvRead.getRaw(DEPOSIT_SNAPSHOT_LAST_RUN_KEY).catch(() => null),
    ]);
    return NextResponse.json({
      ok: true,
      total: Math.round((result._sum.altegioBalance ?? 0) * 100) / 100,
      clients: result._count._all,
      snapshotAt: (typeof lastRunAt === "string" && lastRunAt) || result._max.altegioBalanceAt?.toISOString() || null,
    });
  } catch (error) {
    console.error("[finance/cash/deposits-total] Помилка:", error);
    return NextResponse.json({ ok: false, error: "Не вдалося порахувати завдатки" }, { status: 500 });
  }
}
