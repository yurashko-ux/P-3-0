// Токени доступу асистентів: видача, перевірка стану, відкликання.
// Токен = одна людина + одна роль. У базі лише HMAC-SHA256 із MCP_KEY_PEPPER; сам токен видно раз при видачі.

import { createHmac, randomBytes } from "crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import {
  MCP_KEY_TTL_OPTIONS,
  readMcpAccess,
  type McpKeyStatus,
  type McpRole,
} from "./roles";

const KEY_FORMAT = /^p30_[A-Za-z0-9_-]{43}$/;
const SWITCH_KEY = "mcp_access";

/** Помилка, текст якої можна показати користувачу. */
export class McpError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

function pepper(): string {
  return (process.env.MCP_KEY_PEPPER || "").trim();
}

export function isMcpConfigured(): boolean {
  return pepper().length >= 16;
}

/** null — рядок не схожий на токен доступу (сесія P-3-0 і ADMIN_PASS сюди не проходять). */
export function hashMcpKey(token: string): string | null {
  if (!KEY_FORMAT.test(token)) return null;
  return createHmac("sha256", pepper()).update(token).digest("hex");
}

// ===== Загальний вимикач =====

/** Env MCP_ENABLED=0 вимикає вхід завжди; інакше діє кнопка в «Доступах». 1 запит до БД. */
export async function isMcpEnabled(): Promise<boolean> {
  if (process.env.MCP_ENABLED === "0") return false;
  const row = await prisma.appSetting.findUnique({ where: { key: SWITCH_KEY }, select: { value: true } });
  return (row?.value as { enabled?: boolean } | null)?.enabled !== false;
}

export async function setMcpEnabled(enabled: boolean, by: string): Promise<void> {
  await prisma.appSetting.upsert({
    where: { key: SWITCH_KEY },
    create: { key: SWITCH_KEY, value: { enabled }, updatedByName: by },
    update: { value: { enabled }, updatedByName: by },
  });
}

// ===== Стан токена =====

export const mcpKeyInclude = {
  user: {
    select: {
      id: true,
      name: true,
      isActive: true,
      function: { select: { permissions: true } },
      teamMember: { select: { id: true, hiddenAt: true, isActive: true } },
    },
  },
  teamMember: {
    select: {
      id: true,
      name: true,
      salonRole: true,
      isActive: true,
      hiddenAt: true,
      altegioStaffId: true,
      directMasterId: true,
      appUser: { select: { isActive: true } },
    },
  },
} satisfies Prisma.McpApiKeyInclude;

export type McpKeyWithHolder = Prisma.McpApiKeyGetPayload<{ include: typeof mcpKeyInclude }>;

/** Людина досі активна і досі має ту саму роль. Перевіряється при кожному виклику. */
function holderStillHasRole(key: McpKeyWithHolder): boolean {
  if (key.role === "master") {
    const m = key.teamMember;
    return Boolean(m && m.isActive && !m.hiddenAt && m.salonRole === "master" && m.appUser?.isActive !== false);
  }
  const u = key.user;
  if (!u || !u.isActive) return false;
  if (u.teamMember && (u.teamMember.hiddenAt || !u.teamMember.isActive)) return false;
  const access = readMcpAccess(u.function?.permissions);
  return access !== "none" && access === key.role;
}

export function mcpKeyStatus(key: McpKeyWithHolder, now = new Date()): McpKeyStatus {
  if (key.revokedAt) return "revoked";
  if (key.expiresAt <= now) return "expired";
  if (!holderStillHasRole(key)) return "inactive";
  if (key.blockedAt) return "blocked";
  return "active";
}

// ===== Кому можна видати =====

export type McpHolder = { role: McpRole; id: string; name: string };

