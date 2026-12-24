// web/app/api/admin/access/tokens/audit/route.ts
// Журнал дій асистентів, сторінками по 50. 1 запит до БД.

import { prisma } from "@/lib/prisma";
import { withMcpManager } from "@/lib/mcp/manager";

export const dynamic = "force-dynamic";

const PAGE = 50;

export async function GET(req: Request) {
  return withMcpManager(req, async () => {
    const q = new URL(req.url).searchParams;
    const keyId = q.get("keyId") || undefined;
    const cursor = q.get("cursor") || undefined;
    const rows = await prisma.mcpAuditLog.findMany({
      where: { keyId },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: PAGE + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    const page = rows.slice(0, PAGE);
    return { rows: page, nextCursor: rows.length > PAGE ? page[page.length - 1].id : null };
  });
}
