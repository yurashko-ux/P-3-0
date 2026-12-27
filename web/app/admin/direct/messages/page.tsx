// Розділ «Переписки»: клієнти, ліди (Instagram) і WhatsApp-бот. Джерело лише показується.

"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { kyivDayFromISO } from "@/lib/altegio/records-grouping";
import { hasNormalInstagramUsername } from "@/lib/altegio/client-utils";
import type { DirectClient } from "@/lib/direct-types";
import { AvatarSlot, WithCornerRedDot } from "../_components/DirectClientTableAvatar";
import {
  LeadBadgeIcon,
  SpendCircleBadge,
  SpendMegaBadge,
  SpendStarBadge,
} from "../_components/DirectClientTableRowBadges";
import { formatDateDDMMYY } from "../_components/direct-client-table-formatters";
import { LeadAgencyMark, LeadAgencyPending, StateIcon } from "../_components/StateIcon";
import { formatReplyAvgMinutes, formatWaitingClock, waitingElapsedMs } from "@/lib/direct-reply-time";
import { MessagesHistoryModal } from "../_components/MessagesHistoryModal";
import { PhoneCopyButton } from "../_components/PhoneCopyButton";
import { WhatsAppChatModal } from "../_components/WhatsAppChatModal";

type MessageRow = {
  id: string;
  firstName: string | null;
  lastName: string | null;
  instagramUsername: string;
  phone?: string | null;
  firstContactDate: string;
  lastMessageAt?: string | null;
  messagesTotal?: number;
  chatNeedsAttention?: boolean;
  chatStatusId?: string | null;
  leadAgency?: string | null;
  leadAdId?: string | null;
  /** Стан картки: comment (лише коментар) / outgoing-first (написали ми) — ще не лід. */
  state?: string | null;
  sourceName?: string | null;
  sourceMark?: string | null;
  spent?: number | null;
  visits?: number | null;
  altegioClientId?: number | null;
  replyAvgMinutes?: number | null;
  waitingSince?: string | null;
  /** День нагадування (YYYY-MM-DD, Київ) з картки. */
  callbackReminderKyivDay?: string | null;
  /** Настав день нагадування, а ми ще не написали — тримаємо вгорі. */
  reminderPinned?: boolean;
};

type Audience = "clients" | "leads";

const PAGE_SIZE = 40;
/** Має збігатися з PAGE_SIZE_MAX на /api/admin/direct/messages. */
const PAGE_SIZE_MAX = 200;
const TODAY_ROW_SEPARATOR = "inset 0 -3px 0 #111111";

function getClientName(c: MessageRow): string {
  const parts = [c.firstName, c.lastName].filter(Boolean);
  return parts.length > 0 ? parts.join(" ") : c.instagramUsername;
}

function buildDirectClientHref(clientId: string, label?: string): string {
  const params = new URLSearchParams();
  params.set("clientIds", clientId);
  params.set("source", "messagesLead");
  if (label) params.set("label", label);
  return `/admin/direct?${params.toString()}`;
}

function isMessageToday(iso: string | null | undefined, todayKyiv: string): boolean {
  if (!iso) return false;
  return kyivDayFromISO(iso) === todayKyiv;
}

function sourceLabel(leadAgency?: string | null, leadAdId?: string | null, sourceName?: string | null): string {
  if (sourceName) return sourceName;
  if (!leadAgency && leadAdId) return "Оголошення без призначеного джерела";
  return leadAgency || "";
}

/** Стани «ще не лід»: замість хмарки — їхня іконка. */
const NOT_YET_LEAD_TITLES: Record<string, string> = {
  comment: "Лише коментар у Instagram або Facebook — у Direct ще не писала (не лід)",
  "outgoing-first": "Розмову почали ми — людина ще не відповіла (не лід)",
};

