// web/app/admin/direct/stats/offline-leads/page.tsx
// Офлайн ліди: усі, хто написав у WhatsApp-бот (QR готелю, англомовний сайт, напряму), за місяць першого повідомлення.
// Структура як у «Ліди» (онлайн): місяць, лічильники-фільтри в шапці, таблиця; переписка — у вікні WhatsApp.

"use client";

import { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { kyivDayFromISO } from "@/lib/altegio/records-grouping";
import { WhatsAppChatModal } from "../../_components/WhatsAppChatModal";

type Source = { kind: "qr"; code: string; qrNumber: number | null; name: string } | { kind: "site" } | { kind: "direct" };

type Row = {
  waId: string;
  name: string | null;
  firstAt: string;
  lastAt: string;
  lastText: string | null;
  lastDirection: "in" | "out";
  messageCount: number;
  incomingCount: number;
  waiting: boolean;
  windowOpen: boolean;
  source: Source;
  request: { botRequestId: string; service: string; kyivDay: string; time: string; status: string } | null;
  client: {
    id: string;
    name: string;
    state: string | null;
    statusId: string;
    consultationBookingDate: string | null;
    consultationDate: string | null;
    consultationAttended: boolean | null;
    paidServiceDate: string | null;
    visits: number | null;
    spent: number | null;
  } | null;
};

type Filter =
  | { kind: "source"; key: string }
  | { kind: "waiting" }
  | { kind: "request" }
  | { kind: "consultation" }
  | null;

const WEEKDAYS_UK = ["нд", "пн", "вт", "ср", "чт", "пт", "сб"];

function buildMonthOptions(): Array<{ value: string; label: string }> {
  const out: Array<{ value: string; label: string }> = [];
  let y = 2026;
  let mo = 1;
  for (let i = 0; i < 24; i++) {
    const value = `${y}-${String(mo).padStart(2, "0")}`;
    const label = new Intl.DateTimeFormat("uk-UA", { month: "long", year: "numeric", timeZone: "Europe/Kyiv" }).format(
      new Date(Date.UTC(y, mo - 1, 15, 12)),
    );
    out.push({ value, label });
    mo += 1;
    if (mo > 12) {
      mo = 1;
      y += 1;
    }
  }
  return out;
}

function headerPillClass(active: boolean, count: number): string {
  const base = "inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-1.5 h-5 leading-none transition-colors";
  if (count === 0) return `${base} border-gray-200 text-gray-400 cursor-not-allowed`;
  return active
    ? `${base} border-blue-500 bg-blue-100 ring-1 ring-blue-500 cursor-pointer`
    : `${base} border-gray-300 bg-white hover:bg-gray-100 cursor-pointer`;
}

function kyivDateLabel(iso: string | null | undefined): string {
  if (!iso) return "—";
  const day = kyivDayFromISO(iso);
  const [y, m, d] = day.split("-").map(Number);
  const wd = WEEKDAYS_UK[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
  return `${wd} ${String(d).padStart(2, "0")}.${String(m).padStart(2, "0")}`;
}

function kyivTime(iso: string): string {
  return new Intl.DateTimeFormat("uk-UA", { timeZone: "Europe/Kyiv", hour: "2-digit", minute: "2-digit" }).format(new Date(iso));
}

function sourceKey(s: Source): string {
  return s.kind === "qr" ? `qr:${s.code}` : s.kind;
}

function sourceLabel(s: Source): string {
  if (s.kind === "qr") return `QR №${s.qrNumber ?? "?"} · ${s.name}`;
  if (s.kind === "site") return "Сайт";
  return "Напряму";
}

const REQUEST_STATUS: Record<string, { label: string; cls: string }> = {
  new: { label: "не підтверджено", cls: "bg-gray-200 text-gray-700" },
  confirmed: { label: "записано", cls: "bg-emerald-100 text-emerald-800" },
  cancelled: { label: "скасовано", cls: "bg-red-100 text-red-700" },
};

function buildDirectClientHref(clientId: string, label?: string): string {
  const params = new URLSearchParams();
  params.set("clientIds", clientId);
  params.set("source", "consultationClient");
  if (label) params.set("label", label);
  return `/admin/direct?${params.toString()}`;
}

/** Що відбулося з клієнтом у салоні: консультація / платний запис (з картки Direct). */
function clientProgress(c: NonNullable<Row["client"]>): string {
  if (c.paidServiceDate) return `платний запис ${kyivDateLabel(c.paidServiceDate)}`;
  if (c.consultationDate || c.consultationBookingDate) {
    const at = c.consultationDate || c.consultationBookingDate;
    const tail = c.consultationAttended === true ? " · прийшла" : c.consultationAttended === false ? " · не прийшла" : "";
    return `консультація ${kyivDateLabel(at)}${tail}`;
  }
  return c.statusId === "lead" ? "лід" : c.state || c.statusId;
}

function OfflineLeadsContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const monthOptions = useMemo(() => buildMonthOptions(), []);
  const monthFromUrl = searchParams?.get("month") || "";
  const [month, setMonth] = useState(() => {
    if (/^\d{4}-\d{2}$/.test(monthFromUrl)) return monthFromUrl;
    const m = kyivDayFromISO(new Date().toISOString()).slice(0, 7);
    return m < "2026-01" ? "2026-01" : m;
  });
  const [rows, setRows] = useState<Row[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>(null);
  const [chat, setChat] = useState<{ waId: string; name: string | null } | null>(null);

  const load = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      try {
        const res = await fetch(`/api/admin/whatsapp/leads?month=${month}`, { credentials: "include", cache: "no-store" });
        const json = (await res.json()) as { ok: boolean; rows?: Row[]; error?: string };
        if (!res.ok || !json.ok) throw new Error(json.error || "Не вдалося завантажити офлайн-лідів");
        setRows(json.rows || []);
        setError(null);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Помилка");
      } finally {
        setLoading(false);
      }
    },
    [month],
  );

  useEffect(() => {
    void load();
  }, [load]);

  const changeMonth = (value: string) => {
    setMonth(value);
    setFilter(null);
    const params = new URLSearchParams(searchParams?.toString() || "");
    params.set("month", value);
    router.replace(`/admin/direct/stats/offline-leads?${params.toString()}`);
  };

  const sourceCounts = useMemo(() => {
    const map = new Map<string, { key: string; label: string; count: number }>();
    for (const r of rows) {
      const key = sourceKey(r.source);
      const cur = map.get(key) || { key, label: sourceLabel(r.source), count: 0 };
      cur.count += 1;
      map.set(key, cur);
    }
    return Array.from(map.values()).sort((a, b) => a.label.localeCompare(b.label, "uk"));
  }, [rows]);

  const counts = useMemo(
    () => ({
      waiting: rows.filter((r) => r.waiting).length,
      request: rows.filter((r) => r.request).length,
      consultation: rows.filter((r) => r.client && (r.client.consultationBookingDate || r.client.consultationDate || r.client.paidServiceDate)).length,
    }),
    [rows],
  );

  const visible = useMemo(() => {
    if (!filter) return rows;
    return rows.filter((r) => {
      if (filter.kind === "source") return sourceKey(r.source) === filter.key;
      if (filter.kind === "waiting") return r.waiting;
      if (filter.kind === "request") return Boolean(r.request);
      return Boolean(r.client && (r.client.consultationBookingDate || r.client.consultationDate || r.client.paidServiceDate));
    });
  }, [rows, filter]);

  const toggle = (f: NonNullable<Filter>) =>
    setFilter((cur) => (cur && cur.kind === f.kind && (cur.kind !== "source" || (f.kind === "source" && cur.key === f.key)) ? null : f));
  const isActive = (f: NonNullable<Filter>) =>
    Boolean(filter && filter.kind === f.kind && (f.kind !== "source" || (filter.kind === "source" && filter.key === f.key)));

  return (
    <div className="w-full max-w-full min-w-0 px-2 pb-2 pt-1">
      <div className="mb-1 flex flex-wrap items-center gap-1">
        <h1 className="px-1 text-sm font-semibold leading-none">Офлайн ліди</h1>
        <select
          className="h-8 w-[12.5rem] shrink-0 rounded-md border border-gray-300 bg-white px-2 text-[13px] leading-8 text-gray-900"
          value={month}
          onChange={(e) => changeMonth(e.target.value)}
        >
          {monthOptions.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
        <button
          type="button"
          className="btn btn-outline btn-xs h-6 min-h-6 px-1.5 text-[10px]"
          disabled={loading}
          onClick={() => void load()}
        >
          Оновити
        </button>
        <div className="flex flex-wrap items-center gap-1 text-[11px]">
          <span className="px-1 text-gray-600">
            Усього: <span className="font-semibold tabular-nums">{rows.length}</span>
          </span>
          <button
            type="button"
            disabled={counts.waiting === 0}
            className={headerPillClass(isActive({ kind: "waiting" }), counts.waiting)}
            title="Остання репліка від клієнта — чекає відповіді"
            onClick={() => toggle({ kind: "waiting" })}
          >
            <span className="h-2.5 w-2.5 rounded-full bg-pink-500" />
            Чекають відповіді
            <span className="font-semibold tabular-nums">{counts.waiting}</span>
          </button>
          <button
            type="button"
            disabled={counts.request === 0}
            className={headerPillClass(isActive({ kind: "request" }), counts.request)}
            title="Залишили заявку на запис у боті"
            onClick={() => toggle({ kind: "request" })}
          >
            <span className="h-2.5 w-2.5 rounded-sm bg-gray-300" />
            Заявки
            <span className="font-semibold tabular-nums">{counts.request}</span>
          </button>
          <button
            type="button"
            disabled={counts.consultation === 0}
            className={headerPillClass(isActive({ kind: "consultation" }), counts.consultation)}
            title="Мають консультацію або платний запис у картці"
            onClick={() => toggle({ kind: "consultation" })}
          >
            <span className="h-2.5 w-2.5 rounded-sm bg-orange-200" />
            Консультації / записи
            <span className="font-semibold tabular-nums">{counts.consultation}</span>
          </button>
        </div>
        {sourceCounts.length > 0 && (
          <div className="flex flex-wrap items-center gap-1 border-l border-gray-300 pl-1 text-[11px]">
            {sourceCounts.map((s) => (
              <button
                key={s.key}
                type="button"
                className={headerPillClass(isActive({ kind: "source", key: s.key }), s.count)}
                onClick={() => toggle({ kind: "source", key: s.key })}
              >
                {s.label}
                <span className="font-semibold tabular-nums">{s.count}</span>
              </button>
            ))}
          </div>
        )}
        {filter && (
          <button type="button" className="btn btn-ghost btn-xs h-5 min-h-5 px-1 text-[10px]" onClick={() => setFilter(null)}>
            ✕ Скинути фільтр
          </button>
        )}
        <div className="ml-auto flex items-center gap-1">
          <Link href={`/admin/direct/stats/consultations?month=${month}`} className="btn btn-outline btn-xs h-6 min-h-6 px-1.5 text-[10px]">
            Онлайн ліди
          </Link>
          <Link href="/admin/direct/stats/commissions" className="btn btn-outline btn-xs h-6 min-h-6 px-1.5 text-[10px]">
            Комісії готелів
          </Link>
          <Link href="/admin/direct/stats/leads" className="btn btn-outline btn-xs h-6 min-h-6 px-1.5 text-[10px]">
            Джерела
          </Link>
        </div>
      </div>

      {error && <div className="alert alert-error mb-1 py-1 text-sm">{error}</div>}

      <div className="overflow-x-auto rounded-lg border border-gray-200 bg-white">
        <table className="table table-xs w-full [&_td]:py-1 [&_td]:text-[12px] [&_th]:text-[11px] [&_th]:whitespace-nowrap">
          <thead>
            <tr>
              <th className="w-8 text-right">#</th>
              <th>Перший контакт</th>
              <th>Клієнт</th>
              <th>Джерело</th>
              <th className="text-center">WA</th>
              <th>Заявка з бота</th>
              <th>Картка / візит</th>
            </tr>
          </thead>
          <tbody>
            {loading && rows.length === 0 ? (
              <tr>
                <td colSpan={7} className="py-4 text-center text-gray-500">
                  Завантаження…
                </td>
              </tr>
            ) : visible.length === 0 ? (
              <tr>
                <td colSpan={7} className="py-4 text-center text-gray-500">
                  {rows.length === 0 ? "За цей місяць ніхто не писав у WhatsApp-бот." : "Немає лідів за цим фільтром."}
                </td>
              </tr>
            ) : (
              visible.map((r, i) => {
                const reqStatus = r.request ? REQUEST_STATUS[r.request.status] || { label: r.request.status, cls: "bg-gray-100" } : null;
                return (
                  <tr key={r.waId} className="hover:bg-gray-50">
                    <td className="text-right tabular-nums text-gray-400">{i + 1}</td>
                    <td className="whitespace-nowrap tabular-nums">
                      {kyivDateLabel(r.firstAt)} <span className="text-gray-400">{kyivTime(r.firstAt)}</span>
                    </td>
                    <td className="whitespace-nowrap">
                      <div className="font-medium">{r.client?.name || r.name || "—"}</div>
                      <a href={`https://wa.me/${r.waId}`} target="_blank" rel="noopener noreferrer" className="text-[11px] text-gray-500 hover:underline">
                        +{r.waId}
                      </a>
                    </td>
                    <td className="whitespace-nowrap">{sourceLabel(r.source)}</td>
                    <td className="text-center">
                      {(() => {
                        // Як колонка «Inst» в онлайн-лідах: кількість повідомлень, рожевий — клієнт чекає відповіді
                        const total = r.messageCount;
                        const outgoing = total - r.incomingCount;
                        const pillColor =
                          total === 0 ? "bg-gray-200 text-gray-900" : r.waiting ? "bg-pink-500 text-white" : "bg-[#2AABEE] text-white";
                        const last = `${kyivDateLabel(r.lastAt)} ${kyivTime(r.lastAt)}`;
                        return (
                          <button
                            type="button"
                            className={`inline-flex h-4 min-w-[1.25rem] items-center justify-center rounded-full px-1.5 text-[11px] leading-none tabular-nums ${pillColor}`}
                            title={`${r.waiting ? "Клієнт чекає відповіді. " : ""}Вхідні: ${r.incomingCount}, вихідні: ${outgoing}. Останнє повідомлення: ${last}${
                              r.windowOpen ? "" : " (24 год минуло — писати з WhatsApp салону)"
                            }. Відкрити переписку`}
                            onClick={() => setChat({ waId: r.waId, name: r.client?.name || r.name })}
                          >
                            {total}
                          </button>
                        );
                      })()}
                    </td>
                    <td className="whitespace-nowrap">
                      {r.request ? (
                        <div>
                          <div>{r.request.service}</div>
                          <div className="text-[11px] text-gray-500">
                            {kyivDateLabel(`${r.request.kyivDay}T12:00:00Z`)} {r.request.time}{" "}
                            <span className={`ml-1 rounded px-1 py-px text-[10px] ${reqStatus!.cls}`}>{reqStatus!.label}</span>
                          </div>
                        </div>
                      ) : (
                        <span className="text-gray-400">—</span>
                      )}
                    </td>
                    <td className="whitespace-nowrap">
                      {r.client ? (
                        <Link href={buildDirectClientHref(r.client.id, r.client.name)} className="hover:underline" target="_blank">
                          {clientProgress(r.client)}
                          {r.client.visits ? <span className="text-gray-400"> · візитів {r.client.visits}</span> : null}
                        </Link>
                      ) : (
                        <span className="text-gray-400">картки немає</span>
                      )}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      <WhatsAppChatModal
        waId={chat?.waId ?? null}
        fallbackName={chat?.name}
        onClose={() => {
          setChat(null);
          void load(true);
        }}
        onSent={() => void load(true)}
      />
    </div>
  );
}

export default function OfflineLeadsPage() {
  return (
    <Suspense fallback={<div className="p-2 text-sm text-gray-500">Завантаження…</div>}>
      <OfflineLeadsContent />
    </Suspense>
  );
}
