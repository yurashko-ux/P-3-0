// web/app/api/admin/access/tokens/route.ts
// Токени асистентів: список (4 запити до БД) і видача

import { prisma } from "@/lib/prisma";
import { writeMcpAudit } from "@/lib/mcp/audit";
import {
  isMcpConfigured,
  isMcpEnabled,
  issueMcpKey,
  listMcpHolders,
  mcpKeyInclude,
  mcpKeyStatus,
  type McpKeyWithHolder,
} from "@/lib/mcp/keys";
import { withMcpManager } from "@/lib/mcp/manager";

export const dynamic = "force-dynamic";

function serialize(key: McpKeyWithHolder) {
  return {
    id: key.id,
    label: key.label,
    role: key.role,
    holderId: key.userId ?? key.teamMemberId,
    holderName: key.user?.name ?? key.teamMember?.name ?? key.holderName,
    keyPrefix: key.keyPrefix,
    status: mcpKeyStatus(key),
    createdAt: key.createdAt.toISOString(),
    createdByName: key.createdByName,
    expiresAt: key.expiresAt.toISOString(),
    lastUsedAt: key.lastUsedAt?.toISOString() ?? null,
    blockedReason: key.blockedAt ? key.blockedReason : null,
    revokedAt: key.revokedAt?.toISOString() ?? null,
    revokedByName: key.revokedByName,
    revokedReason: key.revokedReason,
  };
}

export async function GET(req: Request) {
  return withMcpManager(req, async () => {
    const [keys, holders, enabled] = await Promise.all([
      prisma.mcpApiKey.findMany({ include: mcpKeyInclude, orderBy: { createdAt: "desc" }, take: 200 }),
      listMcpHolders(),
      isMcpEnabled(),
    ]);
    return {
      configured: isMcpConfigured(),
      enabled,
      forcedOff: process.env.MCP_ENABLED === "0",
      holders,
      keys: keys.map(serialize),
    };
  });
}

export async function POST(req: Request) {
  return withMcpManager(req, async (managerName) => {
    const body = await req.json().catch(() => ({}));
    const { token, key } = await issueMcpKey({
      role: String(body?.role ?? ""),
      holderId: String(body?.holderId ?? ""),
      label: typeof body?.label === "string" ? body.label : undefined,
      ttlDays: Number(body?.ttlDays),
      createdByName: managerName,
    });
    await writeMcpAudit({
      keyId: key.id,
      actorName: managerName,
      role: key.role,
      tool: "token_issued",
      args: `для: ${key.holderName}`,
      result: "ok",
    });
    return { token, key: serialize(key) };
  });
}
