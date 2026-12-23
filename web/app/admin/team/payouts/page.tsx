"use client";

// Виплати ЗП: скільки салон винен кожному, журнал виплат/премій/утримань, прив'язка виплат з банку та Altegio.

import { useCallback, useEffect, useMemo, useState } from "react";

type Kind = "opening" | "payout" | "bonus" | "deduction";

type Person = {
  id: string;
  name: string;
  opening: number;
  accrued: number;
  bonus: number;
  deduction: number;
  paid: number;
  balance: number;
};

type Entry = {
  id: string;
  teamMemberId: string;
  personName: string;
  kind: Kind;
  amountUah: number;
  kyivDay: string;
  comment: string | null;
  accountTitle: string | null;
  source: "kresco" | "bank" | "altegio" | null;
  ownsDocument: boolean;
  createdByName: string | null;
};

type Unassigned = {
  key: string;
  source: "kresco" | "bank" | "altegio";
  kyivDay: string;
  amountUah: number;
  accountTitle: string | null;
  comment: string | null;
};

type Ledger = {
  startDay: string;
  canEdit: boolean;
  accounts: Array<{ id: number | null; financeAccountId: string; title: string }>;
  people: Person[];
  entries: Entry[];
  unassigned: Unassigned[];
  totals: Omit<Person, "id" | "name">;
};

const KIND_LABEL: Record<Kind, string> = {
  opening: "Залишок на старт",
  payout: "Виплата",
  bonus: "Премія",
  deduction: "Утримання",
};

const SOURCE_LABEL: Record<string, string> = {
  kresco: "Kresco",
  bank: "Банк",
  altegio: "Altegio",
};

function formatUah(n: number): string {
  return new Intl.NumberFormat("uk-UA", { minimumFractionDigits: 0, maximumFractionDigits: 2 }).format(n || 0);
}

function formatDay(ymd: string): string {
  const [y, m, d] = ymd.split("-");
  return `${d}.${m}.${y}`;
}

function todayKyiv(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Kyiv" }).format(new Date());
}

