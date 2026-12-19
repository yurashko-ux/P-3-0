// Місячний курс долара для фінзвіту: робочий курс дня (за ним рахуємося з клієнтами),
// зважений на виручку дня — гривні кожного дня ніби переводимо в долари за курсом того дня.
// День без зафіксованого курсу бере найближчий попередній.

import { prisma } from "@/lib/prisma";

type IncomeDay = { date: unknown; value: number };

/** Графік Altegio віддає дату рядком або timestamp; Kresco — рядком YYYY-MM-DD. */
function kyivDayOf(date: unknown): string {
  if (typeof date !== "number") return String(date).slice(0, 10);
  const ms = date > 1e11 ? date : date * 1000;
  return new Date(ms).toLocaleDateString("sv-SE", { timeZone: "Europe/Kyiv" });
}

/** Один запит до БД. null — немає виручки або жодного курсу. */
export async function revenueWeightedUsdWorkingRate(
  incomeDaily: IncomeDay[] | undefined,
  from: string,
  to: string,
): Promise<number | null> {
  const revenueByDay = new Map<string, number>();
  for (const row of incomeDaily || []) {
    const value = Number(row.value) || 0;
    if (!(value > 0)) continue;
    const day = kyivDayOf(row.date);
    if (day < from || day > to) continue;
    revenueByDay.set(day, (revenueByDay.get(day) || 0) + value);
  }
  if (revenueByDay.size === 0) return null;

  // Курси місяця плюс останній перед ним — для днів на початку місяця без курсу
  const rates = await prisma.dailyFxRate.findMany({
    where: { kyivDay: { lte: to } },
    orderBy: { kyivDay: "desc" },
    take: 62,
    select: { kyivDay: true, usdWorking: true },
  });
  const ascending = rates.filter((r) => r.usdWorking > 0).reverse();
  if (ascending.length === 0) return null;

  let weighted = 0;
  let total = 0;
  for (const [day, revenue] of revenueByDay) {
    let rate: number | null = null;
    for (const r of ascending) {
      if (r.kyivDay > day) break;
      rate = r.usdWorking;
    }
    if (rate == null) continue;
    weighted += revenue * rate;
    total += revenue;
  }
  if (!(total > 0)) return null;
  return Math.round((weighted / total) * 100) / 100;
}