/** Хмарка як у Direct, знак джерела зверху. Без вибору. */
function LeadSourceCloud({
  state,
  firstContactDate,
  leadAgency,
  leadAdId,
  sourceName,
  sourceMark,
}: {
  state?: string | null;
  firstContactDate?: string | null;
  leadAgency?: string | null;
  leadAdId?: string | null;
  sourceName?: string | null;
  sourceMark?: string | null;
}) {
  const notYetLeadTitle = state ? NOT_YET_LEAD_TITLES[state] : undefined;
  if (state && notYetLeadTitle) {
    return (
      <span className="inline-flex items-center justify-center text-[18px] leading-none" title={notYetLeadTitle}>
        <StateIcon state={state} size={20} />
      </span>
    );
  }
  const today = kyivDayFromISO(new Date().toISOString());
  const firstDay = firstContactDate ? kyivDayFromISO(firstContactDate) : "";
  const isNewToday = Boolean(firstDay && firstDay === today);
  const titleBase = isNewToday ? "Новий лід (перший контакт сьогодні)" : "Повідомлення";
  const label = sourceLabel(leadAgency, leadAdId, sourceName);
  const title = label ? `${titleBase} · ${label}` : titleBase;
  const icon = (
    <span className="inline-flex origin-center scale-[1.4]">
      <StateIcon state={isNewToday ? "new-lead" : "message"} size={20} />
    </span>
  );
  const marked =
    leadAgency && sourceMark ? (
      <LeadAgencyMark mark={sourceMark}>{icon}</LeadAgencyMark>
    ) : !leadAgency && leadAdId ? (
      <LeadAgencyPending>{icon}</LeadAgencyPending>
    ) : (
      icon
    );
  return (
    <span className="inline-flex items-center justify-center" title={title}>
      {marked}
    </span>
  );
}

/** Зірка і кружечок витрат — ті самі пороги, що в колонці імені Direct. */
function ClientSpendBadge({ spent, altegioClientId }: { spent?: number | null; altegioClientId?: number | null }) {
  if (!altegioClientId) return <LeadBadgeIcon />;
  const spendValue = Number(spent) || 0;
  if (spendValue > 1000000) return <SpendMegaBadge />;
  if (spendValue >= 100000) {
    const showNumber = spendValue > 200000;
    const number = Math.min(9, Math.max(1, Math.floor(spendValue / 100000)));
    return <SpendStarBadge size={showNumber ? 22 : 18} number={showNumber ? number : undefined} fontSize={showNumber ? 8 : 12} />;
  }
  if (spendValue >= 20000) {
    const number = Math.min(9, Math.max(2, Math.floor(spendValue / 10000)));
    return <SpendCircleBadge number={number} />;
  }
  if (spendValue >= 10000) return <SpendCircleBadge number={1} />;
  return <SpendCircleBadge />;
}

/** Клік по бейджу → профіль Instagram (замість окремої колонки). */
function InstagramBadgeLink({
  username,
  children,
}: {
  username?: string | null;
  children: ReactNode;
}) {
  const raw = (username || "").replace(/^@/, "").trim();
  if (!hasNormalInstagramUsername(raw)) {
    return <span className="inline-flex shrink-0">{children}</span>;
  }
  return (
    <a
      href={`https://instagram.com/${encodeURIComponent(raw)}`}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex shrink-0 hover:opacity-80"
      title={`Відкрити @${raw} в Instagram`}
      onClick={(e) => e.stopPropagation()}
    >
      {children}
    </a>
  );
}

/** Колір кнопки «Очистити» у фільтрах Direct (Tailwind pink-500 / #EC4899). */
const WAITING_INST_PILL_CLASS = "bg-pink-500 text-white";

function ReplyTimeCell({ row, now }: { row: MessageRow; now: number }) {
  // Годинник лише для незакритих розмов (клієнт чекає нашої відповіді).
  if (row.waitingSince) {
    const since = new Date(row.waitingSince).getTime();
    const clock = formatWaitingClock(waitingElapsedMs(since, now));
    return (
      <span className="whitespace-nowrap font-medium tabular-nums" title="Клієнт чекає відповіді">
        {clock}
      </span>
    );
  }
  if (typeof row.replyAvgMinutes === "number") {
    return (
      <span className="whitespace-nowrap tabular-nums" title="Середній час відповіді">
        {formatReplyAvgMinutes(row.replyAvgMinutes)}
      </span>
    );
  }
  return null;
}

function formatReminderDay(ymd: string | null | undefined): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd || "");
  return m ? `${m[3]}.${m[2]}.${m[1].slice(2)}` : "—";
}

