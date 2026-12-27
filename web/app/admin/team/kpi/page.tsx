"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { DEFAULT_GROWTH_PCT, neededBase, planFromAverage, type KpiList, type SalesValues } from "@/lib/team/kpi/compute";
import type { MasterKpiMonth, MasterKpiRow } from "@/lib/team/kpi/load";

type Data = MasterKpiMonth & { canEditPlans: boolean };
type ClientItem = {
  directClientId: string | null;
  name: string;
  day: string;
  daysAgo: number;
  nextBookingDay: string | null;
  toMaster: string | null;
};

const LIST_LABELS: Record<KpiList, string> = {
  active: "Активна база",
  due: "Час повертатись",
  lost: "Втрачені",
  lostMonth: "Втрачені цього місяця",
  new: "Нові клієнтки",
  moved: "Пішли до іншого майстра",
  movedMonth: "Пішли до іншого цього місяця",
  consultations: "Консультації",
  converted: "Консультації з платним записом",
  rebooked: "Є наступний візит",
  notRebooked: "Без наступного запису",
};

const SALES_FIELDS: Array<{ key: keyof SalesValues; label: string }> = [
  { key: "servicesUah", label: "Послуги" },
  { key: "hairUah", label: "Волосся" },
  { key: "goodsUah", label: "Інші товари" },
  { key: "turnoverUah", label: "Оборот" },
];

const kyivMonth = () => new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Kyiv" }).slice(0, 7);
const uah = (n: number) => new Intl.NumberFormat("uk-UA", { maximumFractionDigits: 0 }).format(n || 0);
const percent = (n: number | null) => (n == null ? "—" : `${n}%`);
const monthName = (month: string) => {
  const name = new Date(`${month}-15T12:00:00Z`).toLocaleDateString("uk-UA", { month: "long", timeZone: "UTC" });
  return `${name[0].toUpperCase()}${name.slice(1)} ${month.slice(0, 4)}`;
};
const parsePct = (value: string) => (value.trim() ? Number(value.replace(",", ".")) : NaN);
const shortDay = (ymd: string) => ymd.split("-").reverse().join(".");

