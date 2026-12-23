// web/lib/permissions-default.ts
// Default permissions для нової функції (всі edit = все доступно)

import type { Permissions, PermissionKey } from "./auth-rbac";

export const PERMISSION_CATEGORIES: { key: PermissionKey; label: string }[] = [
  { key: "finances", label: "Фінанси (кошти, оплати, суми)" },
  { key: "salesColumn", label: "Колонка Продажі" },
  { key: "actionsColumn", label: "Колонка Дії" },
  { key: "instCreateStatuses", label: "INST: створювати статуси" },
  { key: "callsListen", label: "Дзвінки: прослуховування" },
  { key: "statusesCreateSubsection", label: 'Розділ "+" Створювати статуси' },
  { key: "phoneOutgoingCalls", label: "Телефон: вихідні дзвінки" },
  { key: "statsSection", label: "Розділ Статистика" },
  { key: "leadsSourcesSection", label: "Розділ Джерела лідів" },
  { key: "leadsSection", label: "Розділ Ліди" },
  { key: "messagesSection", label: "Розділ Переписки" },
  { key: "inactiveBaseSection", label: "Розділ Клієнти" },
  { key: "oboymaSection", label: "Розділ Обойма" },
  { key: "mastersStatsSection", label: "Розділ Статистика майстрів" },
  { key: "financeReportSection", label: "Розділ Фінансовий звіт" },
  { key: "warehouseSection", label: "Розділ Склад" },
  { key: "warehouseWriteOff", label: "Склад: проводити списання" },
  { key: "warehouseDeleteDocs", label: "Склад: видаляти документи" },
  { key: "journalSection", label: "Розділ Журнал" },
  { key: "teamSection", label: "Розділ Команда" },
  { key: "teamPayouts", label: "Команда: вносити виплати, премії й утримання ЗП" },
  { key: "financeDocsSection", label: "Розділ Фінанси (документи)" },
  { key: "financeOperationsSection", label: "Розділ Операції лідів" },
  { key: "cashSection", label: "Розділ Каса" },
  { key: "bankSection", label: "Розділ Банк" },
  { key: "bankOneSection", label: "Розділ Банк 1" },
  { key: "paymentReconciliationSection", label: "Розділ Платежі (зведення)" },
  { key: "notionSection", label: "Розділ Notion" },
  { key: "photoReportsSection", label: "Розділ Фото-звіти" },
  { key: "campaignsSection", label: "Розділ Кампанії" },
  { key: "altegioSection", label: "Розділ Альтеджіо" },
  { key: "debugSection", label: "Розділ Тести" },
  { key: "accessSection", label: "Розділ Доступи" },
  { key: "dashboardSection", label: "Розділ Дашборд" },
  { key: "businessProcessesSection", label: "Розділ Бізнес-процеси" },
  { key: "telegramDailyReport", label: "Отримувати основний звіт в Telegram" },
];

export const DEFAULT_PERMISSIONS: Permissions = {
  finances: "edit",
  salesColumn: "edit",
  actionsColumn: "edit",
  instCreateStatuses: "edit",
  callsListen: "edit",
  statusesCreateSubsection: "edit",
  phoneOutgoingCalls: "edit",
  statsSection: "edit",
  leadsSourcesSection: "edit",
  leadsSection: "edit",
  messagesSection: "edit",
  inactiveBaseSection: "edit",
  oboymaSection: "edit",
  mastersStatsSection: "edit",
  financeReportSection: "edit",
  warehouseSection: "edit",
  warehouseWriteOff: "none",
  warehouseDeleteDocs: "none",
  journalSection: "edit",
  teamSection: "edit",
  teamPayouts: "edit",
  financeDocsSection: "edit",
  financeOperationsSection: "edit",
  cashSection: "edit",
  bankSection: "edit",
  bankOneSection: "edit",
  paymentReconciliationSection: "edit",
  notionSection: "edit",
  photoReportsSection: "edit",
  campaignsSection: "edit",
  altegioSection: "edit",
  debugSection: "edit",
  accessSection: "edit",
  dashboardSection: "edit",
  businessProcessesSection: "edit",
  telegramDailyReport: "none",
};

/** Злиття збережених permissions посади з дефолтами (як у getAuthContext). */
export function mergeFunctionPermissions(stored: unknown): Permissions {
  const permissions: Permissions = { ...DEFAULT_PERMISSIONS };
  if (stored && typeof stored === "object" && !Array.isArray(stored)) {
    const raw = stored as Record<string, unknown>;
    for (const { key } of PERMISSION_CATEGORIES) {
      const value = raw[key];
      if (value === "view" || value === "edit" || value === "none") {
        permissions[key] = value;
      }
    }
    if (!("leadsSection" in raw)) {
      permissions.leadsSection = "none";
    }
    if (!("messagesSection" in raw)) {
      permissions.messagesSection = "none";
    }
    if (!("dashboardSection" in raw)) {
      permissions.dashboardSection = "none";
    }
    if (!("businessProcessesSection" in raw)) {
      permissions.businessProcessesSection = "none";
    }
    if (!("teamPayouts" in raw)) {
      permissions.teamPayouts = permissions.teamSection ?? "edit";
    }
  }
  return permissions;
}

export function isPermissionChecked(
  permissions: Record<string, string | undefined>,
  key: PermissionKey,
): boolean {
  const value = permissions[key] ?? DEFAULT_PERMISSIONS[key] ?? "none";
  return value !== "none";
}