function sortRowsByLastMessage(rows: MessageRow[]): MessageRow[] {
  return [...rows].sort((a, b) => {
    if (Boolean(a.reminderPinned) !== Boolean(b.reminderPinned)) return a.reminderPinned ? -1 : 1;
    const ta = a.lastMessageAt ? new Date(a.lastMessageAt).getTime() : 0;
    const tb = b.lastMessageAt ? new Date(b.lastMessageAt).getTime() : 0;
    const na = Number.isFinite(ta) ? ta : 0;
    const nb = Number.isFinite(tb) ? tb : 0;
    if (nb !== na) return nb - na;
    return String(a.id).localeCompare(String(b.id));
  });
}

function useConversationList(audience: Audience) {
  const [rows, setRows] = useState<MessageRow[]>([]);
  const [total, setTotal] = useState(0);
  const [waitingCount, setWaitingCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Ігноруємо застарілі відповіді, якщо вже пішов новіший load.
  const loadGenRef = useRef(0);
  // Скільки рядків уже відкрито («Завантажити ще») — silent poll не повинен скидати до 40.
  const loadedCountRef = useRef(PAGE_SIZE);
  // Щоб спінер не зависав, коли старий non-silent load скасовано новішим.
  const pendingLoadsRef = useRef(0);

  const load = useCallback(
    async (offset: number, append: boolean, opts?: { silent?: boolean }) => {
      const silent = Boolean(opts?.silent);
      const gen = ++loadGenRef.current;
      if (append) setLoadingMore(true);
      else if (!silent) {
        pendingLoadsRef.current += 1;
        setLoading(true);
      }
      if (!silent) setError(null);
      try {
        const params = new URLSearchParams();
        params.set("audience", audience);
        params.set("offset", String(offset));
        // Тихий refresh з offset=0: беремо весь уже відкритий обсяг, не лише першу сторінку.
        const limit =
          silent && !append && offset === 0
            ? Math.min(Math.max(PAGE_SIZE, loadedCountRef.current), PAGE_SIZE_MAX)
            : PAGE_SIZE;
        params.set("limit", String(limit));
        params.set("_t", String(Date.now()));
        const res = await fetch(`/api/admin/direct/messages?${params.toString()}`, {
          cache: "no-store",
          credentials: "include",
          headers: { "Cache-Control": "no-cache", Pragma: "no-cache" },
        });
        const data = await res.json().catch(() => ({}));
        if (gen !== loadGenRef.current) return;
        if (!res.ok || !data.ok) {
          throw new Error(data.error || "Не вдалося завантажити переписки");
        }
        const next = (data.clients || []) as MessageRow[];
        setTotal(typeof data.total === "number" ? data.total : next.length);
        if (typeof data.waitingCount === "number") setWaitingCount(data.waitingCount);
        setRows((prev) => {
          if (append) {
            const seen = new Set(prev.map((row) => row.id));
            const merged = [...prev, ...next.filter((row) => !seen.has(row.id))];
            loadedCountRef.current = merged.length;
            return merged;
          }
          // Тихий poll: API — джерело правди для карток з відповіді; хвіст «Завантажити ще» лишаємо.
          if (silent && prev.length > next.length) {
            const byId = new Map(next.map((row) => [row.id, row]));
            const merged = prev.map((row) => byId.get(row.id) || row);
            for (const row of next) {
              if (!prev.some((p) => p.id === row.id)) merged.push(row);
            }
            const sorted = sortRowsByLastMessage(merged);
            loadedCountRef.current = sorted.length;
            return sorted;
          }
          // Тихий poll тієї ж/меншої сторінки: не відкатуємо новішу локальну дату після bump.
          if (silent && prev.length > 0) {
            const prevById = new Map(prev.map((row) => [row.id, row]));
            const merged = next.map((row) => {
              const old = prevById.get(row.id);
              if (!old?.lastMessageAt || !row.lastMessageAt) return row;
              const oldMs = new Date(old.lastMessageAt).getTime();
              const nextMs = new Date(row.lastMessageAt).getTime();
              if (Number.isFinite(oldMs) && Number.isFinite(nextMs) && oldMs > nextMs) {
                return {
                  ...row,
                  lastMessageAt: old.lastMessageAt,
                  waitingSince:
                    row.waitingSince != null ? row.waitingSince : old.waitingSince,
                };
              }
              return row;
            });
            loadedCountRef.current = merged.length;
            return sortRowsByLastMessage(merged);
          }
          loadedCountRef.current = next.length;
          return sortRowsByLastMessage(next);
        });
        if (silent) setError(null);
      } catch (err) {
        if (gen !== loadGenRef.current) return;
        // Тихе оновлення: лишаємо поточний список, без мигання порожнім екраном.
        if (!silent) {
          setError(err instanceof Error ? err.message : "Помилка завантаження");
          if (!append) {
            setRows([]);
            setWaitingCount(0);
            loadedCountRef.current = PAGE_SIZE;
          }
        }
      } finally {
        if (append) {
          if (gen === loadGenRef.current) setLoadingMore(false);
        } else if (!silent) {
          pendingLoadsRef.current = Math.max(0, pendingLoadsRef.current - 1);
          if (pendingLoadsRef.current === 0) setLoading(false);
        }
      }
    },
    [audience]
  );

  /** Миттєво підняти картку в UI (історія вже бачить нове повідомлення, список ще ні). */
  const bumpClient = useCallback(
    (info: { clientId: string; lastMessageAt: string | null; newestDirection?: string | null }) => {
      const at = info.lastMessageAt;
      const atMs = at ? new Date(at).getTime() : NaN;
      if (!info.clientId || !Number.isFinite(atMs)) return;
      setRows((prev) => {
        const idx = prev.findIndex((row) => row.id === info.clientId);
        if (idx < 0) return prev;
        const prevAt = prev[idx].lastMessageAt ? new Date(prev[idx].lastMessageAt!).getTime() : 0;
        // Нічого новішого за рядок списку — не чіпаємо ні колір, ні місце (відкриття історії ≠ нове повідомлення).
        if (Number.isFinite(prevAt) && prevAt >= atMs) return prev;
        const direction = String(info.newestDirection || "").toLowerCase();
        const updated: MessageRow = {
          ...prev[idx],
          lastMessageAt: at,
          // Адміністратор написав — закріплення за нагадуванням знімаємо.
          reminderPinned: direction === "outgoing" ? false : prev[idx].reminderPinned,
          waitingSince:
            direction === "outgoing"
              ? null
              : direction === "incoming"
                ? prev[idx].waitingSince || at
                : prev[idx].waitingSince,
        };
        return sortRowsByLastMessage([updated, ...prev.filter((row) => row.id !== info.clientId)]);
      });
    },
    []
  );

  useEffect(() => {
    void load(0, false);
  }, [load]);

  // Поки сторінка відкрита — підтягуємо нові повідомлення, щоб картка піднімалась без F5.
  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === "hidden") return;
      void load(0, false, { silent: true });
    };
    const timer = window.setInterval(refresh, 15_000);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [load]);

  return { rows, total, waitingCount, loading, loadingMore, error, load, bumpClient };
}

