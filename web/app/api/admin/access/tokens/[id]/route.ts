// web/app/api/admin/access/tokens/[id]/route.ts
// Відкликати або розблокувати токен

import { prisma } from "@/lib/prisma";
import { writeMcpAudit } from "@/lib/mcp/audit";
import { McpError } from "@/lib/mcp/keys";
import { resetClients } from "@/lib/mcp/limits";
import { withMcpManager } from "@/lib/mcp/manager";

export async function PATCH(req: Request, { params }: { params: { id: string } }) {
  return withMcpManager(req, async (managerName) => {
    const body = await req.json().catch(() => ({}));
    const action = body?.action;
    if (action !== "revoke" && action !== "unblock") throw new McpError("Невідома дія");

    const key = await prisma.mcpApiKey.findUnique({ where: { id: params.id } });
    if (!key) throw new McpError("Токен не знайдено", 404);
    if (key.revokedAt) throw new McpError("Токен уже відкликано", 409);

    if (action === "revoke") {
      await prisma.mcpApiKey.updateMany({
        where: { id: key.id, revokedAt: null },
        data: { revokedAt: new Date(), revokedByName: managerName, revokedReason: "Відкликано вручну" },
      });
    } else {
      // Спершу скидаємо лічильник, інакше перший же виклик заблокує токен знову
      await resetClients(key.id);
      await prisma.mcpApiKey.update({ where: { id: key.id }, data: { blockedAt: null, blockedReason: null } });
    }
    await writeMcpAudit({
      keyId: key.id,
      actorName: managerName,
      role: key.role,
      tool: action === "revoke" ? "token_revoked" : "token_unblocked",
      args: `для: ${key.holderName}`,
      result: "ok",
    });
    return { ok: true };
  });
}
