// Недавні Direct з Instagram: показати вхідні і вихідні, дописати в історію лише нові.
// Повідомлення, які вже є з ManyChat (той самий текст і час), не дублюємо.
// Токен і page access token у відповідь і в логи не потрапляють. Нічого не надсилаємо.
// Разове відновлення після простою: POST з тілом { lookbackDays, conversationLimit, messageLimit, dryRun }.
// dryRun — лише показати, яких лідів бракує, нічого не записуючи.

import { NextRequest, NextResponse } from "next/server";
import { getAuthContext } from "@/lib/auth-rbac";
import { isPreviewDeploymentHost } from "@/lib/auth-preview";
import { prisma } from "@/lib/prisma";
import { normalizeInstagram } from "@/lib/normalize";
import {
  assignLeadSourceFromFirstIncoming,
  ensureDirectLeadClient,
  assignCommentLeadSource,
  DIRECT_MESSAGE_SOURCE_COMMENT,
  DIRECT_STATE_COMMENT,
  promoteToLeadOnFirstDirect,
} from "@/lib/lead-sources";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 300;

const GRAPH = "https://graph.facebook.com/v21.0";
/** Свіжі діалоги зі стрічки (не роздувати — інакше превʼю забивається старою перепискою). */
const CONVERSATION_LIMIT = 5;
/** На діалог вистачає ~8: вхідне ліда + кілька echo / відповідей. */
const MESSAGE_LIMIT = 8;
const PREVIEW_LIMIT = 20;
const LOOKBACK_DAYS = 3;
const DAY_MS = 24 * 60 * 60 * 1000;
/** Межі для разового відновлення (тіло запиту), щоб не впертись у ліміти Meta і maxDuration. */
const MAX_LOOKBACK_DAYS = 14;
const MAX_CONVERSATION_LIMIT = 200;
const MAX_MESSAGE_LIMIT = 25;
/** Сторінка списку діалогів у режимі відновлення. */
const BACKFILL_PAGE_SIZE = 25;

type RecentOptions = {
  lookbackDays: number;
  conversationLimit: number;
  messageLimit: number;
  dryRun: boolean;
};

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const n = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(n)));
}

async function readOptions(req: NextRequest): Promise<RecentOptions> {
  let body: Record<string, unknown> = {};
  try {
    const raw = await req.text();
    body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
  } catch {
    body = {};
  }
  return {
    lookbackDays: clampInt(body.lookbackDays, LOOKBACK_DAYS, 1, MAX_LOOKBACK_DAYS),
    conversationLimit: clampInt(body.conversationLimit, CONVERSATION_LIMIT, 1, MAX_CONVERSATION_LIMIT),
    messageLimit: clampInt(body.messageLimit, MESSAGE_LIMIT, 1, MAX_MESSAGE_LIMIT),
    dryRun: body.dryRun === true,
  };
}
const DEDUP_WINDOW_MS = 30 * 60 * 1000;
/** Додатково тягнемо діалоги лідів без жодного вхідного (після простою залишились лише echo). */
const ORPHAN_OUTGOING_LIMIT = 8;

type Person = { id?: string; username?: string; name?: string };
type GraphMessage = {
  id?: string;
  created_time?: string;
  message?: string;
  from?: Person;
  to?: { data?: Person[] };
  attachments?: { data?: unknown[] };
};
type Conversation = {
  id?: string;
  updated_time?: string;
  participants?: { data?: Person[] };
  messages?: { data?: GraphMessage[] };
};
type Attempt = { step: string; code: number | null; message: string };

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

