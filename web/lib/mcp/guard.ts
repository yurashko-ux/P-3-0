// Єдиний вхід для викликів асистентів: перевірка токена → ролі → лімітів → дія → журнал.
// Кожен інструмент MCP і кожен маршрут /api/v1/* має йти через runMcpCall.
//
// Запитів до БД на виклик: 3 (токен з людиною, вимикач, журнал) + раз на 5 хв оновлення lastUsedAt.

import { prisma } from "@/lib/prisma";
import { alertMcpOwners } from "./alerts";
import { summarizeArgs, writeMcpAudit } from "./audit";
import {
  McpError,
  hashMcpKey,
  isMcpConfigured,
  isMcpEnabled,
  mcpKeyInclude,
  mcpKeyStatus,
  type McpKeyWithHolder,
} from "./keys";
import { countCall, countClients, countFailedAuth, countRows, countWrite } from "./limits";
import { MCP_ROLE_LABELS, MCP_ROLE_LIMITS, type McpRole } from "./roles";

const LAST_USED_EVERY_MS = 5 * 60_000;
const FAILED_AUTH_PER_MINUTE = 10;

export type McpContext = {
  keyId: string;
  role: McpRole;
  name: string;
  /** AppUser — для owner, staff, salon_owner */
  userId: string | null;
  /** TeamMember: для master — межа його даних, для staff — виконавець завдань (null, якщо картка не привʼязана) */
  memberId: string | null;
  /** Номер і картка майстра для фільтра записів (лише master) */
  altegioStaffId: number | null;
  directMasterId: string | null;
  expiresAt: Date;
  /** Викликати ДО повернення чи зміни даних клієнток: пише в журнал і рахує добовий ліміт. */
  touchClients(ids: string[]): Promise<void>;
  touchTasks(ids: string[]): void;
  /** Скільки рядків даних віддаємо. */
  touchRows(count: number): Promise<void>;
};

export type McpCallResult<T> = { ok: true; data: T } | { ok: false; status: number; error: string };

function requestIp(req: Request): string {
  return (req.headers.get("x-real-ip") || req.headers.get("x-forwarded-for")?.split(",")[0] || "невідомо").trim().slice(0, 64);
}

/** Токен лише із заголовка Authorization: Bearer — не з адреси й не з cookie. */
function bearerToken(req: Request): string {
  return /^bearer\s+(\S+)$/i.exec((req.headers.get("authorization") || "").trim())?.[1] ?? "";
}

const STATUS_ERRORS = {
  revoked: "Токен відкликано",
  expired: "Строк дії токена вийшов. Попросіть керівника видати новий",
  inactive: "Токен не діє: людину вимкнено або роль більше не призначена",
  blocked: "Токен заблоковано через перевищення ліміту. Розблокувати може керівник у розділі «Доступи»",
} as const;

/** Невдалий вхід. Не більше 10 записів журналу на хвилину з однієї IP, щоб підбір не забивав базу. */
async function rejectAuth(
  tool: string,
  ip: string,
  status: number,
  error: string,
  key?: McpKeyWithHolder,
): Promise<McpCallResult<never>> {
  if ((await countFailedAuth(ip)) > FAILED_AUTH_PER_MINUTE) {
    return { ok: false, status: 429, error: "Забагато невдалих спроб. Зачекайте хвилину" };
  }
  await writeMcpAudit({
    keyId: key?.id,
    userId: key?.userId,
    memberId: key?.teamMemberId,
    actorName: key?.holderName,
    role: key?.role,
    tool,
    result: "denied",
    error,
    ip,
  });
  return { ok: false, status, error };
}

export async function runMcpCall<T>(
  req: Request,
  spec: { tool: string; mode: "read" | "write"; roles: readonly McpRole[]; args?: Record<string, unknown> },
  action: (ctx: McpContext) => Promise<T>,
): Promise<McpCallResult<T>> {
  const startedAt = Date.now();
  const ip = requestIp(req);
  try {
    if (!isMcpConfigured()) return { ok: false, status: 503, error: "Вхід для асистентів не налаштовано" };

    const keyHash = hashMcpKey(bearerToken(req));
    if (!keyHash) return await rejectAuth(spec.tool, ip, 401, "Потрібен токен доступу в заголовку Authorization: Bearer");

    const [key, enabled] = await Promise.all([
      prisma.mcpApiKey.findUnique({ where: { keyHash }, include: mcpKeyInclude }),
      isMcpEnabled(),
    ]);
    if (!key) return await rejectAuth(spec.tool, ip, 401, "Токен недійсний");
    const status = mcpKeyStatus(key);
    if (status !== "active") {
      return await rejectAuth(spec.tool, ip, status === "blocked" ? 403 : 401, STATUS_ERRORS[status], key);
    }
    if (!enabled) return await rejectAuth(spec.tool, ip, 503, "Доступ асистентів тимчасово вимкнено керівником", key);

    return await runAuthorized(key, spec, action, ip, startedAt);
  } catch (err) {
    // Сюди потрапляють збої БД/KV/журналу: без перевірки, ліку чи запису в журнал дані не віддаємо
    console.error(`[mcp/guard] ${spec.tool}:`, err);
    return { ok: false, status: 503, error: "Сервіс тимчасово недоступний. Спробуйте за кілька хвилин" };
  }
}

