// Листування адміна з клієнтом WhatsApp через Telegram-бота (номер для клієнта не змінюється — пише номер бота).
// Бот: WHATSAPP_TG_BOT_TOKEN (окремий бот під заявки WhatsApp). Без нього заявки йдуть старим фото-ботом без відповідей.
// Адресати: WHATSAPP_BOOKING_CHAT_IDS (через кому) або TELEGRAM_ADMIN_CHAT_IDS.
//
// Як це працює:
//  • заявка/виклик адміна → «жива розмова» (handoff) на 3 доби: бот не відповідає сам, а пересилає повідомлення клієнта в Telegram;
//  • адмін робить Reply на повідомлення клієнта в Telegram → текст іде клієнту в WhatsApp (з перекладом, якщо адмін пише українською);
//  • якщо минуло 24 год від останнього повідомлення клієнта — Meta не дозволяє вільний текст: даємо адміну посилання на «Переписки» в Kresco;
//  • телефонів клієнтів бот не показує ніде (ним користується майстер) — див. lib/whatsapp/hide-phone.ts.
// Усі вихідні повідомлення Telegram і WhatsApp логуються в KV.

import { createHash } from "crypto";
import { TELEGRAM_ENV } from "@/lib/telegram/env";
import { kvRead, kvWrite } from "@/lib/kv";
import { downloadWhatsAppMedia, sendWhatsAppText } from "@/lib/whatsapp/cloud";
import { hasCyrillic, translateForAdmin, translateForClient, translationEnabled } from "@/lib/whatsapp/translate";
import { clientLabel, hidePhones } from "@/lib/whatsapp/hide-phone";
import { markWhatsAppSender, whatsappWindowOpen } from "@/lib/whatsapp/messages-store";

const HANDOFF_PREFIX = "whatsapp:handoff:";
const HANDOFF_TTL_MS = 3 * 24 * 60 * 60 * 1000;
const WINDOW_MS = 24 * 60 * 60 * 1000 - 5 * 60 * 1000; // запас 5 хв до закриття 24-годинного вікна
const TG_MAP_KEY = "whatsapp:tg-map"; // «chatId:messageId=waId»
const TG_MAP_LIMIT = 3000;
const TG_OUT_KEY = "whatsapp:tg-out"; // «wamid=chatId:messageId» — щоб повідомити адміна про недоставлене
const TG_OUT_LIMIT = 500;
export const TG_LOG_KEY = "whatsapp:tg-log";
const TG_LOG_LIMIT = 300;

export const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

// ---------- Бот і адресати ----------

export function relayBot(): { token: string; chatIds: number[]; replies: boolean } {
  const fromEnv = (process.env.WHATSAPP_BOOKING_CHAT_IDS || "")
    .split(",")
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isFinite(n) && n !== 0);
  const chatIds = fromEnv.length ? fromEnv : TELEGRAM_ENV.ADMIN_CHAT_IDS;
  const own = (process.env.WHATSAPP_TG_BOT_TOKEN || "").trim();
  return own ? { token: own, chatIds, replies: true } : { token: TELEGRAM_ENV.BOT_TOKEN, chatIds, replies: false };
}

/** Секрет вебхука Telegram (заголовок X-Telegram-Bot-Api-Secret-Token) — похідний від токена бота, окремої змінної не треба. */
export function relayWebhookSecret(): string {
  const token = (process.env.WHATSAPP_TG_BOT_TOKEN || "").trim();
  return token ? createHash("sha256").update(`wa-relay:${token}`).digest("hex").slice(0, 48) : "";
}

type TgResult = { message_id?: number } | Array<{ message_id?: number }> | true | undefined;

export async function tg(token: string, method: string, body: FormData | Record<string, unknown>): Promise<TgResult> {
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: "POST",
    ...(body instanceof FormData
      ? { body }
      : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(20_000),
  });
  const json = (await res.json().catch(() => ({}))) as { ok?: boolean; description?: string; result?: TgResult };
  if (!json.ok) throw new Error(`Telegram ${method}: ${json.description || res.status}`);
  return json.result;
}

