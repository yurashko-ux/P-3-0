// Особисті повідомлення сторінці Facebook (Messenger): object=page, entry[].messaging[].
// Перше вхідне робить людину лідом, як в Instagram Direct. Лише приймаємо, нічого не надсилаємо.

import { prisma } from "@/lib/prisma";
import {
  assignCommentLeadSource,
  assignLeadSourceFromFirstIncoming,
  DIRECT_NOT_YET_LEAD_STATES,
  DIRECT_STATE_COMMENT,
  DIRECT_STATE_OUTGOING_FIRST,
  promoteToLeadOnFirstDirect,
  recordLeadAdReferral,
} from "@/lib/lead-sources";
import {
  MEDIA_TOO_BIG_LABEL,
  mediaKind,
  mediaLabel,
  readWebhookAttachments,
  storeDirectMessageMedia,
  type IncomingMedia,
} from "@/lib/instagram-direct-media";
import { graphCall, graphCallFailed, loadInstagramPageToken } from "@/lib/instagram-webhook";
import {
  asRecord,
  ensureFacebookCard,
  eventTime,
  FACEBOOK_MESSAGE_SOURCE,
  isUniqueConflict,
  loadFacebookAuthorNames,
  str,
  UNKNOWN_AUTHOR_NAME,
} from "@/lib/facebook-comments";

export type FacebookMessage = {
  messageId: string;
  personId: string;
  /** Відповідь салону (з Business Suite чи телефону). */
  outgoing: boolean;
  text: string;
  files: IncomingMedia[];
  adId: string | null;
  adTitle: string | null;
  receivedAt: Date;
};

/** Повідомлення з тіла вебхука. Прочитання, доставки, реакції й чужі сторінки відкидаємо. */
export function parseFacebookMessages(body: unknown, pageId: string): FacebookMessage[] {
  const root = asRecord(body);
  if (!root || root.object !== "page" || !Array.isArray(root.entry)) return [];
  const found: FacebookMessage[] = [];
  for (const entryRaw of root.entry) {
    const entry = asRecord(entryRaw);
    if (!entry || str(entry.id) !== pageId || !Array.isArray(entry.messaging)) continue;
    for (const eventRaw of entry.messaging) {
      const event = asRecord(eventRaw);
      const message = asRecord(event?.message);
      const messageId = str(message?.mid);
      if (!event || !message || !messageId || message.is_deleted === true) continue;
      const senderId = str(asRecord(event.sender)?.id);
      const outgoing = message.is_echo === true || senderId === pageId;
      const personId = outgoing ? str(asRecord(event.recipient)?.id) : senderId;
      if (!personId || personId === pageId) continue;
      const files = readWebhookAttachments(message.attachments);
      const referral = asRecord(message.referral) || asRecord(event.referral);
      const plain = str(message.text);
      found.push({
        messageId,
        personId,
        outgoing,
        text: plain || files.map((file) => mediaLabel(mediaKind(file.type, ""))).join("\n") || "(без тексту)",
        files,
        adId: str(referral?.ad_id) || null,
        adTitle: str(asRecord(referral?.ads_context_data)?.ad_title) || null,
        receivedAt: eventTime(event.timestamp),
      });
    }
  }
  return found;
}

/** Імʼя від Meta. Без окремого доступу вона його не віддає — тоді null, повідомлення однаково зберігаємо. */
async function fetchPersonName(personId: string, pageId: string): Promise<string | null> {
  const token = (process.env.FACEBOOK_ACCESS_TOKEN || "").trim();
  if (!token) return null;
  const loaded = await loadInstagramPageToken(token, pageId);
  if (graphCallFailed(loaded)) return null;
  const profile = await graphCall(personId, loaded.pageToken, { fields: "first_name,last_name" });
  if (graphCallFailed(profile)) {
    console.warn("[facebook/messages] Meta не віддала імʼя", profile.code, profile.message);
    return null;
  }
  return [str(profile.data.first_name), str(profile.data.last_name)].filter(Boolean).join(" ").slice(0, 200) || null;
}

/** Зберігає одне повідомлення. Повтор від Meta безпечний: id рядка складено з id повідомлення. */
export async function saveFacebookMessage(message: FacebookMessage, pageId: string): Promise<string> {
  const id = `fbm_${message.messageId}`;
  const existing = await prisma.directMessage.findUnique({ where: { id }, select: { id: true } });
  if (existing) return "вже було";

  const card = await ensureFacebookCard(
    message.personId,
    message.receivedAt,
    message.outgoing ? DIRECT_STATE_OUTGOING_FIRST : "message",
  );
  // До запису повідомлення: «перше вхідне» визначається за кількістю вже збережених.
  if (!message.outgoing) {
    const wasComment = card.state === DIRECT_STATE_COMMENT;
    if (card.state && DIRECT_NOT_YET_LEAD_STATES.includes(card.state)) {
      await promoteToLeadOnFirstDirect(card.id, message.receivedAt);
    }
    if (message.adId) await recordLeadAdReferral(message.adId, message.adTitle);
    const source = await assignLeadSourceFromFirstIncoming({
      clientId: card.id,
      leadAgency: card.leadAgency,
      text: message.text,
      adId: message.adId,
    });
    if (!source && wasComment) await assignCommentLeadSource(card.id);
  }

  const known = (
    await loadFacebookAuthorNames([{ id: card.id, instagramUsername: `__fb__${message.personId}` }])
  ).get(card.id);
  const authorName =
    known && known !== UNKNOWN_AUTHOR_NAME ? known : await fetchPersonName(message.personId, pageId);

  try {
    await prisma.directMessage.create({
      data: {
        id,
        clientId: card.id,
        direction: message.outgoing ? "outgoing" : "incoming",
        text: message.text.slice(0, 4000),
        messageId: message.messageId,
        source: FACEBOOK_MESSAGE_SOURCE,
        receivedAt: message.receivedAt,
        rawData: JSON.stringify({ kind: "message", authorName, authorId: message.personId, adId: message.adId }),
      },
    });
  } catch (error) {
    if (isUniqueConflict(error)) return "вже було";
    throw error;
  }
  if (!card.lastMessageAt || message.receivedAt > card.lastMessageAt) {
    await prisma.directClient.update({ where: { id: card.id }, data: { lastMessageAt: message.receivedAt } });
  }

  if (message.files.length) {
    // Файл — додаток до вже збереженого тексту: його збій не має викликати повтор усієї події.
    try {
      const { tooBig } = await storeDirectMessageMedia({ dbMessageId: id, clientId: card.id, files: message.files });
      if (tooBig) {
        await prisma.directMessage.update({
          where: { id },
          data: { text: `${message.text}\n${MEDIA_TOO_BIG_LABEL}`.slice(0, 4000) },
        });
      }
    } catch (error) {
      console.warn("[facebook/messages] Файл не збережено", error instanceof Error ? error.message : String(error));
    }
  }
  return "записано в історію";
}