/** Люди, яким роль уже призначено: через посаду (mcpAccess) або картку «майстер» у «Команді». 2 запити. */
export async function listMcpHolders(): Promise<McpHolder[]> {
  const [users, masters] = await Promise.all([
    prisma.appUser.findMany({
      where: { isActive: true, functionId: { not: null } },
      select: {
        id: true,
        name: true,
        function: { select: { permissions: true } },
        teamMember: { select: { hiddenAt: true, isActive: true } },
      },
      orderBy: { name: "asc" },
    }),
    prisma.teamMember.findMany({
      where: { salonRole: "master", isActive: true, hiddenAt: null },
      select: { id: true, name: true, appUser: { select: { isActive: true } } },
      orderBy: [{ order: "asc" }, { name: "asc" }],
    }),
  ]);
  const holders: McpHolder[] = [];
  for (const u of users) {
    const role = readMcpAccess(u.function?.permissions);
    if (role === "none") continue;
    if (u.teamMember && (u.teamMember.hiddenAt || !u.teamMember.isActive)) continue;
    holders.push({ role, id: u.id, name: u.name });
  }
  for (const m of masters) {
    if (m.appUser?.isActive === false) continue;
    holders.push({ role: "master", id: m.id, name: m.name });
  }
  return holders;
}

// ===== Видача =====

/** Повертає сам токен — єдиний раз. Попередній токен цієї людини в цій ролі відкликається. */
export async function issueMcpKey(input: {
  role: string;
  holderId: string;
  label?: string;
  ttlDays: number;
  createdByName: string;
}): Promise<{ token: string; key: McpKeyWithHolder }> {
  if (!isMcpConfigured()) {
    throw new McpError("Не задано змінну MCP_KEY_PEPPER у Vercel (щонайменше 16 символів) — токени видати неможливо", 503);
  }
  if (!(MCP_KEY_TTL_OPTIONS as readonly number[]).includes(input.ttlDays)) {
    throw new McpError(`Строк дії: ${MCP_KEY_TTL_OPTIONS.join(", ")} днів`);
  }
  const holder = (await listMcpHolders()).find((h) => h.id === input.holderId && h.role === input.role);
  if (!holder) throw new McpError("Цій людині таку роль не призначено");

  const token = `p30_${randomBytes(32).toString("base64url")}`;
  const owner = holder.role === "master" ? { teamMemberId: holder.id } : { userId: holder.id };
  const now = new Date();
  try {
    const key = await prisma.$transaction(async (tx) => {
      await tx.mcpApiKey.updateMany({
        where: { ...owner, role: holder.role, revokedAt: null },
        data: { revokedAt: now, revokedByName: input.createdByName, revokedReason: "Видано новий токен" },
      });
      return tx.mcpApiKey.create({
        data: {
          ...owner,
          role: holder.role,
          label: (input.label || "").trim().slice(0, 100) || `Асистент: ${holder.name}`,
          holderName: holder.name,
          keyPrefix: token.slice(0, 12),
          keyHash: hashMcpKey(token)!,
          expiresAt: new Date(now.getTime() + input.ttlDays * 86_400_000),
          createdByName: input.createdByName,
        },
        include: mcpKeyInclude,
      });
    });
    return { token, key };
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      throw new McpError("Для цієї людини щойно видали інший токен — оновіть сторінку", 409);
    }
    throw err;
  }
}

// ===== Відкликання =====

/** Відкликає всі живі токени людини: приховали в «Команді», вимкнули чи видалили користувача. 1 запит. */
export async function revokeMcpKeysOfHolder(
  holder: { userId?: string | null; teamMemberId?: string | null },
  by: string,
  reason: string,
  db: Prisma.TransactionClient = prisma,
): Promise<number> {
  const or: Prisma.McpApiKeyWhereInput[] = [];
  if (holder.userId) or.push({ userId: holder.userId });
  if (holder.teamMemberId) or.push({ teamMemberId: holder.teamMemberId });
  if (!or.length) return 0;
  const { count } = await db.mcpApiKey.updateMany({
    where: { revokedAt: null, OR: or },
    data: { revokedAt: new Date(), revokedByName: by.slice(0, 200), revokedReason: reason },
  });
  if (count) console.log(`[mcp] Відкликано токенів: ${count}. Причина: ${reason}`);
  return count;
}