export const messageIds = (result: TgResult): number[] =>
  (Array.isArray(result) ? result : result && result !== true ? [result] : [])
    .map((m) => m.message_id)
    .filter((id): id is number => typeof id === "number");

export async function logTelegram(entry: Record<string, unknown>): Promise<void> {
  try {
    await kvWrite.lpush(TG_LOG_KEY, JSON.stringify({ at: new Date().toISOString(), ...entry }));
    await kvWrite.ltrim(TG_LOG_KEY, 0, TG_LOG_LIMIT - 1);
  } catch (error) {
    console.error("[whatsapp/relay] Не вдалося записати журнал Telegram у KV", error instanceof Error ? error.message : error);
  }
}

// ---------- Посилання ----------

export const journalUrl = (ymd: string) => `https://p-3-0.vercel.app/admin/journal?day=${ymd}`;
/** Переписки в Kresco (потрібен вхід): номер клієнта і WhatsApp салону — там, а не в боті. */
export const KRESCO_CHATS_BUTTON = { text: "💻 Відкрити «Переписки» в Kresco", url: "https://p-3-0.vercel.app/admin/direct/messages" };

// ---------- «Жива розмова» ----------

export type Handoff = {
  waId: string;
  name: string | null;
  requestId: string | null;
  /** Мова клієнта (англійською назвою) — для перекладу відповідей адміна. */
  language: string;
  startedAt: string;
  lastClientAt: string;
  lastActivityAt: string;
};

function unwrapJson(raw: unknown): unknown {
  for (let i = 0; i < 3 && typeof raw === "string"; i += 1) {
    if (!raw) return null;
    try {
      raw = JSON.parse(raw);
    } catch {
      // Не JSON: на першому кроці — сміття, далі — вже розпакований рядок («chatId:id=waId»)
      return i === 0 ? null : raw;
    }
    if (raw && typeof raw === "object" && "value" in (raw as object)) raw = (raw as { value: unknown }).value;
  }
  return raw;
}

export async function loadHandoff(waId: string): Promise<Handoff | null> {
  try {
    const h = unwrapJson(await kvRead.getRaw(HANDOFF_PREFIX + waId)) as Handoff | null;
    if (!h || typeof h !== "object" || !h.waId) return null;
    if (Date.now() - Date.parse(h.lastActivityAt) > HANDOFF_TTL_MS) return null;
    return h;
  } catch (error) {
    console.error("[whatsapp/relay] Не вдалося прочитати розмову з KV", error instanceof Error ? error.message : error);
    return null;
  }
}

export async function saveHandoff(waId: string, handoff: Handoff | null): Promise<void> {
  try {
    await kvWrite.setRaw(HANDOFF_PREFIX + waId, handoff ? JSON.stringify(handoff) : "");
  } catch (error) {
    console.error("[whatsapp/relay] Не вдалося зберегти розмову в KV", error instanceof Error ? error.message : error);
  }
}

/** Заявка або «Admin» — далі бот пересилає повідомлення клієнта адмінам (лише якщо є окремий бот із відповідями). */
export async function startHandoff(waId: string, name: string | null, requestId: string | null): Promise<void> {
  if (!relayBot().replies) return;
  const now = new Date().toISOString();
  const prev = await loadHandoff(waId);
  await saveHandoff(waId, {
    waId,
    name: name ?? prev?.name ?? null,
    requestId: requestId ?? prev?.requestId ?? null,
    language: prev?.language || "English",
    startedAt: prev?.startedAt || now,
    lastClientAt: now,
    lastActivityAt: now,
  });
  console.log("[whatsapp/relay] Почато живу розмову", { waId, requestId });
}

// ---------- Карта «повідомлення в Telegram → клієнт» ----------

export async function rememberTgMessages(chatId: number, ids: number[], waId: string): Promise<void> {
  try {
    for (const id of ids) await kvWrite.lpush(TG_MAP_KEY, `${chatId}:${id}=${waId}`);
    await kvWrite.ltrim(TG_MAP_KEY, 0, TG_MAP_LIMIT - 1);
  } catch (error) {
    console.error("[whatsapp/relay] Не вдалося зберегти карту повідомлень", error instanceof Error ? error.message : error);
  }
}