function ConversationTable({
  title,
  emptyText,
  rows,
  total,
  waitingCount,
  loading,
  loadingMore,
  error,
  onLoadMore,
  todayKyiv,
  onOpenMessages,
  onOpenAvatar,
  showClientMarks,
  showLeadBadge,
  now,
  contactKind,
}: {
  title: string;
  emptyText: string;
  waitingCount: number;
  rows: MessageRow[];
  total: number;
  loading: boolean;
  loadingMore: boolean;
  error: string | null;
  onLoadMore: () => void;
  todayKyiv: string;
  onOpenMessages: (row: MessageRow) => void;
  onOpenAvatar: (avatar: { src: string; username: string }) => void;
  showClientMarks?: boolean;
  /** Для лідів — завжди синій кружечок (не бейдж витрат). */
  showLeadBadge?: boolean;
  now: number;
  contactKind: Audience;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onWheel = (event: WheelEvent) => {
      if (el.scrollHeight <= el.clientHeight + 1) return;
      event.preventDefault();
      el.scrollTop += event.deltaY;
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);
  let todayBorderIndex = -1;
  for (let i = 0; i < rows.length; i += 1) {
    // Закріплені нагадуванням стоять вгорі поза хронологією — межу «сьогодні» рахуємо після них.
    if (rows[i].reminderPinned) {
      todayBorderIndex = i;
      continue;
    }
    if (!isMessageToday(rows[i].lastMessageAt, todayKyiv)) break;
    todayBorderIndex = i;
  }
  const todayBlockContinues = todayBorderIndex === rows.length - 1 && rows.length < total;
  const borderIndex = todayBlockContinues ? -1 : todayBorderIndex;

  return (
    // Ширина обох таблиць — не більше за «Клієнтів» (довгі імена лідів обрізаємо).
    <section className="min-w-0 max-w-[37rem]">
      <div className="mb-1 flex flex-wrap items-baseline gap-x-2 gap-y-0.5 px-1">
        <div className="inline-flex items-baseline gap-1">
          <h2 className="text-xs font-semibold leading-none">{title}</h2>
          <span className="text-[11px] tabular-nums text-gray-500">{total}</span>
        </div>
        <span className="text-[11px] leading-none text-gray-600" title="Розмови, де клієнт чекає відповіді">
          Очікують: <span className="tabular-nums font-semibold text-pink-600">{waitingCount}</span>
        </span>
      </div>
      {error ? (
        <div className="alert alert-error mb-1 py-1 text-sm">
          <span>{error}</span>
        </div>
      ) : null}
      <div className="card bg-base-100 shadow-sm">
        <div ref={scrollRef} className="card-body max-h-[calc(100vh-4.25rem-var(--admin-nav-h,0px))] overflow-y-auto overscroll-contain p-1">
          {loading ? (
            <div className="flex justify-center py-8">
              <span className="loading loading-spinner loading-md" />
            </div>
          ) : rows.length === 0 ? (
            <p className="py-6 text-center text-gray-500">{emptyText}</p>
          ) : (
            <table className="table table-xs w-auto [&_th]:whitespace-nowrap [&_th]:py-0.5 [&_th]:text-[11px] [&_td]:whitespace-nowrap [&_td]:py-0.5 [&_td]:text-[11px] [&_td]:!overflow-visible">
              <thead className="sticky top-0 z-10 bg-base-100">
                <tr>
                  <th className="w-8 text-right">№</th>
                  <th className="w-8" />
                  <th>Ім&apos;я</th>
                  <th className="text-center" title="Телефон">
                    Тел.
                  </th>
                  <th className="text-center">Inst</th>
                  <th>Відповідь</th>
                  <th className="text-center">Стан</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((c, index) => {
                  const username = (c.instagramUsername || "").replace(/^@/, "");
                  const avatarSrc = hasNormalInstagramUsername(c.instagramUsername)
                    ? `/api/admin/direct/instagram-avatar?username=${encodeURIComponent(username)}`
                    : null;
                  const totalMessages = typeof c.messagesTotal === "number" ? c.messagesTotal : 0;
                  const needs = Boolean(c.chatNeedsAttention);
                  const hasStatus = Boolean((c.chatStatusId || "").trim());
                  const waiting = Boolean(c.waitingSince);
                  // Очікує відповіді — пігулка Inst як кнопка «Очистити» у фільтрах Direct (pink-500).
                  const countClass = waiting
                    ? WAITING_INST_PILL_CLASS
                    : totalMessages === 0
                      ? "bg-gray-200 text-gray-900"
                      : needs || !hasStatus
                        ? "bg-[#2AABEE] text-white"
                        : "bg-gray-200 text-gray-900";
                  const showDot = isMessageToday(c.lastMessageAt, todayKyiv);
                  const cellStyle = index === borderIndex ? { boxShadow: TODAY_ROW_SEPARATOR } : undefined;
                  const lastAt = formatDateDDMMYY(c.lastMessageAt);
                  const usernameRaw = c.instagramUsername || "";
                  const invalidIg = usernameRaw.startsWith("missing_instagram_")
                    ? "missing"
                    : usernameRaw === "NO INSTAGRAM" || usernameRaw.startsWith("no_instagram_")
                      ? "NO"
                      : null;
                  const badge =
                    showLeadBadge || contactKind === "leads" ? (
                      <LeadBadgeIcon />
                    ) : showClientMarks ? (
                      <ClientSpendBadge spent={c.spent} altegioClientId={c.altegioClientId} />
                    ) : null;
                  return (
                    <tr key={c.id} title={waiting ? "Клієнт чекає відповіді" : undefined}>
                      <td className="w-8 text-right tabular-nums text-gray-400" style={cellStyle}>
                        {index + 1}
                      </td>
                      <td className="w-8" style={cellStyle}>
                        {avatarSrc ? (
                          <AvatarSlot
                            size="xs"
                            avatarSrc={avatarSrc}
                            onError={(e) => {
                              (e.currentTarget as HTMLImageElement).style.display = "none";
                            }}
                            onClick={() => onOpenAvatar({ src: avatarSrc, username })}
                          />
                        ) : null}
                      </td>
                      <td style={cellStyle}>
                        <span className="inline-flex items-center gap-1">
                          {c.reminderPinned ? (
                            <span
                              className="shrink-0 rounded bg-red-600 px-1 text-[10px] font-semibold leading-4 text-white"
                              title={`Нагадування на ${formatReminderDay(c.callbackReminderKyivDay)} — закріплено, доки адміністратор не напише`}
                            >
                              🔔
                            </span>
                          ) : null}
                          {badge ? (
                            <InstagramBadgeLink username={c.instagramUsername}>{badge}</InstagramBadgeLink>
                          ) : null}
                          <span className="inline-flex flex-col items-start leading-none">
                            <Link
                              href={buildDirectClientHref(c.id, getClientName(c))}
                              className="link link-hover block max-w-[9.5rem] truncate"
                              title={getClientName(c)}
                              target="_blank"
                              rel="noopener noreferrer"
                            >
                              {getClientName(c)}
                              {showClientMarks && c.visits != null ? (
                                <span className="opacity-80">{` (${c.visits})`}</span>
                              ) : null}
                            </Link>
                            {usernameRaw.startsWith("__fb__") ? (
                              <span className="text-[10px] font-semibold leading-none text-blue-600">Facebook</span>
                            ) : null}
                            {showClientMarks && invalidIg ? (
                              <span className="text-[10px] font-semibold leading-none text-red-600">{invalidIg}</span>
                            ) : null}
                          </span>
                        </span>
                      </td>
                      <td className="text-center" style={cellStyle}>
                        {(c.phone || "").trim() ? <PhoneCopyButton phone={c.phone!.trim()} /> : null}
                      </td>
                      <td className="text-center" style={cellStyle}>
                        <span className="inline-flex flex-col items-center gap-0.5">
                          <WithCornerRedDot show={showDot} title="Тригер: нове повідомлення">
                            <button
                              type="button"
                              className={`inline-flex h-4 min-w-[1.25rem] items-center justify-center rounded-full px-1.5 text-[11px] tabular-nums leading-none ${countClass}`}
                              title={
                                lastAt !== "-"
                                  ? `Останнє повідомлення: ${lastAt}. Відкрити переписку`
                                  : "Відкрити переписку"
                              }
                              onClick={() => onOpenMessages(c)}
                            >
                              {totalMessages}
                            </button>
                          </WithCornerRedDot>
                          {lastAt !== "-" ? (
                            <span className="text-[10px] leading-none opacity-60" title={`Останнє повідомлення: ${lastAt}`}>
                              {lastAt}
                            </span>
                          ) : null}
                        </span>
                      </td>
                      <td style={cellStyle}>
                        <ReplyTimeCell row={c} now={now} />
                      </td>
                      <td className="text-center !overflow-visible" style={cellStyle}>
                        <LeadSourceCloud
                          state={c.state}
                          firstContactDate={c.firstContactDate}
                          leadAgency={c.leadAgency}
                          leadAdId={c.leadAdId}
                          sourceName={c.sourceName}
                          sourceMark={c.sourceMark}
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
          {!loading && rows.length < total ? (
            <div className="flex justify-center py-2">
              <button type="button" className="btn btn-ghost btn-xs" disabled={loadingMore} onClick={onLoadMore}>
                {loadingMore ? "Завантаження…" : "Завантажити ще"}
              </button>
            </div>
          ) : null}
        </div>
      </div>
    </section>
  );
}

type WhatsAppChatRow = {
  waId: string;
  name: string | null;
  lastAt: string;
  lastText: string | null;
  lastDirection: "in" | "out";
  messageCount: number;
  waiting: boolean;
  windowOpen: boolean;
  source: { kind: "qr"; qrNumber: number | null; name: string } | { kind: "site" } | { kind: "direct" };
  client: { id: string; name: string } | null;
};

function waSourceLabel(s: WhatsAppChatRow["source"]): string {
  if (s.kind === "qr") return `QR №${s.qrNumber ?? "?"}`;
  return s.kind === "site" ? "Сайт" : "Напряму";
}

function waTimeLabel(iso: string, todayKyiv: string): string {
  const day = kyivDayFromISO(iso);
  const time = new Intl.DateTimeFormat("uk-UA", { timeZone: "Europe/Kyiv", hour: "2-digit", minute: "2-digit" }).format(new Date(iso));
  if (day === todayKyiv) return time;
  return `${day.slice(8, 10)}.${day.slice(5, 7)} ${time}`;
}

/** Чати WhatsApp-бота (офлайн-ліди): останні зверху, рожева крапка — клієнт чекає відповіді. */
function WhatsAppConversationTable({ todayKyiv, onOpen, reloadKey }: { todayKyiv: string; onOpen: (row: WhatsAppChatRow) => void; reloadKey: number }) {
  const [rows, setRows] = useState<WhatsAppChatRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/admin/whatsapp/chats", { credentials: "include", cache: "no-store" });
      const json = (await res.json()) as { ok: boolean; rows?: WhatsAppChatRow[]; error?: string };
      if (!res.ok || !json.ok) throw new Error(json.error || "Не вдалося завантажити WhatsApp-чати");
      setRows(json.rows || []);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Помилка");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(), 30_000);
    return () => window.clearInterval(timer);
  }, [load, reloadKey]);

  const waiting = rows.filter((r) => r.waiting).length;

  return (
    <section className="min-w-0 max-w-[30rem]">
      <div className="mb-1 flex flex-wrap items-baseline gap-x-2 gap-y-0.5 px-1">
        <div className="inline-flex items-baseline gap-1">
          <h2 className="text-xs font-semibold leading-none">WhatsApp-бот</h2>
          <span className="text-[11px] tabular-nums text-gray-500">{rows.length}</span>
        </div>
        <span className="text-[11px] leading-none text-gray-600" title="Чати, де остання репліка від клієнта">
          Очікують: <span className="tabular-nums font-semibold text-pink-600">{waiting}</span>
        </span>
        <Link href="/admin/direct/stats/offline-leads" className="text-[11px] leading-none text-blue-600 hover:underline">
          Офлайн ліди →
        </Link>
      </div>
      {error ? <div className="alert alert-error mb-1 py-1 text-sm">{error}</div> : null}
      <div className="card bg-base-100 shadow-sm">
        <div className="card-body max-h-[calc(100vh-4.25rem-var(--admin-nav-h,0px))] overflow-y-auto overscroll-contain p-1">
          {loading ? (
            <div className="flex justify-center py-8">
              <span className="loading loading-spinner loading-md" />
            </div>
          ) : rows.length === 0 ? (
            <p className="py-6 text-center text-gray-500">У WhatsApp-бот ще ніхто не писав.</p>
          ) : (
            <table className="table table-xs w-full [&_td]:py-0.5 [&_td]:text-[11px] [&_th]:py-0.5 [&_th]:text-[11px]">
              <thead className="sticky top-0 z-10 bg-base-100">
                <tr>
                  <th>Клієнт</th>
                  <th>Останнє</th>
                  <th>Джерело</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.waId} className="cursor-pointer hover:bg-gray-50" onClick={() => onOpen(r)}>
                    <td className="max-w-[10rem]">
                      <div className="flex items-center gap-1">
                        <span className={`h-2 w-2 shrink-0 rounded-full ${r.waiting ? "bg-pink-500" : "bg-transparent"}`} />
                        <span className="truncate font-medium">{r.client?.name || r.name || `+${r.waId}`}</span>
                      </div>
                      <div className="pl-3 text-[10px] text-gray-500">+{r.waId}</div>
                    </td>
                    <td className="max-w-[13rem]">
                      <div className="truncate">
                        {r.lastDirection === "out" ? <span className="text-gray-400">Ми: </span> : null}
                        {r.lastText || "—"}
                      </div>
                      <div className="text-[10px] tabular-nums text-gray-400">
                        {waTimeLabel(r.lastAt, todayKyiv)} · {r.messageCount}
                        {!r.windowOpen ? " · 24 год минуло" : ""}
                      </div>
                    </td>
                    <td className="whitespace-nowrap text-gray-600">{waSourceLabel(r.source)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </section>
  );
}

export default function DirectMessagesPage() {
  const clients = useConversationList("clients");
  const leads = useConversationList("leads");
  const [messagesClient, setMessagesClient] = useState<MessageRow | null>(null);
  const [messagesContactKind, setMessagesContactKind] = useState<Audience>("clients");
  const [fullscreenAvatar, setFullscreenAvatar] = useState<{ src: string; username: string } | null>(null);
  const [waChat, setWaChat] = useState<{ waId: string; name: string | null } | null>(null);
  const [waReload, setWaReload] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const todayKyiv = kyivDayFromISO(new Date().toISOString());

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const openMessages = (kind: Audience) => (row: MessageRow) => {
    setMessagesContactKind(kind);
    setMessagesClient(row);
  };

  return (
    <div className="w-full max-w-full min-w-0 px-2 pb-2 pt-1">
      <div className="mb-1 flex flex-wrap items-center gap-1">
        {/* Перехід до Direct / Лідів — у спільній панелі розділів (AdminTopNav) */}
        <h1 className="px-1 text-sm font-semibold leading-none">Переписки</h1>
      </div>

      <div className="flex flex-wrap items-start gap-2">
        <ConversationTable
          title="Клієнти"
          showClientMarks
          contactKind="clients"
          emptyText="Клієнтів із перепискою немає."
          rows={clients.rows}
          total={clients.total}
          waitingCount={clients.waitingCount}
          loading={clients.loading}
          loadingMore={clients.loadingMore}
          error={clients.error}
          onLoadMore={() => void clients.load(clients.rows.length, true)}
          todayKyiv={todayKyiv}
          now={now}
          onOpenMessages={openMessages("clients")}
          onOpenAvatar={setFullscreenAvatar}
        />
        <ConversationTable
          title="Ліди"
          showLeadBadge
          contactKind="leads"
          emptyText="Лідів без консультації немає."
          rows={leads.rows}
          total={leads.total}
          waitingCount={leads.waitingCount}
          loading={leads.loading}
          loadingMore={leads.loadingMore}
          error={leads.error}
          onLoadMore={() => void leads.load(leads.rows.length, true)}
          todayKyiv={todayKyiv}
          now={now}
          onOpenMessages={openMessages("leads")}
          onOpenAvatar={setFullscreenAvatar}
        />
        <WhatsAppConversationTable
          todayKyiv={todayKyiv}
          reloadKey={waReload}
          onOpen={(row) => setWaChat({ waId: row.waId, name: row.client?.name || row.name })}
        />
      </div>
      <WhatsAppChatModal
        waId={waChat?.waId ?? null}
        fallbackName={waChat?.name}
        onClose={() => {
          setWaChat(null);
          setWaReload((n) => n + 1);
        }}
      />

      {fullscreenAvatar ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black bg-opacity-75"
          onClick={() => setFullscreenAvatar(null)}
        >
          <img
            src={fullscreenAvatar.src}
            alt={fullscreenAvatar.username}
            className="max-h-[90vh] max-w-[90vw] object-contain"
            onClick={(e) => e.stopPropagation()}
          />
        </div>
      ) : null}
      <MessagesHistoryModal
        hideStatusPanel
        client={messagesClient as unknown as DirectClient | null}
        isOpen={messagesClient != null}
        channel="instagram"
        contactKind={messagesContactKind === "leads" ? "lead" : "client"}
        onHistoryLoaded={(info) => {
          // Миттєво підняти картку в UI, потім підтвердити з API.
          clients.bumpClient(info);
          leads.bumpClient(info);
          void clients.load(0, false, { silent: true });
          void leads.load(0, false, { silent: true });
        }}
        onClose={() => {
          setMessagesClient(null);
          void clients.load(0, false, { silent: true });
          void leads.load(0, false, { silent: true });
        }}
      />
    </div>
  );
}
