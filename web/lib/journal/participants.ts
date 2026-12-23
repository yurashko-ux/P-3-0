// Учасники візиту (1–5) і товари в записі.

import { prisma } from "@/lib/prisma";
import { listJournalStaff, hasAssignedPosition, findJournalStaffByKey, staffColumnsFromKeys } from "./staff";
import { isStaffKey, normalizeStaffKeys, staffKeyOf } from "./staff-key";

export type ParticipantInput = {
  /** Номер майстра Altegio (старий формат); новий — staffKey */
  altegioStaffId?: number | null;
  teamMemberId?: string | null;
  /** Ключ працівника: номер Altegio рядком або "tm:<id Kresco>" */
  staffKey?: string | null;
  staffName?: string | null;
  role?: string | null;
  isPrimary?: boolean;
};

export async function replaceAppointmentParticipants(
  appointmentId: string,
  participants: ParticipantInput[],
) {
  const cleaned = participants
    .map((p, i) => ({
      staffKey: participantStaffKey(p),
      altegioStaffId: 0,
      teamMemberId: null as string | null,
      staffName: p.staffName ? String(p.staffName) : null,
      role: p.role ? String(p.role) : "master",
      isPrimary: Boolean(p.isPrimary),
      sortOrder: i,
    }))
    .filter((p) => isStaffKey(p.staffKey))
    .slice(0, 5);

  if (cleaned.length === 0) {
    throw new Error("Додайте хоча б одного учасника візиту");
  }
  if (!cleaned.some((p) => p.isPrimary)) {
    cleaned[0].isPrimary = true;
  }
  // Лише один primary
  let seenPrimary = false;
  for (const p of cleaned) {
    if (p.isPrimary) {
      if (seenPrimary) p.isPrimary = false;
      else seenPrimary = true;
    }
  }

  const staff = await listJournalStaff({ withKrescoOnly: true });
  for (const p of cleaned) {
    const hit = findJournalStaffByKey(staff, p.staffKey);
    if (!hit || !hasAssignedPosition(hit)) {
      throw new Error(`Працівника ${p.staffKey} немає в штаті з посадою`);
    }
    p.altegioStaffId = hit.altegioStaffId || 0;
    p.teamMemberId = hit.teamMemberId || null;
    if (!p.staffName) p.staffName = hit.name;
    if (!p.role || p.role === "master") p.role = hit.positionKind;
  }

  await prisma.salonAppointmentParticipant.deleteMany({ where: { appointmentId } });
  await prisma.salonAppointmentParticipant.createMany({
    data: cleaned.map((p) => ({
      appointmentId,
      // Номер Altegio, якщо є (працівника Kresco підставить тригер); інакше — працівник Kresco
      altegioStaffId: p.altegioStaffId > 0 ? p.altegioStaffId : null,
      ...(p.altegioStaffId > 0 ? {} : { teamMemberId: p.teamMemberId }),
      staffName: p.staffName,
      role: p.role || "master",
      isPrimary: p.isPrimary,
      sortOrder: p.sortOrder,
    })),
  });

  const primary = cleaned.find((p) => p.isPrimary) || cleaned[0];
  return primary;
}

export type GoodLineInput = {
  productId: string;
  storageId: string;
  title?: string;
  quantity?: number;
  salePrice?: number;
  altegioGoodId?: number | null;
  /** Ключі продавців: номери Altegio або "tm:<id Kresco>" */
  staffIds?: Array<number | string>;
};

/** Ключ учасника з будь-якого формату вводу. */
export function participantStaffKey(p: ParticipantInput): string {
  const explicit = String(p.staffKey || "").trim();
  if (isStaffKey(explicit)) return explicit;
  return staffKeyOf({ altegioStaffId: Number(p.altegioStaffId) || 0, teamMemberId: p.teamMemberId || null });
}

export async function replaceAppointmentGoods(appointmentId: string, goods: GoodLineInput[]) {
  const rows: Array<{
    appointmentId: string;
    productId: string;
    storageId: string;
    title: string;
    quantity: number;
    salePrice: number;
    altegioGoodId: number | null;
    staffIdsJson: string | null;
    teamMemberIdsJson?: string;
  }> = [];
  const staffList = await listJournalStaff({ withKrescoOnly: true });

  for (const g of goods) {
    const productId = String(g.productId || "");
    const storageId = String(g.storageId || "");
    if (!productId || !storageId) continue;
    const product = await prisma.warehouseProduct.findUnique({ where: { id: productId } });
    if (!product || !product.isActive) throw new Error(`Товар не знайдено: ${productId}`);
    const storage = await prisma.warehouseStorage.findUnique({ where: { id: storageId } });
    if (!storage || !storage.isActive) throw new Error(`Склад не знайдено: ${storageId}`);
    const qty = Math.max(0.001, Number(g.quantity) || 1);
    const price = Math.max(0, Number(g.salePrice ?? product.salePrice) || 0);
    const staffKeys = normalizeStaffKeys(g.staffIds);
    if (staffKeys.length === 0) {
      throw new Error(`У товарі «${g.title || product.title}» має бути хоча б один виконавець`);
    }
    rows.push({
      appointmentId,
      productId,
      storageId,
      title: g.title || product.title,
      quantity: qty,
      salePrice: price,
      altegioGoodId: g.altegioGoodId != null ? Number(g.altegioGoodId) : product.altegioGoodId,
      ...staffColumnsFromKeys(staffKeys, staffList),
    });
  }

  await prisma.salonAppointmentGoodLine.deleteMany({ where: { appointmentId } });
  if (rows.length > 0) {
    await prisma.salonAppointmentGoodLine.createMany({ data: rows });
  }
  return rows;
}