async function waIdForTgMessage(chatId: number, messageId: number): Promise<string | null> {
  const prefix = `${chatId}:${messageId}=`;
  const rows = (await kvRead.lrange(TG_MAP_KEY, 0, TG_MAP_LIMIT - 1)) as unknown[];
  for (const row of rows) {
    const s = String(unwrapJson(row) ?? row ?? "");
    if (s.startsWith(prefix)) return s.slice(prefix.length);
  }
  return null;
}

// ---------- Клієнт → адміни ----------

const header = (h: Handoff) =>
  `💬 <b>${escapeHtml(clientLabel(h.waId, h.name))}</b>${h.requestId ? ` · #${escapeHtml(h.requestId)}` : ""}`;

export type ClientMessage = { text: string; imageId?: string | null; caption?: string | null; type?: string };

/** Пересилає повідомлення клієнта в Telegram (з перекладом) і оновлює розмову. */
export async function forwardClientMessage(handoff: Handoff, msg: ClientMessage): Promise<void> {
  const { token, chatIds } = relayBot();
  const original = msg.imageId ? msg.caption || "" : msg.text;
  let language = handoff.language;
  let translation: string | null = null;
  if (original.trim() && !hasCyrillic(original)) {
    const t = await translateForAdmin(original);
    if (t) {
      language = t.language || language;
      translation = t.translation;
    }
  }
  const now = new Date().toISOString();
  await saveHandoff(handoff.waId, { ...handoff, language, lastClientAt: now, lastActivityAt: now });

  const body = [
    header(handoff),
    original ? escapeHtml(hidePhones(original)) : msg.imageId ? "📷 Фото" : escapeHtml(hidePhones(msg.text) || `[${msg.type ?? "повідомлення"}]`),
    translation ? `\n🌐 <i>${escapeHtml(hidePhones(translation))}</i>` : "",
  ]
    .filter(Boolean)
    .join("\n");
  const photo = msg.imageId ? await downloadWhatsAppMedia(msg.imageId) : null;

  for (const chatId of chatIds) {
    try {
      let result: TgResult;
      if (photo) {
        const fd = new FormData();
        fd.append("chat_id", String(chatId));
        fd.append("caption", body.slice(0, 1000));
        fd.append("parse_mode", "HTML");
        fd.append("photo", new Blob([photo.data], { type: photo.mime }), "photo.jpg");
        fd.append("reply_markup", JSON.stringify({ inline_keyboard: [[replyButton()]] }));
        result = await tg(token, "sendPhoto", fd);
      } else {
        result = await tg(token, "sendMessage", {
          chat_id: chatId,
          text: body,
          parse_mode: "HTML",
          disable_web_page_preview: true,
          reply_markup: { inline_keyboard: [[replyButton()]] },
        });
      }
      await rememberTgMessages(chatId, messageIds(result), handoff.waId);
      await logTelegram({ kind: "client-forward", chatId, waId: handoff.waId, text: original || msg.text, translated: Boolean(translation) });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error("[whatsapp/relay] Не вдалося переслати повідомлення клієнта в Telegram", { chatId, message });
      await logTelegram({ kind: "client-forward-error", chatId, waId: handoff.waId, error: message });
    }
  }
}

// ---------- Адмін → клієнт ----------

async function say(token: string, chatId: number, text: string, replyTo?: number, buttons?: Array<{ text: string; url: string }>) {
  try {
    await tg(token, "sendMessage", {
      chat_id: chatId,
      text,
      parse_mode: "HTML",
      disable_web_page_preview: true,
      ...(replyTo ? { reply_parameters: { message_id: replyTo, allow_sending_without_reply: true } } : {}),
      ...(buttons?.length ? { reply_markup: { inline_keyboard: [buttons] } } : {}),
    });
    await logTelegram({ kind: "bot-reply", chatId, text: text.slice(0, 500) });
  } catch (error) {
    console.error("[whatsapp/relay] Не вдалося відповісти адміну", { chatId, message: error instanceof Error ? error.message : error });
  }
}

