import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { refreshDirectCardAfterJournalChange } from "@/lib/direct-journal-state";
import { requireJournalSection } from "@/lib/journal/require-journal-auth";
import { altegioMirrorWarning } from "@/lib/journal/altegio-mirror";
import { kyivCalendarTodayYmd } from "@/lib/direct-kyiv-today";
import {
  createAppointmentFromKresco,
  listAppointmentsForDay,
} from "@/lib/journal";
import { listJournalStaff, hasAssignedPosition, isCalendarColumn } from "@/lib/journal/staff";
import { staffKeyOf } from "@/lib/journal/staff-key";
import { isHiddenJournalStaff, loadHiddenStaffIndex } from "@/lib/team/hidden-staff";
import { readTeamMemberAvatar } from "@/lib/team/avatar";
import { hasCachedClientAvatar } from "@/lib/journal/cached-client-avatar";
import { ensureCanonicalServicesSeeded } from "@/lib/journal/services";
import { listBookingRequestsForDay, markBookingRequestConfirmed } from "@/lib/whatsapp/booking-requests";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

export async function GET(req: NextRequest) {
  const auth = await requireJournalSection(req, "view");
  if (auth instanceof NextResponse) return auth;
  try {
    const day = String(req.nextUrl.searchParams.get("day") || kyivCalendarTodayYmd());
    const { syncAppointmentsRangeFromAltegio } = await import("@/lib/journal");
    try {
      await syncAppointmentsRangeFromAltegio({ startDate: day, endDate: day, enrich: true });
    } catch (syncErr) {
      console.warn(
        "[api/admin/journal/appointments] Денна синхронізація Altegio не пройшла:",
        syncErr instanceof Error ? syncErr.message : syncErr,
      );
    }
    await ensureCanonicalServicesSeeded();
    const [appointments, staffAll, servicesRaw] = await Promise.all([
      listAppointmentsForDay(day),
      listJournalStaff({ withKrescoOnly: true }),
      prisma.salonService.findMany({
        where: { isActive: true },
        orderBy: [{ kind: "asc" }, { title: "asc" }],
        include: {
          altegioLinks: {
            orderBy: [{ isDefault: "desc" }, { altegioTitle: "asc" }],
          },
        },
      }),
    ]);
    const services = servicesRaw.map((s) => ({
      id: s.id,
      title: s.title,
      kind: s.kind,
      durationSec: s.durationSec,
      salePrice: Number(s.salePrice) || 0,
      source: s.source,
      altegioServiceId:
        s.altegioLinks.find((l) => l.isDefault)?.altegioServiceId ??
        s.altegioLinks[0]?.altegioServiceId ??
        null,
      altegioLinks: s.altegioLinks,
    }));
    const hidden = await loadHiddenStaffIndex();
    const staffBase = staffAll.filter(hasAssignedPosition).filter((row) => !isHiddenJournalStaff(hidden, row));
    // Фото й Instagram з картки Команди; ключ — працівник (номер Altegio рядком або "tm:<id Kresco>")
    const staffIds = staffBase.map((s) => s.altegioStaffId).filter((id) => id > 0);
    const krescoOnlyIds = staffBase.filter((s) => !(s.altegioStaffId > 0) && s.teamMemberId).map((s) => s.teamMemberId as string);
    const teamRows =
      staffIds.length > 0 || krescoOnlyIds.length > 0
        ? await prisma.teamMember.findMany({
            where: {
              isActive: true,
              OR: [
                ...(staffIds.length > 0 ? [{ altegioStaffId: { in: staffIds } }] : []),
                ...(krescoOnlyIds.length > 0 ? [{ id: { in: krescoOnlyIds } }] : []),
              ],
            },
            select: { id: true, altegioStaffId: true, instagramUsername: true },
          })
        : [];
    const igByStaff = new Map<string, string | null>();
    const photoByStaff = new Map<string, string>();
    await Promise.all(
      teamRows.map(async (t) => {
        const key = staffKeyOf({ altegioStaffId: t.altegioStaffId, teamMemberId: t.id });
        if (!key) return;
        igByStaff.set(key, t.instagramUsername || null);
        try {
          const photo = await readTeamMemberAvatar(t.id);
          if (photo) photoByStaff.set(key, `/api/admin/team/members/${t.id}/avatar`);
        } catch (err) {
          console.warn("[journal] Не вдалось прочитати фото співробітника", t.id, err);
        }
      }),
    );
    const staff = staffBase.map((s) => ({
      ...s,
      instagramUsername: igByStaff.get(s.id) || null,
      photoUrl: photoByStaff.get(s.id) || null,
    }));
    const masters = staff.filter(isCalendarColumn);

    // Лічильник «Не з'явився» для попапу (як у Altegio) — по всіх записах клієнта в Kresco.
    const clientIds = [
      ...new Set(
        appointments
          .map((a) => a.directClientId)
          .filter((id): id is string => Boolean(id)),
      ),
    ];
    const noShowByClient = new Map<string, number>();
    if (clientIds.length > 0) {
      const groups = await prisma.salonAppointment.groupBy({
        by: ["directClientId"],
        where: {
          directClientId: { in: clientIds },
          attendance: -1,
          status: { not: "deleted" },
        },
        _count: { _all: true },
      });
      for (const g of groups) {
        if (g.directClientId) noShowByClient.set(g.directClientId, g._count._all);
      }
    }
    const avatarClients = new Map<string, { id: string; instagramUsername: string | null }>();
    for (const appointment of appointments) {
      const client = appointment.directClient;
      if (!client || avatarClients.has(client.id)) continue;
      avatarClients.set(client.id, {
        id: client.id,
        instagramUsername: client.instagramUsername,
      });
    }
    const avatarIds = [...avatarClients.values()];
    const avatarFlags = await Promise.all(avatarIds.map((client) => hasCachedClientAvatar(client)));
    const hasAvatarByClient = new Map(avatarIds.map((client, index) => [client.id, avatarFlags[index]]));
    console.log(
      `[journal/appointments] Кешоване фото клієнта: ${avatarFlags.filter(Boolean).length} з ${avatarIds.length}`,
    );

    const appointmentsWithStats = appointments.map((a) => {
      if (!a.directClient) return a;
      return {
        ...a,
        directClient: {
          ...a.directClient,
          noShowCount: noShowByClient.get(a.directClientId || "") ?? 0,
          hasAvatar: hasAvatarByClient.get(a.directClient.id) ?? false,
        },
      };
    });

    // Сірі заявки з WhatsApp-бота — окремим списком (не записи, у статистику не йдуть)
    const requests = await listBookingRequestsForDay(day).catch((err) => {
      console.warn("[journal/appointments] Не вдалося прочитати заявки бота:", err instanceof Error ? err.message : err);
      return [];
    });

    return NextResponse.json({
      ok: true,
      day,
      appointments: appointmentsWithStats,
      requests,
      masters,
      staff,
      services,
    });
  } catch (err) {
    console.error("[api/admin/journal/appointments] GET error:", err);
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : "Помилка журналу" }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const auth = await requireJournalSection(req, "edit");
  if (auth instanceof NextResponse) return auth;
  try {
    const body = await req.json().catch(() => ({}));
    const appointment = await createAppointmentFromKresco({
      directClientId: String(body.directClientId || ""),
      masterId: String(body.masterId || ""),
      datetime: String(body.datetime || ""),
      seanceLength: body.seanceLength != null ? Number(body.seanceLength) : undefined,
      comment: typeof body.comment === "string" ? body.comment : "",
      attendance: body.attendance != null ? Number(body.attendance) : 0,
      serviceIds: Array.isArray(body.serviceIds) ? body.serviceIds.map(String) : [],
      serviceLines: Array.isArray(body.serviceLines) ? body.serviceLines : undefined,
      participants: Array.isArray(body.participants) ? body.participants : undefined,
      goods: Array.isArray(body.goods) ? body.goods : undefined,
      actor: auth.type === "user" ? auth.login : auth.type,
    });
    await refreshDirectCardAfterJournalChange(appointment.id);
    // Запис створено з сірої заявки бота — позначаємо її підтвердженою
    if (typeof body.bookingRequestId === "string" && body.bookingRequestId) {
      await markBookingRequestConfirmed(
        body.bookingRequestId,
        appointment.id,
        auth.type === "user" ? auth.login : auth.type,
      ).catch((err) => console.error("[api/admin/journal/appointments] Не вдалося позначити заявку:", err));
    }
    return NextResponse.json({ ok: true, appointment, warning: altegioMirrorWarning(appointment) });
  } catch (err) {
    console.error("[api/admin/journal/appointments] POST error:", err);
    const message = err instanceof Error ? err.message : "Помилка створення запису";
    const status = /вкажіть|оберіть|немає|не знайдено|потрібн|має бути/i.test(message) ? 400 : 500;
    return NextResponse.json({ ok: false, error: message }, { status });
  }
}
