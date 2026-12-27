// Переписки: зліва клієнти (консультація або платний візит), справа ліди без живого запису.
// Сортування за останнім повідомленням: нове піднімає картку вгору.

import { NextRequest, NextResponse } from "next/server";
import { unstable_noStore as noStore } from "next/cache";
import { Prisma } from "@prisma/client";
import { getAuthContext, hasPermission, verifyUserToken } from "@/lib/auth-rbac";
import { isPreviewDeploymentHost } from "@/lib/auth-preview";
import { enrichClientsWithChannelChatMeta } from "@/lib/direct-clients-channel-chat-meta";
import { computeThreadReplyTime, type ThreadReplyTime } from "@/lib/direct-reply-time";
import { loadFacebookAuthorNames } from "@/lib/facebook-comments";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";
export const revalidate = 0;
export const runtime = "nodejs";

const ADMIN_PASS = process.env.ADMIN_PASS || "";
const CRON_SECRET = process.env.CRON_SECRET || "";
const PAGE_SIZE_DEFAULT = 40;
/** Тихий poll Переписок підтягує вже відкритий обсяг («Завантажити ще»), не лише перші 40. */
const PAGE_SIZE_MAX = 200;

const TECHNICAL_USERNAME_PREFIXES = [
  "binotel_",
  "missing_instagram_",
  "no_instagram_",
  "altegio_",
  "__no_ig__",
];

function isAuthorized(req: NextRequest): boolean {
  if (isPreviewDeploymentHost(req.headers.get("host") || "")) return true;
  const adminToken = req.cookies.get("admin_token")?.value || "";
  if (ADMIN_PASS && adminToken === ADMIN_PASS) return true;
  if (verifyUserToken(adminToken)) return true;
  if (CRON_SECRET) {
    const authHeader = req.headers.get("authorization");
    if (authHeader === `Bearer ${CRON_SECRET}`) return true;
    const secret = req.nextUrl.searchParams.get("secret");
    if (secret === CRON_SECRET) return true;
  }
  if (!ADMIN_PASS && !CRON_SECRET) return true;
  return false;
}

const SOURCE_NAME_FALLBACK: Record<string, string> = {
  agency_1: "Агенція 2",
  agency_2: "Агенція 1",
  organic: "Органіка",
};

function instagramWhere(): Prisma.DirectClientWhereInput {
  return {
    NOT: [
      { state: "binotel-lead" },
      ...TECHNICAL_USERNAME_PREFIXES.map((prefix) => ({
        instagramUsername: { startsWith: prefix },
      })),
    ],
  };
}

/** Жива консультація або вже був платний візит — це клієнт, не лід. */
function clientWhere(): Prisma.DirectClientWhereInput {
  return {
    AND: [
      instagramWhere(),
      {
        OR: [
          {
            AND: [
              { consultationBookingDate: { not: null } },
              { consultationDeletedInAltegio: false },
            ],
          },
          { paidServiceDate: { not: null } },
        ],
      },
    ],
  };
}

/**
 * Порядок Переписок = час останнього IG-повідомлення або реакції (не лише c.lastMessageAt).
 * Поле клієнта інколи відстає → картка не піднімається (Тетяна о 14:26 лишалась під J U L I).
 * MAX по messages рахуємо одним GROUP BY (не correlated subquery на кожного клієнта).
 */
