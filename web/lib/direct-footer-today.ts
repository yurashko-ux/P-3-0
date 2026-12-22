// web/lib/direct-footer-today.ts
// Підсумки «сьогодні» для футера таблиці Direct — з журналу Kresco (salon_appointments).
// Один SQL-запит до БД на виклик.
//
// Правила підрахунку (погоджено з власницею 22.12.2026):
// - Записи рахуємо візитами: усі записи одного клієнта в один день (кілька майстрів) — один візит.
// - Платний візит — є хоч одна послуга, крім консультації. Візит лише з консультацією — консультація.
//   Візит без послуг (лише продаж товару) не рахуємо.
// - Візит «створено сьогодні», якщо сьогодні створили перший запис цього візиту (додатковий майстер
//   до старого візиту не робить його новим).
// - Записи зі статусом deleted і з позначкою «не прийшов/скасовано» (attendance = -1) не рахуємо.
// - Сума: послуги всіх майстрів візиту; товари додаємо лише після візиту (attendance = 1).

import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { getKyivDayUtcBounds, getTodayKyiv } from "@/lib/direct-stats-config";

export type DirectFooterToday = {
  day: string;
  /** Платні візити, створені сьогодні */
  createdCount: number;
  createdSum: number;
  /** Платні візити з датою візиту сьогодні */
  visitsCount: number;
  visitsSum: number;
  /** Консультації: створено сьогодні / з датою консультації сьогодні */
  consultationsCreated: number;
  consultationsPlanned: number;
};

type Row = {
  created_count: number;
  created_sum: number;
  visits_count: number;
  visits_sum: number;
  consult_created: number;
  consult_planned: number;
};

export async function computeDirectFooterToday(dayParam?: string | null): Promise<DirectFooterToday> {
  const day = getTodayKyiv(dayParam);
  const { startUtc, endUtc } = getKyivDayUtcBounds(day);

  const rows = await prisma.$queryRaw<Row[]>(Prisma.sql`
    WITH days AS (
      -- Дні візитів, яких торкнулись сьогодні: сам сьогоднішній день + дні записів, створених сьогодні.
      SELECT DISTINCT "kyivDay" FROM salon_appointments
      WHERE "kyivDay" = ${day} OR ("createdAt" >= ${startUtc} AND "createdAt" < ${endUtc})
    ),
    base AS (
      SELECT sa.id, sa."kyivDay", sa."createdAt", sa.attendance,
        COALESCE(sa."directClientId", 'a:' || sa."altegioClientId"::text, 'n:' || NULLIF(btrim(sa."clientName"), ''), sa.id) AS ckey
      FROM salon_appointments sa
      WHERE sa."kyivDay" IN (SELECT "kyivDay" FROM days)
        AND sa.status <> 'deleted'
        AND COALESCE(sa.attendance, 0) <> -1
    ),
    touched AS (
      SELECT DISTINCT ckey, "kyivDay" FROM base
      WHERE "kyivDay" = ${day} OR ("createdAt" >= ${startUtc} AND "createdAt" < ${endUtc})
    ),
    visits AS (
      SELECT b.ckey, b."kyivDay",
        MIN(b."createdAt") AS created_at,
        COALESCE(SUM(ls.svc), 0) + COALESCE(SUM(CASE WHEN b.attendance = 1 THEN gs.goods END), 0) AS total,
        COALESCE(BOOL_OR(ls.has_paid), false) AS has_paid,
        COALESCE(BOOL_OR(ls.has_consult), false) AS has_consult
      FROM base b
      JOIN touched t ON t.ckey = b.ckey AND t."kyivDay" = b."kyivDay"
      LEFT JOIN LATERAL (
        SELECT SUM(x.cost) AS svc, BOOL_OR(NOT x.consult) AS has_paid, BOOL_OR(x.consult) AS has_consult
        FROM (
          SELECT l.cost,
            (lower(btrim(COALESCE(s.kind, ''))) = 'consultation' OR l.title ILIKE '%консультаці%') AS consult
          FROM salon_appointment_lines l
          LEFT JOIN salon_services s ON s.id = l."serviceId"
          WHERE l."appointmentId" = b.id AND btrim(l.title) <> ''
        ) x
      ) ls ON true
      LEFT JOIN LATERAL (
        SELECT SUM(g."salePrice" * g.quantity) AS goods
        FROM salon_appointment_good_lines g
        WHERE g."appointmentId" = b.id
      ) gs ON true
      GROUP BY b.ckey, b."kyivDay"
    )
    SELECT
      (count(*) FILTER (WHERE has_paid AND created_at >= ${startUtc} AND created_at < ${endUtc}))::int AS created_count,
      COALESCE(SUM(total) FILTER (WHERE has_paid AND created_at >= ${startUtc} AND created_at < ${endUtc}), 0)::float8 AS created_sum,
      (count(*) FILTER (WHERE has_paid AND "kyivDay" = ${day}))::int AS visits_count,
      COALESCE(SUM(total) FILTER (WHERE has_paid AND "kyivDay" = ${day}), 0)::float8 AS visits_sum,
      (count(*) FILTER (WHERE NOT has_paid AND has_consult AND created_at >= ${startUtc} AND created_at < ${endUtc}))::int AS consult_created,
      (count(*) FILTER (WHERE NOT has_paid AND has_consult AND "kyivDay" = ${day}))::int AS consult_planned
    FROM visits
  `);

  const r = rows[0];
  return {
    day,
    createdCount: Number(r?.created_count ?? 0),
    createdSum: Math.round(Number(r?.created_sum ?? 0)),
    visitsCount: Number(r?.visits_count ?? 0),
    visitsSum: Math.round(Number(r?.visits_sum ?? 0)),
    consultationsCreated: Number(r?.consult_created ?? 0),
    consultationsPlanned: Number(r?.consult_planned ?? 0),
  };
}
