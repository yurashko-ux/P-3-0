// Вхід Meta для сторінки Facebook: лише коментарі (поле feed). Окремо від Instagram, щоб його не зачепити.
// Нічого не публікуємо і не відповідаємо. Токен тут не потрібен: усе є в самій події.

import { NextRequest, NextResponse } from "next/server";
import {
  instagramAppSecret,
  instagramSignatureOk,
  instagramWebhookVerifyToken,
  rememberInstagramWebhook,
  sanitizeMeta,
} from "@/lib/instagram-webhook";
import { parseFacebookComments, saveFacebookComment } from "@/lib/facebook-comments";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

export async function GET(req: NextRequest) {
  const params = req.nextUrl.searchParams;
  const challenge = params.get("hub.challenge");
  const expected = instagramWebhookVerifyToken();
  if (params.get("hub.mode") === "subscribe" && expected && params.get("hub.verify_token") === expected && challenge) {
    console.log("[facebook/webhook] Meta підтвердила адресу");
    return new NextResponse(challenge, { status: 200, headers: { "Content-Type": "text/plain" } });
  }
  console.warn("[facebook/webhook] Підтвердження адреси не зійшлося");
  return new NextResponse("Forbidden", { status: 403 });
}

export async function POST(req: NextRequest) {
  const raw = await req.text();
  // Без секрету не приймаємо нічого: інакше коментар міг би підкинути будь-хто.
  if (!instagramAppSecret() || !instagramSignatureOk(raw, req.headers.get("x-hub-signature-256"))) {
    console.warn("[facebook/webhook] Підпис Meta не зійшовся або немає секрету застосунку");
    return NextResponse.json({ ok: false }, { status: 403 });
  }
  const pageId = (process.env.INSTAGRAM_PAGE_ID || "").trim();
  if (!pageId) {
    console.error("[facebook/webhook] Немає INSTAGRAM_PAGE_ID");
    return NextResponse.json({ ok: false }, { status: 500 });
  }

  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return NextResponse.json({ ok: true });
  }

  let failed = false;
  for (const comment of parseFacebookComments(body, pageId)) {
    let status: string;
    try {
      status = await saveFacebookComment(comment, pageId);
    } catch (error) {
      failed = true;
      status = "не збереглось, чекаємо повтору від Meta";
      console.error(
        "[facebook/webhook] Коментар не зберігся",
        sanitizeMeta(error instanceof Error ? error.message : String(error)),
      );
    }
    console.log("[facebook/webhook] Коментар", { verb: comment.verb, isAd: comment.isAd, hasAuthor: Boolean(comment.authorId), status });
    // Спільний журнал «Останні вебхуки Instagram» в адмінці.
    await rememberInstagramWebhook({
      receivedAt: comment.receivedAt.toISOString(),
      direction: comment.authorId === pageId ? "outgoing" : "incoming",
      text: comment.text.slice(0, 500),
      messageId: comment.commentId,
      senderId: comment.authorId || null,
      recipientId: null,
      username: null,
      name: comment.authorName || null,
      status: `Коментар Facebook · ${status}`,
    }).catch(() => undefined);
  }
  // 500 → Meta повторить доставку; повтори не задвоюють записи.
  return NextResponse.json({ ok: !failed }, { status: failed ? 500 : 200 });
}
