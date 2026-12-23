// Комісії адміністраторам готелів за клієнтів з QR (офлайн-джерела).
// Правило (власник, 21.12.2026): % від чека (послуги + товари) лише за ПЕРШИЙ оплачений візит клієнта.
// Клієнт належить джерелу, якщо написав у WhatsApp з кодом QR-<n> (LeadSourceQrEvent type=whatsapp)
// або його заявку з бота підтвердили з цим джерелом. Візит рахується, якщо він не раніше першого контакту з QR,
// а до контакту клієнт не мав оплачених візитів (інакше це не новий клієнт).
// Виплата закриває весь борг джерела і записується як витрата Креско (стаття «Комісії готелям»).

import { prisma } from "@/lib/prisma";
import { normalizePhone } from "@/lib/binotel/normalize-phone";
import { kyivCalendarTodayYmd } from "@/lib/direct-kyiv-today";
import {
  createFinanceDocument,
  createKrescoPaymentPurpose,
  listFinanceFormOptions,
} from "@/lib/finance/documents-kresco";

const PURPOSE_TITLE = "Комісії готелям";
const PURPOSE_GROUP = "Маркетинг";

function money(n: number): number {
  return Math.round(n * 100) / 100;
}

function kyivDayOf(date: Date): string {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Kyiv" }).format(date);
}

type Attribution = { sourceCode: string; directClientId: string; waId: string | null; since: string };

/** Клієнти, які прийшли з QR: WhatsApp-події + підтверджені заявки бота. Обмежена кількість запитів. */
async function loadAttributions(): Promise<Attribution[]> {
  const [events, requests] = await Promise.all([
    prisma.leadSourceQrEvent.findMany({
      where: { type: "whatsapp", waId: { not: null } },
      orderBy: { createdAt: "asc" },
      select: { sourceCode: true, waId: true, createdAt: true },
      take: 5000,
    }),
    prisma.bookingRequest.findMany({
      where: { leadSourceCode: { not: null }, directClientId: { not: null } },
      select: { leadSourceCode: true, directClientId: true, waId: true, createdAt: true },
      take: 5000,
    }),
  ]);

  // waId → картка клієнта: один запит за «хвостами» номерів
  const tails = [...new Set(events.map((e) => normalizePhone(e.waId).slice(-9)).filter((t) => t.length === 9))];
  const byPhone = new Map<string, string>();
  for (let i = 0; i < tails.length; i += 200) {
    const chunk = tails.slice(i, i + 200);
    const clients = await prisma.directClient.findMany({
      where: { OR: chunk.map((tail) => ({ phone: { contains: tail } })) },
      select: { id: true, phone: true },
    });
    for (const c of clients) {
      const norm = normalizePhone(c.phone);
      if (norm && !byPhone.has(norm)) byPhone.set(norm, c.id);
    }
  }

  // Перше джерело клієнта виграє (як і в боті — найраніша подія)
  const result = new Map<string, Attribution>();
  const add = (a: Attribution) => {
    const prev = result.get(a.directClientId);
    if (!prev || a.since < prev.since) result.set(a.directClientId, a);
  };
  for (const e of events) {
    const clientId = byPhone.get(normalizePhone(e.waId));
    if (clientId) add({ sourceCode: e.sourceCode, directClientId: clientId, waId: e.waId, since: kyivDayOf(e.createdAt) });
  }
  for (const r of requests) {
    add({ sourceCode: r.leadSourceCode!, directClientId: r.directClientId!, waId: r.waId, since: kyivDayOf(r.createdAt) });
  }
  return [...result.values()];
}