async function findIdsByLastInstagramMessage(
  audience: "clients" | "leads",
  offset: number,
  limit: number
): Promise<Array<{ id: string; sortAt: Date | null; reminderPinned: boolean }>> {
  const audienceSql =
    audience === "clients"
      ? Prisma.sql`(
          (c."consultationBookingDate" IS NOT NULL AND c."consultationDeletedInAltegio" = false)
          OR c."paidServiceDate" IS NOT NULL
        )`
      : Prisma.sql`(
          (c."includeInNewLeadsKpi" = true OR c.state IN ('outgoing-first', 'comment'))
          AND c."paidServiceDate" IS NULL
          AND (c."consultationBookingDate" IS NULL OR c."consultationDeletedInAltegio" = true)
        )`;
  // LIMIT як літерал: параметризований LIMIT 40 тримав окремий план і віддавав
  // застарілий зріз (Віра Влодек з повідомленням сьогодні не потрапляла в перші 40).
  // MATERIALIZED — спочатку MAX по всіх повідомленнях, і лише потім сторінка.
  const safeLimit = Math.max(1, Math.min(200, Math.floor(Number(limit)) || 1));
  const safeOffset = Math.max(0, Math.floor(Number(offset)) || 0);
  // Закріплення за нагадуванням: настав день callbackReminderKyivDay (Europe/Kyiv), а з початку
  // цього дня ще не було нашого вихідного повідомлення. Щойно адміністратор пише — закріплення зникає саме.
  const rows = await prisma.$queryRaw<Array<{ id: string; sortAt: Date | null; reminderPinned: boolean }>>(Prisma.sql`
    WITH ig_last AS MATERIALIZED (
      SELECT m."clientId", MAX(m."receivedAt") AS "maxAt"
      FROM "direct_messages" m
      WHERE m.source IS DISTINCT FROM 'telegram'
        AND m.source IS DISTINCT FROM 'telegram_campaign'
      GROUP BY m."clientId"
    )
    SELECT
      c.id,
      GREATEST(c."lastMessageAt", ig."maxAt") AS "sortAt",
      CASE
        WHEN c."callbackReminderKyivDay" ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
          AND c."callbackReminderKyivDay" <= to_char(now() AT TIME ZONE 'Europe/Kyiv', 'YYYY-MM-DD')
        THEN NOT EXISTS (
          SELECT 1 FROM "direct_messages" o
          WHERE o."clientId" = c.id
            AND LOWER(o.direction) = 'outgoing'
            AND o.source IS DISTINCT FROM 'telegram'
            AND o.source IS DISTINCT FROM 'telegram_campaign'
            AND o.source IS DISTINCT FROM 'instagram_reaction'
            AND o."receivedAt" >= (c."callbackReminderKyivDay"::date::timestamp AT TIME ZONE 'Europe/Kyiv')
        )
        ELSE false
      END AS "reminderPinned"
    FROM "direct_clients" c
    LEFT JOIN ig_last ig ON ig."clientId" = c.id
    WHERE c.state IS DISTINCT FROM 'binotel-lead'
      AND c."instagramUsername" NOT LIKE 'binotel_%'
      AND c."instagramUsername" NOT LIKE 'missing_instagram_%'
      AND c."instagramUsername" NOT LIKE 'no_instagram_%'
      AND c."instagramUsername" NOT LIKE 'altegio_%'
      AND c."instagramUsername" NOT LIKE '\\_\\_no_ig\\_%'
      AND ${audienceSql}
    ORDER BY "reminderPinned" DESC, "sortAt" DESC NULLS LAST, c.id ASC
    LIMIT ${Prisma.raw(String(safeLimit))}
    OFFSET ${Prisma.raw(String(safeOffset))}
  `);
  return rows.map((row) => ({
    id: row.id,
    sortAt: row.sortAt instanceof Date ? row.sortAt : row.sortAt ? new Date(row.sortAt) : null,
    reminderPinned: row.reminderPinned === true,
  }));
}

/** Лід без живої консультації і без платної послуги, щоб не дублюватись у клієнтах. */
function leadWhere(): Prisma.DirectClientWhereInput {
  return {
    AND: [
      instagramWhere(),
      // outgoing-first (розмову почали ми) і comment (лише коментар під постом) — у Переписках є,
      // у Лідах ні (див. DIRECT_NOT_YET_LEAD_STATES).
      { OR: [{ includeInNewLeadsKpi: true }, { state: { in: ["outgoing-first", "comment"] } }] },
      { paidServiceDate: null },
      { OR: [{ consultationBookingDate: null }, { consultationDeletedInAltegio: true }] },
    ],
  };
}

/** ManyChat писав і відповіді салону як incoming, тож пару «місяці тому → перша відповідь» не беремо. */
const RELIABLE_REPLY_SOURCES = ["instagram_graph", "facebook_message", "manual"] as const;

/**
 * Скільки розмов зараз чекають відповіді: останнє надійне Instagram-повідомлення — incoming.
 * Та сама логіка, що waitingSince у computeThreadReplyTime (без ManyChat-шуму).
 */
