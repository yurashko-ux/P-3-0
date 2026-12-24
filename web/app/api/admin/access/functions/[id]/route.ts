// web/app/api/admin/access/functions/[id]/route.ts
// Отримання та оновлення функції (permissions)

import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAccessSection } from "../../require-access";
import { mergeFunctionPermissions } from "@/lib/permissions-default";
import { parseStartSection, readStartSection } from "@/lib/start-section";
import { parseMcpAccess, readMcpAccess } from "@/lib/mcp/roles";
import { MCP_MANAGER_ONLY, isMcpManager } from "@/lib/mcp/manager";

export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const authOrErr = await requireAccessSection(req);
  if (authOrErr instanceof NextResponse) return authOrErr;

  const { id } = await params;
  if (!id) return NextResponse.json({ error: "ID обовʼязковий" }, { status: 400 });

  const fn = await prisma.function.findUnique({ where: { id } });
  if (!fn) return NextResponse.json({ error: "Функцію не знайдено" }, { status: 404 });

  return NextResponse.json({
    id: fn.id,
    name: fn.name,
    permissions: {
      ...mergeFunctionPermissions(fn.permissions),
      startSection: readStartSection(fn.permissions),
      mcpAccess: readMcpAccess(fn.permissions),
    },
    createdAt: fn.createdAt.toISOString(),
    updatedAt: fn.updatedAt.toISOString(),
  });
}

export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const authOrErr = await requireAccessSection(req);
  if (authOrErr instanceof NextResponse) return authOrErr;
  if (authOrErr.type === "user" && authOrErr.permissions.accessSection !== "edit") {
    return NextResponse.json({ error: "Немає права редагувати функції" }, { status: 403 });
  }

  const { id } = await params;
  if (!id) return NextResponse.json({ error: "ID обовʼязковий" }, { status: 400 });

  let body: { name?: string; permissions?: Record<string, string> } = {};
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Невалідний JSON" }, { status: 400 });
  }

  const data: { name?: string; permissions?: object } = {};
  if (typeof body.name === "string" && body.name.trim()) data.name = body.name.trim();
  if (body.permissions && typeof body.permissions === "object") {
    const existing = await prisma.function.findUnique({ where: { id }, select: { permissions: true } });
    if (!existing) return NextResponse.json({ error: "Функцію не знайдено" }, { status: 404 });
    // Права зберігаються цілком: якщо форма не передала mcpAccess, лишаємо чинне значення
    const currentAccess = readMcpAccess(existing.permissions);
    const mcpAccess = "mcpAccess" in body.permissions ? parseMcpAccess(body.permissions.mcpAccess) : currentAccess;
    if (mcpAccess !== currentAccess && !(await isMcpManager(req))) {
      return NextResponse.json({ error: MCP_MANAGER_ONLY }, { status: 403 });
    }
    data.permissions = {
      ...mergeFunctionPermissions(body.permissions),
      startSection: parseStartSection(body.permissions.startSection),
      mcpAccess,
    };
  }

  const fn = await prisma.function.update({
    where: { id },
    data,
  });

  return NextResponse.json({
    ok: true,
    function: {
      id: fn.id,
      name: fn.name,
      permissions: fn.permissions,
      updatedAt: fn.updatedAt.toISOString(),
    },
  });
}