/** Нараховує нові комісії. Безпечно викликати повторно (унікальність джерело+клієнт і запис). */
export async function syncHotelCommissions(): Promise<{ created: number; skippedNoPercent: number }> {
  const sources = await prisma.leadSource.findMany({
    where: { kind: "offline" },
    select: { code: true, commissionPercent: true },
  });
  const percentBy = new Map(sources.map((s) => [s.code, s.commissionPercent ?? null]));
  const attributions = (await loadAttributions()).filter((a) => percentBy.has(a.sourceCode));
  if (attributions.length === 0) return { created: 0, skippedNoPercent: 0 };

  const existing = await prisma.hotelCommission.findMany({
    where: { directClientId: { in: attributions.map((a) => a.directClientId) } },
    select: { sourceCode: true, directClientId: true },
  });
  const done = new Set(existing.map((e) => `${e.sourceCode}|${e.directClientId}`));
  const pending = attributions.filter((a) => !done.has(`${a.sourceCode}|${a.directClientId}`));
  if (pending.length === 0) return { created: 0, skippedNoPercent: 0 };

  const visits = await prisma.salonAppointment.findMany({
    where: {
      directClientId: { in: pending.map((a) => a.directClientId) },
      status: { not: "deleted" },
      checkout: { is: { paidAmount: { gt: 0 }, status: { not: "void" } } },
    },
    orderBy: { datetime: "asc" },
    select: {
      id: true,
      directClientId: true,
      kyivDay: true,
      clientName: true,
      checkout: { select: { totalServices: true, totalGoods: true } },
    },
  });
  const firstPaid = new Map<string, (typeof visits)[number]>();
  for (const v of visits) {
    if (v.directClientId && !firstPaid.has(v.directClientId)) firstPaid.set(v.directClientId, v);
  }

  let created = 0;
  let skippedNoPercent = 0;
  for (const a of pending) {
    const visit = firstPaid.get(a.directClientId);
    if (!visit || !visit.checkout) continue;
    // Оплачений візит до контакту з QR — клієнт не новий, комісії немає
    if (visit.kyivDay < a.since) continue;
    const percent = percentBy.get(a.sourceCode);
    if (!(percent && percent > 0)) {
      skippedNoPercent += 1;
      continue;
    }
    const checkTotal = money((visit.checkout.totalServices || 0) + (visit.checkout.totalGoods || 0));
    if (!(checkTotal > 0)) continue;
    try {
      await prisma.hotelCommission.create({
        data: {
          sourceCode: a.sourceCode,
          directClientId: a.directClientId,
          waId: a.waId,
          appointmentId: visit.id,
          kyivDay: visit.kyivDay,
          clientName: visit.clientName,
          checkTotal,
          percent,
          amount: money((checkTotal * percent) / 100),
        },
      });
      created += 1;
      console.log("[hotel-commissions] Нараховано комісію", {
        source: a.sourceCode,
        client: a.directClientId,
        appointment: visit.id,
        checkTotal,
        percent,
      });
    } catch (err) {
      // Паралельний виклик уже створив — не помилка
      console.warn("[hotel-commissions] Пропуск (вже є?)", a.directClientId, err instanceof Error ? err.message : err);
    }
  }
  return { created, skippedNoPercent };
}

/** Зведення для сторінки: джерела, нараховано / виплачено / борг, рядки комісій і виплат. */
export async function hotelCommissionsOverview() {
  const [sources, commissions, payouts] = await Promise.all([
    prisma.leadSource.findMany({
      where: { kind: "offline" },
      orderBy: [{ qrNumber: "asc" }, { name: "asc" }],
      select: { id: true, code: true, name: true, qrNumber: true, contactName: true, commissionPercent: true, enabled: true },
    }),
    prisma.hotelCommission.findMany({ orderBy: { kyivDay: "desc" }, take: 2000 }),
    prisma.hotelCommissionPayout.findMany({ orderBy: { createdAt: "desc" }, take: 500 }),
  ]);
  return {
    sources: sources.map((s) => {
      const own = commissions.filter((c) => c.sourceCode === s.code);
      const accrued = money(own.reduce((sum, c) => sum + c.amount, 0));
      const unpaid = money(own.filter((c) => !c.payoutId).reduce((sum, c) => sum + c.amount, 0));
      return { ...s, clients: own.length, accrued, paid: money(accrued - unpaid), unpaid };
    }),
    commissions,
    payouts,
  };
}

