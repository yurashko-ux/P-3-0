// Перемикач переходу з Altegio на Kresco (один на весь застосунок).
// altegio — як зараз: адміністратор працює в Altegio, Kresco підтягує дані.
// kresco  — Kresco головний: документи створюються в Kresco і дублюються в Altegio.
// Доки перемикач не переведено, нові механізми переходу нічого не змінюють.

import { prisma } from "@/lib/prisma";

export type KrescoMode = "altegio" | "kresco";

const KEY = "kresco_mode";
const CACHE_MS = 30_000;
let cached: { mode: KrescoMode; at: number } | null = null;

export async function getKrescoMode(): Promise<KrescoMode> {
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.mode;
  try {
    const row = await prisma.appSetting.findUnique({ where: { key: KEY }, select: { value: true } });
    const value = (row?.value as { mode?: string } | null)?.mode;
    const mode: KrescoMode = value === "kresco" ? "kresco" : "altegio";
    cached = { mode, at: Date.now() };
    return mode;
  } catch (err) {
    // Не змогли прочитати — лишаємось у поточному режимі (Altegio головний).
    console.error("[kresco-mode] Не вдалося прочитати режим, вважаємо altegio:", err);
    return "altegio";
  }
}

export async function isKrescoMaster(): Promise<boolean> {
  return (await getKrescoMode()) === "kresco";
}

export async function setKrescoMode(mode: KrescoMode, byName: string): Promise<void> {
  await prisma.appSetting.upsert({
    where: { key: KEY },
    create: { key: KEY, value: { mode }, updatedByName: byName },
    update: { value: { mode }, updatedByName: byName },
  });
  cached = { mode, at: Date.now() };
  console.log(`[kresco-mode] Режим переходу: ${mode} (${byName})`);
}
