// Коментарі зі сторінки Facebook (вебхук Meta: object=page, field=feed, item=comment).
// Картка в Переписках без ліда. Імʼя автора лежить лише в rawData коментаря, а не в полях картки:
// інакше «об'єднання дублікатів по імені» злило б людину з Facebook з клієнткою-тезкою.

import { prisma } from "@/lib/prisma";
import { DIRECT_STATE_COMMENT, DIRECT_STATE_OUTGOING_FIRST } from "@/lib/lead-sources";
import { getDirectManager } from "@/lib/direct-masters/store";
import { graphCall, graphCallFailed, loadInstagramPageToken } from "@/lib/instagram-webhook";

/** source у DirectMessage для коментаря на сторінці Facebook. */
export const FACEBOOK_COMMENT_SOURCE = "facebook_comment";

/** source у DirectMessage для особистого повідомлення сторінці (Messenger). */
export const FACEBOOK_MESSAGE_SOURCE = "facebook_message";

/** Технічний ключ картки замість ніка Instagram: __fb__<id автора>. */
export const FACEBOOK_USERNAME_PREFIX = "__fb__";
export const UNKNOWN_AUTHOR_NAME = "Facebook, без імені";

export type FacebookComment = {
  commentId: string;
  verb: "add" | "edited" | "remove";
  text: string;
  authorId: string;
  authorName: string;
  postId: string;
  parentId: string | null;
  permalink: string | null;
  isAd: boolean;
  /** Назви полів події — для діагностики, без вмісту. */
  fields: string[];
  receivedAt: Date;
};

export type FacebookCommentRaw = {
  kind: "comment";
  authorName: string | null;
  authorId: string | null;
  postId: string | null;
  parentId: string | null;
  permalink: string | null;
  isAd: boolean;
  removed?: boolean;
};

export function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

export function str(value: unknown): string {
  return typeof value === "string" || typeof value === "number" ? String(value).trim() : "";
}

export function eventTime(value: unknown): Date {
  const n = Number(value);
  if (Number.isFinite(n) && n > 0) return new Date(n < 1e12 ? n * 1000 : n);
  const date = typeof value === "string" ? new Date(value) : new Date();
  return Number.isNaN(date.getTime()) ? new Date() : date;
}

/** Лише адреси facebook.com: посилання потрапляє в інтерфейс. */
function safePermalink(value: unknown, postId: string): string | null {
  const raw = str(value);
  if (raw) {
    try {
      const url = new URL(raw, "https://www.facebook.com");
      if (url.protocol === "https:" && /(^|\.)facebook\.com$/.test(url.hostname)) return url.toString();
    } catch {
      // зламана адреса — нижче збираємо з id допису
    }
  }
  return /^[0-9_]+$/.test(postId) ? `https://www.facebook.com/${postId}` : null;
}

const NO_TEXT = "(без тексту)";

/** Текст коментаря прямо від Meta: у самій події його іноді немає (бачили 27.12.2026 під Reels). */
async function fetchCommentText(commentId: string, pageId: string): Promise<string | null> {
  const token = (process.env.FACEBOOK_ACCESS_TOKEN || "").trim();
  if (!token || !/^[0-9_]+$/.test(commentId)) return null;
  const loaded = await loadInstagramPageToken(token, pageId);
  if (graphCallFailed(loaded)) {
    console.warn("[facebook/comments] Немає доступу до сторінки, щоб дочитати текст", loaded.code, loaded.message);
    return null;
  }
  const result = await graphCall(commentId, loaded.pageToken, { fields: "message,attachment" });
  if (graphCallFailed(result)) {
    console.warn("[facebook/comments] Meta не віддала текст коментаря", result.code, result.message);
    return null;
  }
  const type = str(asRecord(result.data.attachment)?.type);
  console.log("[facebook/comments] Дочитали коментар", { hasText: Boolean(str(result.data.message)), attachment: type || null });
  if (str(result.data.message)) return str(result.data.message);
  if (/sticker/.test(type)) return "Стікер";
  if (/animated|gif/.test(type)) return "GIF";
  if (/photo/.test(type)) return "📷 Фото";
  return /video/.test(type) ? "🎬 Відео" : null;
}

