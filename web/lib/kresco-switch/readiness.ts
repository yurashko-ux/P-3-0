// Список готовності до перемикання на Kresco (сторінка /admin/kresco-switch).
// Лише читання. Швидкі перевірки тут; порівняння доходів (№118) і карток Direct (№110) сторінка запускає сама.

import { prisma } from "@/lib/prisma";
import { altegioFetch } from "@/lib/altegio/client";
import { resolveJournalCompanyId } from "@/lib/journal/company-id";
import { ALTEGIO_DELETE_PENDING, ALTEGIO_MIRROR_PENDING } from "@/lib/journal/altegio-mirror";
import { alignDepositLedgerToAltegio } from "@/lib/deposits/align";
import { getKrescoModeState, type KrescoModeState } from "@/lib/kresco-mode";

export type ReadinessStatus = "ok" | "fail" | "warn";

export type ReadinessCheck = {
  key: string;
  title: string;
  status: ReadinessStatus;
  detail: string;
  /** Ручна позначка (ставить людина на сторінці). */
  manual?: boolean;
};

const MANUAL_KEY = "kresco_switch_checklist";

export type ManualChecklist = Record<string, { done: boolean; by: string; at: string }>;

export const MANUAL_ITEMS: Array<{ key: string; title: string }> = [
  { key: "warehouseStocktake", title: "Склад переоблікований, штрих-коди надруковано" },
  { key: "pilotRun", title: "Пробний прогін на тестовому клієнті пройдено" },
  { key: "adminsBriefed", title: "Адміністраторів попереджено: з моменту перемикання працюємо лише в журналі Kresco" },
];

export async function loadManualChecklist(): Promise<ManualChecklist> {
  const row = await prisma.appSetting.findUnique({ where: { key: MANUAL_KEY }, select: { value: true } });
  const value = row?.value;
  return value && typeof value === "object" && !Array.isArray(value) ? (value as ManualChecklist) : {};
}

export async function setManualChecklistItem(key: string, done: boolean, byName: string): Promise<ManualChecklist> {
  if (!MANUAL_ITEMS.some((item) => item.key === key)) throw new Error("Невідомий пункт списку");
  const current = await loadManualChecklist();
  const next: ManualChecklist = { ...current, [key]: { done, by: byName, at: new Date().toISOString() } };
  await prisma.appSetting.upsert({
    where: { key: MANUAL_KEY },
    create: { key: MANUAL_KEY, value: next, updatedByName: byName },
    update: { value: next, updatedByName: byName },
  });
  console.log(`[kresco-switch] Пункт «${key}» = ${done} (${byName})`);
  return next;
}

async function checkAltegioToken(): Promise<ReadinessCheck> {
  const title = "Токен Altegio дійсний (для дубля)";
  try {
    const companyId = resolveJournalCompanyId();
    // Записи вимагають токен користувача — саме він протухає («No user ID specified»).
    await altegioFetch(`/records/${companyId}?count=1&page=1`, {}, 1, 0, 15000);
    return { key: "altegioToken", title, status: "ok", detail: "Altegio відповідає" };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { key: "altegioToken", title, status: "fail", detail: message.slice(0, 200) };
  }
}

