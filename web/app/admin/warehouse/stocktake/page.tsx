"use client";

// Переоблік скануванням. Обираємо склад (і за бажанням одну групу), скануємо все, що фізично лежить,
// система порівнює з обліком: нестача, надлишок, товар з іншого складу, невідомі штрихкоди.
// Прогрес зберігається в браузері (localStorage), тож перезавантаження сторінки нічого не губить.
// Проведення — існуючий документ «Інвентаризація» (/api/admin/warehouse/documents/inventory):
// він фіксує факт і створює прийомку надлишку та списання нестачі.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { ScanInput } from "../_components/ScanInput";
import { Banner, PrettySelect, cardClass, ghostButtonClass, tintButtonClass } from "../_components/warehouse-ui";

const TINT = "#fdf3c7";
const STORAGE_PREFIX = "warehouse-stocktake-v1";

type Storage = { id: string; title: string };
type Group = { id: string; title: string; count: number };
type BookLine = {
  productId: string;
  sku: number | null;
  title: string;
  isHair: boolean;
  unit: string;
  lengthCm: number | null;
  groupId: string | null;
  groupTitle: string | null;
  bookQty: number;
};
type Row = BookLine & { counted: number; /** не було в обліку цього складу */ extra?: boolean };
type OtherStorageHit = { productId: string; sku: number | null; title: string; where: string; scans: number };
type Session = {
  storageId: string;
  storageTitle: string;
  groupId: string;
  groupTitle: string;
  startedAt: string;
  rows: Record<string, Row>;
  otherStorage: OtherStorageHit[];
  unknownBarcodes: Array<{ code: string; scans: number }>;
};

type ScanProduct = {
  id: string;
  sku: number | null;
  title: string;
  isHair: boolean;
  unit: string;
  lengthCm: number | null;
  groupId: string | null;
  group?: { title: string } | null;
  stocks?: Array<{ storageId: string; quantity: number; storage: { title: string } }>;
};

function sessionKey(storageId: string, groupId: string) {
  return `${STORAGE_PREFIX}:${storageId}:${groupId || "all"}`;
}

function qty(n: number): string {
  return (Math.round(n * 1000) / 1000).toLocaleString("uk-UA");
}

