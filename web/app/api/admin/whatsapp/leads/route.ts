// Офлайн ліди: усі, хто написав у WhatsApp-бот, за місяць першого повідомлення (?month=YYYY-MM).
import { NextRequest, NextResponse } from "next/server";
import { authorizeWhatsApp } from "@/lib/whatsapp/admin-auth";
import { offlineLeads } from "@/lib/whatsapp/offline-leads";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  const auth = await authorizeWhatsApp(req, "view");
  if (!auth) return NextResponse.json({ ok: false, error: "Немає доступу" }, { status: 401 });
  const raw = (req.nextUrl.searchParams.get("month") || "").trim();
  const month = /^\d{4}-\d{2}$/.test(raw) ? raw : null;
  try {
    const rows = await offlineLeads(month);
    return NextResponse.json({ ok: true, month, rows });
  } catch (err) {
    console.error("[api/admin/whatsapp/leads] Помилка", err);
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : "Помилка" }, { status: 500 });
  }
}
