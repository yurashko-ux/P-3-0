// Перемикач переходу з Altegio на Kresco (один на весь застосунок).
// altegio     — як зараз: адміністратор працює в Altegio, Kresco підтягує дані.
// kresco      — етап 1: Kresco головний, документи створюються в Kresco і дублюються в Altegio.
// kresco_only — етап 2: Altegio відключено (без дубля, імпорту, вебхуків). Ще не готовий — увімкнути не можна.
// Доки перемикач не переведено, нові механізми переходу нічого не змінюють.
// План: web/docs/kresco-cutover-plan.md

import { prisma } from "@/lib/prisma";

export type KrescoMode = "altegio" | "kresco" | "kresco_only";

export const KRESCO_MODES: KrescoMode[] = ["altegio", "kresco", "kresco_only"];

export const KRESCO_MODE_LABELS: Record<KrescoMode, string> = {
  altegio: "Altegio головний (як зараз)",
  kresco: "Kresco головний, дубль в Altegio",
  kresco_only: "Лише Kresco, Altegio відключено",
};

/** Стани, які вже можна вмикати. kresco_only з'явиться після етапу 2. */
export const KRESCO_MODES_AVAILABLE: KrescoMode[] = ["altegio", "kresco"];

export type KrescoModeChange = { mode: KrescoMode; by: string; at: string; note?: string | null };

export type KrescoModeState = {
  mode: KrescoMode;
  changedAt: string | null;
  changedBy: string | null;
  history: KrescoModeChange[];
};

const KEY = "kresco_mode";
const CACHE_MS = 30_000;
const HISTORY_LIMIT = 30;
let cached: { mode: KrescoMode; at: number } | null = null;

function parseMode(value: unknown): KrescoMode {
  return value === "kresco" || value === "kresco_only" ? value : "altegio";
}

export async function getKrescoModeState(): Promise<KrescoModeState> {
  const row = await prisma.appSetting.findUnique({
    where: { key: KEY },
    select: { value: true, updatedAt: true, updatedByName: true },
  });
  const value = (row?.value ?? {}) as { mode?: string; changedAt?: string; history?: KrescoModeChange[] };
  return {
    mode: parseMode(value.mode),
    changedAt: value.changedAt ?? row?.updatedAt?.toISOString() ?? null,
    changedBy: row?.updatedByName ?? null,
    history: Array.isArray(value.history) ? value.history : [],
  };
}

export async function getKrescoMode(): Promise<KrescoMode> {
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.mode;
  try {
    const row = await prisma.appSetting.findUnique({ where: { key: KEY }, select: { value: true } });
    const mode = parseMode((row?.value as { mode?: string } | null)?.mode);
    cached = { mode, at: Date.now() };
    return mode;
  } catch (err) {
    // Не змогли прочитати — лишаємось у поточному режимі (Altegio головний).
    console.error("[kresco-mode] Не вдалося прочитати режим, вважаємо altegio:", err);
    return "altegio";
  }
}

/** Kresco головний (етап 1 або 2): операції створюються в Kresco. */
export async function isKrescoMaster(): Promise<boolean> {
  return (await getKrescoMode()) !== "altegio";
}

export async function setKrescoMode(mode: KrescoMode, byName: string, note?: string | null): Promise<KrescoModeState> {
  if (!KRESCO_MODES_AVAILABLE.includes(mode)) {
    throw new Error(`Режим «${KRESCO_MODE_LABELS[mode]}» ще не готовий`);
  }
  const current = await getKrescoModeState();
  const changedAt = new Date().toISOString();
  const history = [{ mode, by: byName, at: changedAt, note: note || null }, ...current.history].slice(0, HISTORY_LIMIT);
  const value = { mode, changedAt, history };
  await prisma.appSetting.upsert({
    where: { key: KEY },
    create: { key: KEY, value, updatedByName: byName },
    update: { value, updatedByName: byName },
  });
  cached = { mode, at: Date.now() };
  console.log(`[kresco-mode] Режим переходу: ${current.mode} → ${mode} (${byName})${note ? ` — ${note}` : ""}`);
  return { mode, changedAt, changedBy: byName, history };
}
