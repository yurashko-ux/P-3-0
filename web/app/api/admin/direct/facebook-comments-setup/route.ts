// Коментарі й повідомлення Facebook: GET — лише подивитись дозволи й підписку, POST — додати події до наявних.
// Токени у відповідь і в логи не потрапляють.

import { NextRequest, NextResponse } from "next/server";
import { getAuthContext } from "@/lib/auth-rbac";
import { isPreviewDeploymentHost } from "@/lib/auth-preview";
import {
  graphCall,
  graphCallFailed,
  facebookAppSecret,
  instagramWebhookVerifyToken,
  loadInstagramPageToken,
  readSubscribedFields,
} from "@/lib/instagram-webhook";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 30;

const CALLBACK_URL = "https://p-3-0.vercel.app/api/facebook/webhook";
const NEEDED = ["pages_show_list", "pages_manage_metadata", "pages_read_engagement", "pages_read_user_content", "pages_messaging"];
/** feed — коментарі, решта — Messenger: вхідні, відповіді салону, перехід з реклами. */
const FIELDS = ["feed", "messages", "message_echoes", "messaging_referrals"];

async function handle(req: NextRequest, subscribe: boolean) {
  const auth = await getAuthContext(req);
  const level = auth && auth.type !== "superadmin" ? auth.permissions.debugSection : null;
  const allowed =
    isPreviewDeploymentHost(req.headers.get("host") || "") ||
    auth?.type === "superadmin" ||
    level === "edit" ||
    (!subscribe && level === "view");
  if (!allowed) return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });

  // Окремий ключ для Facebook, щоб не замінювати той, на якому тримається Direct.
  const userToken = (process.env.FACEBOOK_ACCESS_TOKEN || process.env.INSTAGRAM_ACCESS_TOKEN || "").trim();
  const pageId = (process.env.INSTAGRAM_PAGE_ID || "").trim();
  if (!userToken || !pageId) {
    return NextResponse.json({ ok: false, error: "На сервері немає FACEBOOK_ACCESS_TOKEN / INSTAGRAM_ACCESS_TOKEN або INSTAGRAM_PAGE_ID." });
  }

  const permissions = await graphCall("me/permissions", userToken, {});
  const granted =
    !graphCallFailed(permissions) && Array.isArray(permissions.data.data)
      ? (permissions.data.data as Array<{ permission?: string; status?: string }>)
          .filter((row) => row.status === "granted" && row.permission)
          .map((row) => String(row.permission))
      : null;
  const base = {
    callbackUrl: CALLBACK_URL,
    verifyToken: instagramWebhookVerifyToken(),
    signatureCheck: Boolean(facebookAppSecret()),
    granted,
    missing: granted ? NEEDED.filter((name) => !granted.includes(name)) : null,
  };

  const loaded = await loadInstagramPageToken(userToken, pageId);
  if (graphCallFailed(loaded)) return NextResponse.json({ ok: false, ...base, error: loaded.message });

  const before = await readSubscribedFields(pageId, loaded.pageToken, userToken);
  if (graphCallFailed(before)) {
    return NextResponse.json({
      ok: false,
      ...base,
      error: `Поточну підписку сторінки прочитати не вдалося, тому нічого не змінено. ${before.message}`,
    });
  }
  if (!subscribe || FIELDS.every((field) => before.fields.includes(field))) {
    return NextResponse.json({ ok: true, ...base, subscribedFields: before.fields, changed: false });
  }

  // Meta не пише, чи POST замінює список, тому завжди надсилаємо наявні поля разом із новими.
  const posted = await graphCall(
    `${pageId}/subscribed_apps`,
    loaded.pageToken,
    { subscribed_fields: [...new Set([...before.fields, ...FIELDS])].join(",") },
    "POST",
  );
  if (graphCallFailed(posted)) return NextResponse.json({ ok: false, ...base, error: posted.message });
  const after = await readSubscribedFields(pageId, loaded.pageToken, userToken);
  const fields = graphCallFailed(after) ? [] : after.fields;
  const lost = before.fields.filter((field) => !fields.includes(field));
  const problem = graphCallFailed(after)
    ? `Підписку надіслано, але перевірити її не вдалося. ${after.message}`
    : lost.length
      ? `Після підписки зникли поля: ${lost.join(", ")}`
      : FIELDS.every((field) => fields.includes(field))
        ? null
        : `Meta прийняла запит, але в підписці немає: ${FIELDS.filter((field) => !fields.includes(field)).join(", ")}`;
  console.log("[facebook-comments-setup] Сторінку підписано", { before: before.fields, after: fields });
  return NextResponse.json({
    ok: !problem,
    ...base,
    subscribedFields: fields,
    changed: true,
    ...(problem ? { error: problem } : {}),
  });
}

export async function GET(req: NextRequest) {
  return handle(req, false);
}

export async function POST(req: NextRequest) {
  return handle(req, true);
}