async function countWaitingByAudience(audience: "clients" | "leads"): Promise<number> {
  const audienceSql =
    audience === "clients"
      ? Prisma.sql`(
          (c."consultationBookingDate" IS NOT NULL AND c."consultationDeletedInAltegio" = false)
          OR c."paidServiceDate" IS NOT NULL
        )`
      : Prisma.sql`(
          (c."includeInNewLeadsKpi" = true OR c.state IN ('outgoing-first', 'comment'))
          AND c."paidServiceDate" IS NULL
          AND (c."consultationBookingDate" IS NULL OR c."consultationDeletedInAltegio" = true)
        )`;
  const rows = await prisma.$queryRaw<{ n: bigint | number }[]>(Prisma.sql`
    SELECT COUNT(*)::int AS n
    FROM "direct_clients" c
    WHERE c.state IS DISTINCT FROM 'binotel-lead'
      AND c."instagramUsername" NOT LIKE 'binotel_%'
      AND c."instagramUsername" NOT LIKE 'missing_instagram_%'
      AND c."instagramUsername" NOT LIKE 'no_instagram_%'
      AND c."instagramUsername" NOT LIKE 'altegio_%'
      AND c."instagramUsername" NOT LIKE '\\_\\_no_ig\\_%'
      AND ${audienceSql}
      AND LOWER((
        SELECT m.direction
        FROM "direct_messages" m
        WHERE m."clientId" = c.id
          AND (
            m.source IN ('instagram_graph', 'facebook_message', 'manual')
            OR (
              m.source = 'instagram_reaction' AND LOWER(m.direction) = 'outgoing'
              -- Реакція на повідомлення, старше за останнє вхідне, не відповідає на нове питання.
              AND NOT EXISTS (
                SELECT 1
                FROM "direct_messages" t
                WHERE t."clientId" = c.id
                  AND m."messageId" = 'reaction:react:' || t."messageId" || ':salon'
                  AND (
                    -- давній лайк, знайдений при відкритті історії, записаний часом самого повідомлення
                    m."receivedAt" <= t."receivedAt"
                    OR t."receivedAt" < (
                    SELECT MAX(i."receivedAt")
                    FROM "direct_messages" i
                    WHERE i."clientId" = c.id
                      AND LOWER(i.direction) = 'incoming'
                      AND i.source IN ('instagram_graph', 'facebook_message', 'manual')
                    )
                  )
              )
            )
          )
        ORDER BY m."receivedAt" DESC, m.id DESC
        LIMIT 1
      )) = 'incoming'
  `);
  const n = rows[0]?.n;
  return typeof n === "bigint" ? Number(n) : Number(n) || 0;
}

async function loadReplyTimes(ids: string[]): Promise<Map<string, ThreadReplyTime>> {
  const map = new Map<string, ThreadReplyTime>();
  if (!ids.length) return map;
  // IG включно з реакціями: вихідний лайк салону закриває «очікує» і піднімає картку.
  const messages = await prisma.directMessage.findMany({
    where: {
      clientId: { in: ids },
      NOT: { source: { in: ["telegram", "telegram_campaign"] } },
    },
    select: { clientId: true, direction: true, receivedAt: true, source: true, messageId: true },
    orderBy: [{ receivedAt: "asc" }, { id: "asc" }],
  });
  const grouped = new Map<string, Array<{ direction: string; receivedAt: Date; source: string | null; messageId: string | null }>>();
  for (const message of messages) {
    const list = grouped.get(message.clientId) ?? [];
    list.push({
      direction: message.direction,
      receivedAt: message.receivedAt,
      source: message.source,
      messageId: message.messageId,
    });
    grouped.set(message.clientId, list);
  }
  for (const id of ids) {
    map.set(id, computeThreadReplyTime(grouped.get(id) ?? []));
  }
  console.log(`[direct/messages] Час відповіді: карток ${ids.length}, повідомлень ${messages.length}`);
  return map;
}

