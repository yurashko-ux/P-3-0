// Штат журналу: актуальні працівники філії Altegio (не Direct-майстри).
// Те саме вікно, що https://app.alteg.io/settings/sidebar/staff/{companyId}?fired=0&deleted=0

import { altegioFetch } from "@/lib/altegio/client";
import { prisma } from "@/lib/prisma";
import { resolveJournalCompanyId } from "./company-id";
import { getKrescoMode } from "@/lib/kresco-mode";
import { parseStaffKey, TEAM_MEMBER_KEY_PREFIX } from "./staff-key";

export type JournalStaffKind = "master" | "assistant" | "admin" | "other";

export type JournalStaff = {
  /** Ключ працівника: номер Altegio рядком або "tm:<id Kresco>" (див. staff-key.ts) */
  id: string;
  name: string;
  /** Номер майстра Altegio; 0 — працівник лише в Kresco */
  altegioStaffId: number;
  positionTitle: string;
  positionKind: JournalStaffKind;
  avatarUrl?: string | null;
  teamMemberId?: string;
};

const KIND_ORDER: Record<JournalStaffKind, number> = {
  master: 0,
  assistant: 1,
  admin: 2,
  other: 3,
};

function unwrapList(raw: unknown): any[] {
  if (Array.isArray(raw)) return raw;
  if (!raw || typeof raw !== "object") return [];
  const obj = raw as Record<string, unknown>;
  if (Array.isArray(obj.data)) return obj.data;
  const inner = obj.data;
  if (inner && typeof inner === "object") {
    if (Array.isArray((inner as any).staff)) return (inner as any).staff;
    if (Array.isArray((inner as any).data)) return (inner as any).data;
  }
  if (Array.isArray((obj as any).staff)) return (obj as any).staff;
  return [];
}

function isTruthyFlag(value: unknown): boolean {
  return value === true || value === 1 || value === "1";
}

function positionTitleOf(item: any): string {
  const pos = item?.position;
  const title =
    (typeof pos === "object" && pos
      ? pos.title || pos.name || pos.specialization
      : null) ||
    item?.position_title ||
    item?.specialization ||
    item?.position_name ||
    "";
  return String(title || "").trim();
}

export function classifyStaffPosition(title: string): JournalStaffKind {
  const t = String(title || "").toLowerCase();
  if (/майстер|мастер|master/.test(t)) return "master";
  if (/асист|ассист|assist/.test(t)) return "assistant";
  if (/адмін|админ|admin/.test(t)) return "admin";
  return "other";
}

/** Є посада салону (не «без посади», не власник). */
export function hasAssignedPosition(row: JournalStaff): boolean {
  if (row.positionKind === "other") return false;
  const t = String(row.positionTitle || "").trim().toLowerCase();
  if (!t || t === "без посади") return false;
  if (/власник|owner/.test(t)) return false;
  return true;
}

export function isCalendarMaster(row: JournalStaff): boolean {
  return row.positionKind === "master";
}

/** Колонки денного журналу як у Altegio: майстри + адміністратор. */
export function isCalendarColumn(row: JournalStaff): boolean {
  return row.positionKind === "master" || row.positionKind === "admin";
}

function isCurrentEmployee(item: any): boolean {
  if (isTruthyFlag(item?.fired) || isTruthyFlag(item?.is_fired) || isTruthyFlag(item?.dismissed)) {
    return false;
  }
  if (isTruthyFlag(item?.deleted) || isTruthyFlag(item?.is_deleted)) {
    return false;
  }
  return true;
}

function mapStaff(item: any, positions: Map<number, string>): JournalStaff | null {
  const id = Number(item?.id ?? item?.staff_id ?? 0);
  const name = String(
    item?.name ||
      item?.title ||
      item?.display_name ||
      [item?.last_name, item?.first_name].filter(Boolean).join(" ") ||
      "",
  ).trim();
  if (!(id > 0) || !name) return null;
  const positionId = Number(item?.position_id ?? item?.position?.id ?? 0);
  const positionTitle = positionTitleOf(item) || (positionId > 0 ? positions.get(positionId) : "") || "";
  return {
    id: String(id),
    name,
    altegioStaffId: id,
    positionTitle: positionTitle || "без посади",
    positionKind: classifyStaffPosition(positionTitle),
    avatarUrl: staffAvatarUrl(item),
  };
}

