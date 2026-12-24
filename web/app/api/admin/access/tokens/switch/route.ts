// web/app/api/admin/access/tokens/switch/route.ts
// Загальний вимикач доступу асистентів (на випадок інциденту). Діє з наступного виклику.

import { writeMcpAudit } from "@/lib/mcp/audit";
import { McpError, setMcpEnabled } from "@/lib/mcp/keys";
import { withMcpManager } from "@/lib/mcp/manager";

export async function POST(req: Request) {
  return withMcpManager(req, async (managerName) => {
    const body = await req.json().catch(() => ({}));
    if (typeof body?.enabled !== "boolean") throw new McpError("Вкажіть enabled: true або false");
    await setMcpEnabled(body.enabled, managerName);
    await writeMcpAudit({
      actorName: managerName,
      tool: body.enabled ? "access_enabled" : "access_disabled",
      result: "ok",
    });
    return { ok: true, enabled: body.enabled };
  });
}
