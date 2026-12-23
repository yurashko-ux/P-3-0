"use client";

// Перемикач переходу на Kresco: поточний режим, список готовності, перемикання і журнал змін.
// План переходу: web/docs/kresco-cutover-plan.md

import { useCallback, useEffect, useState } from "react";

type Status = "ok" | "fail" | "warn" | "loading";

type Check = { key: string; title: string; status: Status; detail: string; manual?: boolean };

type Mode = "altegio" | "kresco" | "kresco_only";

type SwitchData = {
  state: {
    mode: Mode;
    changedAt: string | null;
    changedBy: string | null;
    history: Array<{ mode: Mode; by: string; at: string; note?: string | null }>;
  };
  checks: Check[];
  monitor: Check[];
  ready: boolean;
  canEdit: boolean;
  modes: Array<{ mode: Mode; label: string; available: boolean }>;
};

const STATUS_ICON: Record<Status, string> = { ok: "✅", fail: "❌", warn: "⚠️", loading: "⏳" };

function formatKyiv(iso: string | null): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleString("uk-UA", { timeZone: "Europe/Kyiv" });
}

function kyivDaysAgo(days: number): string {
  return new Date(Date.now() - days * 86400000).toLocaleDateString("en-CA", { timeZone: "Europe/Kyiv" });
}

