// Список WhatsApp-чатів бота для вкладки «Переписки» (останні зверху).
import { NextRequest, NextResponse } from "next/server";
import { authorizeWhatsApp } from "@/lib/whatsapp/admin-auth";
import { offlineLeads } from "@/lib/whatsapp/offline-leads";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  const auth = await authorizeWhatsApp(req, "view");
  if (!auth) return NextResponse.json({ ok: false, error: "Немає доступу" }, { status: 401 });
  try {
    const rows = await offlineLeads(null);
    return NextResponse.json({ ok: true, rows, waitingCount: rows.filter((r) => r.waiting).length });
  } catch (err) {
    console.error("[api/admin/whatsapp/chats] Помилка", err);
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : "Помилка" }, { status: 500 });
  }
}