async function checkPendingMirrors(): Promise<ReadinessCheck> {
  const pendingWhere = {
    OR: [
      { status: "sync_error", syncError: { startsWith: ALTEGIO_MIRROR_PENDING } },
      { status: "deleted", syncError: { startsWith: ALTEGIO_DELETE_PENDING } },
    ],
  };
  const [appointments, checkouts, documents, ledger, warehouse] = await Promise.all([
    // Записи: дубль не пройшов, не видалено в Altegio, або проведено лише в Kresco
    // (позначка «не продубльовано» зі статусом synced — працівник без номера Altegio)
    prisma.salonAppointment.count({
      where: {
        OR: [
          ...pendingWhere.OR,
          { status: "synced", syncError: { startsWith: ALTEGIO_MIRROR_PENDING } },
        ],
      },
    }),
    prisma.salonCheckout.count({ where: { status: "sync_error", syncError: { startsWith: ALTEGIO_MIRROR_PENDING } } }),
    prisma.financeDocument.count({ where: { syncStatus: "error", status: { not: "void" } } }),
    prisma.clientDepositLedgerEntry.count({ where: { syncStatus: "sync_error" } }),
    // Склад: помилка запису в Altegio або документ, проведений лише в Kresco (позначка «не продубльовано»)
    prisma.warehouseDocument.count({
      where: {
        source: "kresco",
        OR: [{ status: "sync_error" }, { syncError: { startsWith: "Altegio: не продубльовано" } }],
      },
    }),
  ]);
  const total = appointments + checkouts + documents + ledger + warehouse;
  return {
    key: "pendingMirrors",
    title: "Немає непройдених дублів в Altegio",
    status: total === 0 ? "ok" : "fail",
    detail:
      total === 0
        ? "Записи, чеки, документи, завдатки й склад продубльовано"
        : `Записи: ${appointments}, чеки: ${checkouts}, документи: ${documents}, завдатки: ${ledger}, склад: ${warehouse}`,
  };
}

async function checkDeposits(): Promise<ReadinessCheck> {
  const title = "Реєстр завдатків дорівнює Altegio (№116)";
  try {
    const r = await alignDepositLedgerToAltegio({});
    if (r.snapshotStale) {
      return { key: "deposits", title, status: "fail", detail: `Знімок Altegio застарий (${r.snapshotAt || "немає"})` };
    }
    return {
      key: "deposits",
      title,
      status: r.diffCount === 0 ? "ok" : "fail",
      detail:
        r.diffCount === 0
          ? `Реєстр ${r.totalLedger} = Altegio ${r.totalAltegio}`
          : `Розбіжностей: ${r.diffCount} на ${r.diffSum} (реєстр ${r.totalLedger}, Altegio ${r.totalAltegio}). У день перемикання — №117.`,
    };
  } catch (err) {
    return { key: "deposits", title, status: "fail", detail: err instanceof Error ? err.message : String(err) };
  }
}

async function checkAltegioCreatedAfterSwitch(state: KrescoModeState): Promise<ReadinessCheck | null> {
  if (state.mode === "altegio" || !state.changedAt) return null;
  const count = await prisma.salonAppointment.count({
    where: { source: "altegio", createdAt: { gte: new Date(state.changedAt) }, status: { not: "deleted" } },
  });
  return {
    key: "altegioCreated",
    title: "Записи, створені прямо в Altegio після перемикання",
    status: count === 0 ? "ok" : "warn",
    detail: count === 0 ? "Немає" : `${count} — хтось працює в Altegio (або онлайн-запис)`,
  };
}

export async function buildReadiness() {
  const state = await getKrescoModeState();
  const [token, mirrors, deposits, manual, altegioCreated] = await Promise.all([
    checkAltegioToken(),
    checkPendingMirrors(),
    checkDeposits(),
    loadManualChecklist(),
    checkAltegioCreatedAfterSwitch(state),
  ]);
  const manualChecks: ReadinessCheck[] = MANUAL_ITEMS.map((item) => {
    const mark = manual[item.key];
    return {
      key: item.key,
      title: item.title,
      status: mark?.done ? "ok" : "fail",
      detail: mark?.done
        ? `Позначив ${mark.by}, ${new Date(mark.at).toLocaleString("uk-UA", { timeZone: "Europe/Kyiv" })}`
        : "Не позначено",
      manual: true,
    };
  });
  const checks = [token, mirrors, deposits, ...manualChecks];
  return {
    state,
    checks,
    monitor: altegioCreated ? [altegioCreated] : [],
    ready: checks.every((c) => c.status === "ok"),
  };
}
