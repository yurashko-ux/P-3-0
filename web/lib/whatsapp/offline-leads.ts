// «Офлайн ліди»: усі, хто написав у WhatsApp-бот (з QR готелю, з англомовного сайту чи напряму).
// Джерело: QR-подія (lead_source_qr_events, type=whatsapp) → «QR №N — готель»; фраза кнопки сайту → «Сайт»; інакше «Напряму».
// Картка Direct — за телефоном (останні 9 цифр + normalizePhone), якщо вже є; нових карток тут не створюємо.

import { prisma } from "@/lib/prisma";
import { normalizePhone } from "@/lib/binotel/normalize-phone";
import { kyivDayFromISO } from "@/lib/altegio/records-grouping";
import { listWhatsAppChats, WHATSAPP_WINDOW_MS, type WhatsAppChatSummary } from "@/lib/whatsapp/messages-store";

const SITE_PHRASE_RE = /\bi'?d like to book\b/i;

export type OfflineLeadSource =
  | { kind: "qr"; code: string; qrNumber: number | null; name: string }
  | { kind: "site" }
  | { kind: "direct" };

export type OfflineLeadRow = WhatsAppChatSummary & {
  /** Остання репліка від клієнта — чекає відповіді */
  waiting: boolean;
  windowOpen: boolean;
  source: OfflineLeadSource;
  request: { botRequestId: string; service: string; kyivDay: string; time: string; status: string } | null;
  client: {
    id: string;
    name: string;
    state: string | null;
    statusId: string;
    consultationBookingDate: string | null;
    consultationDate: string | null;
    consultationAttended: boolean | null;
    paidServiceDate: string | null;
    visits: number | null;
    spent: number | null;
  } | null;
};

function monthRange(month: string): { from: Date; to: Date } {
  const [y, m] = month.split("-").map(Number);
  // Межі за Києвом: з запасом ±1 день, точний фільтр — за київською датою першого повідомлення
  return { from: new Date(Date.UTC(y, m - 1, 1) - 86_400_000), to: new Date(Date.UTC(y, m, 1) + 86_400_000) };
}

/** Офлайн-ліди місяця (за датою першого повідомлення боту, Київ). month = "YYYY-MM"; без місяця — усі. */
export async function offlineLeads(month: string | null): Promise<OfflineLeadRow[]> {
  const range = month ? monthRange(month) : null;
  let chats = await listWhatsAppChats(range ?? {});
  if (month) chats = chats.filter((c) => kyivDayFromISO(c.firstAt).slice(0, 7) === month);
  if (!chats.length) return [];
  const waIds = chats.map((c) => c.waId);

  const [qrEvents, firstIncoming, requests] = await Promise.all([
    prisma.leadSourceQrEvent.findMany({
      where: { type: "whatsapp", waId: { in: waIds } },
      orderBy: { createdAt: "asc" },
      select: { waId: true, sourceCode: true },
    }),
    prisma.whatsAppMessage.findMany({
      where: { waId: { in: waIds }, direction: "in" },
      orderBy: { createdAt: "asc" },
      distinct: ["waId"],
      select: { waId: true, text: true },
    }),
    prisma.bookingRequest.findMany({
      where: { waId: { in: waIds } },
      orderBy: { createdAt: "desc" },
      select: { waId: true, botRequestId: true, service: true, kyivDay: true, time: true, status: true },
    }),
  ]);

  const qrCodeBy = new Map<string, string>();
  for (const e of qrEvents) if (e.waId && !qrCodeBy.has(e.waId)) qrCodeBy.set(e.waId, e.sourceCode);
  const sources = qrCodeBy.size
    ? await prisma.leadSource.findMany({
        where: { code: { in: Array.from(new Set(qrCodeBy.values())) } },
        select: { code: true, qrNumber: true, name: true },
      })
    : [];
  const sourceBy = new Map(sources.map((s) => [s.code, s]));
  const firstTextBy = new Map(firstIncoming.map((m) => [m.waId, m.text || ""]));
  const requestBy = new Map<string, (typeof requests)[number]>();
  for (const r of requests) if (!requestBy.has(r.waId)) requestBy.set(r.waId, r);

  const clientBy = await directClientsByWaId(waIds);
  const now = Date.now();

  return chats.map((c) => {
    const code = qrCodeBy.get(c.waId);
    const src = code ? sourceBy.get(code) : null;
    const source: OfflineLeadSource = src
      ? { kind: "qr", code: src.code, qrNumber: src.qrNumber, name: src.name }
      : SITE_PHRASE_RE.test(firstTextBy.get(c.waId) || "")
        ? { kind: "site" }
        : { kind: "direct" };
    const r = requestBy.get(c.waId);
    return {
      ...c,
      waiting: c.lastDirection === "in",
      windowOpen: Boolean(c.lastIncomingAt && now - Date.parse(c.lastIncomingAt) < WHATSAPP_WINDOW_MS),
      source,
      request: r ? { botRequestId: r.botRequestId, service: r.service, kyivDay: r.kyivDay, time: r.time, status: r.status } : null,
      client: clientBy.get(c.waId) ?? null,
    };
  });
}

/** Картки Direct за номерами WhatsApp: пошук за останніми 9 цифрами (пачками), точний збіг — normalizePhone. */
async function directClientsByWaId(waIds: string[]): Promise<Map<string, OfflineLeadRow["client"]>> {
  const out = new Map<string, OfflineLeadRow["client"]>();
  const norm = new Map(waIds.map((w) => [w, normalizePhone(w)]));
  const tails = Array.from(new Set(Array.from(norm.values()).map((p) => p.slice(-9)).filter((t) => t.length === 9)));
  for (let i = 0; i < tails.length; i += 100) {
    const chunk = tails.slice(i, i + 100);
    const rows = await prisma.directClient.findMany({
      where: { OR: chunk.map((t) => ({ phone: { contains: t } })) },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        instagramUsername: true,
        phone: true,
        state: true,
        statusId: true,
        consultationBookingDate: true,
        consultationDate: true,
        consultationAttended: true,
        paidServiceDate: true,
        visits: true,
        spent: true,
      },
    });
    for (const [waId, phone] of norm) {
      if (out.has(waId)) continue;
      const hit = rows.find((r) => normalizePhone(r.phone) === phone);
      if (!hit) continue;
      const name = [hit.firstName, hit.lastName].filter(Boolean).join(" ") || hit.instagramUsername;
      out.set(waId, {
        id: hit.id,
        name,
        state: hit.state,
        statusId: hit.statusId,
        consultationBookingDate: hit.consultationBookingDate?.toISOString() ?? null,
        consultationDate: hit.consultationDate?.toISOString() ?? null,
        consultationAttended: hit.consultationAttended,
        paidServiceDate: hit.paidServiceDate?.toISOString() ?? null,
        visits: hit.visits,
        spent: hit.spent,
      });
    }
  }
  return out;
}
