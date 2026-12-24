// Хто керує токенами асистентів: супер-адмін (ADMIN_PASS) або користувач із посадою mcpAccess=owner
// і правом змінювати розділ «Доступи».

import { NextResponse } from "next/server";
import { getAuthContext, type AuthContext } from "@/lib/auth-rbac";
import { prisma } from "@/lib/prisma";
import { McpError } from "./keys";
import { readMcpAccess, type McpAccess } from "./roles";

export const MCP_MANAGER_ONLY = "Доступ асистентів налаштовує лише керівник";

function isManager(auth: AuthContext | null): auth is AuthContext {
  if (!auth) return false;
  return auth.type === "superadmin" || (auth.mcpAccess === "owner" && auth.permissions.accessSection === "edit");
}

/**
 * Навмисно без обходу для preview-деплоїв (requireAccessSection пускає туди без входу):
 * preview працює з тією самою базою, і токен, виданий там, діяв би на продакшні.
 */
export async function isMcpManager(req: Request): Promise<boolean> {
  return isManager(await getAuthContext(req));
}

export async function functionMcpAccess(functionId: string | null | undefined): Promise<McpAccess> {
  if (!functionId) return "none";
  const fn = await prisma.function.findUnique({ where: { id: functionId }, select: { permissions: true } });
  return readMcpAccess(fn?.permissions);
}

/** Обгортка маршрутів керування токенами: перевірка прав, імʼя для журналу, зрозумілі помилки. */
export async function withMcpManager(
  req: Request,
  action: (managerName: string) => Promise<unknown>,
): Promise<NextResponse> {
  try {
    const auth = await getAuthContext(req);
    if (!auth) return NextResponse.json({ error: "Не авторизовано" }, { status: 401 });
    if (!isManager(auth)) return NextResponse.json({ error: MCP_MANAGER_ONLY }, { status: 403 });
    const name = auth.type === "user" ? auth.userName || auth.login : "Адміністратор системи";
    return NextResponse.json(await action(name), { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    if (err instanceof McpError) return NextResponse.json({ error: err.message }, { status: err.status });
    console.error("[mcp/manager]", err);
    return NextResponse.json({ error: "Помилка сервера" }, { status: 500 });
  }
}
