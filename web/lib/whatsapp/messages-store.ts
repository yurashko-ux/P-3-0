// Постійна історія переписок WhatsApp-бота (таблиця whatsapp_messages).
// Пишемо з rememberWhatsApp: вхідні, вихідні та статуси доставки. Помилка запису не ламає бота — лише лог.
// Читаємо для «Офлайн лідів» (список і вікно переписки) та вкладки WhatsApp у «Переписках».

import { prisma } from "@/lib/prisma";
import type { WhatsAppLogEntry } from "@/lib/whatsapp/cloud";

/** Скільки годин WhatsApp дозволяє писати клієнту з номера бота після його останнього повідомлення. */
export const WHATSAPP_WINDOW_MS = 24 * 60 * 60 * 1000;

/** Запис у базу з журналу бота. Статус — оновлення вже збереженого вихідного повідомлення. */
export async function persistWhatsAppLog(entry: WhatsAppLogEntry & { mediaId?: string | null }): Promise<void> {
  try {
    if (entry.direction === "status") {
      if (!entry.messageId || !entry.status) return;
      await prisma.whatsAppMessage.updateMany({
        where: { wamid: entry.messageId },
        data: { status: entry.status, ...(entry.error ? { error: entry.error.slice(0, 500) } : {}) },
      });
      return;
    }
    if (entry.direction !== "incoming" && entry.direction !== "outgoing") return;
    if (!entry.waId) return;
    const data = {
      waId: entry.waId,
      direction: entry.direction === "incoming" ? "in" : "out",
      type: entry.type ?? null,
      text: entry.text ?? null,
      mediaId: entry.mediaId ?? null,
      name: entry.name ?? null,
      sentBy: entry.direction === "outgoing" ? "bot" : null,
      status: entry.direction === "outgoing" ? "sent" : null,
      createdAt: new Date(entry.at),
    };
    if (entry.messageId) {
      await prisma.whatsAppMessage.upsert({
        where: { wamid: entry.messageId },
        create: { wamid: entry.messageId, ...data },
        update: {},
      });
    } else {
      await prisma.whatsAppMessage.create({ data });
    }
  } catch (error) {
    console.error("[whatsapp/messages] Не вдалося зберегти повідомлення в БД", {
      direction: entry.direction,
      waId: entry.waId,
      message: error instanceof Error ? error.message : error,
    });
  }
}

/** Позначає, хто надіслав вихідне повідомлення (адмін з Telegram чи з Kresco), — за wamid. */
export async function markWhatsAppSender(wamid: string | null, sentBy: string): Promise<void> {
  if (!wamid) return;
  try {
    await prisma.whatsAppMessage.updateMany({ where: { wamid }, data: { sentBy } });
  } catch (error) {
    console.warn("[whatsapp/messages] Не вдалося позначити відправника", { wamid, message: error instanceof Error ? error.message : error });
  }
}

export type WhatsAppChatSummary = {
  waId: string;
  name: string | null;
  firstAt: string;
  lastAt: string;
  lastText: string | null;
  lastDirection: "in" | "out";
  lastIncomingAt: string | null;
  messageCount: number;
  incomingCount: number;
};

/** Зведення по чатах: перше/останнє повідомлення, ім'я, лічильники. Один груповий запит + один на останні тексти. */
export async function listWhatsAppChats(opts: { from?: Date; to?: Date } = {}): Promise<WhatsAppChatSummary[]> {
  const grouped = await prisma.whatsAppMessage.groupBy({
    by: ["waId"],
    _min: { createdAt: true },
    _max: { createdAt: true },
    _count: { _all: true },
  });
  const inGrouped = await prisma.whatsAppMessage.groupBy({
    by: ["waId"],
    where: { direction: "in" },
    _max: { createdAt: true },
    _count: { _all: true },
  });
  const inBy = new Map(inGrouped.map((g) => [g.waId, g]));
  // Лідом вважаємо лише того, хто сам написав боту
  let rows = grouped.filter((g) => inBy.has(g.waId));
  if (opts.from || opts.to) {
    rows = rows.filter((g) => {
      const first = g._min.createdAt!;
      return (!opts.from || first >= opts.from) && (!opts.to || first < opts.to);
    });
  }
  if (!rows.length) return [];
  const waIds = rows.map((g) => g.waId);
  const lastMessages = await prisma.whatsAppMessage.findMany({
    where: { waId: { in: waIds } },
    orderBy: { createdAt: "desc" },
    distinct: ["waId"],
    select: { waId: true, text: true, direction: true },
  });
  const names = await prisma.whatsAppMessage.findMany({
    where: { waId: { in: waIds }, direction: "in", name: { not: null } },
    orderBy: { createdAt: "desc" },
    distinct: ["waId"],
    select: { waId: true, name: true },
  });
  const lastBy = new Map(lastMessages.map((m) => [m.waId, m]));
  const nameBy = new Map(names.map((m) => [m.waId, m.name]));
  return rows
    .map((g) => {
      const last = lastBy.get(g.waId);
      const inc = inBy.get(g.waId);
      return {
        waId: g.waId,
        name: nameBy.get(g.waId) ?? null,
        firstAt: g._min.createdAt!.toISOString(),
        lastAt: g._max.createdAt!.toISOString(),
        lastText: last?.text ?? null,
        lastDirection: (last?.direction === "in" ? "in" : "out") as "in" | "out",
        lastIncomingAt: inc?._max.createdAt?.toISOString() ?? null,
        messageCount: g._count._all,
        incomingCount: inc?._count._all ?? 0,
      };
    })
    .sort((a, b) => b.lastAt.localeCompare(a.lastAt));
}

export type WhatsAppChatMessage = {
  id: string;
  direction: "in" | "out";
  type: string | null;
  text: string | null;
  mediaId: string | null;
  sentBy: string | null;
  status: string | null;
  error: string | null;
  createdAt: string;
};

export async function listWhatsAppMessages(waId: string, limit = 500): Promise<WhatsAppChatMessage[]> {
  const rows = await prisma.whatsAppMessage.findMany({
    where: { waId },
    orderBy: { createdAt: "desc" },
    take: limit,
  });
  return rows.reverse().map((r) => ({
    id: r.id,
    direction: r.direction === "in" ? "in" : "out",
    type: r.type,
    text: r.text,
    mediaId: r.mediaId,
    sentBy: r.sentBy,
    status: r.status,
    error: r.error,
    createdAt: r.createdAt.toISOString(),
  }));
}

/** Чи відкрите 24-годинне вікно (клієнт писав менше доби тому). */
export async function whatsappWindowOpen(waId: string): Promise<{ open: boolean; lastIncomingAt: string | null }> {
  const last = await prisma.whatsAppMessage.findFirst({
    where: { waId, direction: "in" },
    orderBy: { createdAt: "desc" },
    select: { createdAt: true },
  });
  const at = last?.createdAt ?? null;
  return { open: Boolean(at && Date.now() - at.getTime() < WHATSAPP_WINDOW_MS), lastIncomingAt: at?.toISOString() ?? null };
}