export async function updateSourceCommissionSettings(
  id: string,
  input: { contactName?: unknown; commissionPercent?: unknown },
) {
  const source = await prisma.leadSource.findUnique({ where: { id }, select: { kind: true } });
  if (!source || source.kind !== "offline") throw new Error("Офлайн-джерело не знайдено");
  const percentRaw = input.commissionPercent;
  const percent = percentRaw === "" || percentRaw == null ? null : Number(percentRaw);
  if (percent != null && !(percent >= 0 && percent <= 100)) throw new Error("Відсоток — від 0 до 100");
  const contactName = typeof input.contactName === "string" ? input.contactName.trim().slice(0, 80) || null : null;
  return prisma.leadSource.update({ where: { id }, data: { commissionPercent: percent, contactName } });
}

/** Стаття розходу «Комісії готелям» (група «Маркетинг»): створюємо один раз. */
async function commissionPurposeId(): Promise<string> {
  const group = await prisma.financeExpenseGroup.findFirst({ where: { title: PURPOSE_GROUP }, select: { id: true } });
  if (!group) throw new Error(`Немає групи розходу «${PURPOSE_GROUP}»`);
  const purpose = await createKrescoPaymentPurpose({ title: PURPOSE_TITLE, kind: "expense", groupId: group.id });
  return purpose.id;
}

/** Рахунки для виплати (як у «Розхід»). */
export async function payoutAccounts() {
  const options = await listFinanceFormOptions();
  return options.accounts.map((a) => ({ id: a.id, financeAccountId: a.financeAccountId, title: a.title }));
}

/** Виплатити весь борг джерела: витрата Креско + позначка на комісіях. */
export async function payHotelCommissions(input: {
  sourceCode: string;
  /** Номер рахунку Altegio — для старих викликів; головний — financeAccountId */
  accountId?: number | null;
  financeAccountId?: string | null;
  comment?: string;
  actor: string;
}) {
  const source = await prisma.leadSource.findUnique({
    where: { code: input.sourceCode },
    select: { code: true, name: true, contactName: true, qrNumber: true },
  });
  if (!source) throw new Error("Джерело не знайдено");
  const unpaid = await prisma.hotelCommission.findMany({
    where: { sourceCode: source.code, payoutId: null },
    select: { id: true, amount: true },
  });
  const amount = money(unpaid.reduce((sum, c) => sum + c.amount, 0));
  if (!(amount > 0)) throw new Error("Немає боргу для виплати");

  const who = [source.contactName, source.name].filter(Boolean).join(", ");
  const doc = await createFinanceDocument({
    type: "expense",
    amount,
    accountId: input.accountId,
    financeAccountId: input.financeAccountId,
    purposeId: await commissionPurposeId(),
    comment: `Комісія за клієнтів з QR №${source.qrNumber ?? "?"} (${who}): ${unpaid.length} кл.${input.comment ? ` · ${input.comment}` : ""}`,
    createdBy: input.actor,
  });
  const payout = await prisma.hotelCommissionPayout.create({
    data: {
      sourceCode: source.code,
      amount,
      kyivDay: kyivCalendarTodayYmd(),
      accountId: doc.accountId,
      accountTitle: doc.accountTitle,
      financeDocumentId: doc.id,
      comment: input.comment ? String(input.comment).slice(0, 500) : null,
      createdBy: input.actor,
    },
  });
  await prisma.hotelCommission.updateMany({
    where: { id: { in: unpaid.map((c) => c.id) }, payoutId: null },
    data: { payoutId: payout.id },
  });
  console.log("[hotel-commissions] Виплата", { source: source.code, amount, payout: payout.id, doc: doc.id, actor: input.actor });
  return payout;
}
