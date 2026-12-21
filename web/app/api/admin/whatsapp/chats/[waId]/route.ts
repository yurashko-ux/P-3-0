// Переписка з клієнтом у WhatsApp: GET — історія і стан 24-годинного вікна; POST — відповідь з Kresco (з номера бота).
import { NextRequest, NextResponse } from "next/server";
import { actorName, authorizeWhatsApp } from "@/lib/whatsapp/admin-auth";
import { listWhatsAppMessages, whatsappWindowOpen } from "@/lib/whatsapp/messages-store";
import { sendKrescoReply } from "@/lib/whatsapp/telegram-relay";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

const cleanWaId = (raw: string) => decodeURIComponent(raw).replace(/\D/g, "");

export async function GET(req: NextRequest, { params }: { params: { waId: string } }) {
  const auth = await authorizeWhatsApp(req, "view");
  if (!auth) return NextResponse.json({ ok: false, error: "Немає доступу" }, { status: 401 });
  const waId = cleanWaId(params.waId);
  if (!waId) return NextResponse.json({ ok: false, error: "Немає номера" }, { status: 400 });
  try {
    const [messages, window, named] = await Promise.all([
      listWhatsAppMessages(waId),
      whatsappWindowOpen(waId),
      prisma.whatsAppMessage.findFirst({
        where: { waId, direction: "in", name: { not: null } },
        orderBy: { createdAt: "desc" },
        select: { name: true },
      }),
    ]);
    return NextResponse.json({ ok: true, waId, name: named?.name ?? null, messages, window });
  } catch (err) {
    console.error("[api/admin/whatsapp/chats/:waId] GET помилка", err);
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : "Помилка" }, { status: 500 });
  }
}

export async function POST(req: NextRequest, { params }: { params: { waId: string } }) {
  const auth = await authorizeWhatsApp(req, "edit");
  if (!auth) return NextResponse.json({ ok: false, error: "Немає права відповідати" }, { status: 403 });
  const waId = cleanWaId(params.waId);
  const body = (await req.json().catch(() => ({}))) as { text?: string };
  const text = String(body.text || "").slice(0, 4000);
  if (!waId || !text.trim()) return NextResponse.json({ ok: false, error: "Порожнє повідомлення" }, { status: 400 });
  try {
    const result = await sendKrescoReply(waId, text, actorName(auth));
    if (result.ok === false) return NextResponse.json(result, { status: result.windowClosed ? 409 : 502 });
    return NextResponse.json(result);
  } catch (err) {
    console.error("[api/admin/whatsapp/chats/:waId] POST помилка", err);
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : "Помилка" }, { status: 500 });
  }
}