export default function TeamPayoutsPage() {
  const [data, setData] = useState<Ledger | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [filterPerson, setFilterPerson] = useState<string>("");

  const [form, setForm] = useState({
    teamMemberId: "",
    kind: "payout" as Kind,
    amount: "",
    /** Власний рахунок Kresco */
    financeAccountId: "",
    kyivDay: todayKyiv(),
    comment: "",
  });
  const [linkPick, setLinkPick] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/admin/team/payouts", { credentials: "include" });
      const json = await res.json();
      if (!res.ok || !json.ok) throw new Error(json.error || "Помилка розрахунків");
      setData(json);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Помилка");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const post = useCallback(
    async (body: Record<string, unknown>, done: string) => {
      setBusy(true);
      setMessage(null);
      setError(null);
      try {
        const res = await fetch("/api/admin/team/payouts", {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        const json = await res.json();
        if (!res.ok || !json.ok) throw new Error(json.error || "Помилка");
        setMessage(done);
        await load();
        return true;
      } catch (err) {
        setError(err instanceof Error ? err.message : "Помилка");
        return false;
      } finally {
        setBusy(false);
      }
    },
    [load],
  );

  const entries = useMemo(
    () => (data?.entries || []).filter((e) => !filterPerson || e.teamMemberId === filterPerson),
    [data, filterPerson],
  );

  const submit = async () => {
    const person = data?.people.find((p) => p.id === form.teamMemberId);
    if (!person) {
      setError("Оберіть працівника");
      return;
    }
    const amount = Number(form.amount.replace(",", "."));
    if (!amount) {
      setError("Вкажіть суму");
      return;
    }
    if (form.kind === "payout" && !form.financeAccountId) {
      setError("Оберіть рахунок, з якого виплата");
      return;
    }
    const account = data?.accounts.find((a) => a.financeAccountId === form.financeAccountId);
    const what =
      form.kind === "payout"
        ? `Виплатити ${person.name} ${formatUah(amount)} ₴ з «${account?.title || "?"}» (${formatDay(form.kyivDay)})?\n\nУ Касі Kresco з'явиться розхід «Зарплата співробітникам».`
        : form.kind === "opening"
          ? `Залишок на старт для ${person.name}: ${formatUah(amount)} ₴? Попередній залишок на старт буде замінено.`
          : `${KIND_LABEL[form.kind]} ${person.name}: ${formatUah(amount)} ₴ (${formatDay(form.kyivDay)})?`;
    if (!window.confirm(what)) return;
    const ok = await post({ action: "create", ...form, amount }, `${KIND_LABEL[form.kind]}: ${person.name} — записано`);
    if (ok) setForm((f) => ({ ...f, amount: "", comment: "" }));
  };

  if (loading && !data) return <main className="p-3 text-sm text-gray-400">Рахуємо…</main>;

  return (
    <main className="p-3 space-y-3">
      <p className="text-xs text-gray-600 bg-white border rounded-xl px-3 py-2">
        До виплати = залишок на старт ({data ? formatDay(data.startDay) : "…"}) + нараховано зі схем + премії −
        утримання − виплати. Нараховане рахується з чеків так само, як на вкладці «Нарахування ЗП». Поки каса ведеться в
        Altegio, виплату готівкою вносьте в Altegio, як зараз, а тут прив'язуйте до працівника (блок «Не прив'язані»).
      </p>

      {error && <div className="alert alert-error text-sm py-2">{error}</div>}
      {message && <div className="alert alert-success text-sm py-2">{message}</div>}

      {data && (
        <div className="overflow-x-auto bg-white border rounded-xl">
          <table className="table table-sm">
            <thead>
              <tr>
                <th>Працівник</th>
                <th className="text-right">На старт</th>
                <th className="text-right">Нараховано</th>
                <th className="text-right">Премії</th>
                <th className="text-right">Утримання</th>
                <th className="text-right">Виплачено</th>
                <th className="text-right">До виплати</th>
              </tr>
            </thead>
            <tbody>
              {data.people.map((p) => (
                <tr
                  key={p.id}
                  className={`cursor-pointer hover:bg-gray-50 ${filterPerson === p.id ? "bg-blue-50" : ""}`}
                  onClick={() => {
                    setFilterPerson((cur) => (cur === p.id ? "" : p.id));
                    setForm((f) => ({ ...f, teamMemberId: p.id }));
                  }}
                >
                  <td className="font-medium">{p.name}</td>
                  <td className="text-right tabular-nums">{p.opening ? formatUah(p.opening) : "—"}</td>
                  <td className="text-right tabular-nums">{formatUah(p.accrued)}</td>
                  <td className="text-right tabular-nums">{p.bonus ? formatUah(p.bonus) : "—"}</td>
                  <td className="text-right tabular-nums">{p.deduction ? formatUah(p.deduction) : "—"}</td>
                  <td className="text-right tabular-nums">{p.paid ? formatUah(p.paid) : "—"}</td>
                  <td
                    className={`text-right tabular-nums font-semibold ${p.balance < 0 ? "text-red-600" : "text-gray-900"}`}
                    title={p.balance < 0 ? "Виплачено більше, ніж нараховано" : undefined}
                  >
                    {formatUah(p.balance)}
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th>Разом</th>
                <th className="text-right tabular-nums">{formatUah(data.totals.opening)}</th>
                <th className="text-right tabular-nums">{formatUah(data.totals.accrued)}</th>
                <th className="text-right tabular-nums">{formatUah(data.totals.bonus)}</th>
                <th className="text-right tabular-nums">{formatUah(data.totals.deduction)}</th>
                <th className="text-right tabular-nums">{formatUah(data.totals.paid)}</th>
                <th className="text-right tabular-nums">{formatUah(data.totals.balance)}</th>
              </tr>
            </tfoot>
          </table>
        </div>
      )}

      {data?.canEdit && (
        <section className="bg-white border rounded-xl p-3 space-y-2">
          <h2 className="text-sm font-semibold">Новий запис</h2>
          <div className="flex flex-wrap items-end gap-2">
            <label className="form-control">
              <span className="label-text text-xs text-gray-500">Працівник</span>
              <select
                className="select select-bordered select-sm"
                value={form.teamMemberId}
                onChange={(e) => setForm((f) => ({ ...f, teamMemberId: e.target.value }))}
              >
                <option value="">—</option>
                {data.people.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="form-control">
              <span className="label-text text-xs text-gray-500">Тип</span>
              <select
                className="select select-bordered select-sm"
                value={form.kind}
                onChange={(e) => setForm((f) => ({ ...f, kind: e.target.value as Kind }))}
              >
                {(["payout", "bonus", "deduction", "opening"] as Kind[]).map((k) => (
                  <option key={k} value={k}>
                    {KIND_LABEL[k]}
                  </option>
                ))}
              </select>
            </label>
            <label className="form-control">
              <span className="label-text text-xs text-gray-500">
                Сума, ₴{form.kind === "opening" ? " (мінус — переплата)" : ""}
              </span>
              <input
                className="input input-bordered input-sm w-32"
                inputMode="decimal"
                value={form.amount}
                onChange={(e) => setForm((f) => ({ ...f, amount: e.target.value }))}
              />
            </label>
            {form.kind === "payout" && (
              <label className="form-control">
                <span className="label-text text-xs text-gray-500">З рахунку</span>
                <select
                  className="select select-bordered select-sm"
                  value={form.financeAccountId}
                  onChange={(e) => setForm((f) => ({ ...f, financeAccountId: e.target.value }))}
                >
                  <option value="">—</option>
                  {data.accounts.map((a) => (
                    <option key={a.financeAccountId} value={a.financeAccountId}>
                      {a.title}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {form.kind !== "opening" && (
              <label className="form-control">
                <span className="label-text text-xs text-gray-500">Дата</span>
                <input
                  type="date"
                  className="input input-bordered input-sm"
                  min={data.startDay}
                  value={form.kyivDay}
                  onChange={(e) => setForm((f) => ({ ...f, kyivDay: e.target.value }))}
                />
              </label>
            )}
            <label className="form-control grow min-w-[12rem]">
              <span className="label-text text-xs text-gray-500">Коментар</span>
              <input
                className="input input-bordered input-sm"
                value={form.comment}
                placeholder={form.kind === "payout" ? "напр. 1–15 грудня" : ""}
                onChange={(e) => setForm((f) => ({ ...f, comment: e.target.value }))}
              />
            </label>
            <button className="btn btn-sm btn-neutral" disabled={busy} onClick={() => void submit()}>
              Записати
            </button>
          </div>
          {form.kind === "payout" && (
            <p className="text-xs text-amber-700">
              Виплата звідси створює розхід у Касі Kresco (до перемикання на Kresco — лише в Kresco, після — і в Altegio).
              Якщо ви вже внесли її в Altegio або це переказ з банку — не створюйте ще раз, а прив'яжіть нижче.
            </p>
          )}
        </section>
      )}

      {data && data.unassigned.length > 0 && (
        <section className="bg-white border rounded-xl p-3 space-y-2">
          <h2 className="text-sm font-semibold">
            Не прив'язані виплати ЗП ({data.unassigned.length}) — з банку та Altegio
          </h2>
          <div className="overflow-x-auto">
            <table className="table table-xs">
              <thead>
                <tr>
                  <th>Дата</th>
                  <th>Джерело</th>
                  <th>Рахунок</th>
                  <th className="text-right">Сума</th>
                  <th>Коментар</th>
                  {data.canEdit && <th>Кому</th>}
                </tr>
              </thead>
              <tbody>
                {data.unassigned.map((u) => (
                  <tr key={u.key}>
                    <td className="whitespace-nowrap tabular-nums">{formatDay(u.kyivDay)}</td>
                    <td>{SOURCE_LABEL[u.source]}</td>
                    <td>{u.accountTitle || "—"}</td>
                    <td className="text-right tabular-nums">{formatUah(u.amountUah)}</td>
                    <td className="max-w-[18rem] truncate" title={u.comment || ""}>
                      {u.comment || ""}
                    </td>
                    {data.canEdit && (
                      <td>
                        <div className="flex gap-1">
                          <select
                            className="select select-bordered select-xs"
                            value={linkPick[u.key] || ""}
                            onChange={(e) => setLinkPick((m) => ({ ...m, [u.key]: e.target.value }))}
                          >
                            <option value="">—</option>
                            {data.people.map((p) => (
                              <option key={p.id} value={p.id}>
                                {p.name}
                              </option>
                            ))}
                          </select>
                          <button
                            className="btn btn-xs"
                            disabled={busy || !linkPick[u.key]}
                            onClick={() => {
                              const person = data.people.find((p) => p.id === linkPick[u.key]);
                              void post(
                                { action: "link", key: u.key, teamMemberId: linkPick[u.key] },
                                `Виплату ${formatUah(u.amountUah)} ₴ прив'язано: ${person?.name || ""}`,
                              );
                            }}
                          >
                            Прив'язати
                          </button>
                        </div>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {data && (
        <section className="bg-white border rounded-xl p-3 space-y-2">
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-semibold">Журнал</h2>
            {filterPerson && (
              <button className="btn btn-xs btn-ghost" onClick={() => setFilterPerson("")}>
                {data.people.find((p) => p.id === filterPerson)?.name} ✕
              </button>
            )}
          </div>
          {entries.length === 0 ? (
            <p className="text-sm text-gray-400">Записів ще немає.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="table table-xs">
                <thead>
                  <tr>
                    <th>Дата</th>
                    <th>Працівник</th>
                    <th>Тип</th>
                    <th className="text-right">Сума</th>
                    <th>Рахунок</th>
                    <th>Коментар</th>
                    <th>Хто вніс</th>
                    {data.canEdit && <th />}
                  </tr>
                </thead>
                <tbody>
                  {entries.map((e) => (
                    <tr key={e.id}>
                      <td className="whitespace-nowrap tabular-nums">{formatDay(e.kyivDay)}</td>
                      <td>{e.personName}</td>
                      <td>{KIND_LABEL[e.kind]}</td>
                      <td
                        className={`text-right tabular-nums ${e.kind === "payout" || e.kind === "deduction" ? "text-gray-700" : "text-green-700"}`}
                      >
                        {e.kind === "payout" || e.kind === "deduction" ? "−" : e.amountUah < 0 ? "" : "+"}
                        {formatUah(e.amountUah)}
                      </td>
                      <td className="whitespace-nowrap">
                        {e.accountTitle || ""}
                        {e.source ? <span className="text-gray-400"> · {SOURCE_LABEL[e.source]}</span> : null}
                      </td>
                      <td className="max-w-[16rem] truncate" title={e.comment || ""}>
                        {e.comment || ""}
                      </td>
                      <td className="text-gray-500">{e.createdByName || ""}</td>
                      {data.canEdit && (
                        <td>
                          <button
                            className="btn btn-xs btn-ghost text-red-600"
                            disabled={busy}
                            onClick={() => {
                              const hint =
                                e.ownsDocument
                                  ? "Розхід у Касі Kresco теж буде скасовано."
                                  : e.kind === "payout"
                                    ? "Виплата повернеться в «Не прив'язані»."
                                    : "";
                              if (
                                window.confirm(
                                  `Скасувати: ${KIND_LABEL[e.kind]} ${e.personName} ${formatUah(e.amountUah)} ₴? ${hint}`,
                                )
                              ) {
                                void post({ action: "void", id: e.id }, "Запис скасовано");
                              }
                            }}
                          >
                            Скасувати
                          </button>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
    </main>
  );
}
