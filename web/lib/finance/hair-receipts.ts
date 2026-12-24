// Прийом волосся для Фінзвіту: до перемикання на Kresco — складські операції Altegio (як раніше),
// з дня перемикання — проведені документи прийому складу Kresco (собівартість у гривнях за одиницю).

import { prisma } from "@/lib/prisma";
import { fetchHairReceiptsUah } from "@/lib/altegio/inventory";

function money(n: number): number {
  return Math.round(n * 100) / 100;
}

/** Сума прийому волосся за [from, to] (Kyiv) з документів прийому Kresco. */
export async function fetchKrescoHairReceiptsUah(from: string, to: string): Promise<number> {
  const docs = await prisma.warehouseDocument.findMany({
    where: {
      type: "intake",
      status: "posted",
      source: { not: "altegio_import" },
      kyivDay: { gte: from, lte: to },
    },
    select: { lines: { select: { quantity: true, costPerUnit: true, product: { select: { isHair: true } } } } },
  });
  let total = 0;
  let lines = 0;
  for (const doc of docs) {
    for (const line of doc.lines) {
      if (!line.product.isHair) continue;
      total += (Number(line.quantity) || 0) * (Number(line.costPerUnit) || 0);
      lines += 1;
    }
  }
  console.log(`[finance/hair-receipts] Прийом волосся Kresco ${from}…${to}: ${docs.length} док., ${lines} рядків, ${money(total)} грн`);
  return money(total);
}

/** Прийом волосся місяця: Altegio до дня перемикання + Kresco з дня перемикання. */
export async function fetchHairReceiptsForReport(params: { date_from: string; date_to: string }): Promise<number> {
  const { date_from: from, date_to: to } = params;
  const { getKrescoModeState } = await import("@/lib/kresco-mode");
  const state = await getKrescoModeState();
  const switchDay =
    state.mode !== "altegio" && state.changedAt
      ? new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Kyiv" }).format(new Date(state.changedAt))
      : "";
  if (!switchDay || switchDay > to) return fetchHairReceiptsUah(params);
  if (switchDay <= from) return fetchKrescoHairReceiptsUah(from, to);
  const [y, m, d] = switchDay.split("-").map(Number);
  const dayBefore = new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10);
  const [altegio, kresco] = await Promise.all([
    fetchHairReceiptsUah({ date_from: from, date_to: dayBefore }),
    fetchKrescoHairReceiptsUah(switchDay, to),
  ]);
  return money(altegio + kresco);
}
