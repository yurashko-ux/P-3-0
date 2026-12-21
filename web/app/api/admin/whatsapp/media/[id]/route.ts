// Фото з WhatsApp-переписки: тягнемо з Meta за media id (токен лишається на сервері). Meta зберігає медіа ~30 днів.
import { NextRequest, NextResponse } from "next/server";
import { authorizeWhatsApp } from "@/lib/whatsapp/admin-auth";
import { downloadWhatsAppMedia } from "@/lib/whatsapp/cloud";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const auth = await authorizeWhatsApp(req, "view");
  if (!auth) return NextResponse.json({ ok: false, error: "Немає доступу" }, { status: 401 });
  const id = String(params.id || "").replace(/[^0-9A-Za-z_-]/g, "");
  if (!id) return NextResponse.json({ ok: false, error: "Немає id" }, { status: 400 });
  const media = await downloadWhatsAppMedia(id);
  if (!media) return NextResponse.json({ ok: false, error: "Фото недоступне (Meta зберігає медіа ~30 днів)" }, { status: 404 });
  return new NextResponse(media.data, {
    headers: { "Content-Type": media.mime, "Cache-Control": "private, max-age=86400" },
  });
}