/** Коментарі з тіла вебхука. Лайки, дописи й події чужих сторінок відкидаємо. */
export function parseFacebookComments(body: unknown, pageId: string): FacebookComment[] {
  const root = asRecord(body);
  if (!root || root.object !== "page" || !Array.isArray(root.entry)) return [];
  const found: FacebookComment[] = [];
  for (const entryRaw of root.entry) {
    const entry = asRecord(entryRaw);
    if (!entry || str(entry.id) !== pageId || !Array.isArray(entry.changes)) continue;
    for (const changeRaw of entry.changes) {
      const change = asRecord(changeRaw);
      const value = asRecord(change?.value);
      if (change?.field !== "feed" || !value || value.item !== "comment") continue;
      const commentId = str(value.comment_id);
      const verbRaw = str(value.verb);
      const verb = verbRaw === "edit" ? "edited" : verbRaw === "delete" ? "remove" : verbRaw;
      if (!commentId || (verb !== "add" && verb !== "edited" && verb !== "remove")) continue;
      const from = asRecord(value.from);
      const post = asRecord(value.post);
      const postId = str(value.post_id) || str(post?.id);
      const parentId = str(value.parent_id);
      found.push({
        commentId,
        verb,
        text: str(value.message) || (value.photo ? "📷 Фото" : value.video ? "🎬 Відео" : NO_TEXT),
        fields: Object.keys(value),
        authorId: str(from?.id),
        authorName: str(from?.name).slice(0, 200),
        postId,
        parentId: parentId && parentId !== postId ? parentId : null,
        permalink: safePermalink(post?.permalink_url, postId),
        isAd: Boolean(str(value.ad_id)) || post?.is_published === false,
        receivedAt: eventTime(value.created_time),
      });
    }
  }
  return found;
}

export function parseFacebookCommentRaw(rawData: string | null | undefined): FacebookCommentRaw | null {
  if (!rawData) return null;
  try {
    const parsed = asRecord(JSON.parse(rawData));
    return parsed?.kind === "comment" ? (parsed as FacebookCommentRaw) : null;
  } catch {
    return null;
  }
}

/** Імʼя автора з rawData коментаря або повідомлення. */
export function facebookAuthorName(rawData: string | null | undefined): string | null {
  if (!rawData) return null;
  try {
    return str(asRecord(JSON.parse(rawData))?.authorName) || null;
  } catch {
    return null;
  }
}

export function isUniqueConflict(error: unknown): boolean {
  return asRecord(error)?.code === "P2002";
}

export type FacebookCard = { id: string; lastMessageAt: Date | null; leadAgency: string | null; state: string | null };

/**
 * Картка людини з Facebook. Коментар і наше перше повідомлення — ще не лід, перше вхідне в Messenger — лід.
 * Без id автора (буває лише в коментарях) — одна спільна картка.
 */
export async function ensureFacebookCard(
  authorId: string,
  receivedAt: Date,
  state: typeof DIRECT_STATE_COMMENT | typeof DIRECT_STATE_OUTGOING_FIRST | "message",
): Promise<FacebookCard> {
  const instagramUsername = `${FACEBOOK_USERNAME_PREFIX}${authorId || "unknown"}`;
  const select = { id: true, lastMessageAt: true, leadAgency: true, state: true } as const;
  const existing = await prisma.directClient.findUnique({ where: { instagramUsername }, select });
  if (existing) return existing;
  const manager = await getDirectManager().catch(() => null);
  try {
    return await prisma.directClient.create({
      data: {
        id: `direct_${Date.now()}_${Math.random().toString(36).slice(2, 11)}`,
        instagramUsername,
        source: "other",
        state,
        includeInNewLeadsKpi: state === "message",
        firstContactDate: receivedAt,
        statusId: "lead",
        masterId: manager?.id ?? null,
        masterManuallySet: false,
        lastMessageAt: receivedAt,
      },
      select,
    });
  } catch (error) {
    // Два вебхуки одночасно: картку вже створив інший запит.
    if (!isUniqueConflict(error)) throw error;
    return prisma.directClient.findUniqueOrThrow({ where: { instagramUsername }, select });
  }
}

