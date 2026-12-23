// Фінансова операція: один вхідний платіж і зріз ланцюжка на момент збереження.
// Картка клієнта далі може змінитись — цей рядок не перераховується.

import type { AuthContext } from "@/lib/auth-rbac";
import { lineStaffKeys, parseStaffKey, staffKeyOf } from "@/lib/journal/staff-key";
import { prisma } from "@/lib/prisma";

export const FINANCE_OPERATION_METHODS = ["cash", "card", "deposit"] as const;
export type FinanceOperationMethod = (typeof FINANCE_OPERATION_METHODS)[number];

export const FINANCE_OPERATION_METHOD_LABELS: Record<FinanceOperationMethod, string> = {
  cash: "Каса",
  card: "Картка",
  deposit: "Завдаток",
};

const AGENCY_LABELS: Record<string, string> = {
  agency_1: "Агенція 2 (зірочка)",
  agency_2: "Агенція 1 (серце)",
  organic: "Органіка",
};

export function leadAgencyLabel(value: string | null | undefined): string {
  if (!value) return "Без мітки";
  return AGENCY_LABELS[value] || value;
}

function money(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function isMethod(value: string): value is FinanceOperationMethod {
  return (FINANCE_OPERATION_METHODS as readonly string[]).includes(value);
}

function actorOf(auth: AuthContext): { userId: string | null; name: string } {
  if (auth.type === "user") {
    return { userId: auth.userId, name: String(auth.userName || auth.login || "Користувач").trim() };
  }
  return { userId: null, name: "Адміністратор" };
}

export type OperationLineSnapshot = {
  title: string;
  amount: number;
  staffName: string | null;
  altegioStaffId: number | null;
  /** Працівник лише в Kresco (немає номера Altegio) */
  teamMemberId?: string | null;
  sortOrder: number;
};

export type OperationPreview = {
  appointmentId: string;
  kyivDay: string;
  clientName: string;
  clientInstagram: string | null;
  directClientId: string | null;
  suggestedAmount: number;
  leadAgency: string | null;
  leadAgencyLabel: string;
  consultationAt: string | null;
  consultationMasterId: string | null;
  consultationMasterName: string | null;
  lines: OperationLineSnapshot[];
};

const clientCardSelect = {
  id: true,
  firstName: true,
  lastName: true,
  instagramUsername: true,
  leadAgency: true,
  consultationBookingDate: true,
  consultationMasterId: true,
  consultationMasterName: true,
} as const;

type ClientCard = {
  id: string;
  firstName: string | null;
  lastName: string | null;
  instagramUsername: string;
  leadAgency: string | null;
  consultationBookingDate: Date | null;
  consultationMasterId: string | null;
  consultationMasterName: string | null;
};

function clientLabel(clientName: string | null, client: Pick<ClientCard, "firstName" | "lastName" | "instagramUsername"> | null): string {
  const fromCard = [client?.lastName, client?.firstName].filter(Boolean).join(" ").trim();
  const instagram = client?.instagramUsername?.replace(/^@/, "").trim();
  return clientName?.trim() || fromCard || (instagram ? `@${instagram}` : "") || "Без імені";
}

function instagramOf(client: Pick<ClientCard, "instagramUsername"> | null): string | null {
  const value = client?.instagramUsername?.replace(/^@/, "").trim();
  return value || null;
}

export async function previewFinanceOperation(appointmentId: string): Promise<OperationPreview> {
  const appointment = await prisma.salonAppointment.findUnique({
    where: { id: appointmentId },
    include: {
      lines: { orderBy: { id: "asc" } },
      participants: { orderBy: { sortOrder: "asc" } },
      directClient: { select: clientCardSelect },
    },
  });
  if (!appointment || appointment.status === "deleted") {
    throw new Error("Запис не знайдено");
  }

  // Ключ працівника: номер Altegio рядком або "tm:<id Kresco>"
  const nameByStaff = new Map<string, string>();
  for (const participant of appointment.participants) {
    const key = staffKeyOf(participant);
    if (key && participant.staffName) nameByStaff.set(key, participant.staffName);
  }
  const participantIds = appointment.participants.map((p) => staffKeyOf(p)).filter(Boolean);
  const teamRows = await prisma.teamMember.findMany({ select: { id: true, altegioStaffId: true } });
  const keyByTeamMember = new Map(
    teamRows.map((t) => [t.id, staffKeyOf({ altegioStaffId: t.altegioStaffId, teamMemberId: t.id })]),
  );

  const lines: OperationLineSnapshot[] = [];
  let sortOrder = 0;
  let suggested = 0;
  for (const line of appointment.lines) {
    const amount = money(line.cost);
    suggested = money(suggested + amount);
    const explicit = lineStaffKeys(line, keyByTeamMember);
    const staffIds = explicit.length > 0 ? explicit : participantIds;
    const unique = [...new Set(staffIds.filter(Boolean))];
    if (unique.length === 0) {
      lines.push({
        title: line.title || "Послуга",
        amount,
        staffName: appointment.staffName,
        altegioStaffId: appointment.altegioStaffId,
        sortOrder: sortOrder++,
      });
      continue;
    }
    for (const staffId of unique) {
      const ref = parseStaffKey(staffId);
      lines.push({
        title: line.title || "Послуга",
        amount,
        staffName: nameByStaff.get(staffId) || null,
        altegioStaffId: ref.altegioStaffId,
        ...(ref.teamMemberId ? { teamMemberId: ref.teamMemberId } : {}),
        sortOrder: sortOrder++,
      });
    }
  }

  let client: ClientCard | null = appointment.directClient;
  if (!client && appointment.altegioClientId && appointment.altegioClientId > 0) {
    client = await prisma.directClient.findFirst({
      where: { altegioClientId: appointment.altegioClientId },
      select: clientCardSelect,
    });
    if (client) {
      console.log(
        `[finance/operations] Клієнта запису ${appointment.id} знайдено за altegioClientId=${appointment.altegioClientId} → ${client.id}`,
      );
    }
  }
  const agency = client?.leadAgency?.trim() || null;
  return {
    appointmentId: appointment.id,
    kyivDay: appointment.kyivDay,
    clientName: clientLabel(appointment.clientName, client),
    clientInstagram: instagramOf(client),
    directClientId: client?.id || null,
    suggestedAmount: suggested,
    leadAgency: agency,
    leadAgencyLabel: leadAgencyLabel(agency),
    consultationAt: client?.consultationBookingDate ? client.consultationBookingDate.toISOString() : null,
    consultationMasterId: client?.consultationMasterId || null,
    consultationMasterName: client?.consultationMasterName || null,
    lines,
  };
}

export async function createFinanceOperation(
  auth: AuthContext,
  input: { appointmentId: string; amount: number; method: string; kyivDay: string },
) {
  const method = String(input.method || "").trim();
  if (!isMethod(method)) throw new Error("Спосіб: каса, картка або завдаток");
  const kyivDay = String(input.kyivDay || "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(kyivDay)) throw new Error("День має бути YYYY-MM-DD");
  const amount = money(Number(input.amount));
  if (!(amount > 0)) throw new Error("Вкажіть суму платежу");

  const preview = await previewFinanceOperation(input.appointmentId);
  if (!preview.directClientId) {
    throw new Error("Запис без клієнта Direct. Платіж має бути привʼязаний до того, хто платив.");
  }
  const actor = actorOf(auth);
  const created = await prisma.financeOperation.create({
    data: {
      kyivDay,
      amount,
      method,
      appointmentId: preview.appointmentId,
      directClientId: preview.directClientId,
      clientName: preview.clientName,
      clientInstagram: preview.clientInstagram,
      leadAgency: preview.leadAgency,
      consultationAt: preview.consultationAt ? new Date(preview.consultationAt) : null,
      consultationMasterId: preview.consultationMasterId,
      consultationMasterName: preview.consultationMasterName,
      createdByUserId: actor.userId,
      createdByName: actor.name,
      lines: {
        create: preview.lines.map((line) => ({
          title: line.title,
          amount: line.amount,
          staffName: line.staffName,
          altegioStaffId: line.altegioStaffId,
          ...(line.teamMemberId ? { teamMemberId: line.teamMemberId } : {}),
          sortOrder: line.sortOrder,
        })),
      },
    },
    include: { lines: { orderBy: { sortOrder: "asc" } } },
  });
  console.log(
    `[finance/operations] Платіж ${created.id} ${amount} ₴ ${method} запис=${preview.appointmentId} клієнт=${preview.directClientId} @${preview.clientInstagram || "—"} агенція=${preview.leadAgency || "—"} ким=${actor.name}`,
  );
  return created;
}

export async function listFinanceOperations(limit = 100) {
  const take = Math.min(Math.max(limit, 1), 200);
  return prisma.financeOperation.findMany({
    orderBy: [{ kyivDay: "desc" }, { createdAt: "desc" }],
    take,
    include: { lines: { orderBy: { sortOrder: "asc" } } },
  });
}

export async function searchAppointmentsForOperation(query: string) {
  const q = query.trim();
  const day = /^\d{4}-\d{2}-\d{2}$/.test(q) ? q : null;
  const rows = await prisma.salonAppointment.findMany({
    where: {
      status: { not: "deleted" },
      ...(q
        ? {
            OR: [
              ...(day ? [{ kyivDay: day }] : []),
              { clientName: { contains: q, mode: "insensitive" } },
              { staffName: { contains: q, mode: "insensitive" } },
              {
                directClient: {
                  OR: [
                    { instagramUsername: { contains: q, mode: "insensitive" } },
                    { firstName: { contains: q, mode: "insensitive" } },
                    { lastName: { contains: q, mode: "insensitive" } },
                  ],
                },
              },
            ],
          }
        : {}),
    },
    orderBy: [{ kyivDay: "desc" }, { datetime: "desc" }],
    take: 20,
    select: {
      id: true,
      kyivDay: true,
      clientName: true,
      staffName: true,
      directClient: { select: { firstName: true, lastName: true, instagramUsername: true } },
    },
  });
  return rows.map((row) => ({
    id: row.id,
    kyivDay: row.kyivDay,
    clientName: clientLabel(row.clientName, row.directClient),
    clientInstagram: instagramOf(row.directClient),
    staffName: row.staffName,
  }));
}
