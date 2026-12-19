// Ліди, консультації і нові клієнти місяця для фінзвіту (блок 4) — ті самі числа, що в розділі «Ліди».
// Лічильники беремо з API розділу «Ліди», щоб логіка була одна. Запит важкий, тому результат у KV:
// закритий місяць рахуємо один раз (після його завершення), поточний — не частіше ніж раз на 30 хв.

import { NextRequest } from "next/server";
import { GET as loadLeadsMonth } from "@/app/api/admin/direct/stats/consultations/route";
import { kvRead, kvWrite } from "@/lib/kv";

export type LeadsMonthStats = {
  /** Нові ліди місяця (перший контакт у місяці) */
  leads: number;
  /** Консультації, що відбулися */
  consultations: number;
  /** «Новий клієнт»: консультація відбулась і є запис на платну послугу */
  newClients: number;
  computedAt: string;
};

const OPEN_MONTH_TTL_MS = 30 * 60 * 1000;

function monthKey(year: number, month: number): string {
  return `${year}-${String(month).padStart(2, "0")}`;
}

function cacheKey(year: number, month: number): string {
  return `finance:leads-stats:${monthKey(year, month)}`;
}

/** Перший момент після місяця (UTC з запасом на пояс Києва). */
function monthEndUtc(year: number, month: number): number {
  return Date.UTC(year, month, 1) + 3 * 60 * 60 * 1000;
}

async function readCache(year: number, month: number): Promise<LeadsMonthStats | null> {
  try {
    const raw = await kvRead.getRaw(cacheKey(year, month));
    return raw ? (JSON.parse(raw) as LeadsMonthStats) : null;
  } catch {
    return null;
  }
}

async function compute(year: number, month: number): Promise<LeadsMonthStats | null> {
  // Внутрішній виклик API «Лідів» з тими самими правами, що й крон/адмін.
  const headers = new Headers();
  if (process.env.CRON_SECRET) headers.set("authorization", `Bearer ${process.env.CRON_SECRET}`);
  if (process.env.ADMIN_PASS) headers.set("cookie", `admin_token=${process.env.ADMIN_PASS}`);
  const req = new NextRequest(
    `http://internal/api/admin/direct/stats/consultations?month=${monthKey(year, month)}`,
    { headers },
  );
  const res = await loadLeadsMonth(req);
  const data = (await res.json()) as {
    ok?: boolean;
    error?: string;
    summary?: { newLeadsCount?: number; realized?: number };
    clients?: Array<{ isLeadOnly?: boolean; countsTowardConsultationSummary?: boolean; rowColorKey?: string }>;
  };
  if (!data?.ok) {
    console.warn(`[finance/leads-month-stats] ${monthKey(year, month)}: API «Лідів» не відповів:`, data?.error);
    return null;
  }
  const newClients = (data.clients || []).filter(
    (c) => !c.isLeadOnly && c.countsTowardConsultationSummary !== false && c.rowColorKey === "positive",
  ).length;
  return {
    leads: Number(data.summary?.newLeadsCount) || 0,
    consultations: Number(data.summary?.realized) || 0,
    newClients,
    computedAt: new Date().toISOString(),
  };
}

export async function getLeadsMonthStats(year: number, month: number): Promise<LeadsMonthStats | null> {
  const cached = await readCache(year, month);
  const now = Date.now();
  const end = monthEndUtc(year, month);
  if (cached) {
    const at = new Date(cached.computedAt).getTime();
    const closedAndFinal = now >= end && at >= end;
    const freshEnough = now < end && now - at < OPEN_MONTH_TTL_MS;
    if (closedAndFinal || freshEnough) return cached;
  }
  try {
    const stats = await compute(year, month);
    if (!stats) return cached;
    await kvWrite.setRaw(cacheKey(year, month), JSON.stringify(stats)).catch((err) => {
      console.warn("[finance/leads-month-stats] Не збережено в KV:", err);
    });
    console.log(`[finance/leads-month-stats] ${monthKey(year, month)}:`, stats);
    return stats;
  } catch (err) {
    console.warn(`[finance/leads-month-stats] ${monthKey(year, month)}: помилка`, err);
    return cached;
  }
}
