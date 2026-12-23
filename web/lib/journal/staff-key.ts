// Ключ працівника журналу (клієнт і сервер, без БД).
// Наявні майстри: ключ = номер Altegio рядком ("2860168") — як і раніше, нічого не змінюється.
// Працівник Kresco без номера Altegio: ключ = "tm:<id працівника Kresco>".

export const TEAM_MEMBER_KEY_PREFIX = "tm:";

export type StaffRef = { altegioStaffId: number | null; teamMemberId: string | null };

/** Ключ працівника з рядка (запис, учасник, працівник штату). */
export function staffKeyOf(row: { altegioStaffId?: number | null; teamMemberId?: string | null }): string {
  const altegio = Number(row.altegioStaffId) || 0;
  if (altegio > 0) return String(altegio);
  const teamMemberId = String(row.teamMemberId || "").trim();
  return teamMemberId ? `${TEAM_MEMBER_KEY_PREFIX}${teamMemberId}` : "";
}

/** Розібрати ключ: номер Altegio або працівник Kresco. Невідоме — обидва null. */
export function parseStaffKey(key: unknown): StaffRef {
  const raw = String(key ?? "").trim();
  if (raw.startsWith(TEAM_MEMBER_KEY_PREFIX)) {
    const teamMemberId = raw.slice(TEAM_MEMBER_KEY_PREFIX.length).trim();
    return { altegioStaffId: null, teamMemberId: teamMemberId || null };
  }
  const n = Number(raw);
  if (/^\d+$/.test(raw) && n > 0) return { altegioStaffId: n, teamMemberId: null };
  return { altegioStaffId: null, teamMemberId: null };
}

/** Чи схоже на ключ працівника (номер Altegio > 0 або "tm:…"). */
export function isStaffKey(key: unknown): boolean {
  const ref = parseStaffKey(key);
  return Boolean(ref.altegioStaffId || ref.teamMemberId);
}

/** Масив ключів без дублів і порожніх. Приймає й старі числові номери. */
export function normalizeStaffKeys(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const item of raw) {
    const key = String(item ?? "").trim();
    if (isStaffKey(key) && !out.includes(key)) out.push(key);
  }
  return out;
}

/**
 * Ключі виконавців рядка послуги / товару: номери Altegio зі staffIdsJson
 * плюс працівники Kresco без номера Altegio з teamMemberIdsJson.
 * keyByTeamMember — ключ працівника штату за його id Kresco (для тих, хто має номер Altegio, ключ = номер).
 */
export function lineStaffKeys(
  line: { staffIdsJson?: string | null; teamMemberIdsJson?: string | null },
  keyByTeamMember?: Map<string, string>,
): string[] {
  const keys: string[] = [];
  const push = (key: string) => {
    if (key && !keys.includes(key)) keys.push(key);
  };
  for (const id of parseJsonArray(line.staffIdsJson)) {
    const n = Number(id);
    if (Number.isFinite(n) && n > 0) push(String(n));
  }
  for (const id of parseJsonArray(line.teamMemberIdsJson)) {
    const teamMemberId = String(id || "").trim();
    if (!teamMemberId) continue;
    const known = keyByTeamMember?.get(teamMemberId);
    // Працівник з номером Altegio уже є серед номерів; без номера — додаємо ключем Kresco
    if (known && !known.startsWith(TEAM_MEMBER_KEY_PREFIX)) continue;
    if (!known && keyByTeamMember) continue;
    push(known || `${TEAM_MEMBER_KEY_PREFIX}${teamMemberId}`);
  }
  return keys;
}

function parseJsonArray(raw: string | null | undefined): unknown[] {
  if (!raw || !String(raw).trim()) return [];
  try {
    const parsed = JSON.parse(String(raw));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}
