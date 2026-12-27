// Підпис сторінки на вебхуки Direct і дані, які треба вставити в застосунок Kresco.
// Токен сторінки у відповідь не потрапляє.

import { NextRequest, NextResponse } from "next/server";
import { getAuthContext } from "@/lib/auth-rbac";
import { isPreviewDeploymentHost } from "@/lib/auth-preview";
import {
  GRAPH,
  INSTAGRAM_GRAPH,
  INSTAGRAM_WEBHOOK_URL,
  graphCall,
  graphCallFailed,
  instagramAppSecret,
  instagramWebhookVerifyToken,
  loadInstagramPageToken,
  readSubscribedFields,
} from "@/lib/instagram-webhook";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 30;

function isAuthorized(
  req: NextRequest,
  auth: Awaited<ReturnType<typeof getAuthContext>>,
): boolean {
  const host = req.headers.get("host") || "";
  if (isPreviewDeploymentHost(host)) return true;
  if (!auth) return false;
  if (auth.type === "superadmin") return true;
  return auth.permissions.debugSection === "edit" || auth.permissions.debugSection === "view";
}

export async function POST(req: NextRequest) {
  const auth = await getAuthContext(req);
  if (!isAuthorized(req, auth)) {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }

  const verifyToken = instagramWebhookVerifyToken();
  const userToken = (process.env.INSTAGRAM_ACCESS_TOKEN || "").trim();
  const pageId = (process.env.INSTAGRAM_PAGE_ID || "").trim();
  const base = {
    callbackUrl: INSTAGRAM_WEBHOOK_URL,
    verifyToken,
    signatureCheck: Boolean(instagramAppSecret()),
    // message_echoes — вихідні з застосунку Instagram (салон відповів у телефоні).
    fields: ["messages", "comments", "message_echoes", "message_reactions", "messaging_referral"],
  };

  if (!verifyToken || !userToken || !pageId) {
    const reason = !verifyToken
      ? "На сервері немає CRON_SECRET і INSTAGRAM_WEBHOOK_VERIFY_TOKEN, тож адресу Meta підтвердити не можна."
      : !userToken
        ? "На сервері немає INSTAGRAM_ACCESS_TOKEN."
        : "На сервері немає INSTAGRAM_PAGE_ID.";
    return NextResponse.json({
      ok: false,
      ...base,
      error: `Адреса: ${INSTAGRAM_WEBHOOK_URL}\nКод перевірки: ${verifyToken || "—"}\n\n${reason}`,
    });
  }

  const loaded = await loadInstagramPageToken(userToken, pageId);
  if (graphCallFailed(loaded)) {
    return NextResponse.json({
      ok: false,
      ...base,
      error: `Адреса: ${INSTAGRAM_WEBHOOK_URL}\nКод перевірки: ${verifyToken}\n\n${loaded.message}`,
      metaCode: loaded.code,
    });
  }

  if (!loaded.igId) {
    return NextResponse.json({
      ok: false,
      ...base,
      error: `Адреса: ${INSTAGRAM_WEBHOOK_URL}\nКод перевірки: ${verifyToken}\n\nСторінку видно, але id Instagram Meta не віддала.`,
    });
  }

  const attempts: string[] = [];
  const targets = [
    { base: INSTAGRAM_GRAPH, label: "instagram.com" },
    { base: GRAPH, label: "facebook.com" },
  ];
  // Коментарі є в кожному варіанті: краще відмова, ніж підписка без них.
  // Якщо Meta відхилить окремі поля Direct — поступово спрощуємо список.
  const fieldOptions = [
    ["messages", "comments", "message_echoes", "message_reactions", "messaging_referral"],
    ["messages", "comments", "message_echoes", "message_reactions"],
    ["messages", "comments", "message_reactions", "messaging_referral"],
    ["messages", "comments", "message_echoes"],
    ["messages", "comments", "message_reactions"],
    ["messages", "comments", "messaging_referral"],
    ["messages", "comments"],
  ];
  let usedFields: string[] = [];
  let subscribedFields: string[] = [];
  outer: for (const target of targets) {
    // Meta не пише, чи POST замінює список, тому чинні поля завжди надсилаємо разом із новими.
    // Не прочитали поточну підписку — нічого не змінюємо.
    const before = await readSubscribedFields(loaded.igId, loaded.pageToken, userToken, target.base);
    if (graphCallFailed(before)) {
      attempts.push(`${target.label}: поточну підписку не прочитано, нічого не змінено. ${before.message}`);
      continue;
    }
    const tried = new Set<string>();
    for (const option of fieldOptions) {
      const fields = [...new Set([...before.fields, ...option])];
      const key = [...fields].sort().join(",");
      if (tried.has(key)) continue;
      tried.add(key);
      const subscribed = await graphCall(
        `${loaded.igId}/subscribed_apps`,
        loaded.pageToken,
        { subscribed_fields: fields.join(",") },
        "POST",
        target.base,
      );
      if (graphCallFailed(subscribed)) {
        attempts.push(`${target.label} (${fields.join(",")}): ${subscribed.message}`);
        console.warn("[instagram-webhook-setup] Підписка не вдалась", target.label, fields.join(","), subscribed.code, subscribed.message);
        continue;
      }
      usedFields = fields;
      const after = await readSubscribedFields(loaded.igId, loaded.pageToken, userToken, target.base);
      subscribedFields = after.ok && after.fields.length ? after.fields : fields;
      break outer;
    }
  }
  if (!usedFields.length) {
    return NextResponse.json({
      ok: false,
      ...base,
      instagramUsername: loaded.igUsername || null,
      error: `Адреса: ${INSTAGRAM_WEBHOOK_URL}\nКод перевірки: ${verifyToken}\n\n${attempts.join("\n")}`,
    });
  }

  console.log("[instagram-webhook-setup] Instagram підписано", {
    username: loaded.igUsername || null,
    fields: subscribedFields,
  });
  return NextResponse.json({
    ok: true,
    ...base,
    fields: usedFields,
    instagramUsername: loaded.igUsername || null,
    subscribedFields,
  });
}