/** Кнопка «Відповісти з Telegram»: бот відкриває поле відповіді (ForceReply), текст іде клієнту як звичайний Reply. */
export const REPLY_CALLBACK_PREFIX = "reply:";
export const replyButton = () => ({ text: "↩️ Відповісти з Telegram", callback_data: REPLY_CALLBACK_PREFIX });

type TgCallback = {
  id: string;
  data?: string;
  from?: { username?: string };
  message?: { message_id: number; chat: { id: number } };
};

/** Натискання «↩️ Відповісти з Telegram» під заявкою чи повідомленням клієнта. */
export async function handleAdminCallback(cb: TgCallback): Promise<void> {
  const { token, chatIds } = relayBot();
  const chatId = cb.message?.chat.id;
  const data = cb.data || "";
  const answer = (text?: string) =>
    tg(token, "answerCallbackQuery", { callback_query_id: cb.id, ...(text ? { text } : {}) }).catch((error) =>
      console.warn("[whatsapp/relay] answerCallbackQuery не вдався", error instanceof Error ? error.message : error),
    );
  if (!chatId || !data.startsWith(REPLY_CALLBACK_PREFIX)) {
    await answer();
    return;
  }
  if (!chatIds.includes(chatId)) {
    console.warn("[whatsapp/relay] Кнопка з непідключеного чату — ігноруємо", { chatId });
    await answer("Чат не підключено");
    return;
  }
  // Клієнта знаходимо за повідомленням із кнопкою; номер у самій кнопці — лише в старих повідомленнях
  const waId =
    data.slice(REPLY_CALLBACK_PREFIX.length).replace(/\D/g, "") || (await waIdForTgMessage(chatId, cb.message!.message_id));
  if (!waId) {
    console.warn("[whatsapp/relay] Не знайдено клієнта для кнопки", { chatId, messageId: cb.message!.message_id });
    await answer("Не знайшов клієнта для цього повідомлення. Відкрийте «Переписки» в Kresco.");
    return;
  }
  await answer();
  const handoff = await loadHandoff(waId);
  try {
    const result = await tg(token, "sendMessage", {
      chat_id: chatId,
      text:
        `✍️ Відповідь клієнту <b>${escapeHtml(clientLabel(waId, handoff?.name))}</b>\n` +
        `Напишіть текст — він піде клієнту у WhatsApp` +
        (translationEnabled() ? ` (українську перекладемо мовою клієнта).` : `.`),
      parse_mode: "HTML",
      reply_parameters: { message_id: cb.message!.message_id, allow_sending_without_reply: true },
      reply_markup: { force_reply: true, input_field_placeholder: "Текст для клієнта" },
    });
    // Відповідь адміна на цю підказку — Reply на неї, тож маршрутизується тим самим механізмом
    await rememberTgMessages(chatId, messageIds(result), waId);
    await logTelegram({ kind: "reply-prompt", chatId, waId, by: cb.from?.username || null });
    console.log("[whatsapp/relay] Відкрито поле відповіді клієнту", { chatId, waId });
  } catch (error) {
    console.error("[whatsapp/relay] Не вдалося відкрити поле відповіді", { chatId, waId, message: error instanceof Error ? error.message : error });
  }
}

type TgIncoming = {
  message_id: number;
  chat: { id: number; type?: string };
  from?: { first_name?: string; username?: string };
  text?: string;
  caption?: string;
  photo?: unknown[];
  reply_to_message?: { message_id: number };
};