async function runAuthorized<T>(
  key: McpKeyWithHolder,
  spec: { tool: string; mode: "read" | "write"; roles: readonly McpRole[]; args?: Record<string, unknown> },
  action: (ctx: McpContext) => Promise<T>,
  ip: string,
  startedAt: number,
): Promise<McpCallResult<T>> {
  const role = key.role as McpRole;
  const limits = MCP_ROLE_LIMITS[role];
  const clientIds: string[] = [];
  const taskIds: string[] = [];
  let rowCount: number | null = null;

  const audit = (result: "ok" | "denied" | "error", error?: string) =>
    writeMcpAudit({
      keyId: key.id,
      userId: key.userId,
      memberId: key.teamMemberId ?? key.user?.teamMember?.id,
      actorName: key.holderName,
      role,
      tool: spec.tool,
      args: summarizeArgs(spec.args),
      clientIds,
      taskIds,
      rowCount,
      result,
      error,
      ip,
      durationMs: Date.now() - startedAt,
    });

  const calls = await countCall(key.id);
  const writes = spec.mode === "write" && calls <= limits.callsPerMinute ? await countWrite(key.id) : 0;
  if (calls > limits.callsPerMinute || writes > limits.writesPerMinute) {
    const error =
      calls > limits.callsPerMinute
        ? `Перевищено ліміт: ${limits.callsPerMinute} викликів на хвилину. Не повторюйте запит, зачекайте хвилину`
        : `Перевищено ліміт: ${limits.writesPerMinute} змін на хвилину. Не повторюйте запит, зачекайте хвилину`;
    // У журнал — лише перше перевищення за хвилину: цикл запитів не має забивати базу
    if (calls === limits.callsPerMinute + 1 || writes === limits.writesPerMinute + 1) await audit("denied", error);
    return { ok: false, status: 429, error };
  }

  if (!spec.roles.includes(role)) {
    const error = `Роль «${MCP_ROLE_LABELS[role]}» не має доступу до цієї дії`;
    await audit("denied", error);
    return { ok: false, status: 403, error };
  }

  const now = Date.now();
  if (!key.lastUsedAt || now - key.lastUsedAt.getTime() > LAST_USED_EVERY_MS) {
    await prisma.mcpApiKey.updateMany({ where: { id: key.id }, data: { lastUsedAt: new Date(now) } });
  }

  const ctx: McpContext = {
    keyId: key.id,
    role,
    name: key.user?.name ?? key.teamMember?.name ?? key.holderName,
    userId: key.userId,
    memberId: key.teamMemberId ?? key.user?.teamMember?.id ?? null,
    altegioStaffId: key.teamMember?.altegioStaffId ?? null,
    directMasterId: key.teamMember?.directMasterId ?? null,
    expiresAt: key.expiresAt,
    async touchClients(ids) {
      const unique = [...new Set(ids.filter(Boolean))];
      if (!unique.length) return;
      clientIds.push(...unique);
      if (limits.clientsPerDay == null) return;
      if ((await countClients(key.id, unique)) <= limits.clientsPerDay) return;
      const reason = `Понад ${limits.clientsPerDay} різних карток клієнток за добу`;
      const { count } = await prisma.mcpApiKey.updateMany({
        where: { id: key.id, blockedAt: null },
        data: { blockedAt: new Date(), blockedReason: reason },
      });
      // Паралельні виклики: сповіщає лише той, хто справді заблокував
      if (count) {
        await alertMcpOwners(`Токен «${key.label}» (${key.holderName}) заблоковано: ${reason.toLowerCase()}. Перевірте журнал у розділі «Доступи».`);
      }
      throw new McpError(STATUS_ERRORS.blocked, 403);
    },
    touchTasks(ids) {
      taskIds.push(...ids.filter(Boolean));
    },
    async touchRows(count) {
      if (count <= 0) return;
      rowCount = (rowCount ?? 0) + count;
      const cap = limits.rowsPerDayAlert;
      if (cap == null) return;
      const total = await countRows(key.id, count);
      // Законний доступ власниці: не блокуємо, лише сповіщаємо раз на добу, коли межу перетнуто
      if (total > cap && total - count <= cap) {
        await alertMcpOwners(`Токен «${key.label}» (${key.holderName}) отримав за добу понад ${cap} рядків даних. Доступ не обмежено.`);
      }
    },
  };

  let data: T;
  try {
    data = await action(ctx);
  } catch (err) {
    if (err instanceof McpError) {
      await audit("denied", err.message);
      return { ok: false, status: err.status, error: err.message };
    }
    console.error(`[mcp/guard] ${spec.tool}:`, err);
    // Текст внутрішньої помилки може містити дані — у журнал лише її тип
    await audit("error", err instanceof Error ? err.name : "Error");
    return { ok: false, status: 500, error: "Помилка виконання дії" };
  }

  try {
    await audit("ok");
  } catch (err) {
    // Зміну вже зроблено: «помилка» змусила б асистента повторити її. Читання без запису в журнал не віддаємо.
    if (spec.mode === "read") throw err;
    console.error(`[mcp/guard] ${spec.tool}: зміну зроблено, але журнал не записано`, err);
  }
  return { ok: true, data };
}