/** Зберігає одну подію. Повтор від Meta безпечний: id рядка складено з id коментаря. */
export async function saveFacebookComment(comment: FacebookComment, pageId: string): Promise<string> {
  // Відповідь самої сторінки: співрозмовника в події немає, як і в коментарях Instagram.
  if (comment.authorId && comment.authorId === pageId) return "коментар салону — пропущено";

  const id = `fbc_${comment.commentId}`;
  const existing = await prisma.directMessage.findUnique({ where: { id }, select: { rawData: true } });

  if (comment.verb === "remove") {
    if (!existing) return "видалено, у нас його не було";
    const raw = parseFacebookCommentRaw(existing.rawData);
    await prisma.directMessage.update({
      where: { id },
      data: { rawData: JSON.stringify({ ...raw, kind: "comment", removed: true }) },
    });
    return "позначено видаленим";
  }
  if (existing) {
    if (comment.verb !== "edited") return "вже було";
    const edited = comment.text === NO_TEXT ? await fetchCommentText(comment.commentId, pageId) : comment.text;
    if (!edited) return "змінено, нового тексту Meta не віддала";
    await prisma.directMessage.update({ where: { id }, data: { text: edited.slice(0, 4000) } });
    return "текст оновлено";
  }

  const text = comment.text === NO_TEXT ? (await fetchCommentText(comment.commentId, pageId)) || NO_TEXT : comment.text;
  const card = await ensureFacebookCard(comment.authorId, comment.receivedAt, DIRECT_STATE_COMMENT);
  const raw: FacebookCommentRaw = {
    kind: "comment",
    authorName: comment.authorName || null,
    authorId: comment.authorId || null,
    postId: comment.postId || null,
    parentId: comment.parentId,
    permalink: comment.permalink,
    isAd: comment.isAd,
  };
  try {
    await prisma.directMessage.create({
      data: {
        id,
        clientId: card.id,
        direction: "incoming",
        text: text.slice(0, 4000),
        messageId: comment.commentId,
        source: FACEBOOK_COMMENT_SOURCE,
        receivedAt: comment.receivedAt,
        rawData: JSON.stringify(raw),
      },
    });
  } catch (error) {
    if (isUniqueConflict(error)) return "вже було";
    throw error;
  }
  if (!card.lastMessageAt || comment.receivedAt > card.lastMessageAt) {
    await prisma.directClient.update({ where: { id: card.id }, data: { lastMessageAt: comment.receivedAt } });
  }
  return "записано в історію";
}

/** Імена для карток Facebook: з останнього коментаря чи повідомлення, де імʼя відоме. Без карток Facebook запиту немає. */
export async function loadFacebookAuthorNames(
  cards: Array<{ id: string; instagramUsername: string }>,
): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  const ids = cards.filter((card) => card.instagramUsername.startsWith(FACEBOOK_USERNAME_PREFIX)).map((card) => card.id);
  if (!ids.length) return names;
  const rows = await prisma.directMessage.findMany({
    where: {
      clientId: { in: ids },
      source: { in: [FACEBOOK_COMMENT_SOURCE, FACEBOOK_MESSAGE_SOURCE] },
      rawData: { contains: '"authorName":"' },
    },
    distinct: ["clientId"],
    orderBy: [{ clientId: "asc" }, { receivedAt: "desc" }],
    select: { clientId: true, rawData: true },
  });
  for (const id of ids) names.set(id, UNKNOWN_AUTHOR_NAME);
  for (const row of rows) {
    const name = facebookAuthorName(row.rawData);
    if (name) names.set(row.clientId, name);
  }
  return names;
}