export default function KrescoSwitchPage() {
  const [data, setData] = useState<SwitchData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [income, setIncome] = useState<Check>({
    key: "income",
    title: "Доходи Altegio = оплати Kresco за 7 днів (№118)",
    status: "loading",
    detail: "Порівнюємо…",
  });
  const [direct, setDirect] = useState<Check>({
    key: "direct",
    title: "Картки Direct збігаються з журналом за 30 днів (№110)",
    status: "loading",
    detail: "Порівнюємо…",
  });

  const load = useCallback(async () => {
    setError(null);
    try {
      const res = await fetch("/api/admin/kresco-switch", { cache: "no-store" });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || "Не вдалося завантажити");
      setData(json);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  // Повільні перевірки — окремими запитами, щоб сторінка відкривалась одразу.
  const loadSlowChecks = useCallback(async () => {
    setIncome((c) => ({ ...c, status: "loading", detail: "Порівнюємо…" }));
    setDirect((c) => ({ ...c, status: "loading", detail: "Порівнюємо…" }));
    fetch(`/api/admin/bank/payment-reconciliation/income-source-compare?from=${kyivDaysAgo(6)}`, { cache: "no-store" })
      .then((r) => r.json())
      .then((r) => {
        if (!r.ok) throw new Error(r.error || "Помилка");
        const t = r.totals || {};
        const diffs = Number(t.onlyAltegio || 0) + Number(t.onlyKresco || 0) + Number(t.mismatched || 0);
        setIncome((c) => ({
          ...c,
          status: diffs === 0 ? "ok" : "fail",
          detail:
            diffs === 0
              ? `Збіглося ${t.matchedRows} рядків`
              : `Лише в Altegio: ${t.onlyAltegio}, лише в Kresco: ${t.onlyKresco}, різні: ${t.mismatched}. Деталі — кнопка №118.`,
        }));
      })
      .catch((err) => setIncome((c) => ({ ...c, status: "fail", detail: String(err?.message || err) })));
    fetch("/api/admin/direct/journal-state-compare?days=30", { cache: "no-store" })
      .then((r) => r.json())
      .then((r) => {
        if (!r.ok) throw new Error(r.error || "Помилка");
        // Готово, коли кнопці №111 нічого виправляти: дати, відмітки, суми й майстри карток = журнал.
        // (Розбіжності, які журнал свідомо не чіпає — напр. минула дата назад, — сюди не входять.)
        const toFix = Number(r.plan?.clients || 0);
        const byField = (r.plan?.byField || {}) as Record<string, number>;
        const names: Record<string, string> = {
          paidServiceDate: "дата запису",
          paidServiceAttended: "відмітка запису",
          consultationBookingDate: "дата консультації",
          consultationAttended: "відмітка консультації",
          paidServiceTotalCost: "сума",
          serviceMasterName: "майстер",
          paidRecordsInHistoryCount: "вогник",
        };
        const fields = Object.entries(byField)
          .map(([k, n]) => `${names[k] || k} ${n}`)
          .join(", ");
        setDirect((c) => ({
          ...c,
          status: toFix === 0 ? "ok" : "fail",
          detail:
            toFix === 0
              ? `Картки = журнал (${r.compared} клієнтів)`
              : `Кнопка №111 виправить ${toFix} з ${r.compared} карток (${fields}). Перед перемиканням — натиснути №111.`,
        }));
      })
      .catch((err) => setDirect((c) => ({ ...c, status: "fail", detail: String(err?.message || err) })));
  }, []);

  useEffect(() => {
    load();
    loadSlowChecks();
  }, [load, loadSlowChecks]);

  const post = async (body: Record<string, unknown>) => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/admin/kresco-switch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const json = await res.json();
      if (json.checks) setData((d) => (d ? { ...d, ...json } : d));
      return json;
    } finally {
      setBusy(false);
    }
  };

  const toggleManual = async (key: string, done: boolean) => {
    const json = await post({ action: "set_manual", key, done });
    if (!json.ok) setError(json.error || "Не вдалося зберегти");
  };

  const switchTo = async (mode: Mode, label: string) => {
    if (!data) return;
    const slowFailing = [income, direct].filter((c) => c.status !== "ok");
    const failing = [...data.checks.filter((c) => c.status !== "ok"), ...slowFailing];
    let override = false;
    if (mode !== "altegio" && failing.length > 0) {
      const list = failing.map((c) => `• ${c.title}: ${c.detail}`).join("\n");
      if (!window.confirm(`Список готовності не зелений:\n\n${list}\n\nВсе одно перемкнути на «${label}»? (наприклад, для пробного прогону)`)) return;
      override = true;
    } else if (!window.confirm(`Перемкнути режим на «${label}»?`)) {
      return;
    }
    const note = window.prompt("Коментар до перемикання (необов'язково):", "") || "";
    const json = await post({ action: "set_mode", mode, note, override });
    if (!json.ok) setError(json.error || "Не вдалося перемкнути");
  };

  if (!data) {
    return (
      <main className="p-3 space-y-3 max-w-3xl">
        {error ? <div className="alert alert-error text-sm py-2">{error}</div> : <p className="text-sm text-gray-400">Завантаження…</p>}
      </main>
    );
  }

  const current = data.modes.find((m) => m.mode === data.state.mode);
  const allChecks = [...data.checks.filter((c) => !c.manual), income, direct];
  const manualChecks = data.checks.filter((c) => c.manual);

  return (
    <main className="p-3 space-y-3 max-w-3xl">
      <h1 className="text-lg font-semibold">Перехід на Kresco</h1>

      <section className="bg-white border rounded-xl p-3 space-y-1">
        <div className="text-xs text-gray-500">Поточний режим</div>
        <div className={`text-base font-semibold ${data.state.mode === "altegio" ? "text-gray-900" : "text-green-700"}`}>
          {current?.label}
        </div>
        <div className="text-xs text-gray-500">
          Змінено: {formatKyiv(data.state.changedAt)}
          {data.state.changedBy ? ` · ${data.state.changedBy}` : ""}
        </div>
        <p className="text-xs text-gray-500 pt-1">
          Новий режим доходить до всіх серверів протягом 30 секунд. Повернення на Altegio можливе завжди, без перевірок.
        </p>
      </section>

      {error && <div className="alert alert-error text-sm py-2 whitespace-pre-wrap">{error}</div>}

      <section className="bg-white border rounded-xl p-3 space-y-2">
        <div className="flex items-center justify-between">
          <h2 className="font-semibold text-sm">Автоматичні перевірки</h2>
          <button
            type="button"
            className="btn btn-xs btn-ghost"
            disabled={busy}
            onClick={() => {
              load();
              loadSlowChecks();
            }}
          >
            Перевірити знову
          </button>
        </div>
        <ul className="space-y-1.5">
          {allChecks.map((c) => (
            <li key={c.key} className="text-sm flex gap-2">
              <span>{STATUS_ICON[c.status]}</span>
              <span>
                <span className="font-medium">{c.title}</span>
                <span className="block text-xs text-gray-500">{c.detail}</span>
              </span>
            </li>
          ))}
        </ul>
      </section>

      <section className="bg-white border rounded-xl p-3 space-y-2">
        <h2 className="font-semibold text-sm">Ручні позначки</h2>
        <ul className="space-y-1.5">
          {manualChecks.map((c) => (
            <li key={c.key} className="text-sm">
              <label className="flex gap-2 items-start cursor-pointer">
                <input
                  type="checkbox"
                  className="checkbox checkbox-sm mt-0.5"
                  checked={c.status === "ok"}
                  disabled={!data.canEdit || busy}
                  onChange={(e) => toggleManual(c.key, e.target.checked)}
                />
                <span>
                  <span className="font-medium">{c.title}</span>
                  <span className="block text-xs text-gray-500">{c.detail}</span>
                </span>
              </label>
            </li>
          ))}
        </ul>
      </section>

      {data.monitor.length > 0 && (
        <section className="bg-white border rounded-xl p-3 space-y-2">
          <h2 className="font-semibold text-sm">Після перемикання</h2>
          <ul className="space-y-1.5">
            {data.monitor.map((c) => (
              <li key={c.key} className="text-sm flex gap-2">
                <span>{STATUS_ICON[c.status]}</span>
                <span>
                  <span className="font-medium">{c.title}</span>
                  <span className="block text-xs text-gray-500">{c.detail}</span>
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="bg-white border rounded-xl p-3 space-y-2">
        <h2 className="font-semibold text-sm">Перемкнути режим</h2>
        {!data.canEdit && <p className="text-xs text-gray-500">У вас лише перегляд.</p>}
        <div className="flex flex-wrap gap-2">
          {data.modes.map((m) => (
            <button
              key={m.mode}
              type="button"
              className={`btn btn-sm ${m.mode === "altegio" ? "btn-outline" : "btn-primary"}`}
              disabled={!data.canEdit || busy || !m.available || m.mode === data.state.mode}
              title={!m.available ? "Ще не готово: етап 2 плану" : undefined}
              onClick={() => switchTo(m.mode, m.label)}
            >
              {m.mode === data.state.mode ? "✓ " : ""}
              {m.label}
              {!m.available ? " (ще не готово)" : ""}
            </button>
          ))}
        </div>
      </section>

      <section className="bg-white border rounded-xl p-3 space-y-2">
        <h2 className="font-semibold text-sm">Журнал перемикань</h2>
        {data.state.history.length === 0 ? (
          <p className="text-xs text-gray-500">Ще не перемикали.</p>
        ) : (
          <ul className="space-y-1 text-xs">
            {data.state.history.map((h, i) => (
              <li key={`${h.at}-${i}`}>
                {formatKyiv(h.at)} · {h.by} → {data.modes.find((m) => m.mode === h.mode)?.label || h.mode}
                {h.note ? ` — ${h.note}` : ""}
              </li>
            ))}
          </ul>
        )}
      </section>
    </main>
  );
}
