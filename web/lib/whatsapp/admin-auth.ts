// Доступ до WhatsApp-переписок в адмінці: розділ «Ліди» (або «Статистика») чи «Переписки».
// Адреси окремих збірок *.vercel.app — без логіну, як у решті адмінки.

import { getAuthContext, type AuthContext } from "@/lib/auth-rbac";
import { isPreviewDeploymentHost } from "@/lib/auth-preview";
import { DEFAULT_PERMISSIONS } from "@/lib/permissions-default";

export async function authorizeWhatsApp(req: Request, need: "view" | "edit"): Promise<AuthContext | null> {
  if (isPreviewDeploymentHost(req.headers.get("host") || "")) {
    return { type: "superadmin", userId: null, permissions: { ...DEFAULT_PERMISSIONS } };
  }
  const auth = await getAuthContext(req);
  if (!auth) return null;
  if (auth.type === "superadmin") return auth;
  const levels = [auth.permissions.leadsSection, auth.permissions.statsSection, auth.permissions.messagesSection];
  if (need === "edit") return levels.includes("edit") ? auth : null;
  return levels.some((l) => l === "view" || l === "edit") ? auth : null;
}

export function actorName(auth: AuthContext): string {
  return auth.type === "user" ? auth.login : "superadmin";
}
