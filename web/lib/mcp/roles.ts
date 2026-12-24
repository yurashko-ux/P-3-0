// Ролі токенів доступу асистентів. Без серверних імпортів — файл використовує й адмінка.
// План: https://claude.ai/artifact/UdKKP4iKVH7hgvCDy2SsRp

export type McpRole = "owner" | "staff" | "salon_owner" | "master";

/** Право mcpAccess у посаді. Майстрам посада не потрібна: їхня роль — картка «майстер» у «Команді». */
export type McpAccess = "none" | "owner" | "staff" | "salon_owner";

export const MCP_ROLE_LABELS: Record<McpRole, string> = {
  owner: "Керівник",
  staff: "Адміністратор",
  salon_owner: "Власниця (агент аналітики)",
  master: "Майстер",
};

export const MCP_ROLE_SCOPES: Record<McpRole, string> = {
  owner: "Завдання всієї команди, звіти, журнал дій",
  staff: "Лише свої завдання і клієнтки з них",
  salon_owner: "Дані салону для аналітики, фінанси включно; клієнтки — без імен і телефонів",
  master: "Лише свій графік, свої показники, відгуки й дзвінки своїх клієнток",
};

export const MCP_ACCESS_OPTIONS: { id: McpAccess; label: string }[] = [
  { id: "none", label: "Немає доступу" },
  { id: "staff", label: MCP_ROLE_LABELS.staff },
  { id: "owner", label: MCP_ROLE_LABELS.owner },
  { id: "salon_owner", label: MCP_ROLE_LABELS.salon_owner },
];

export type McpLimits = {
  /** Викликів на хвилину на токен */
  callsPerMinute: number;
  /** Із них змін */
  writesPerMinute: number;
  /** Різних карток клієнток на добу; перевищення блокує токен. null — без межі */
  clientsPerDay: number | null;
  /** Рядків даних на добу; перевищення лише сповіщає керівника. null — без межі */
  rowsPerDayAlert: number | null;
};

export const MCP_ROLE_LIMITS: Record<McpRole, McpLimits> = {
  owner: { callsPerMinute: 60, writesPerMinute: 20, clientsPerDay: null, rowsPerDayAlert: null },
  staff: { callsPerMinute: 60, writesPerMinute: 20, clientsPerDay: 100, rowsPerDayAlert: null },
  salon_owner: { callsPerMinute: 120, writesPerMinute: 20, clientsPerDay: null, rowsPerDayAlert: 50_000 },
  master: { callsPerMinute: 60, writesPerMinute: 20, clientsPerDay: null, rowsPerDayAlert: null },
};

export const MCP_KEY_TTL_OPTIONS = [7, 30, 90] as const;
export const MCP_KEY_TTL_DEFAULT = 90;

export function parseMcpAccess(value: unknown): McpAccess {
  return value === "owner" || value === "staff" || value === "salon_owner" ? value : "none";
}

/** Читає mcpAccess із JSON посади. Немає ключа — немає доступу (на відміну від розділів). */
export function readMcpAccess(stored: unknown): McpAccess {
  if (stored && typeof stored === "object" && !Array.isArray(stored)) {
    return parseMcpAccess((stored as Record<string, unknown>).mcpAccess);
  }
  return "none";
}

export type McpKeyStatus = "active" | "expired" | "blocked" | "revoked" | "inactive";

export const MCP_KEY_STATUS_LABELS: Record<McpKeyStatus, string> = {
  active: "Діє",
  expired: "Строк вийшов",
  blocked: "Заблоковано",
  revoked: "Відкликано",
  inactive: "Не діє: людина або роль вимкнені",
};