function formatStarted(iso: string): string {
  try {
    return new Date(iso).toLocaleString("uk-UA", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
  } catch {
    return iso;
  }
}

function QtyControl({ row, onSet }: { row: Row; onSet: (value: number) => void }) {
  return (
    <div className="flex shrink-0 items-center gap-1">
      <button
        type="button"
        className="h-7 w-7 rounded-lg border border-slate-200 bg-white text-sm"
        aria-label={`Мінус один «${row.title}»`}
        onClick={() => onSet(Math.max(0, row.counted - 1))}
      >
        −
      </button>
      <input
        className="h-7 w-14 rounded-lg border border-slate-200 px-1 text-center text-xs tabular-nums"
        inputMode="decimal"
        value={String(row.counted)}
        aria-label={`Фактична кількість «${row.title}»`}
        onChange={(e) => {
          const v = Number(e.target.value.replace(",", "."));
          if (Number.isFinite(v) && v >= 0) onSet(v);
        }}
      />
      <button
        type="button"
        className="h-7 w-7 rounded-lg border border-slate-200 bg-white text-sm"
        aria-label={`Плюс один «${row.title}»`}
        onClick={() => onSet(row.counted + 1)}
      >
        +
      </button>
    </div>
  );
}

function RowLine({ row, onSet, tone }: { row: Row; onSet: (value: number) => void; tone: "short" | "surplus" | "ok" }) {
  const diff = Math.round((row.counted - row.bookQty) * 1000) / 1000;
  return (
    <div className="flex items-center gap-2 border-t border-gray-100 px-2.5 py-1.5 first:border-t-0">
      <div className="min-w-0 flex-1">
        <div className="truncate text-xs font-medium text-gray-900">
          {row.title}
          {row.lengthCm ? <span className="font-normal text-gray-500"> · {row.lengthCm} см</span> : null}
        </div>
        <div className="text-[10px] text-gray-500">
          №{row.sku ?? "—"} · облік {qty(row.bookQty)} · факт {qty(row.counted)}
          {tone !== "ok" ? (
            <span className={tone === "short" ? " font-semibold text-red-600" : " font-semibold text-amber-700"}>
              {" "}
              ({diff > 0 ? "+" : ""}
              {qty(diff)})
            </span>
          ) : null}
          {row.extra ? <span className="text-amber-700"> · не було в обліку</span> : null}
        </div>
      </div>
      <QtyControl row={row} onSet={onSet} />
    </div>
  );
}

function Section({ title, count, tone, children, defaultOpen = true }: {
  title: string;
  count: number;
  tone: string;
  children: React.ReactNode;
  defaultOpen?: boolean;
}) {
  if (count === 0) return null;
  return (
    <details className={`${cardClass} overflow-hidden`} open={defaultOpen}>
      <summary className="cursor-pointer select-none px-2.5 py-2 text-xs font-semibold" style={{ background: tone }}>
        {title} · {count}
      </summary>
      <div>{children}</div>
    </details>
  );
}

export default function WarehouseStocktakePage() {
  const [storages, setStorages] = useState<Storage[]>([]);
  const [groups, setGroups] = useState<Group[]>([]);
  const [storageId, setStorageId] = useState("");
  const [groupId, setGroupId] = useState("");
  const [session, setSession] = useState<Session | null>(null);
  const [savedDraft, setSavedDraft] = useState<Session | null>(null);
  /** Усі незавершені переобліки в цьому браузері — щоб продовжити одним натиском після перезавантаження */
  const [unfinished, setUnfinished] = useState<Session[]>([]);
  const [loading, setLoading] = useState(false);
  const [posting, setPosting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [posted, setPosted] = useState<{ id: string; shortage: number; surplus: number } | null>(null);
  const sessionRef = useRef<Session | null>(null);
  sessionRef.current = session;

  // Склади
  useEffect(() => {
    void fetch("/api/admin/warehouse/stocktake", { credentials: "include" })
      .then((r) => r.json())
      .then((json) => {
        if (!json.ok) throw new Error(json.error || "Помилка складів");
        setStorages(json.storages || []);
      })
      .catch((e) => setError(e instanceof Error ? e.message : String(e)));
  }, []);

  // Групи вибраного складу + чи є збережений незавершений переоблік
  useEffect(() => {
    setGroups([]);
    if (!storageId) return;
    void fetch(`/api/admin/warehouse/stocktake?storageId=${encodeURIComponent(storageId)}`, { credentials: "include" })
      .then((r) => r.json())
      .then((json) => {
        if (!json.ok) throw new Error(json.error || "Помилка груп");
        setGroups(json.groups || []);
      })
      .catch((e) => setError(e instanceof Error ? e.message : String(e)));
  }, [storageId]);

  useEffect(() => {
    if (!storageId) {
      setSavedDraft(null);
      return;
    }
    try {
      const raw = window.localStorage.getItem(sessionKey(storageId, groupId));
      setSavedDraft(raw ? (JSON.parse(raw) as Session) : null);
    } catch {
      setSavedDraft(null);
    }
  }, [storageId, groupId, session]);

  useEffect(() => {
    if (session) return;
    const list: Session[] = [];
    for (let i = 0; i < window.localStorage.length; i++) {
      const key = window.localStorage.key(i) || "";
      if (!key.startsWith(`${STORAGE_PREFIX}:`)) continue;
      try {
        const item = JSON.parse(window.localStorage.getItem(key) || "null") as Session | null;
        if (item?.storageId && item.rows) list.push(item);
      } catch {
        // пошкоджений запис ігноруємо
      }
    }
    list.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
    setUnfinished(list);
  }, [session, posted]);

  // Зберігаємо прогрес після кожної зміни
  useEffect(() => {
    if (!session) return;
    window.localStorage.setItem(sessionKey(session.storageId, session.groupId), JSON.stringify(session));
  }, [session]);

  const start = async () => {
    if (!storageId) return;
    setLoading(true);
    setError(null);
    setPosted(null);
    try {
      const params = new URLSearchParams({ storageId });
      if (groupId) params.set("groupId", groupId);
      const res = await fetch(`/api/admin/warehouse/stocktake?${params}`, { credentials: "include" });
      const json = await res.json();
      if (!res.ok || !json.ok) throw new Error(json.error || "Помилка обліку");
      const rows: Record<string, Row> = {};
      for (const line of (json.lines || []) as BookLine[]) rows[line.productId] = { ...line, counted: 0 };
      const next: Session = {
        storageId,
        storageTitle: storages.find((s) => s.id === storageId)?.title || "",
        groupId,
        groupTitle: groupId ? groups.find((g) => g.id === groupId)?.title || "" : "",
        startedAt: new Date().toISOString(),
        rows,
        otherStorage: [],
        unknownBarcodes: [],
      };
      console.log("[warehouse/stocktake] Старт переобліку", { storageId, groupId, rows: Object.keys(rows).length });
      setSession(next);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  };

  const resume = () => {
    if (!savedDraft) return;
    setPosted(null);
    setSession(savedDraft);
  };

  const discard = () => {
    if (!session) return;
    if (!window.confirm("Скинути переоблік? Усі відскановані позиції буде втрачено.")) return;
    window.localStorage.removeItem(sessionKey(session.storageId, session.groupId));
    setSession(null);
  };

  const setCounted = (productId: string, value: number) =>
    setSession((prev) => {
      if (!prev?.rows[productId]) return prev;
      return { ...prev, rows: { ...prev.rows, [productId]: { ...prev.rows[productId], counted: Math.round(value * 1000) / 1000 } } };
    });

  const handleScan = useCallback(async (raw: string): Promise<{ tone: "ok" | "warn" | "error"; text: string }> => {
    const current = sessionRef.current;
    if (!current) return { tone: "error", text: "Спершу натисніть «Почати переоблік»" };
    const res = await fetch(`/api/admin/warehouse/scan?code=${encodeURIComponent(raw)}`, { credentials: "include" });
    const json = await res.json().catch(() => null);
    if (!res.ok || !json?.ok) throw new Error(json?.error || `Помилка ${res.status}`);
    const product = json.product as ScanProduct | null;

    if (product) {
      const row = current.rows[product.id];
      if (row) {
        // Волосся — одна картка = одна одиниця: повторний скан тієї ж етикетки не рахуємо
        if (row.isHair && row.counted >= Math.max(1, row.bookQty)) {
          return { tone: "warn", text: `«${row.title}» уже відскановано — повтор не зараховано` };
        }
        setSession((prev) =>
          prev?.rows[product.id]
            ? { ...prev, rows: { ...prev.rows, [product.id]: { ...prev.rows[product.id], counted: prev.rows[product.id].counted + 1 } } }
            : prev,
        );
        const after = row.counted + 1;
        return {
          tone: after > row.bookQty ? "warn" : "ok",
          text:
            after > row.bookQty
              ? `«${row.title}»: ${qty(after)} — більше, ніж в обліку (${qty(row.bookQty)})`
              : `«${row.title}»: ${qty(after)} з ${qty(row.bookQty)}`,
        };
      }

      if (current.groupId && product.groupId !== current.groupId) {
        return { tone: "warn", text: `«${product.title}» не з групи «${current.groupTitle}» — пропущено` };
      }

      const elsewhere = (product.stocks || []).filter((s) => s.storageId !== current.storageId && Number(s.quantity) > 0);
      if (elsewhere.length > 0) {
        const where = elsewhere.map((s) => s.storage.title).join(", ");
        setSession((prev) => {
          if (!prev) return prev;
          const list = [...prev.otherStorage];
          const at = list.findIndex((x) => x.productId === product.id);
          if (at >= 0) list[at] = { ...list[at], scans: list[at].scans + 1 };
          else list.push({ productId: product.id, sku: product.sku, title: product.title, where, scans: 1 });
          return { ...prev, otherStorage: list };
        });
        return { tone: "warn", text: `«${product.title}» за обліком на складі «${where}» — не зараховано, оформіть переміщення` };
      }

      // Ніде за обліком немає — це надлишок на цьому складі
      setSession((prev) => {
        if (!prev) return prev;
        const existing = prev.rows[product.id];
        const nextRow: Row = existing
          ? { ...existing, counted: existing.counted + 1 }
          : {
              productId: product.id,
              sku: product.sku,
              title: product.title,
              isHair: product.isHair,
              unit: product.unit,
              lengthCm: product.lengthCm,
              groupId: product.groupId,
              groupTitle: product.group?.title || null,
              bookQty: 0,
              counted: 1,
              extra: true,
            };
        return { ...prev, rows: { ...prev.rows, [product.id]: nextRow } };
      });
      return { tone: "warn", text: `«${product.title}» не за обліком — додано як надлишок` };
    }

    if (json.barcode) {
      const code = String(json.barcode);
      setSession((prev) => {
        if (!prev) return prev;
        const list = [...prev.unknownBarcodes];
        const at = list.findIndex((x) => x.code === code);
        if (at >= 0) list[at] = { ...list[at], scans: list[at].scans + 1 };
        else list.push({ code, scans: 1 });
        return { ...prev, unknownBarcodes: list };
      });
      return { tone: "error", text: `Штрихкод ${code} не прив'язаний до жодної картки — прив'яжіть його через прийомку` };
    }
    if (json.kind === "sku") return { tone: "error", text: "Товар з цієї етикетки не знайдено в каталозі" };
    return { tone: "error", text: `Не схоже на код товару: «${raw.slice(0, 40)}»` };
  }, []);

  const groupsView = useMemo(() => {
    const rows = session ? Object.values(session.rows) : [];
    const short = rows.filter((r) => r.counted < r.bookQty - 0.0001);
    const surplus = rows.filter((r) => r.counted > r.bookQty + 0.0001);
    const ok = rows.filter((r) => Math.abs(r.counted - r.bookQty) <= 0.0001);
    const sum = (list: Row[], f: (r: Row) => number) => Math.round(list.reduce((a, r) => a + f(r), 0) * 1000) / 1000;
    return {
      rows,
      short,
      surplus,
      ok,
      bookUnits: sum(rows, (r) => r.bookQty),
      countedUnits: sum(rows, (r) => r.counted),
      shortUnits: sum(short, (r) => r.bookQty - r.counted),
      surplusUnits: sum(surplus, (r) => r.counted - r.bookQty),
    };
  }, [session]);

  const post = async () => {
    if (!session) return;
    if (groupsView.countedUnits <= 0) {
      setError("Ще нічого не відскановано — проводити нічого.");
      return;
    }
    const msg =
      `Провести переоблік «${session.groupTitle || session.storageTitle}»?\n\n` +
      `Нестача: ${groupsView.short.length} поз. (${qty(groupsView.shortUnits)} од.) — буде списано.\n` +
      `Надлишок: ${groupsView.surplus.length} поз. (${qty(groupsView.surplusUnits)} од.) — буде оприбутковано.\n` +
      (session.otherStorage.length ? `З іншого складу: ${session.otherStorage.length} — не враховуються.\n` : "") +
      `\nДокументи запишуться і в Altegio.`;
    if (!window.confirm(msg)) return;
    setPosting(true);
    setError(null);
    try {
      const res = await fetch("/api/admin/warehouse/documents/inventory", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          storageId: session.storageId,
          title: `Переоблік ${session.groupTitle || session.storageTitle}`,
          lines: groupsView.rows.map((r) => ({ productId: r.productId, countedQty: r.counted })),
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.ok) throw new Error(json?.error || `Помилка ${res.status}`);
      console.log("[warehouse/stocktake] Переоблік проведено", json.inventory?.id);
      window.localStorage.removeItem(sessionKey(session.storageId, session.groupId));
      setPosted({ id: json.inventory?.id, shortage: groupsView.short.length, surplus: groupsView.surplus.length });
      setSession(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setPosting(false);
    }
  };

  return (
    <main className="mx-auto max-w-2xl space-y-3 p-3">
      {error && <Banner tone="error">{error}</Banner>}
      {posted && (
        <Banner tone="success">
          Переоблік проведено: нестача {posted.shortage} поз., надлишок {posted.surplus} поз.{" "}
          {posted.id ? (
            <Link className="underline" href={`/admin/warehouse/documents/${posted.id}`}>
              Відкрити документ
            </Link>
          ) : null}
        </Banner>
      )}

      {!session && unfinished.length > 0 && (
        <div className={`${cardClass} space-y-1.5 p-3`}>
          <h2 className="text-sm font-semibold">Незавершені переобліки</h2>
          {unfinished.map((u) => {
            const rows = Object.values(u.rows);
            const counted = rows.reduce((a, r) => a + r.counted, 0);
            return (
              <button
                key={sessionKey(u.storageId, u.groupId)}
                type="button"
                className="flex w-full items-center justify-between gap-2 rounded-lg bg-green-50 px-2.5 py-1.5 text-left text-xs hover:bg-green-100"
                onClick={() => {
                  setPosted(null);
                  setStorageId(u.storageId);
                  setGroupId(u.groupId);
                  setSession(u);
                }}
              >
                <span className="font-medium">
                  {u.storageTitle}
                  {u.groupTitle ? ` · ${u.groupTitle}` : ""}
                </span>
                <span className="text-gray-600">
                  з {formatStarted(u.startedAt)} · відскановано {qty(counted)} — продовжити
                </span>
              </button>
            );
          })}
        </div>
      )}

      {!session && (
        <div className={`${cardClass} space-y-2 p-3`}>
          <h2 className="text-sm font-semibold">Переоблік скануванням</h2>
          <p className="text-[11px] leading-snug text-gray-600">
            Оберіть склад і за бажанням одну групу — так можна рахувати частинами. Скануйте все, що фізично лежить:
            система покаже нестачу й надлишок. Прогрес зберігається в цьому браузері.
          </p>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <PrettySelect
              value={storageId}
              tint={TINT}
              active={Boolean(storageId)}
              options={[{ value: "", label: "Склад…" }, ...storages.map((s) => ({ value: s.id, label: s.title }))]}
              onChange={(v) => {
                setStorageId(v);
                setGroupId("");
              }}
            />
            <PrettySelect
              value={groupId}
              tint={TINT}
              active={Boolean(groupId)}
              options={[
                { value: "", label: "Усі групи складу" },
                ...groups.map((g) => ({ value: g.id, label: `${g.title} (${g.count})` })),
              ]}
              onChange={setGroupId}
            />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              className={tintButtonClass()}
              style={{ background: TINT }}
              disabled={!storageId || loading}
              onClick={() => void start()}
            >
              {loading ? "…" : savedDraft ? "Почати заново" : "Почати переоблік"}
            </button>
            {savedDraft && (
              <button type="button" className={tintButtonClass()} style={{ background: "#e8f5e9" }} onClick={resume}>
                Продовжити збережений (з {formatStarted(savedDraft.startedAt)})
              </button>
            )}
          </div>
        </div>
      )}

      {session && (
        <>
          <div className={`${cardClass} space-y-2 p-3`}>
            <div className="flex items-start justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold">
                  Переоблік: {session.storageTitle}
                  {session.groupTitle ? ` · ${session.groupTitle}` : ""}
                </h2>
                <p className="text-[10px] text-gray-500">Почато {formatStarted(session.startedAt)}</p>
              </div>
              <button type="button" className={ghostButtonClass} onClick={discard}>
                Скинути
              </button>
            </div>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {[
                { label: "Облік", value: qty(groupsView.bookUnits), bg: "#f3f5f8" },
                { label: "Відскановано", value: qty(groupsView.countedUnits), bg: "#e8f5e9" },
                { label: "Нестача", value: `${qty(groupsView.shortUnits)} (${groupsView.short.length})`, bg: "#fde2e2" },
                { label: "Надлишок", value: `${qty(groupsView.surplusUnits)} (${groupsView.surplus.length})`, bg: "#fdf3c7" },
              ].map((t) => (
                <div key={t.label} className="rounded-xl px-2.5 py-1.5" style={{ background: t.bg }}>
                  <div className="text-[10px] text-gray-600">{t.label}</div>
                  <div className="text-sm font-semibold tabular-nums">{t.value}</div>
                </div>
              ))}
            </div>
            <ScanInput onScan={handleScan} tint={TINT} />
            <button
              type="button"
              className={`${tintButtonClass()} w-full`}
              style={{ background: "#dbeafe" }}
              disabled={posting || groupsView.countedUnits <= 0}
              onClick={() => void post()}
            >
              {posting ? "Проведення…" : "Провести переоблік"}
            </button>
            <p className="text-[10px] leading-snug text-gray-500">
              Невідскановане вважається нестачею й буде списане. Кількість можна виправити кнопками − / + у рядку.
            </p>
          </div>

          <Section title="Не знайдено (нестача)" count={groupsView.short.length} tone="#fde2e2">
            {groupsView.short.map((r) => (
              <RowLine key={r.productId} row={r} tone="short" onSet={(v) => setCounted(r.productId, v)} />
            ))}
          </Section>
          <Section title="Надлишок" count={groupsView.surplus.length} tone="#fdf3c7">
            {groupsView.surplus.map((r) => (
              <RowLine key={r.productId} row={r} tone="surplus" onSet={(v) => setCounted(r.productId, v)} />
            ))}
          </Section>
          <Section title="З іншого складу (не враховуються)" count={session.otherStorage.length} tone="#e0e7ff">
            {session.otherStorage.map((x) => (
              <div key={x.productId} className="border-t border-gray-100 px-2.5 py-1.5 text-xs first:border-t-0">
                {x.title} <span className="text-gray-500">№{x.sku ?? "—"} · за обліком: {x.where} · сканів {x.scans}</span>
              </div>
            ))}
          </Section>
          <Section title="Невідомі штрихкоди" count={session.unknownBarcodes.length} tone="#f3f5f8">
            {session.unknownBarcodes.map((x) => (
              <div key={x.code} className="border-t border-gray-100 px-2.5 py-1.5 text-xs first:border-t-0">
                {x.code} <span className="text-gray-500">· сканів {x.scans} · прив'яжіть через прийомку</span>
              </div>
            ))}
          </Section>
          <Section title="Збіглося" count={groupsView.ok.length} tone="#e8f5e9" defaultOpen={false}>
            {groupsView.ok.map((r) => (
              <RowLine key={r.productId} row={r} tone="ok" onSet={(v) => setCounted(r.productId, v)} />
            ))}
          </Section>
        </>
      )}
    </main>
  );
}