/** Повідомлення адміна в бота заявок WhatsApp. */
export async function handleAdminTelegramMessage(message: TgIncoming): Promise<void> {
  const { token, chatIds } = relayBot();
  const chatId = message.chat.id;
  const text = (message.text || "").trim();

  if (text.startsWith("/start") || text.startsWith("/id")) {
    const allowed = chatIds.includes(chatId);
    await say(
      token,
      chatId,
      allowed
        ? "👋 Тут з'являтимуться заявки з WhatsApp-бота Home of Beauty.\n\n↩️ Щоб відповісти клієнту, натисніть <b>Reply</b> на його повідомленні й напишіть текст — він піде клієнту у WhatsApp" +
            (translationEnabled() ? " (українську перекладемо мовою клієнта)." : ".")
        : `Цей чат ще не підключено до заявок. Chat ID: <code>${chatId}</code> — передайте його адміністратору Kresco.`,
    );
    console.log("[whatsapp/relay] /start у боті заявок", { chatId, allowed, username: message.from?.username });
    return;
  }

  if (!chatIds.includes(chatId)) {
    console.warn("[whatsapp/relay] Повідомлення з непідключеного чату — ігноруємо", { chatId });
    return;
  }

  if (!message.reply_to_message) {
    await say(token, chatId, "↩️ Натисніть <b>Reply</b> на повідомлення клієнта, якому відповідаєте, і напишіть текст.");
    return;
  }

  const waId = await waIdForTgMessage(chatId, message.reply_to_message.message_id);
  if (!waId) {
    await say(token, chatId, "Не знайшов, якому клієнту це повідомлення. Зробіть Reply на заявку або на повідомлення клієнта.", message.message_id);
    return;
  }
  if (!text || message.photo) {
    await say(token, chatId, "Поки що з Telegram можна надсилати лише текст. Фото надішліть з WhatsApp салону (клієнт — у «Переписках» Kresco).", message.message_id, [KRESCO_CHATS_BUTTON]);
    return;
  }

  const handoff = await loadHandoff(waId);
  const lastClientAt = handoff ? Date.parse(handoff.lastClientAt) : 0;
  if (!lastClientAt || Date.now() - lastClientAt > WINDOW_MS) {
    console.log("[whatsapp/relay] 24-годинне вікно закрите — не надсилаємо", { waId, lastClientAt: handoff?.lastClientAt });
    await say(
      token,
      chatId,
      "⏰ Минуло понад 24 години від останнього повідомлення клієнта — WhatsApp не дозволяє писати з номера бота, доки клієнт не напише знову.\nНапишіть клієнту з WhatsApp салону, контакт — у «Переписках» Kresco:",
      message.message_id,
      [KRESCO_CHATS_BUTTON],
    );
    return;
  }

  const translated = await translateForClient(text, handoff?.language || "English");
  const outgoing = translated || text;
  const result = await sendWhatsAppText(waId, outgoing);
  if (result.ok === false) {
    await say(token, chatId, `❌ Не вдалося надіслати: ${escapeHtml(hidePhones(result.error))}`, message.message_id, [KRESCO_CHATS_BUTTON]);
    return;
  }
  await markWhatsAppSender(result.messageId, `telegram:${message.from?.first_name || message.from?.username || chatId}`);
  if (result.messageId) {
    try {
      await kvWrite.lpush(TG_OUT_KEY, `${result.messageId}=${chatId}:${message.message_id}`);
      await kvWrite.ltrim(TG_OUT_KEY, 0, TG_OUT_LIMIT - 1);
    } catch (error) {
      console.error("[whatsapp/relay] Не вдалося запам'ятати вихідне повідомлення", error instanceof Error ? error.message : error);
    }
  }
  if (handoff) await saveHandoff(waId, { ...handoff, lastActivityAt: new Date().toISOString() });
  await rememberTgMessages(chatId, [message.message_id], waId);
  await logTelegram({ kind: "admin-reply", chatId, waId, admin: message.from?.username ?? message.from?.first_name ?? null, text, translated: outgoing !== text });
  await say(
    token,
    chatId,
    translated ? `✅ Надіслано клієнту (${escapeHtml(handoff?.language || "English")}):\n<i>${escapeHtml(translated)}</i>` : "✅ Надіслано клієнту",
    message.message_id,
  );
  // Відповідь адміна в інших чатах адмінів — щоб усі бачили, що клієнту вже відповіли
  for (const other of chatIds.filter((id) => id !== chatId)) {
    const who = message.from?.first_name || message.from?.username || "Адмін";
    await say(token, other, `${header(handoff ?? { waId, name: null, requestId: null } as Handoff)}\n↪️ <b>${escapeHtml(who)}</b> відповів(ла): ${escapeHtml(hidePhones(outgoing))}`);
  }
}

