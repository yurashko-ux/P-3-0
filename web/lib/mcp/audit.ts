// Журнал дій асистентів. Телефонів, текстів коментарів і самих токенів тут бути не повинно.

import { prisma } from "@/lib/prisma";

export type McpAuditEntry = {
  keyId?: string | null;
  userId?: string | null;
  memberId?: string | null;
  actorName?: string | null;
  role?: string | null;
  tool: string;
  args?: string | null;
  clientIds?: string[];
  taskIds?: string[];
  rowCount?: number | null;
  result: "ok" | "denied" | "error";
  error?: string | null;
  ip?: string | null;
  durationMs?: number | null;
};

/** Числові й технічні значення, які можна показати як є. Решта рядків — лише довжина. */
const SAFE_STRING = /^(?:[0-9a-f]{8}-[0-9a-f-]{27}|[a-z][a-z_]{0,39}|\d{4}-\d{2}(?:-\d{2}(?:T[\d:.]+Z?)?)?)$/;

/** Стислий опис аргументів: ідентифікатори, дати й коди як є, вільний текст і довгі числа — приховано. */
export function summarizeArgs(args: Record<string, unknown> | undefined): string | null {
  if (!args) return null;
  const parts = Object.entries(args)
    .filter(([, value]) => value !== undefined && value !== null)
    .map(([key, value]) => {
      if (typeof value === "boolean") return `${key}=${value}`;
      if (typeof value === "number") return `${key}=${Math.abs(value) < 1_000_000 ? value : "[число]"}`;
      if (typeof value === "string") return `${key}=${SAFE_STRING.test(value) ? value : `[текст, ${value.length} симв.]`}`;
      if (Array.isArray(value)) return `${key}=[${value.length} елем.]`;
      return `${key}=[обʼєкт]`;
    });
  return parts.length ? parts.join(", ").slice(0, 500) : null;
}

/** 1 запит до БД. */
export async function writeMcpAudit(entry: McpAuditEntry): Promise<void> {
  await prisma.mcpAuditLog.create({
    data: {
      ...entry,
      clientIds: [...new Set(entry.clientIds ?? [])],
      taskIds: [...new Set(entry.taskIds ?? [])],
      error: entry.error ? entry.error.slice(0, 300) : null,
    },
  });
}
