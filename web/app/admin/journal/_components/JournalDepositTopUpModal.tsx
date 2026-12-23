"use client";

// Поповнення завдатку клієнта з журналу: завдаток, сума, каса/ФОП.
// Залишок веде реєстр Kresco; дубль в Altegio робить сервер (як і для оплат).

import { useEffect, useMemo, useState } from "react";

type Account = { id: number; financeAccountId?: string; title: string; type: string | null };
type Deposit = { depositId: number; depositAccountId?: string; balance: number; title: string; blocked: boolean };

function isDepositAccountTitle(title: string): boolean {
  return /депозит|deposit|рахунок клієнт|personal account|loyalty/.test(String(title || "").toLowerCase());
}

/** Валютні каси (Долар / Євро): завдаток ведеться в грн — у поповненні їх не показуємо. */
function isFxAccountTitle(title: string): boolean {
  return /долар|usd|\$|dollar|євро|евро|euro|\beur\b|€/.test(String(title || "").toLowerCase());
}

function fmt(n: number) {
  return (Math.round(n * 100) / 100).toLocaleString("uk-UA");
}

export function JournalDepositTopUpModal({
  appointmentId,
  open,
  onClose,
  onDone,
}: {
  appointmentId: string | null;
  open: boolean;
  onClose: () => void;
  onDone: (message?: string) => void;
}) {
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [clientLabel, setClientLabel] = useState("");
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [deposits, setDeposits] = useState<Deposit[]>([]);
  const [depositKey, setDepositKey] = useState("");
  const [accountKey, setAccountKey] = useState("");
  const [amount, setAmount] = useState("");
  const [comment, setComment] = useState("");

  useEffect(() => {
    if (!open || !appointmentId) return;
    setLoading(true);
    setError(null);
    setAmount("");
    setComment("");
    setDepositKey("");
    setAccountKey("");
    // Рахунки й завдатки клієнта — з того самого джерела, що й каса (читання)
    void fetch(`/api/admin/journal/appointments/${appointmentId}/checkout`, { credentials: "include" })
      .then(async (res) => {
        const json = await res.json();
        if (!res.ok || !json.ok) throw new Error(json.error || "Не вдалося завантажити дані клієнта");
        const appt = json.appointment;
        const c = appt?.directClient;
        setClientLabel(
          appt?.clientName || [c?.lastName, c?.firstName].filter(Boolean).join(" ") || c?.instagramUsername || "Клієнт",
        );
        const accs: Account[] = (json.accounts || []).filter(
          (a: Account) => !isDepositAccountTitle(a.title) && !isFxAccountTitle(a.title),
        );
        setAccounts(accs);
        const deps: Deposit[] = (json.clientDeposits || [])
          .map((d: any) => ({
            depositId: Number(d.depositId) || 0,
            depositAccountId: typeof d.depositAccountId === "string" ? d.depositAccountId : undefined,
            balance: Number(d.balance) || 0,
            title: d.title || "Особистий рахунок",
            blocked: Boolean(d.blocked),
          }))
          .filter((d: Deposit) => !d.blocked);
        setDeposits(deps);
        const first = deps[0];
        if (first) setDepositKey(first.depositAccountId || `d:${first.depositId}`);
      })
      .catch((err) => setError(err instanceof Error ? err.message : "Помилка"))
      .finally(() => setLoading(false));
  }, [open, appointmentId]);

  const selectedDeposit = useMemo(
    () => deposits.find((d) => (d.depositAccountId || `d:${d.depositId}`) === depositKey) || null,
    [deposits, depositKey],
  );
  const selectedAccount = useMemo(
    () => accounts.find((a) => (a.financeAccountId || `a:${a.id}`) === accountKey) || null,
    [accounts, accountKey],
  );
  const sum = Math.round((Number(String(amount).replace(",", ".")) || 0) * 100) / 100;
  const canSave = !saving && !loading && sum > 0 && Boolean(selectedAccount);

  if (!open || !appointmentId) return null;

  const save = async () => {
    if (!selectedAccount) return;
    setSaving(true);
    setError(null);
    try {
      const res = await fetch(`/api/admin/journal/appointments/${appointmentId}/deposit-topup`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          depositAccountId: selectedDeposit?.depositAccountId || null,
          depositId: selectedDeposit?.depositId || 0,
          financeAccountId: selectedAccount.financeAccountId || null,
          accountId: selectedAccount.id,
          accountTitle: selectedAccount.title,
          amount: sum,
          comment: comment.trim() || undefined,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.ok) throw new Error(json.error || "Не вдалося поповнити завдаток");
      const after = json.result?.balanceAfter;
      onDone(
        `Завдаток поповнено на ${fmt(sum)} грн (${selectedAccount.title})${after != null ? ` · залишок ${fmt(Number(after))} грн` : ""}`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Помилка поповнення");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[60] bg-black/40 flex items-start justify-center p-3 pt-[max(0.75rem,env(safe-area-inset-top))] overflow-y-auto"
      onClick={onClose}
    >
      <div className="bg-white rounded-xl shadow-xl w-full max-w-md mt-10 p-4 space-y-3" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-2">
          <div>
            <div className="font-semibold">Поповнити завдаток</div>
            <div className="text-sm text-gray-500">{loading ? "Завантаження…" : clientLabel}</div>
          </div>
          <button type="button" className="btn btn-sm btn-ghost" onClick={onClose}>
            ✕
          </button>
        </div>

        {!loading && (
          <>
            <label className="block text-sm">
              <span className="text-gray-600">Завдаток</span>
              {deposits.length > 0 ? (
                <select
                  className="select select-bordered select-sm w-full mt-1"
                  value={depositKey}
                  onChange={(e) => setDepositKey(e.target.value)}
                >
                  {deposits.map((d) => {
                    const key = d.depositAccountId || `d:${d.depositId}`;
                    return (
                      <option key={key} value={key}>
                        {d.title} · {fmt(d.balance)} грн
                      </option>
                    );
                  })}
                </select>
              ) : (
                <div className="mt-1 text-gray-500">
                  У клієнта ще немає завдатку. Після перемикання на Kresco буде створено новий «Особистий рахунок»; до перемикання — створіть його в Altegio.
                </div>
              )}
            </label>

            <label className="block text-sm">
              <span className="text-gray-600">Сума, грн</span>
              <input
                className="input input-bordered input-sm w-full mt-1"
                inputMode="decimal"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                placeholder="0"
              />
            </label>

            <div className="text-sm">
              <div className="text-gray-600 mb-1">Куди надійшли гроші</div>
              <div className="flex flex-wrap gap-2">
                {accounts.map((a) => {
                  const key = a.financeAccountId || `a:${a.id}`;
                  return (
                    <button
                      key={key}
                      type="button"
                      className={`btn btn-sm ${accountKey === key ? "btn-primary" : "btn-outline"}`}
                      onClick={() => setAccountKey(key)}
                    >
                      {a.title}
                    </button>
                  );
                })}
              </div>
            </div>

            <label className="block text-sm">
              <span className="text-gray-600">Коментар</span>
              <input
                className="input input-bordered input-sm w-full mt-1"
                value={comment}
                onChange={(e) => setComment(e.target.value)}
                placeholder="Необовʼязково"
              />
            </label>
          </>
        )}

        {error && <div className="text-sm text-red-600">{error}</div>}

        <div className="flex justify-end gap-2 pt-1">
          <button type="button" className="btn btn-sm btn-ghost" onClick={onClose}>
            Скасувати
          </button>
          <button type="button" className="btn btn-sm btn-primary" disabled={!canSave} onClick={() => void save()}>
            {saving ? "…" : sum > 0 ? `Поповнити на ${fmt(sum)} грн` : "Поповнити"}
          </button>
        </div>
      </div>
    </div>
  );
}