/** Статус «failed» від Meta на повідомлення, надіслане з Telegram, — повідомляємо адміна. */
export async function notifyRelayFailure(wamid: string, waId: string | null, error: string | null): Promise<void> {
  try {
    const rows = (await kvRead.lrange(TG_OUT_KEY, 0, TG_OUT_LIMIT - 1)) as unknown[];
    const row = rows.map((r) => String(unwrapJson(r) ?? r ?? "")).find((s) => s.startsWith(`${wamid}=`));
    if (!row) return;
    const [chatId, replyTo] = row.slice(wamid.length + 1).split(":").map(Number);
    const { token } = relayBot();
    const windowClosed = /131047|re-engagement/i.test(error || "");
    await say(
      token,
      chatId,
      windowClosed
        ? "⏰ Клієнт не отримав повідомлення: минуло понад 24 години від його останнього повідомлення. Напишіть з WhatsApp салону, контакт — у «Переписках» Kresco:"
        : `❌ Клієнт не отримав повідомлення: ${escapeHtml(hidePhones(error || "помилка WhatsApp"))}`,
      replyTo,
      waId ? [KRESCO_CHATS_BUTTON] : undefined,
    );
  } catch (e) {
    console.error("[whatsapp/relay] Не вдалося повідомити про недоставлене", e instanceof Error ? e.message : e);
  }
}

// ---------- Адмін з Kresco → клієнт ----------

export type KrescoReplyResult =
  | { ok: true; sent: string; translated: boolean; language: string }
  | { ok: false; error: string; windowClosed?: boolean };

/**
 * Відповідь клієнту з вікна переписки в Kresco: той самий шлях, що й Reply з Telegram
 * (24-годинне вікно, автопереклад мовою клієнта, жива розмова), плюс копія адмінам у Telegram.
 */
export async function sendKrescoReply(waId: string, text: string, actor: string): Promise<KrescoReplyResult> {
  const clean = text.trim();
  if (!clean) return { ok: false, error: "Порожнє повідомлення" };
  const window = await whatsappWindowOpen(waId);
  if (!window.open) {
    console.log("[whatsapp/kresco-reply] 24-годинне вікно закрите", { waId, lastIncomingAt: window.lastIncomingAt });
    return { ok: false, windowClosed: true, error: "Минуло понад 24 години від останнього повідомлення клієнта — напишіть з WhatsApp салону." };
  }
  let handoff = await loadHandoff(waId);
  if (!handoff) {
    // Після відповіді адміна наступні повідомлення клієнта йдуть адмінам, а не в сценарій бота
    await startHandoff(waId, null, null);
    handoff = await loadHandoff(waId);
  }
  const language = handoff?.language || "English";
  const translated = await translateForClient(clean, language);
  const outgoing = translated || clean;
  const result = await sendWhatsAppText(waId, outgoing);
  if (result.ok === false) return { ok: false, error: result.error };
  await markWhatsAppSender(result.messageId, `kresco:${actor}`);
  if (handoff) await saveHandoff(waId, { ...handoff, lastActivityAt: new Date().toISOString() });
  console.log("[whatsapp/kresco-reply] Надіслано клієнту", { waId, actor, translated: Boolean(translated) });

  // Копія в Telegram, щоб адміни бачили, що клієнту вже відповіли
  const { token, chatIds } = relayBot();
  for (const chatId of chatIds) {
    try {
      const sent = await tg(token, "sendMessage", {
        chat_id: chatId,
        text: `${header(handoff ?? ({ waId, name: null, requestId: null } as Handoff))}\n💻 <b>${escapeHtml(actor)}</b> (Kresco) відповів(ла): ${escapeHtml(hidePhones(outgoing))}`,
        parse_mode: "HTML",
        disable_web_page_preview: true,
        reply_markup: { inline_keyboard: [[replyButton()]] },
      });
      await rememberTgMessages(chatId, messageIds(sent), waId);
      await logTelegram({ kind: "kresco-reply-copy", chatId, waId, text: outgoing.slice(0, 500) });
    } catch (error) {
      console.warn("[whatsapp/kresco-reply] Не вдалося продублювати в Telegram", { chatId, message: error instanceof Error ? error.message : error });
    }
  }
  return { ok: true, sent: outgoing, translated: Boolean(translated), language };
}
