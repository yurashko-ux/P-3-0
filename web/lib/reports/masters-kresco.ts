// Оборот і знижки майстрів з чеків Kresco (для статистики майстрів після перемикання).
// Правила як у ЗП Kresco: кожен виконавець рядка отримує повну суму рядка (так і «в 4 руки» в Altegio);
// товар — на виконавців рядка товару, інакше на учасників запису.
// Для днів до перемикання не годиться: імпортовані з Altegio чеки без майстрів у товарах і без частини, оплаченої завдатком.

import { prisma } from "@/lib/prisma";
import { lineStaffKeys, parseStaffKey, staffKeyOf } from "@/lib/journal/staff-key";

export type KrescoMasterTotals = { servicesUah: number; goodsUah: number; discountUah: number };

function money(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

/** Підсумки за період [from, to] (Kyiv) по DirectMaster.id (через картку Команди). */
export async function computeKrescoMastersTotals(from: string, to: string): Promise<Map<string, KrescoMasterTotals>> {
  const [members, checkouts] = await Promise.all([
    prisma.teamMember.findMany({
      where: { directMasterId: { not: null } },
      select: { id: true, altegioStaffId: true, directMasterId: true },
    }),
    prisma.salonCheckout.findMany({
      where: {
        kyivDay: { gte: from, lte: to },
        status: { not: "void" },
        appointment: { status: { not: "deleted" } },
      },
      select: {
        goodLines: { select: { productId: true, salePrice: true, quantity: true, basePrice: true } },
        appointment: {
          select: {
            lines: {
              select: { cost: true, firstCost: true, amount: true, staffIdsJson: true, teamMemberIdsJson: true },
            },
            participants: { select: { altegioStaffId: true, teamMemberId: true } },
            goodLines: { select: { productId: true, staffIdsJson: true, teamMemberIdsJson: true } },
          },
        },
      },
    }),
  ]);

  const keyByTeamMember = new Map(
    members.map((m) => [m.id, staffKeyOf({ altegioStaffId: m.altegioStaffId, teamMemberId: m.id })]),
  );
  const masterByStaff = new Map<number, string>();
  const masterByMember = new Map<string, string>();
  for (const m of members) {
    if (!m.directMasterId) continue;
    masterByMember.set(m.id, m.directMasterId);
    if (m.altegioStaffId && m.altegioStaffId > 0) masterByStaff.set(m.altegioStaffId, m.directMasterId);
  }
  const masterOfKey = (key: string): string | undefined => {
    const ref = parseStaffKey(key);
    if (ref.altegioStaffId) return masterByStaff.get(ref.altegioStaffId);
    if (ref.teamMemberId) return masterByMember.get(ref.teamMemberId);
    return undefined;
  };

  const totals = new Map<string, KrescoMasterTotals>();
  const credit = (keys: string[], add: (row: KrescoMasterTotals) => void) => {
    const seen = new Set<string>();
    for (const key of keys) {
      const masterId = masterOfKey(key);
      if (!masterId || seen.has(masterId)) continue;
      seen.add(masterId);
      let row = totals.get(masterId);
      if (!row) {
        row = { servicesUah: 0, goodsUah: 0, discountUah: 0 };
        totals.set(masterId, row);
      }
      add(row);
    }
  };

  for (const checkout of checkouts) {
    const appointment = checkout.appointment;
    const participantKeys = [...new Set((appointment?.participants || []).map((p) => staffKeyOf(p)).filter(Boolean))];
    for (const line of appointment?.lines || []) {
      const explicit = lineStaffKeys(line, keyByTeamMember);
      const staff = explicit.length > 0 ? explicit : participantKeys;
      const cost = money(line.cost);
      const discount = Math.max(0, money((Number(line.firstCost) || 0) * (Number(line.amount) || 0) - cost));
      credit(staff, (row) => {
        row.servicesUah = money(row.servicesUah + cost);
        row.discountUah = money(row.discountUah + discount);
      });
    }
    const goodStaffByProduct = new Map<string, string[]>();
    for (const good of appointment?.goodLines || []) {
      const explicit = lineStaffKeys(good, keyByTeamMember);
      if (explicit.length > 0) goodStaffByProduct.set(good.productId, [...(goodStaffByProduct.get(good.productId) || []), ...explicit]);
    }
    for (const good of checkout.goodLines) {
      const amount = money((Number(good.salePrice) || 0) * (Number(good.quantity) || 0));
      // Знижка на товар — лише коли записано базову ціну (чеки Kresco)
      const discount =
        good.basePrice == null
          ? 0
          : Math.max(0, money(((Number(good.basePrice) || 0) - (Number(good.salePrice) || 0)) * (Number(good.quantity) || 0)));
      const listed = goodStaffByProduct.get(good.productId);
      credit(listed && listed.length > 0 ? listed : participantKeys, (row) => {
        row.goodsUah = money(row.goodsUah + amount);
        row.discountUah = money(row.discountUah + discount);
      });
    }
  }
  return totals;
}
