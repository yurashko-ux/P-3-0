"use client";

// Комісії адміністраторам готелів за клієнтів з QR (офлайн-джерела).
// % від чека першого оплаченого візиту; виплата закриває борг і записується витратою «Комісії готелям».

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";

type SourceRow = {
  id: string;
  code: string;
  name: string;
  qrNumber: number | null;
  contactName: string | null;
  commissionPercent: number | null;
  enabled: boolean;
  clients: number;
  accrued: number;
  paid: number;
  unpaid: number;
};

type CommissionRow = {
  id: string;
  sourceCode: string;
  kyivDay: string;
  clientName: string | null;
  checkTotal: number;
  percent: number;
  amount: number;
  payoutId: string | null;
};

type PayoutRow = {
  id: string;
  sourceCode: string;
  amount: number;
  kyivDay: string;
  accountTitle: string | null;
  comment: string | null;
  createdBy: string | null;
};

type Account = { id: number | null; financeAccountId: string; title: string };

const uah = (n: number) => `${Math.round(n).toLocaleString("uk-UA")} грн`;
const dmy = (ymd: string) => `${ymd.slice(8, 10)}.${ymd.slice(5, 7)}.${ymd.slice(0, 4)}`;

export default function HotelCommissionsPage() {
  const [sources, setSources] = useState<SourceRow[]>([]);
  const [commissions, setCommissions] = useState<CommissionRow[]>([]);
  const [payouts, setPayouts] = useState<PayoutRow[]>([]);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [skippedNoPercent, setSkippedNoPercent] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [editing, setEditing] = useState<SourceRow | null>(null);
  const [editName, setEditName] = useState("");
  const [editPercent, setEditPercent] = useState("");
  const [paying, setPaying] = useState<SourceRow | null>(null);
  const [payAccount, setPayAccount] = useState("");
  const [payComment, setPayComment] = useState("");
  const [saving, setSaving] = useState(false);
  const [openCode, setOpenCode] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await fetch("/api/admin/direct/hotel-commissions", { credentials: "include" });
      const json = await res.json();
      if (!res.ok || !json.ok) throw new Error(json.error || "Помилка");
      setSources(json.sources || []);
      setCommissions(json.commissions || []);
      setPayouts(json.payouts || []);
      setAccounts(json.accounts || []);
      setSkippedNoPercent(json.sync?.skippedNoPercent || 0);
      if (json.sync?.created) setNotice(`Нараховано нових комісій: ${json.sync.created}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Помилка");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const saveSettings = async () => {
    if (!editing) return;
    setSaving(true);
    setError("");
    try {
      const res = await fetch("/api/admin/direct/hotel-commissions", {
        method: "PATCH",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: editing.id, contactName: editName, commissionPercent: editPercent.replace(",", ".") }),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) throw new Error(json.error || "Помилка");
      setEditing(null);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Помилка");
    } finally {
      setSaving(false);
    }
  };

  const pay = async () => {
    if (!paying) return;
    if (!payAccount) {
      setError("Оберіть рахунок, з якого платите");
      return;
    }
    setSaving(true);
    setError("");
    try {
      const res = await fetch("/api/admin/direct/hotel-commissions", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sourceCode: paying.code, financeAccountId: payAccount, comment: payComment }),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) throw new Error(json.error || "Помилка виплати");
      setNotice(`Виплачено ${uah(json.payout.amount)} — записано витратою «Комісії готелям»`);
      setPaying(null);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Помилка");
    } finally {
      setSaving(false);
    }
  };

  const totalUnpaid = sources.reduce((sum, s) => sum + s.unpaid, 0);

  return (
    <div className="w-full px-4 py-6">
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-bold">Комісії готелів</h1>
        <span className="text-sm text-gray-500">
          % від чека першого оплаченого візиту клієнта, що прийшов з QR. Борг до виплати: <b>{uah(totalUnpaid)}</b>
        </span>
        <Link href="/admin/direct/stats/leads" className="btn btn-outline btn-sm ml-auto">
          Джерела
        </Link>
      </div>

      {error ? <div className="alert alert-error mb-3 py-2 text-sm">{error}</div> : null}
      {notice ? <div className="alert alert-success mb-3 py-2 text-sm">{notice}</div> : null}
      {skippedNoPercent > 0 ? (
        <div className="alert alert-warning mb-3 py-2 text-sm">
          {skippedNoPercent} клієнт(ів) уже мали оплачений візит, але для їхнього QR не задано відсоток — задайте його, і
          комісію буде нараховано.
        </div>
      ) : null}

      {loading ? (
        <div className="text-sm text-gray-500">Завантаження…</div>
      ) : sources.length === 0 ? (
        <div className="text-sm text-gray-500">
          Немає офлайн-джерел. Створіть джерело з типом «Офлайн (QR)» на сторінці «Джерела».
        </div>
      ) : (
        <div className="overflow-x-auto rounded-lg border bg-white">
          <table className="table table-sm">
            <thead>
              <tr>
                <th>QR</th>
                <th>Джерело</th>
                <th>Отримувач</th>
                <th className="text-right">%</th>
                <th className="text-right">Клієнтів</th>
                <th className="text-right">Нараховано</th>
                <th className="text-right">Виплачено</th>
                <th className="text-right">Борг</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {sources.map((s) => {
                const rows = commissions.filter((c) => c.sourceCode === s.code);
                const ownPayouts = payouts.filter((p) => p.sourceCode === s.code);
                const open = openCode === s.code;
                return [
                  <tr key={s.code} className={s.enabled ? "" : "opacity-50"}>
                    <td className="font-semibold">{s.qrNumber ? `№${s.qrNumber}` : "—"}</td>
                    <td>{s.name}</td>
                    <td>{s.contactName || <span className="text-gray-400">не вказано</span>}</td>
                    <td className="text-right">
                      {s.commissionPercent != null ? `${s.commissionPercent}%` : <span className="text-amber-600">не задано</span>}
                    </td>
                    <td className="text-right">
                      {rows.length > 0 ? (
                        <button type="button" className="link" onClick={() => setOpenCode(open ? null : s.code)}>
                          {s.clients}
                        </button>
                      ) : (
                        0
                      )}
                    </td>
                    <td className="text-right">{uah(s.accrued)}</td>
                    <td className="text-right">{uah(s.paid)}</td>
                    <td className="text-right font-semibold">{uah(s.unpaid)}</td>
                    <td className="whitespace-nowrap text-right">
                      <button
                        type="button"
                        className="btn btn-ghost btn-xs"
                        onClick={() => {
                          setEditing(s);
                          setEditName(s.contactName || "");
                          setEditPercent(s.commissionPercent != null ? String(s.commissionPercent) : "");
                        }}
                      >
                        Налаштувати
                      </button>
                      <button
                        type="button"
                        className="btn btn-primary btn-xs"
                        disabled={!(s.unpaid > 0)}
                        onClick={() => {
                          setPaying(s);
                          setPayAccount("");
                          setPayComment("");
                        }}
                      >
                        Виплатити
                      </button>
                    </td>
                  </tr>,
                  open ? (
                    <tr key={`${s.code}-details`}>
                      <td colSpan={9} className="bg-gray-50">
                        <div className="grid gap-4 md:grid-cols-2">
                          <div>
                            <p className="mb-1 text-xs font-semibold text-gray-500">Клієнти (перший візит)</p>
                            {rows.map((c) => (
                              <div key={c.id} className="flex justify-between gap-2 text-xs">
                                <span>
                                  {dmy(c.kyivDay)} · {c.clientName || "клієнт"} · чек {uah(c.checkTotal)} × {c.percent}%
                                </span>
                                <span className={c.payoutId ? "text-gray-400" : "font-semibold"}>
                                  {uah(c.amount)} {c.payoutId ? "(виплачено)" : ""}
                                </span>
                              </div>
                            ))}
                          </div>
                          <div>
                            <p className="mb-1 text-xs font-semibold text-gray-500">Виплати</p>
                            {ownPayouts.length === 0 ? (
                              <p className="text-xs text-gray-400">Ще не було</p>
                            ) : (
                              ownPayouts.map((p) => (
                                <div key={p.id} className="flex justify-between gap-2 text-xs">
                                  <span>
                                    {dmy(p.kyivDay)} · {p.accountTitle || "рахунок"}
                                    {p.comment ? ` · ${p.comment}` : ""}
                                  </span>
                                  <span className="font-semibold">{uah(p.amount)}</span>
                                </div>
                              ))
                            )}
                          </div>
                        </div>
                      </td>
                    </tr>
                  ) : null,
                ];
              })}
            </tbody>
          </table>
        </div>
      )}

      {editing ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={() => !saving && setEditing(null)}>
          <div className="w-full max-w-sm rounded-xl bg-white p-4" onClick={(e) => e.stopPropagation()}>
            <h3 className="mb-3 text-base font-semibold">
              QR {editing.qrNumber ? `№${editing.qrNumber}` : ""} · {editing.name}
            </h3>
            <label className="form-control mb-2">
              <span className="label-text text-xs">Хто отримує комісію (адміністратор готелю)</span>
              <input className="input input-bordered input-sm" value={editName} onChange={(e) => setEditName(e.target.value)} />
            </label>
            <label className="form-control mb-3">
              <span className="label-text text-xs">Відсоток від чека першого візиту</span>
              <input
                className="input input-bordered input-sm"
                inputMode="decimal"
                placeholder="напр. 10"
                value={editPercent}
                onChange={(e) => setEditPercent(e.target.value)}
              />
            </label>
            <p className="mb-3 text-xs text-gray-500">
              Відсоток фіксується в момент нарахування: зміна не перераховує вже нараховані комісії.
            </p>
            <div className="flex justify-end gap-2">
              <button type="button" className="btn btn-ghost btn-sm" disabled={saving} onClick={() => setEditing(null)}>
                Скасувати
              </button>
              <button type="button" className="btn btn-primary btn-sm" disabled={saving} onClick={() => void saveSettings()}>
                {saving ? "…" : "Зберегти"}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {paying ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={() => !saving && setPaying(null)}>
          <div className="w-full max-w-sm rounded-xl bg-white p-4" onClick={(e) => e.stopPropagation()}>
            <h3 className="mb-1 text-base font-semibold">Виплата {uah(paying.unpaid)}</h3>
            <p className="mb-3 text-xs text-gray-500">
              {paying.contactName || "Отримувач не вказаний"} · QR {paying.qrNumber ? `№${paying.qrNumber}` : ""} {paying.name}.
              Закриває весь борг і записується витратою «Комісії готелям» (група «Маркетинг»).
            </p>
            <label className="form-control mb-2">
              <span className="label-text text-xs">З якого рахунку</span>
              <select className="select select-bordered select-sm" value={payAccount} onChange={(e) => setPayAccount(e.target.value)}>
                <option value="">— оберіть —</option>
                {accounts.map((a) => (
                  <option key={a.financeAccountId} value={a.financeAccountId}>
                    {a.title}
                  </option>
                ))}
              </select>
            </label>
            <label className="form-control mb-3">
              <span className="label-text text-xs">Коментар (необовʼязково)</span>
              <input className="input input-bordered input-sm" value={payComment} onChange={(e) => setPayComment(e.target.value)} />
            </label>
            <div className="flex justify-end gap-2">
              <button type="button" className="btn btn-ghost btn-sm" disabled={saving} onClick={() => setPaying(null)}>
                Скасувати
              </button>
              <button type="button" className="btn btn-primary btn-sm" disabled={saving} onClick={() => void pay()}>
                {saving ? "…" : "Виплатити"}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
