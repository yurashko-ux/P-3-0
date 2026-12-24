// web/app/api/v1/whoami/route.ts
// Перевірка токена асистента: чий він, яка роль, до коли діє і які ліміти. Даних салону не віддає.
// https://p-3-0.vercel.app/api/v1/whoami (заголовок Authorization: Bearer <токен>)

import { NextResponse } from "next/server";
import { runMcpCall } from "@/lib/mcp/guard";
import { MCP_ROLE_LABELS, MCP_ROLE_LIMITS, MCP_ROLE_SCOPES } from "@/lib/mcp/roles";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const result = await runMcpCall(
    req,
    { tool: "whoami", mode: "read", roles: ["owner", "staff", "salon_owner", "master"] },
    async (ctx) => ({
      name: ctx.name,
      role: ctx.role,
      roleLabel: MCP_ROLE_LABELS[ctx.role],
      scope: MCP_ROLE_SCOPES[ctx.role],
      expiresAt: ctx.expiresAt.toISOString(),
      limits: MCP_ROLE_LIMITS[ctx.role],
    }),
  );
  const headers = { "Cache-Control": "no-store" };
  if (result.ok === false) {
    return NextResponse.json({ error: result.error }, { status: result.status, headers });
  }
  return NextResponse.json(result.data, { headers });
}