function staffAvatarUrl(item: any): string | null {
  const raw = item?.avatar_big || item?.avatar || item?.image_url || item?.photo || item?.image;
  if (typeof raw === "string" && /^https?:\/\//i.test(raw)) return raw;
  if (raw && typeof raw === "object") {
    const nested = raw.url || raw.big || raw.origin;
    if (typeof nested === "string" && /^https?:\/\//i.test(nested)) return nested;
  }
  return null;
}

async function listPositions(companyId: number): Promise<Map<number, string>> {
  const map = new Map<number, string>();
  for (const path of [`/positions/${companyId}`, `/company/${companyId}/positions`]) {
    try {
      const raw = await altegioFetch<unknown>(path);
      const list = unwrapList(raw);
      for (const item of list) {
        const id = Number(item?.id ?? 0);
        const title = String(item?.title ?? item?.name ?? "").trim();
        if (id > 0 && title) map.set(id, title);
      }
      if (map.size > 0) {
        console.log(`[journal/staff] Посади Altegio: ${map.size} (${path})`);
        return map;
      }
    } catch (err) {
      console.warn(`[journal/staff] Не вдалося прочитати посади ${path}:`, err instanceof Error ? err.message : err);
    }
  }
  return map;
}

export async function listJournalStaffFromAltegio(): Promise<JournalStaff[]> {
  const companyId = resolveJournalCompanyId();
  const positions = await listPositions(companyId);
  const paths = [
    `/staff/${companyId}`,
    `/company/${companyId}/staff`,
    `/staff/${companyId}?fired=0`,
  ];
  for (const path of paths) {
    try {
      const raw = await altegioFetch<unknown>(path);
      const list = unwrapList(raw);
      const rows = list
        .filter(isCurrentEmployee)
        .map((item) => mapStaff(item, positions))
        .filter((row): row is JournalStaff => Boolean(row));
      if (rows.length > 0) {
        const apiOrder = new Map(rows.map((row, index) => [row.altegioStaffId, index]));
        rows.sort((a, b) => {
          const kind = KIND_ORDER[a.positionKind] - KIND_ORDER[b.positionKind];
          if (kind !== 0) return kind;
          return (apiOrder.get(a.altegioStaffId) || 0) - (apiOrder.get(b.altegioStaffId) || 0);
        });
        console.log(
          `[journal/staff] Працівники Altegio: ${rows.length} (${path}) ` +
            rows.map((s) => `${s.name} [${s.positionTitle}]`).join(", "),
        );
        return rows;
      }
      if (raw && typeof raw === "object") {
        console.warn(`[journal/staff] Порожній штат ${path}, keys=${Object.keys(raw as object).join(",")}`);
      }
    } catch (err) {
      console.warn(`[journal/staff] Не вдалося прочитати ${path}:`, err instanceof Error ? err.message : err);
    }
  }
  throw new Error("Altegio не повернув штат філії. Перевірте права GET /staff/{companyId}.");
}

const TEAM_ROLE_POSITIONS: Partial<Record<string, { kind: JournalStaffKind; title: string }>> = {
  master: { kind: "master", title: "Майстер" },
  assistant: { kind: "assistant", title: "Асистент" },
  admin: { kind: "admin", title: "Адміністратор" },
};

/**
 * Штат журналу з карток Команди. Altegio — лише якщо Команда порожня.
 * withKrescoOnly: після перемикання (Kresco головний) додати працівників без номера Altegio
 * (ключ "tm:<id>"). До перемикання їх немає — журнал як зараз. Поки лише журнал і форма запису.
 */
export async function listJournalStaff(opts: { withKrescoOnly?: boolean } = {}): Promise<JournalStaff[]> {
  const withKrescoOnly = Boolean(opts.withKrescoOnly) && (await getKrescoMode()) !== "altegio";
  const rows = await listJournalStaffFromTeam(withKrescoOnly);
  if (rows.length > 0) return rows;
  console.warn("[journal/staff] У Команді немає людей з роллю — штат з Altegio");
  return listJournalStaffFromAltegio();
}

async function listJournalStaffFromTeam(withKrescoOnly = false): Promise<JournalStaff[]> {
  const members = await prisma.teamMember.findMany({
    where: { isActive: true, hiddenAt: null, ...(withKrescoOnly ? {} : { altegioStaffId: { not: null } }) },
    orderBy: [{ order: "asc" }, { name: "asc" }],
  });
  const rows: JournalStaff[] = [];
  for (const member of members) {
    const position = TEAM_ROLE_POSITIONS[member.salonRole];
    if (!position) continue;
    const altegioStaffId = Number(member.altegioStaffId) || 0;
    rows.push({
      id: altegioStaffId > 0 ? String(altegioStaffId) : `${TEAM_MEMBER_KEY_PREFIX}${member.id}`,
      name: member.name,
      altegioStaffId,
      positionTitle: position.title,
      positionKind: position.kind,
      teamMemberId: member.id,
    });
  }
  return rows.sort((a, b) => KIND_ORDER[a.positionKind] - KIND_ORDER[b.positionKind]);
}

/** Працівник штату за ключем (номер Altegio або "tm:<id Kresco>"). */
export function findJournalStaffByKey(staffList: JournalStaff[], key: unknown): JournalStaff | undefined {
  const ref = parseStaffKey(key);
  if (ref.altegioStaffId) return staffList.find((s) => s.altegioStaffId === ref.altegioStaffId);
  if (ref.teamMemberId) return staffList.find((s) => s.teamMemberId === ref.teamMemberId);
  return undefined;
}

/**
 * Колонки виконавців рядка за ключами: staffIdsJson — номери Altegio (як і раніше),
 * teamMemberIdsJson — лише якщо серед ключів є працівник без номера Altegio (інакше заповнить тригер БД).
 */
export function staffColumnsFromKeys(
  keys: string[],
  staffList: JournalStaff[],
): { staffIdsJson: string | null; teamMemberIdsJson?: string } {
  const altegioIds: number[] = [];
  const teamMemberIds: string[] = [];
  let hasKrescoOnly = false;
  for (const key of keys) {
    const ref = parseStaffKey(key);
    const staff = findJournalStaffByKey(staffList, key);
    const altegio = ref.altegioStaffId || (staff?.altegioStaffId ?? 0);
    if (altegio > 0) {
      if (!altegioIds.includes(altegio)) altegioIds.push(altegio);
    } else if (ref.teamMemberId) {
      hasKrescoOnly = true;
    }
    const teamMemberId = ref.teamMemberId || staff?.teamMemberId || null;
    if (teamMemberId && !teamMemberIds.includes(teamMemberId)) teamMemberIds.push(teamMemberId);
  }
  const staffIdsJson = altegioIds.length > 0 ? JSON.stringify(altegioIds) : null;
  return hasKrescoOnly ? { staffIdsJson, teamMemberIdsJson: JSON.stringify(teamMemberIds) } : { staffIdsJson };
}