export default function TeamKpiPage() {
  const [month, setMonth] = useState(kyivMonth);
  const [mode, setMode] = useState<"kpi" | "plans">("kpi");
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [memberId, setMemberId] = useState<string | null>(null);
  const [picked, setPicked] = useState<{ memberId: string; list: KpiList } | null>(null);
  const requestRef = useRef(0);

  const load = useCallback(async (value: string) => {
    const request = ++requestRef.current;
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/admin/team/kpi?month=${value}`, {
        credentials: "include",
      });
      const json = await res.json();
      if (!res.ok || !json.ok) throw new Error(json.error || "Помилка підрахунку");
      if (request === requestRef.current) setData(json);
    } catch (err) {
      if (request !== requestRef.current) return;
      setData(null);
      setError(err instanceof Error ? err.message : "Помилка");
    } finally {
      if (request === requestRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    setPicked(null);
    void load(month);
  }, [load, month]);

  const member = data?.rows.find((r) => r.memberId === memberId) ?? null;
  const pick = (id: string, list: KpiList) => setPicked({ memberId: id, list });

  return (
    <main className="p-3 space-y-3">
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col">
          <span className="text-xs text-gray-500">Місяць</span>
          <input
            type="month"
            className="input h-8"
            value={month}
            onChange={(e) => e.target.value && setMonth(e.target.value)}
          />
        </label>
        <div className="flex gap-1">
          {(["kpi", "plans"] as const).map((value) => (
            <button
              key={value}
              type="button"
              className={`btn h-8 ${mode === value ? "btn-primary" : "btn-outline"}`}
              onClick={() => setMode(value)}
            >
              {value === "kpi" ? "Показники" : "Плани"}
            </button>
          ))}
        </div>
        {data && <p className="text-sm text-gray-600 pb-1">База станом на {shortDay(data.refDay)}</p>}
        {loading && <p className="text-sm text-gray-400 pb-1">Рахуємо…</p>}
      </div>
      {error && <div className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-xl px-3 py-2">{error}</div>}

      {data && data.incompleteMonths.length > 0 && (
        <div className="text-sm text-amber-900 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2">
          Altegio не відповів за {data.incompleteMonths.map(monthName).join(", ")}. Там продажі неповні, а план може бути занижений.
          Оновіть сторінку за хвилину.
        </div>
      )}

      {data && mode === "kpi" && (
        <>
          <KpiTable rows={data.rows} selected={memberId} onSelect={setMemberId} onPick={pick} />
          {member && member.kind === "master" && (
            <MasterCard row={member} onPick={pick} onClose={() => setMemberId(null)} />
          )}
          <Rules data={data} />
        </>
      )}
      {data && mode === "plans" && (
        <PlansTable key={data.month} data={data} onSaved={() => load(month)} />
      )}
      {picked && data && (
        <ClientsDialog
          month={data.month}
          memberId={picked.memberId}
          list={picked.list}
          title={`${data.rows.find((r) => r.memberId === picked.memberId)?.name ?? ""} · ${LIST_LABELS[picked.list]}`}
          onClose={() => setPicked(null)}
        />
      )}
    </main>
  );
}

function CountButton({ row, list, onPick }: { row: MasterKpiRow; list: KpiList; onPick: (id: string, l: KpiList) => void }) {
  const count = row.counts[list];
  if (!count) return <span className="text-gray-300">0</span>;
  return (
    <button
      type="button"
      className="tabular-nums underline decoration-dotted underline-offset-2 hover:text-blue-600"
      title={`${LIST_LABELS[list]}: показати список`}
      onClick={() => onPick(row.memberId, list)}
    >
      {count}
    </button>
  );
}

function BaseTarget({ now, needed }: { now: number; needed: number }) {
  return needed > now ? (
    <>
      {needed} <span className="text-red-700">(+{needed - now})</span>
    </>
  ) : (
    <>
      {needed} <span className="text-green-700">(вистачає)</span>
    </>
  );
}

function KpiTable({
  rows,
  selected,
  onSelect,
  onPick,
}: {
  rows: MasterKpiRow[];
  selected: string | null;
  onSelect: (id: string) => void;
  onPick: (id: string, list: KpiList) => void;
}) {
  if (rows.length === 0) return <p className="text-sm text-gray-500">У Команді немає майстрів.</p>;
  return (
    <div className="overflow-x-auto bg-white border rounded-xl">
      <table className="table w-full">
        <thead>
          <tr>
            <th className="sticky left-0 bg-white z-10">Майстер</th>
            {["Послуги, ₴", "Волосся, ₴", "Інші товари, ₴", "Оборот, ₴", "План, ₴", "Виконано", "Активна база", "Треба для плану", "% активних", "Консультації", "Нові", "Час повертатись", "Втрачені", "Пішли до іншого"].map(
              (label) => (
                <th key={label} className="!text-right min-w-[5.5rem]">
                  {label}
                </th>
              ),
            )}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const base = row.kind !== "consultant";
            // Звільнених «Нарахування ЗП» не рахує, тому їхні продажі не показуємо нулем
            const sales = row.kind === "master" && !row.hidden;
            const dash = <span className="text-gray-300">—</span>;
            const count = (list: KpiList) => (base ? <CountButton row={row} list={list} onPick={onPick} /> : dash);
            return (
              <tr key={row.memberId} className={selected === row.memberId ? "bg-amber-50" : ""}>
                <td className="sticky left-0 bg-white z-10 whitespace-nowrap">
                  {sales ? (
                    <button type="button" className="font-medium hover:underline" onClick={() => onSelect(row.memberId)}>
                      {row.name}
                    </button>
                  ) : (
                    row.name
                  )}
                  {row.hidden && <span className="text-gray-400"> · звільнений</span>}
                </td>
                {SALES_FIELDS.map(({ key }) => (
                  <td key={key} className={`text-right tabular-nums ${key === "turnoverUah" ? "font-medium" : ""}`}>
                    {sales ? uah(row.sales[key]) : dash}
                  </td>
                ))}
                <td className="text-right tabular-nums">{sales && row.plan ? uah(row.plan.turnoverUah) : dash}</td>
                <td className="text-right tabular-nums font-medium">{sales ? percent(row.planPct.turnover) : dash}</td>
                <td className="text-right">{count("active")}</td>
                <td className="text-right tabular-nums whitespace-nowrap">
                  {sales && row.neededActive != null ? <BaseTarget now={row.counts.active} needed={row.neededActive} /> : dash}
                </td>
                <td className="text-right tabular-nums">{base ? percent(row.activePct) : dash}</td>
                <td className="text-right">
                  <CountButton row={row} list="consultations" onPick={onPick} />
                </td>
                <td className="text-right">{count("new")}</td>
                <td className="text-right">{count("due")}</td>
                <td className="text-right">{count("lost")}</td>
                <td className="text-right">{count("moved")}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function MasterCard({
  row,
  onPick,
  onClose,
}: {
  row: MasterKpiRow;
  onPick: (id: string, list: KpiList) => void;
  onClose: () => void;
}) {
  const sales: Array<{ label: string; fact: number; plan: number | null; pct: number | null; forecast?: number }> = [
    { label: "Послуги", fact: row.sales.servicesUah, plan: row.plan?.servicesUah ?? null, pct: row.planPct.services, forecast: row.forecast?.servicesUah },
    { label: "Волосся", fact: row.sales.hairUah, plan: row.plan?.hairUah ?? null, pct: row.planPct.hair, forecast: row.forecast?.hairUah },
    { label: "Інші товари", fact: row.sales.goodsUah, plan: row.plan?.goodsUah ?? null, pct: row.planPct.goods, forecast: row.forecast?.goodsUah },
    { label: "Оборот", fact: row.sales.turnoverUah, plan: row.plan?.turnoverUah ?? null, pct: row.planPct.turnover, forecast: row.forecast?.turnoverUah },
  ];
  const base: Array<{ list: KpiList; note?: string }> = [
    { list: "active", note: `${percent(row.activePct)} з ${row.total}` },
    { list: "due", note: "61–100 днів без запису" },
    { list: "lost", note: "понад 100 днів" },
    { list: "lostMonth" },
    { list: "moved" },
    { list: "movedMonth" },
    { list: "new" },
    { list: "consultations" },
    { list: "converted", note: percent(row.conversionPct) },
    { list: "rebooked", note: `${percent(row.rebookPct)} клієнток місяця` },
    { list: "notRebooked" },
  ];
  const extra: Array<{ label: string; value: string; note: string }> = [
    {
      label: "Корекція вчасно",
      value: percent(row.correctionPct),
      note: `за 4–12 тижнів · з ${row.correctionDue} нарощувань · орієнтир 75%`,
    },
    {
      label: "Клієнтка приходить",
      value: row.visitEveryDays == null ? "—" : `раз на ${row.visitEveryDays} дн.`,
      note: row.visitEveryDays ? `≈ ${(365 / row.visitEveryDays).toFixed(1).replace(".", ",")} візиту на рік · в салонах 4,9` : "повторних візитів ще немає",
    },
    {
      label: "Послуги за годину",
      value: row.servicesPerHourUah == null ? "—" : `${uah(row.servicesPerHourUah)} ₴`,
      note: "на годину графіка",
    },
    { label: "Візити з товаром", value: percent(row.goodsVisitsPct), note: "без волосся" },
    { label: "Повернення нових", value: percent(row.newReturnPct), note: `з ${row.newCohort} нових · в салонах ~35%` },
    { label: "Завантаженість", value: percent(row.workloadPct), note: "в салонах 70–80%" },
    { label: "Товари від послуг", value: percent(row.goodsSharePct), note: "без волосся · в салонах 10–20%" },
    { label: "Неявки й скасування", value: percent(row.noShowPct), note: "в салонах ~11%" },
    {
      label: "Середній чек",
      value: row.avgCheckUah == null ? "—" : `${uah(row.avgCheckUah)} ₴`,
      note: row.prevAvgCheckUah == null ? "минулого місяця даних немає" : `минулого місяця ${uah(row.prevAvgCheckUah)} ₴`,
    },
  ];
  return (
    <section className="bg-white border rounded-xl p-3 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-semibold">{row.name}</h2>
        <button type="button" className="text-sm text-gray-600 hover:underline" onClick={onClose}>
          Закрити
        </button>
      </div>
      <div className="overflow-x-auto">
        <table className="table max-w-2xl">
          <thead>
            <tr>
              <th>Продажі, ₴</th>
              <th className="!text-right">Факт</th>
              <th className="!text-right">План</th>
              <th className="!text-right">Виконано</th>
              <th className="!text-right">Прогноз</th>
            </tr>
          </thead>
          <tbody>
            {sales.map((s) => (
              <tr key={s.label} className={s.label === "Оборот" ? "font-semibold" : ""}>
                <td>{s.label}</td>
                <td className="text-right tabular-nums">{uah(s.fact)}</td>
                <td className="text-right tabular-nums">{s.plan == null ? "—" : uah(s.plan)}</td>
                <td className="text-right tabular-nums">{percent(s.pct)}</td>
                <td className="text-right tabular-nums">{s.forecast == null ? "—" : uah(s.forecast)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <dl className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-x-4 gap-y-3">
        {base.map(({ list, note }) => (
          <div key={list}>
            <dt className="text-xs text-gray-500">{LIST_LABELS[list]}</dt>
            <dd className="text-lg font-semibold">
              <CountButton row={row} list={list} onPick={onPick} />
            </dd>
            {note && <dd className="text-xs text-gray-500">{note}</dd>}
          </div>
        ))}
      </dl>
      <dl className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-x-4 gap-y-3 border-t pt-3">
        {extra.map((item) => (
          <div key={item.label}>
            <dt className="text-xs text-gray-500">{item.label}</dt>
            <dd className="text-lg font-semibold tabular-nums">{item.value}</dd>
            <dd className="text-xs text-gray-500">{item.note}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function Rules({ data }: { data: Data }) {
  return (
    <details className="text-xs text-gray-600 bg-white border rounded-xl px-3 py-2">
      <summary className="cursor-pointer">Як рахуємо</summary>
      <ul className="list-disc pl-4 pt-2 space-y-1">
        <li>Клієнтка належить майстру останнього платного візиту. Якщо майстрів було кілька, то тому, хто проводив їй консультацію.</li>
        <li>Активна: до 100 днів від останнього платного візиту або є майбутній запис. «Час повертатись» входить в активну базу.</li>
        <li>Продажі до переходу на Kresco беремо з Altegio (ті самі цифри, що у статистиці майстрів), далі з чеків Kresco. При роботі в 4 руки кожен отримує повну суму, тому разом виходить більше за оборот салону.</li>
        <li>План: середнє за 3 попередні завершені місяці плюс відсоток зростання з вкладки «Плани».</li>
        <li>«Треба для плану»: план обороту / середній місячний оборот на одну активну клієнтку за ті самі 3 місяці. У дужках, скільки клієнток бракує зараз. Якщо в середньому активних було менше 10, не рахуємо.</li>
        <li>Прогноз: середнє за робочий день × усі робочі дні за графіком. Без графіка прогнозу немає.</li>
        <li>«Корекція вчасно»: нарощування, для яких 12 тижнів минуло протягом останніх 90 днів. Рахуємо, скільки клієнток прийшли до цього ж майстра через 4–12 тижнів. Лише зняття не рахується.</li>
        <li>«Клієнтка приходить»: типовий проміжок між візитами активних клієнток майстра за останній рік.</li>
        <li>«Послуги за годину»: сума послуг / години за графіком у дні, що вже минули. Вільні години теж рахуються.</li>
        <li>«Товари від послуг»: товари без волосся / сума послуг. «Візити з товаром»: частка візитів, де майстер продав товар без волосся.</li>
        <li>«Повернення нових»: перший візит був 101–200 днів тому, другий до цього ж майстра протягом 100 днів.</li>
        {!data.isCurrent && !data.isFuture && <li>За минулий місяць майбутні записи не враховано: журнал не знає, які з них тоді вже існували.</li>}
        {data.skippedNoClient > 0 && <li>Записів без картки клієнтки: {data.skippedNoClient}. Вони не входять у базу.</li>}
        <li>Орієнтири «в салонах» взято з блогів закордонних салонних програм. Це довідка, а не норма для нарощування.</li>
      </ul>
    </details>
  );
}

function BaseLine({ row, planUah }: { row: MasterKpiRow; planUah: number | undefined }) {
  const needed = neededBase(planUah, row.perActiveUah);
  if (needed == null || row.perActiveUah == null) {
    return <span className="text-gray-500">Активна база зараз {row.counts.active}. Для розрахунку потрібної бази замало даних.</span>;
  }
  return (
    <span>
      Активна база: зараз {row.counts.active}, для плану треба{" "}
      <b>
        <BaseTarget now={row.counts.active} needed={needed} />
      </b>
      <span className="text-gray-500">
        {" "}
        · одна активна клієнтка дає в середньому {uah(row.perActiveUah)} ₴ на місяць · база на кінець попередніх місяців:{" "}
        {row.historyActive.join(", ")}
      </span>
    </span>
  );
}

function PlansTable({ data, onSaved }: { data: Data; onSaved: () => Promise<void> }) {
  const masters = data.rows.filter((r) => r.kind === "master" && !r.hidden);
  const [draft, setDraft] = useState<Record<string, string>>(() =>
    Object.fromEntries(masters.map((r) => [r.memberId, String(r.growthPct).replace(".", ",")])),
  );
  const [common, setCommon] = useState(String(DEFAULT_GROWTH_PCT));
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const invalid = masters.some((r) => !Number.isFinite(parsePct(draft[r.memberId])));
  const changed = masters.some((r) => parsePct(draft[r.memberId]) !== r.growthPct);
  const edit = (next: Record<string, string>) => {
    setMessage(null);
    setDraft((prev) => ({ ...prev, ...next }));
  };
  const save = async () => {
    setSaving(true);
    setMessage(null);
    try {
      const plans = masters.map((r) => ({ memberId: r.memberId, growthPct: parsePct(draft[r.memberId]) }));
      const res = await fetch("/api/admin/team/kpi/plans", {
        method: "PUT",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ month: data.month, plans }),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) throw new Error(json.error || "Не вдалося зберегти");
      await onSaved();
      setMessage({ ok: true, text: "Збережено" });
    } catch (err) {
      setMessage({ ok: false, text: err instanceof Error ? err.message : "Не вдалося зберегти" });
    } finally {
      setSaving(false);
    }
  };

  if (masters.length === 0) return <p className="text-sm text-gray-500">У Команді немає майстрів.</p>;
  return (
    <section className="space-y-3">
      <p className="text-xs text-gray-600 bg-white border rounded-xl px-3 py-2">
        План на {monthName(data.month).toLowerCase()} рахується сам: середнє за 3 попередні завершені місяці плюс відсоток зростання.
        Місяці без продажів у середнє не входять. Відсоток діє і на наступні місяці, доки ви його не зміните.
      </p>
      {data.canEditPlans && (
        <div className="flex flex-wrap items-end gap-2">
          <label className="flex flex-col">
            <span className="text-xs text-gray-500">Зростання для всіх, %</span>
            <input className="input h-8 !w-28" inputMode="decimal" value={common} onChange={(e) => setCommon(e.target.value)} />
          </label>
          <button
            type="button"
            className="btn btn-outline h-8"
            disabled={!Number.isFinite(parsePct(common))}
            onClick={() => edit(Object.fromEntries(masters.map((r) => [r.memberId, common])))}
          >
            Поставити всім
          </button>
          <button type="button" className="btn btn-primary h-8" disabled={saving || invalid || !changed} onClick={save}>
            {saving ? "Зберігаємо…" : "Зберегти відсотки"}
          </button>
          {message && <span className={`text-sm pb-1 ${message.ok ? "text-green-700" : "text-red-600"}`}>{message.text}</span>}
        </div>
      )}
      <div className="overflow-x-auto bg-white border rounded-xl">
        <table className="table w-full max-w-4xl">
          <thead>
            <tr>
              <th>Майстер</th>
              {SALES_FIELDS.map((f) => (
                <th key={f.key} className="!text-right">
                  {f.label}, ₴
                </th>
              ))}
            </tr>
          </thead>
          {masters.map((r) => {
            const pct = parsePct(draft[r.memberId]);
            const plan = Number.isFinite(pct) ? planFromAverage(r.average, pct) : null;
            const cells = (values: SalesValues | null) =>
              SALES_FIELDS.map(({ key }) => (
                <td key={key} className="text-right tabular-nums">
                  {values ? uah(values[key]) : "—"}
                </td>
              ));
            return (
              <tbody key={r.memberId} className="border-t-2 border-gray-200">
                <tr>
                  <td colSpan={5} className="font-semibold">
                    {r.name}
                  </td>
                </tr>
                {data.planMonths.map((month, i) => (
                  <tr key={month} className="text-gray-500">
                    <td className="whitespace-nowrap">{monthName(month)}</td>
                    {cells(r.history[i].turnoverUah > 0 ? r.history[i] : null)}
                  </tr>
                ))}
                <tr>
                  <td>Середнє</td>
                  {cells(r.average)}
                </tr>
                <tr className="bg-amber-50 font-semibold">
                  <td>
                    <label className="flex items-center gap-1 whitespace-nowrap">
                      План +
                      <input
                        className="input !w-16 !py-1 text-right tabular-nums"
                        inputMode="decimal"
                        aria-label={`${r.name}: зростання, %`}
                        disabled={!data.canEditPlans}
                        value={draft[r.memberId]}
                        onChange={(e) => edit({ [r.memberId]: e.target.value })}
                      />
                      %
                    </label>
                  </td>
                  {cells(plan)}
                </tr>
                <tr>
                  <td colSpan={5}>
                    <BaseLine row={r} planUah={plan?.turnoverUah} />
                  </td>
                </tr>
              </tbody>
            );
          })}
        </table>
      </div>
    </section>
  );
}

function ClientsDialog({
  month,
  memberId,
  list,
  title,
  onClose,
}: {
  month: string;
  memberId: string;
  list: KpiList;
  title: string;
  onClose: () => void;
}) {
  const [clients, setClients] = useState<ClientItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    const params = new URLSearchParams({ month, memberId, list });
    fetch(`/api/admin/team/kpi/clients?${params}`, { credentials: "include" })
      .then(async (res) => {
        const json = await res.json();
        if (!res.ok || !json.ok) throw new Error(json.error || "Помилка");
        if (live) setClients(json.clients);
      })
      .catch((err) => live && setError(err instanceof Error ? err.message : "Помилка"));
    return () => {
      live = false;
    };
  }, [month, memberId, list]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const isConsult = list === "consultations" || list === "converted";
  const dayLabel = isConsult ? "Консультація" : list === "new" ? "Перший візит" : "Візит";
  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-3" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="bg-white rounded-xl w-full max-w-2xl max-h-[85vh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-2 p-3 border-b">
          <h2 className="font-semibold text-sm">
            {title}
            {clients && <span className="text-gray-500 font-normal"> · {clients.length}</span>}
          </h2>
          <button type="button" className="text-sm text-gray-600 hover:underline" onClick={onClose}>
            Закрити
          </button>
        </div>
        <div className="overflow-auto p-1">
          {error && <p className="text-sm text-red-600 p-2">{error}</p>}
          {!clients && !error && <p className="text-sm text-gray-400 p-2">Завантажуємо…</p>}
          {clients && (
            <table className="table">
              <thead>
                <tr>
                  <th>Клієнтка</th>
                  <th>{dayLabel}</th>
                  <th className="!text-right">Днів тому</th>
                  <th>{list.startsWith("moved") ? "Тепер у" : isConsult ? "Платний запис" : "Наступний запис"}</th>
                </tr>
              </thead>
              <tbody>
                {clients.map((c, i) => (
                  <tr key={`${c.directClientId ?? c.name}-${i}`}>
                    <td>
                      {c.directClientId ? (
                        <a
                          className="text-blue-700 hover:underline"
                          href={`/admin/direct?clientIds=${encodeURIComponent(c.directClientId)}`}
                          target="_blank"
                          rel="noreferrer"
                        >
                          {c.name}
                        </a>
                      ) : (
                        c.name
                      )}
                    </td>
                    <td className="tabular-nums whitespace-nowrap">{shortDay(c.day)}</td>
                    <td className="text-right tabular-nums">{c.daysAgo}</td>
                    <td className="tabular-nums">
                      {list.startsWith("moved") ? (c.toMaster ?? "—") : c.nextBookingDay ? shortDay(c.nextBookingDay) : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
}