function sanitize(text: string): string {
  return text
    .replace(/access_token=[^&\s"]+/gi, "access_token=***")
    .replace(/EAA[A-Za-z0-9]+/g, "***");
}

function normText(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

function isMediaText(value: string): boolean {
  const text = normText(value);
  return !text || text.includes("медіа") || text === "(повідомлення з вебхука)" || text === "(без тексту)";
}

function kyivStamp(date: Date): string {
  return new Intl.DateTimeFormat("uk-UA", {
    timeZone: "Europe/Kyiv",
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

function asPerson(value: unknown): Person | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Person;
  return {
    id: row.id ? String(row.id) : undefined,
    username: typeof row.username === "string" ? row.username : undefined,
    name: typeof row.name === "string" ? row.name : undefined,
  };
}

type GraphOk = { ok: true; data: Record<string, unknown> };
type GraphFail = { ok: false; message: string; code: number | null };
type GraphResult = GraphOk | GraphFail;

function graphFailed(result: GraphResult): result is GraphFail {
  return result.ok === false;
}

async function graphGet(
  path: string,
  token: string,
  params: Record<string, string>,
): Promise<GraphResult> {
  const url = new URL(`${GRAPH}/${path}`);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  url.searchParams.set("access_token", token);
  let response: Response;
  try {
    response = await fetch(url.toString(), {
      cache: "no-store",
      signal: AbortSignal.timeout(12_000),
    });
  } catch (error) {
    const aborted = error instanceof Error && error.name === "TimeoutError";
    return {
      ok: false,
      message: aborted ? "Timeout" : sanitize(error instanceof Error ? error.message : String(error)),
      code: aborted ? -2 : null,
    };
  }
  const raw = await response.text();
  let data: Record<string, unknown> = {};
  try {
    data = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
  } catch {
    data = {};
  }
  const error = data.error as { message?: string; code?: number } | undefined;
  if (!response.ok || error) {
    return {
      ok: false,
      message: sanitize(error?.message || raw.slice(0, 300) || `HTTP ${response.status}`),
      code: error?.code ?? null,
    };
  }
  return { ok: true, data };
}

export async function POST(req: NextRequest) {
  const auth = await getAuthContext(req);
  if (!isAuthorized(req, auth)) {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }

  const options = await readOptions(req);
  const userToken = (process.env.INSTAGRAM_ACCESS_TOKEN || "").trim();
  const pageId = (process.env.INSTAGRAM_PAGE_ID || "").trim();
  if (!userToken || !pageId) {
    return NextResponse.json({
      ok: false,
      error: !userToken
        ? "На сервері немає INSTAGRAM_ACCESS_TOKEN."
        : "На сервері немає INSTAGRAM_PAGE_ID.",
    });
  }

  try {
    const since = new Date(Date.now() - options.lookbackDays * DAY_MS);
    const backfill = options.conversationLimit > CONVERSATION_LIMIT;
    console.log("[instagram-recent] Старт", { ...options, backfill, since: since.toISOString() });
    const attempts: Attempt[] = [];
    const accounts = await graphGet("me/accounts", userToken, {
      fields: "id,name,instagram_business_account{id,username}",
      limit: "25",
    });
    if (graphFailed(accounts)) {
      console.warn("[instagram-recent] Список сторінок не вдався", accounts.message);
      return NextResponse.json({ ok: false, error: accounts.message, metaCode: accounts.code });
    }

    const pages = Array.isArray(accounts.data.data) ? (accounts.data.data as Array<Record<string, unknown>>) : [];
    const page = pages.find((item) => String(item.id) === pageId) || null;
    const ig = (page?.instagram_business_account || null) as { id?: string; username?: string } | null;
    const igId = ig?.id ? String(ig.id) : "";
    const igUsername = normalizeInstagram(ig?.username) || "";

    if (!page || !igId) {
      return NextResponse.json({
        ok: false,
        error: page
          ? "Сторінку видно, але Instagram Meta не віддала."
          : `Токен не бачить сторінку ${pageId}.`,
      });
    }

    const pageTokenResult = await graphGet("me/accounts", userToken, {
      fields: "id,access_token",
      limit: "5",
    });
    let pageToken = "";
    if (graphFailed(pageTokenResult)) {
      attempts.push({
        step: "токен сторінки",
        code: pageTokenResult.code,
        message: pageTokenResult.message,
      });
    } else {
      const tokenPages = Array.isArray(pageTokenResult.data.data)
        ? (pageTokenResult.data.data as Array<Record<string, unknown>>)
        : [];
      const tokenPage = tokenPages.find((item) => String(item.id) === pageId);
      pageToken = typeof tokenPage?.access_token === "string" ? tokenPage.access_token : "";
      if (tokenPage) delete tokenPage.access_token;
    }
    if (!pageToken) {
      const detail = attempts.map((attempt) => `${attempt.step}: ${attempt.message}`).join("\n");
      return NextResponse.json({
        ok: false,
        error: `Не вдалося взяти токен сторінки для читання Direct.\n${detail || "Meta не повернула access_token сторінки."}`,
        attempts,
        metaCode: attempts[0]?.code ?? null,
      });
    }

    const listModes: Array<Record<string, string>> = [
      { platform: "instagram", fields: "id", limit: "1" },
      { platform: "instagram", limit: "1" },
    ];
    let listParams: Record<string, string> | null = null;
    let firstPage: GraphResult | null = null;
    for (const params of listModes) {
      const listed = await graphGet(`${pageId}/conversations`, pageToken, params);
      if (graphFailed(listed)) {
        const step = params.fields ? "один діалог (id)" : "один діалог";
        attempts.push({ step, code: listed.code, message: listed.message });
        console.warn("[instagram-recent] Один діалог не вдався", step, listed.code, listed.message);
        continue;
      }
      listParams = params;
      firstPage = listed;
      break;
    }

    if (!listParams || !firstPage || graphFailed(firstPage)) {
      const detail = attempts.map((attempt) => `${attempt.step}: ${attempt.message}`).join("\n");
      return NextResponse.json({
        ok: false,
        error: `Meta не дала прочитати навіть один діалог.\n${detail}`,
        attempts,
        metaCode: attempts[0]?.code ?? null,
      });
    }

    const threads: Conversation[] = [];
    if (backfill) {
      // Відновлення: діалоги сторінками по 25 (від свіжих), доки updated_time не вийде за вікно.
      let after = "";
      while (threads.length < options.conversationLimit) {
        const listed = await graphGet(`${pageId}/conversations`, pageToken, {
          platform: "instagram",
          fields: "id,updated_time",
          limit: String(BACKFILL_PAGE_SIZE),
          ...(after ? { after } : {}),
        });
        if (graphFailed(listed)) {
          attempts.push({ step: `діалоги (після ${threads.length})`, code: listed.code, message: listed.message });
          console.warn("[instagram-recent] Сторінка діалогів не вдалась", listed.code, listed.message);
          break;
        }
        const rows = Array.isArray(listed.data.data) ? (listed.data.data as Conversation[]) : [];
        let reachedOld = false;
        for (const row of rows) {
          if (!row?.id) continue;
          const updated = row.updated_time ? new Date(row.updated_time) : null;
          if (updated && !Number.isNaN(updated.getTime()) && updated.getTime() < since.getTime()) {
            reachedOld = true;
            break;
          }
          threads.push({ id: String(row.id) });
          if (threads.length >= options.conversationLimit) break;
        }
        const paging = listed.data.paging as { cursors?: { after?: string } } | undefined;
        after = paging?.cursors?.after || "";
        if (reachedOld || !after || rows.length === 0) break;
      }
      console.log("[instagram-recent] Діалогів у вікні відновлення", threads.length);
    }
    let pageResult: GraphResult = firstPage;
    for (let i = 0; !backfill && i < CONVERSATION_LIMIT; i += 1) {
      if (graphFailed(pageResult)) break;
      const rows = Array.isArray(pageResult.data.data) ? (pageResult.data.data as Conversation[]) : [];
      const row = rows[0];
      if (!row?.id) break;
      threads.push({ id: String(row.id) });
      const paging = pageResult.data.paging as { cursors?: { after?: string } } | undefined;
      const after = paging?.cursors?.after || "";
      if (!after || i + 1 >= CONVERSATION_LIMIT) break;
      pageResult = await graphGet(`${pageId}/conversations`, pageToken, { ...listParams, after });
      if (graphFailed(pageResult)) {
        attempts.push({ step: `діалог ${i + 2}`, code: pageResult.code, message: pageResult.message });
        break;
      }
    }

    const recentThreads = threads;
    const forcedUsernameByThread = new Map<string, string>();

    // Ліди, у яких є лише вихідні (типово echo ManyChat після даунтайму) — шукаємо діалог за IGSID.
    const recentLeadClients = await prisma.directClient.findMany({
      where: {
        firstContactDate: { gte: since },
        instagramScopedId: { not: null },
        instagramUsername: { not: { startsWith: "__" } },
      },
      select: { id: true, instagramUsername: true, instagramScopedId: true },
      orderBy: { firstContactDate: "desc" },
      take: 80,
    });
    let orphanOutgoingRecovered = 0;
    if (recentLeadClients.length) {
      const ids = recentLeadClients.map((row) => row.id);
      const incomingCounts = await prisma.directMessage.groupBy({
        by: ["clientId"],
        where: { clientId: { in: ids }, direction: "incoming" },
        _count: { _all: true },
      });
      const hasIncoming = new Set(incomingCounts.map((row) => row.clientId));
      const orphans = recentLeadClients
        .filter((row) => row.instagramScopedId && !hasIncoming.has(row.id))
        .slice(0, ORPHAN_OUTGOING_LIMIT);
      const knownThreadIds = new Set(recentThreads.map((thread) => thread.id).filter(Boolean) as string[]);
      for (const orphan of orphans) {
        const scopedId = String(orphan.instagramScopedId || "").trim();
        if (!scopedId) continue;
        const byUser = await graphGet(`${pageId}/conversations`, pageToken, {
          platform: "instagram",
          user_id: scopedId,
          fields: "id,participants",
          limit: "1",
        });
        if (graphFailed(byUser)) {
          attempts.push({
            step: `діалог за IGSID @${orphan.instagramUsername}`,
            code: byUser.code,
            message: byUser.message,
          });
          console.warn(
            "[instagram-recent] Діалог за IGSID не вдався",
            orphan.instagramUsername,
            byUser.code,
            byUser.message,
          );
          continue;
        }
        const rows = Array.isArray(byUser.data.data) ? (byUser.data.data as Conversation[]) : [];
        const row = rows[0];
        const threadId = row?.id ? String(row.id) : "";
        if (!threadId) continue;
        forcedUsernameByThread.set(threadId, normalizeInstagram(orphan.instagramUsername) || orphan.instagramUsername);
        if (!knownThreadIds.has(threadId)) {
          recentThreads.push({
            id: threadId,
            participants: row.participants,
          });
          knownThreadIds.add(threadId);
          orphanOutgoingRecovered += 1;
        }
      }
      if (orphanOutgoingRecovered > 0) {
        console.log("[instagram-recent] Додано діалоги без вхідних", {
          orphans: orphans.length,
          added: orphanOutgoingRecovered,
        });
      }
    }

    let messageFailures = 0;
    let messageTargets = 0;
    for (const thread of recentThreads) {
      if (!thread.id) continue;
      messageTargets += 1;
      const messageFieldSets = [
        "id,created_time,from,to,message,attachments",
        "id,created_time,from,to,message",
        "id,created_time,from,message",
        "id,created_time,message",
      ];
      let listedMessages: GraphResult | null = null;
      for (const fields of messageFieldSets) {
        const fetched = await graphGet(`${thread.id}/messages`, pageToken, {
          fields,
          limit: String(options.messageLimit),
        });
        if (graphFailed(fetched)) {
          listedMessages = fetched;
          continue;
        }
        listedMessages = fetched;
        break;
      }
      if (!listedMessages || graphFailed(listedMessages)) {
        messageFailures += 1;
        if (messageFailures === 1 && listedMessages && graphFailed(listedMessages)) {
          attempts.push({
            step: "повідомлення діалогу",
            code: listedMessages.code,
            message: listedMessages.message,
          });
          console.warn("[instagram-recent] Повідомлення діалогу не вдалися", listedMessages.code, listedMessages.message);
        }
        thread.messages = { data: [] };
        continue;
      }
      const rows = Array.isArray(listedMessages.data.data) ? (listedMessages.data.data as GraphMessage[]) : [];
      thread.messages = {
        data: rows.filter((message) => {
          if (!message.created_time) return false;
          const at = new Date(message.created_time);
          return !Number.isNaN(at.getTime()) && at.getTime() >= since.getTime();
        }),
      };
    }

    if (messageTargets > 0 && messageFailures === messageTargets) {
      const detail = attempts.map((attempt) => `${attempt.step}: ${attempt.message}`).join("\n");
      return NextResponse.json({
        ok: false,
        error: `Діалоги є, але повідомлення за ${options.lookbackDays} дн. Meta не віддала.\n${detail}`,
        attempts,
        metaCode: attempts[attempts.length - 1]?.code ?? null,
      });
    }

    type Pulled = {
      graphId: string;
      conversationId: string;
      at: Date;
      direction: "incoming" | "outgoing";
      text: string;
      username: string | null;
      name: string | null;
      igsid: string | null;
    };
    const pulled: Pulled[] = [];
    const igsidByUsername = new Map<string, string>();

    for (const thread of recentThreads) {
      const people = (thread.participants?.data || []).map((person) => asPerson(person)).filter(Boolean) as Person[];
      const messages = thread.messages?.data || [];
      const forcedUsername = thread.id ? forcedUsernameByThread.get(String(thread.id)) || null : null;
      for (const message of messages) {
        const from = asPerson(message.from);
        const toPeople = (message.to?.data || []).map((person) => asPerson(person)).filter(Boolean) as Person[];
        const fromUsername = normalizeInstagram(from?.username);
        const outgoing =
          (Boolean(igId) && from?.id === igId) || (Boolean(igUsername) && fromUsername === igUsername);
        const others = [...people, ...toPeople, ...(outgoing ? [] : from ? [from] : [])].filter((person) => {
          const username = normalizeInstagram(person.username);
          if (person.id && person.id === igId) return false;
          if (username && username === igUsername) return false;
          return true;
        });
        const clientPerson =
          others.find((person) => normalizeInstagram(person.username)) || others[0] || null;
        const text = (message.message || "").trim() || (message.attachments?.data?.length ? "📷 медіа" : "(без тексту)");
        const at = message.created_time ? new Date(message.created_time) : null;
        if (!message.id || !at || Number.isNaN(at.getTime()) || at.getTime() < since.getTime()) continue;
        const clientUsername = normalizeInstagram(clientPerson?.username) || forcedUsername;
        const clientIgsid = clientPerson?.id ? String(clientPerson.id) : null;
        if (clientUsername && clientIgsid) igsidByUsername.set(clientUsername, clientIgsid);
        pulled.push({
          graphId: String(message.id),
          conversationId: thread.id ? String(thread.id) : "",
          at,
          direction: outgoing ? "outgoing" : "incoming",
          text: text.slice(0, 4000),
          username: clientUsername,
          name: clientPerson?.name?.trim() || null,
          igsid: clientIgsid,
        });
      }
    }

    pulled.sort((a, b) => b.at.getTime() - a.at.getTime());

    const usernameByConversation = new Map<string, string>();
    for (const [threadId, username] of forcedUsernameByThread) {
      usernameByConversation.set(threadId, username);
    }
    for (const item of pulled) {
      if (item.username && item.conversationId) usernameByConversation.set(item.conversationId, item.username);
    }
    for (const item of pulled) {
      if (!item.username && item.conversationId) {
        const known = usernameByConversation.get(item.conversationId);
        if (known) item.username = known;
      }
    }

    const usernames = [...new Set(
      pulled
        .map((item) => (item.username ? normalizeInstagram(item.username) : null))
        .filter(Boolean),
    )] as string[];

    if (options.dryRun) {
      // Перегляд: хто з діалогів ще не має картки і коли написав уперше. Нічого не записуємо.
      const known = usernames.length
        ? await prisma.directClient.findMany({
            where: { instagramUsername: { in: usernames } },
            select: { instagramUsername: true },
          })
        : [];
      const knownSet = new Set(known.map((row) => row.instagramUsername));
      const missing = usernames
        .filter((username) => !knownSet.has(username))
        .map((username) => {
          const mine = pulled.filter((item) => normalizeInstagram(item.username || "") === username);
          const firstIncoming = mine
            .filter((item) => item.direction === "incoming")
            .sort((a, b) => a.at.getTime() - b.at.getTime())[0];
          return {
            username,
            firstIncoming: firstIncoming ? kyivStamp(firstIncoming.at) : null,
            text: firstIncoming ? firstIncoming.text.slice(0, 120) : null,
            // Без вхідного — лише наші повідомлення: картка для Переписок, не лід.
            wouldBeLead: Boolean(firstIncoming),
          };
        });
      console.log("[instagram-recent] Перегляд відновлення", {
        threads: recentThreads.length,
        messages: pulled.length,
        usernames: usernames.length,
        missing: missing.length,
        missingLeads: missing.filter((row) => row.wouldBeLead).length,
      });
      return NextResponse.json({
        ok: true,
        dryRun: true,
        lookbackDays: options.lookbackDays,
        conversations: recentThreads.length,
        messages: pulled.length,
        usernames: usernames.length,
        missingLeads: missing.filter((row) => row.wouldBeLead).length,
        missing,
        attempts,
      });
    }

    // Якщо після даунтайму Vercel вебхук не створив лід — створюємо з Graph (кнопка #6).
    let createdLeads = 0;
    for (const username of usernames) {
      const existingClient = await prisma.directClient.findFirst({
        where: { instagramUsername: username },
        select: { id: true, leadAgency: true },
      });
      if (existingClient) continue;
      const firstIncoming = pulled
        .filter((item) => item.direction === "incoming" && normalizeInstagram(item.username || "") === username)
        .sort((a, b) => a.at.getTime() - b.at.getTime())[0];
      const receivedAt = firstIncoming?.at ?? new Date();
      // Лише наші повідомлення (людина ще не писала) — картка для Переписок, не лід.
      const created = await ensureDirectLeadClient({ username, receivedAt, outgoingFirst: !firstIncoming });
      createdLeads += 1;
      if (firstIncoming?.text) {
        await assignLeadSourceFromFirstIncoming({
          clientId: created.id,
          leadAgency: created.leadAgency,
          text: firstIncoming.text,
          username,
        }).catch((err) => {
          console.warn("[instagram-recent] assignLeadSource:", err instanceof Error ? err.message : String(err));
        });
      }
      console.log("[instagram-recent] Створено лід з Graph", { username, id: created.id });
    }

    const clients = usernames.length
      ? await prisma.directClient.findMany({
          where: { instagramUsername: { in: usernames } },
          select: {
            id: true,
            instagramUsername: true,
            firstName: true,
            lastName: true,
            lastMessageAt: true,
            leadAgency: true,
            firstContactDate: true,
            state: true,
          },
        })
      : [];
    const clientByUsername = new Map(clients.map((client) => [client.instagramUsername, client]));
    // Зберігаємо IGSID з учасників діалогу — потрібно для аватарок Graph і відповідей CRM.
    for (const client of clients) {
      const uname = normalizeInstagram(client.instagramUsername);
      const igsid = uname ? igsidByUsername.get(uname) : null;
      if (!igsid) continue;
      try {
        await prisma.directClient.update({
          where: { id: client.id },
          data: { instagramScopedId: igsid },
        });
      } catch (scopedErr) {
        console.warn(
          "[instagram-recent] scoped id:",
          scopedErr instanceof Error ? scopedErr.message : String(scopedErr),
        );
      }
    }
    const clientIds = clients.map((client) => client.id);
    const existing = clientIds.length
      ? await prisma.directMessage.findMany({
          where: { clientId: { in: clientIds } },
          select: { clientId: true, messageId: true, text: true, direction: true, receivedAt: true, source: true },
          orderBy: { receivedAt: "desc" },
          take: 4000,
        })
      : [];

    const knownIds = new Set(existing.map((row) => row.messageId).filter(Boolean) as string[]);
    const hadIncomingBefore = new Set(
      // Коментарі під постами — не вхідне Direct.
      existing
        .filter((row) => row.direction === "incoming" && row.source !== DIRECT_MESSAGE_SOURCE_COMMENT)
        .map((row) => row.clientId),
    );
    let incoming = 0;
    let outgoing = 0;
    let saved = 0;
    let duplicates = 0;
    let unmatched = 0;
    type PreviewRow = {
      time: string;
      direction: "incoming" | "outgoing";
      username: string | null;
      name: string | null;
      text: string;
      status: string;
      atMs: number;
      rank: number;
    };
    const previewRows: PreviewRow[] = [];
    const newestSaved = new Map<string, Date>();

    for (const item of pulled) {
      if (item.direction === "incoming") incoming += 1;
      else outgoing += 1;

      const usernameKey = item.username ? normalizeInstagram(item.username) : null;
      const client = usernameKey ? clientByUsername.get(usernameKey) : undefined;
      let status = "немає в таблиці клієнтів";
      let rank = 3;
      if (!client) {
        unmatched += 1;
        rank = 2;
      } else if (knownIds.has(item.graphId)) {
        duplicates += 1;
        status = "вже забрано раніше";
        rank = 4;
      } else {
        const same = existing.find((row) => {
          // Коментар з тим самим текстом — не дубль повідомлення Direct.
          if (row.source === "instagram_graph" || row.source === DIRECT_MESSAGE_SOURCE_COMMENT) return false;
          if (row.clientId !== client.id || row.direction !== item.direction) return false;
          if (Math.abs(row.receivedAt.getTime() - item.at.getTime()) > DEDUP_WINDOW_MS) return false;
          const left = normText(row.text || "");
          const right = normText(item.text);
          if (left === right) return true;
          return isMediaText(left) && isMediaText(right);
        });
        if (same) {
          duplicates += 1;
          status = same.source === "manychat" ? "вже є з ManyChat" : "вже є в історії";
          rank = 4;
        } else {
          await prisma.directMessage.create({
            data: {
              clientId: client.id,
              direction: item.direction,
              text: item.text,
              messageId: item.graphId,
              source: "instagram_graph",
              receivedAt: item.at,
              rawData: JSON.stringify({
                conversationId: item.conversationId,
                username: item.username,
                igsid: item.igsid || igsidByUsername.get(usernameKey || "") || null,
              }).slice(0, 2000),
            },
          });
          knownIds.add(item.graphId);
          existing.push({
            clientId: client.id,
            messageId: item.graphId,
            text: item.text,
            direction: item.direction,
            receivedAt: item.at,
            source: "instagram_graph",
          });
          const prev = newestSaved.get(client.id);
          if (!prev || item.at > prev) newestSaved.set(client.id, item.at);
          saved += 1;
          status = "записано в історію";
          rank = 1;
        }
      }

      previewRows.push({
        time: kyivStamp(item.at),
        direction: item.direction,
        username: item.username,
        name: item.name,
        text: item.text.length > 180 ? `${item.text.slice(0, 180)}…` : item.text,
        status,
        atMs: item.at.getTime(),
        rank,
      });
    }

    // У вікно — спочатку нові записи, дублікати старої переписки в кінець.
    previewRows.sort((a, b) => (a.rank !== b.rank ? a.rank - b.rank : b.atMs - a.atMs));
    const preview = previewRows.slice(0, PREVIEW_LIMIT).map(({ rank: _rank, atMs: _atMs, ...row }) => row);

    for (const [clientId, at] of newestSaved) {
      const client = clients.find((row) => row.id === clientId);
      if (client && (!client.lastMessageAt || at > client.lastMessageAt)) {
        await prisma.directClient.update({
          where: { id: clientId },
          data: { lastMessageAt: at },
        });
      }
    }

    // Якщо нарешті з'явилось перше вхідне (після echo-only) — джерело + firstContactDate.
    let recoveredIncoming = 0;
    for (const client of clients) {
      if (hadIncomingBefore.has(client.id)) continue;
      const firstIncoming = pulled
        .filter(
          (item) =>
            item.direction === "incoming" &&
            normalizeInstagram(item.username || "") === normalizeInstagram(client.instagramUsername),
        )
        .sort((a, b) => a.at.getTime() - b.at.getTime())[0];
      if (!firstIncoming) continue;
      const savedIncoming = existing.some(
        (row) =>
          row.clientId === client.id &&
          row.direction === "incoming" &&
          row.messageId === firstIncoming.graphId,
      );
      if (!savedIncoming) continue;
      // Людина відповіла на наше перше повідомлення або написала після коментаря — тепер лід.
      await promoteToLeadOnFirstDirect(client.id, firstIncoming.at);
      let sourceCode: string | null = client.leadAgency;
      if (firstIncoming.text) {
        sourceCode = await assignLeadSourceFromFirstIncoming({
          clientId: client.id,
          leadAgency: client.leadAgency,
          text: firstIncoming.text,
          username: client.instagramUsername,
        }).catch((err) => {
          console.warn("[instagram-recent] assignLeadSource recover:", err instanceof Error ? err.message : String(err));
          return null;
        });
      }
      if (!sourceCode && client.state === DIRECT_STATE_COMMENT) await assignCommentLeadSource(client.id);
      if (!client.firstContactDate || firstIncoming.at < client.firstContactDate) {
        await prisma.directClient.update({
          where: { id: client.id },
          data: { firstContactDate: firstIncoming.at },
        });
      }
      recoveredIncoming += 1;
      console.log("[instagram-recent] Відновлено перше вхідне", {
        username: client.instagramUsername,
        at: firstIncoming.at.toISOString(),
        text: firstIncoming.text.slice(0, 120),
      });
    }

    // Прогрів аватарок у KV лише через Instagram Graph (ManyChat вимкнено).
    let avatarsWarmed = 0;
    try {
      const { warmInstagramAvatarCache } = await import("@/lib/direct-instagram-avatar-warm");
      for (const client of clients) {
        const uname = normalizeInstagram(client.instagramUsername);
        if (!uname) continue;
        const warm = await warmInstagramAvatarCache({
          username: uname,
          clientId: client.id,
          igsid: igsidByUsername.get(uname) || null,
        });
        if (warm.ok) avatarsWarmed += 1;
      }
    } catch (warmErr) {
      console.warn(
        "[instagram-recent] warm avatars:",
        warmErr instanceof Error ? warmErr.message : String(warmErr),
      );
    }

    console.log("[instagram-recent] Готово", {
      threads: recentThreads.length,
      messages: pulled.length,
      incoming,
      outgoing,
      saved,
      duplicates,
      unmatched,
      createdLeads,
      orphanOutgoingRecovered,
      recoveredIncoming,
      avatarsWarmed,
    });

    return NextResponse.json({
      ok: true,
      instagramUsername: igUsername || null,
      conversations: recentThreads.length,
      messages: pulled.length,
      lookbackDays: options.lookbackDays,
      incoming,
      outgoing,
      saved,
      duplicates,
      unmatched,
      createdLeads,
      orphanOutgoingRecovered,
      recoveredIncoming,
      avatarsWarmed,
      preview,
    });
  } catch (error) {
    const message = sanitize(error instanceof Error ? error.message : String(error));
    console.error("[instagram-recent] Запит не вдався", message);
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}