export async function GET(req: NextRequest) {
  noStore();
  if (!isAuthorized(req)) {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }
  const auth = await getAuthContext(req);
  if (auth?.type === "user" && !hasPermission(auth.permissions, "messagesSection") && !hasPermission(auth.permissions, "leadsSection") && !hasPermission(auth.permissions, "statsSection")) {
    return NextResponse.json({ ok: false, error: "Немає доступу до розділу Переписки" }, { status: 403 });
  }

  try {
    const offsetRaw = Number(req.nextUrl.searchParams.get("offset") || "0");
    const limitRaw = Number(req.nextUrl.searchParams.get("limit") || String(PAGE_SIZE_DEFAULT));
    const offset = Number.isFinite(offsetRaw) && offsetRaw > 0 ? Math.floor(offsetRaw) : 0;
    const limit = Number.isFinite(limitRaw)
      ? Math.min(PAGE_SIZE_MAX, Math.max(1, Math.floor(limitRaw)))
      : PAGE_SIZE_DEFAULT;
    const audienceParam = req.nextUrl.searchParams.get("audience") || "leads";
    if (audienceParam !== "clients" && audienceParam !== "leads") {
      return NextResponse.json({ ok: false, error: "Невідома аудиторія переписок" }, { status: 400 });
    }
    const audience = audienceParam;
    const where = audience === "clients" ? clientWhere() : leadWhere();

    const [total, ordered, sources, waitingCount] = await Promise.all([
      prisma.directClient.count({ where }),
      findIdsByLastInstagramMessage(audience, offset, limit),
      prisma.leadSource.findMany({ select: { code: true, name: true, mark: true } }),
      // Лічильник «Очікують» лише на першій сторінці — на «завантажити ще» не дублюємо важкий COUNT.
      offset === 0 ? countWaitingByAudience(audience) : Promise.resolve(null as number | null),
    ]);
    const orderedIds = ordered.map((row) => row.id);
    const sortAtById = new Map(ordered.map((row) => [row.id, row.sortAt]));
    const pinnedIds = new Set(ordered.filter((row) => row.reminderPinned).map((row) => row.id));
    const unordered = orderedIds.length
      ? await prisma.directClient.findMany({
          where: { id: { in: orderedIds } },
          select: {
            id: true,
            firstName: true,
            lastName: true,
            instagramUsername: true,
            phone: true,
            lastMessageAt: true,
            firstContactDate: true,
            chatStatusId: true,
            chatStatusSetAt: true,
            chatStatusCheckedAt: true,
            leadAgency: true,
            leadAdId: true,
            state: true,
            spent: true,
            visits: true,
            altegioClientId: true,
            callbackReminderKyivDay: true,
          },
        })
      : [];
    const byId = new Map(unordered.map((row) => [row.id, row]));
    const rows = orderedIds.map((id) => byId.get(id)).filter((row): row is NonNullable<typeof row> => Boolean(row));

    // Імʼя автора з Facebook беремо з коментаря: у картці його навмисно немає.
    const facebookNames = await loadFacebookAuthorNames(rows);
    const sourceNameByCode = new Map(sources.map((source) => [source.code, source.name]));
    const sourceMarkByCode = new Map(sources.map((source) => [source.code, source.mark]));
    const mapped = rows.map((row) => {
      // Дата/порядок Inst = той самий ключ сортування (не відстає від «очікує»).
      const sortAt = sortAtById.get(row.id);
      const lastMessageAt = sortAt
        ? sortAt.toISOString()
        : row.lastMessageAt
          ? row.lastMessageAt.toISOString()
          : null;
      return {
        id: row.id,
        firstName: row.firstName || facebookNames.get(row.id) || null,
        lastName: row.lastName,
        instagramUsername: row.instagramUsername,
        phone: row.phone,
        firstContactDate: row.firstContactDate.toISOString(),
        lastMessageAt,
        chatStatusId: row.chatStatusId,
        chatStatusSetAt: row.chatStatusSetAt ? row.chatStatusSetAt.toISOString() : null,
        chatStatusCheckedAt: row.chatStatusCheckedAt ? row.chatStatusCheckedAt.toISOString() : null,
        leadAgency: row.leadAgency,
        leadAdId: row.leadAdId,
        // comment / outgoing-first — у «Стан» показуємо 💬 / 📤 замість хмарки.
        state: row.state,
        spent: row.spent,
        visits: row.visits,
        altegioClientId: row.altegioClientId,
        callbackReminderKyivDay: row.callbackReminderKyivDay,
        reminderPinned: pinnedIds.has(row.id),
        sourceName: row.leadAgency
          ? sourceNameByCode.get(row.leadAgency) || SOURCE_NAME_FALLBACK[row.leadAgency] || row.leadAgency
          : null,
        sourceMark: row.leadAgency ? sourceMarkByCode.get(row.leadAgency) || null : null,
      };
    });
    const [withChat, replyTimes] = await Promise.all([
      enrichClientsWithChannelChatMeta(mapped, "instagram"),
      loadReplyTimes(orderedIds),
    ]);
    const withReply = withChat.map((client) => {
      const reply = replyTimes.get(client.id);
      const sortAt = sortAtById.get(client.id);
      // Дата Inst = найсвіжіше з поля клієнта / enrich / реальних повідомлень у треді.
      // Інакше відсталий DirectClient.lastMessageAt лишає таймер «Відповідь» на першому
      // вхідному (як у Sofia: 12:11 замість поточного очікування після відповідей салону).
      const candidates = [sortAt?.getTime() ?? NaN];
      if (client.lastMessageAt) {
        const enrichMs = new Date(client.lastMessageAt).getTime();
        if (Number.isFinite(enrichMs)) candidates.push(enrichMs);
      }
      if (reply?.lastActivityAt) {
        const activityMs = new Date(reply.lastActivityAt).getTime();
        if (Number.isFinite(activityMs)) candidates.push(activityMs);
      }
      const bestMs = candidates.reduce((max, ms) => (Number.isFinite(ms) && ms > max ? ms : max), 0);
      const lastMessageAt = bestMs > 0 ? new Date(bestMs).toISOString() : null;
      return {
        ...client,
        lastMessageAt,
        replyAvgMinutes: reply?.replyAvgMinutes ?? null,
        waitingSince: reply?.waitingSince ?? null,
      };
    });

    // Підтягуємо DirectClient.lastMessageAt, якщо в історії вже є новіші повідомлення.
    const staleRepairs = withReply.flatMap((client) => {
      if (!client.lastMessageAt) return [];
      const shown = new Date(client.lastMessageAt).getTime();
      const stored = sortAtById.get(client.id)?.getTime() ?? 0;
      if (!Number.isFinite(shown) || shown <= stored + 1000) return [];
      return [
        prisma.directClient.updateMany({
          where: {
            id: client.id,
            OR: [{ lastMessageAt: null }, { lastMessageAt: { lt: new Date(shown) } }],
          },
          data: { lastMessageAt: new Date(shown) },
        }),
      ];
    });
    if (staleRepairs.length > 0) {
      void Promise.all(staleRepairs)
        .then((results) => {
          const fixed = results.reduce((sum, row) => sum + row.count, 0);
          if (fixed > 0) {
            console.log(`[direct/messages] Підтягнуто lastMessageAt у ${fixed} карток (відставав від історії)`);
          }
        })
        .catch((error) => {
          console.warn(
            "[direct/messages] Не вдалося підтягнути lastMessageAt",
            error instanceof Error ? error.message : String(error)
          );
        });
    }

    // Порядок на сторінці — за фактичною активністю, не за відсталим полем клієнта.
    // Закріплені нагадуванням — вгорі, далі звичайний порядок.
    withReply.sort((a, b) => {
      if (a.reminderPinned !== b.reminderPinned) return a.reminderPinned ? -1 : 1;
      const ta = a.lastMessageAt ? new Date(a.lastMessageAt).getTime() : 0;
      const tb = b.lastMessageAt ? new Date(b.lastMessageAt).getTime() : 0;
      const na = Number.isFinite(ta) ? ta : 0;
      const nb = Number.isFinite(tb) ? tb : 0;
      if (nb !== na) return nb - na;
      return String(a.id).localeCompare(String(b.id));
    });

    console.log(
      `[direct/messages] audience=${audience} сторінка offset=${offset} limit=${limit} віддано=${withReply.length} з ${total}`
    );

    return NextResponse.json(
      {
        ok: true,
        total,
        offset,
        limit,
        sortBy: "lastMessageAt",
        ...(waitingCount != null ? { waitingCount } : {}),
        clients: withReply,
      },
      {
        headers: {
          "Cache-Control": "no-store, no-cache, must-revalidate",
          Pragma: "no-cache",
          "X-Messages-Sort": "lastMessageAt-v2",
        },
      }
    );
  } catch (err) {
    console.error("[direct/messages] Помилка:", err);
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "Помилка завантаження переписок" },
      { status: 500 }
    );
  }
}
