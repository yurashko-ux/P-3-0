// Сіра заявка з WhatsApp-бота в журналі.
// POST — відкрити для підтвердження (знайти/створити картку клієнта, віддати дані для форми запису).
// DELETE — скасувати заявку (запис не створюється).
import { NextRequest, NextResponse } from "next/server";
import { requireJournalSection } from "@/lib/journal/require-journal-auth";
import { cancelBookingRequest, openBookingRequest } from "@/lib/whatsapp/booking-requests";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const auth = await requireJournalSection(req, "edit");
  if (auth instanceof NextResponse) return auth;
  try {
    const data = await openBookingRequest(params.id);
    return NextResponse.json({ ok: true, ...data });
  } catch (err) {
    console.error("[api/admin/journal/booking-requests] POST error:", err);
    const message = err instanceof Error ? err.message : "Помилка заявки";
    return NextResponse.json({ ok: false, error: message }, { status: /не знайдено|оброблено/i.test(message) ? 404 : 500 });
  }
}

export async function DELETE(req: NextRequest, { params }: { params: { id: string } }) {
  const auth = await requireJournalSection(req, "edit");
  if (auth instanceof NextResponse) return auth;
  try {
    await cancelBookingRequest(params.id, auth.type === "user" ? auth.login : auth.type);
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("[api/admin/journal/booking-requests] DELETE error:", err);
    const message = err instanceof Error ? err.message : "Помилка скасування";
    return NextResponse.json({ ok: false, error: message }, { status: 404 });
  }
}
