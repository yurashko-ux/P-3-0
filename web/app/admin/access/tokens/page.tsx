// web/app/admin/access/tokens/page.tsx
// Токени асистентів команди: видача, відкликання, вимикач і журнал дій

"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  MCP_KEY_STATUS_LABELS,
  MCP_KEY_TTL_DEFAULT,
  MCP_KEY_TTL_OPTIONS,
  MCP_ROLE_LABELS,
  MCP_ROLE_LIMITS,
  MCP_ROLE_SCOPES,
  type McpKeyStatus,
  type McpRole,
} from "@/lib/mcp/roles";

type Holder = { role: McpRole; id: string; name: string };
type TokenRow = {
  id: string;
  label: string;
  role: McpRole;
  holderId: string | null;
  holderName: string;
  keyPrefix: string;
  status: McpKeyStatus;
  createdAt: string;
  createdByName: string;
  expiresAt: string;
  lastUsedAt: string | null;
  blockedReason: string | null;
  revokedAt: string | null;
  revokedByName: string | null;
  revokedReason: string | null;
};
type State = {
  configured: boolean;
  enabled: boolean;
  forcedOff: boolean;
  holders: Holder[];
  keys: TokenRow[];
};
type AuditRow = {
  id: string;
  createdAt: string;
  actorName: string | null;
  role: McpRole | null;
  tool: string;
  args: string | null;
  clientIds: string[];
  taskIds: string[];
  rowCount: number | null;
  result: "ok" | "denied" | "error";
  error: string | null;
  ip: string | null;
};

const TOOL_LABELS: Record<string, string> = {
  token_issued: "Видано токен",
  token_revoked: "Відкликано токен",
  token_unblocked: "Розблоковано токен",
  access_enabled: "Увімкнено доступ для всіх",
  access_disabled: "Вимкнено доступ для всіх",
  whoami: "Перевірка токена",
};
const RESULT_LABELS = { ok: "Виконано", denied: "Відмовлено", error: "Помилка" };
const STATUS_CLASS: Record<McpKeyStatus, string> = {
  active: "text-green-700",
  expired: "text-gray-500",
  revoked: "text-gray-500",
  blocked: "text-red-700",
  inactive: "text-amber-700",
};

const when = (iso: string | null) =>
  iso
    ? new Date(iso).toLocaleString("uk-UA", {
        timeZone: "Europe/Kyiv",
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      })
    : "—";

async function api<T>(url: string, init?: { method: string; body: unknown }): Promise<T> {
  const res = await fetch(
    url,
    init && { method: init.method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(init.body) },
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "Помилка сервера");
  return data as T;
}

export default function AccessTokensPage() {
  const [state, setState] = useState<State | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [holderKey, setHolderKey] = useState("");
  const [label, setLabel] = useState("");
  const [ttlDays, setTtlDays] = useState<number>(MCP_KEY_TTL_DEFAULT);
  const [issued, setIssued] = useState<{ token: string; name: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [showOld, setShowOld] = useState(false);
  const [auditKeyId, setAuditKeyId] = useState("");
  const [audit, setAudit] = useState<AuditRow[]>([]);
  const [auditCursor, setAuditCursor] = useState<string | null>(null);

  const load = useCallback(async () => setState(await api<State>("/api/admin/access/tokens")), []);

  const loadAudit = useCallback(async (keyId: string, cursor?: string) => {
    const q = new URLSearchParams();
    if (keyId) q.set("keyId", keyId);
    if (cursor) q.set("cursor", cursor);
    const data = await api<{ rows: AuditRow[]; nextCursor: string | null }>(`/api/admin/access/tokens/audit?${q}`);
    setAudit((prev) => (cursor ? [...prev, ...data.rows] : data.rows));
    setAuditCursor(data.nextCursor);
  }, []);

  /** Дія з показом помилки. Після зміни — оновлення списку і журналу. */
  const run = async (action: () => Promise<unknown>, refresh = true) => {
    setBusy(true);
    setError(null);
    try {
      await action();
      if (refresh) await Promise.all([load(), loadAudit(auditKeyId)]);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    Promise.all([load(), loadAudit("")]).catch((e) => setError(e instanceof Error ? e.message : String(e)));
  }, [load, loadAudit]);

  const holder = state?.holders.find((h) => `${h.role}:${h.id}` === holderKey);
  const isLive = (k: TokenRow) => k.status !== "revoked" && k.status !== "expired";
  const existing = holder && state?.keys.find((k) => k.role === holder.role && k.holderId === holder.id && isLive(k));
  const oldCount = state?.keys.filter((k) => !isLive(k)).length ?? 0;
  const visibleKeys = state?.keys.filter((k) => showOld || isLive(k)) ?? [];

  const issue = () => {
    if (!holder) return;
    if (existing && !confirm(`У ${holder.name} вже є токен «${existing.label}». Він одразу перестане діяти. Видати новий?`)) return;
    run(async () => {
      const data = await api<{ token: string }>("/api/admin/access/tokens", {
        method: "POST",
        body: { role: holder.role, holderId: holder.id, label, ttlDays },
      });
      setIssued({ token: data.token, name: holder.name });
      setCopied(false);
      setHolderKey("");
      setLabel("");
    });
  };

  return (
    <main className="min-h-screen bg-gray-50 p-6">
      <div className="max-w-7xl mx-auto space-y-6">
        <div className="flex items-center justify-between">
          <h1 className="text-2xl font-bold">Токени асистентів</h1>
          <Link href="/admin/access" className="text-sm text-blue-600 hover:underline">
            ← Доступи
          </Link>
        </div>

        {error && (
          <div role="alert" className="p-4 bg-red-50 border border-red-200 rounded-lg text-red-700 text-sm">
            {error}
          </div>
        )}

        {!state ? (
          !error && <p className="text-gray-500">Завантаження…</p>
        ) : (
          <>
            {!state.configured && (
              <div className="p-4 bg-amber-50 border border-amber-200 rounded-lg text-amber-900 text-sm">
                Токени ще не працюють: додайте у Vercel змінну MCP_KEY_PEPPER (щонайменше 16 символів) і зробіть
                новий деплой.
              </div>
            )}

            <section className="bg-white rounded-lg border border-gray-200 p-4 flex flex-wrap items-center justify-between gap-3">
              <p className="text-sm">
                Доступ асистентів:{" "}
                <strong className={state.enabled ? "text-green-700" : "text-red-700"}>
                  {state.enabled ? "увімкнено" : "вимкнено для всіх"}
                </strong>
                {state.forcedOff && " змінною MCP_ENABLED у Vercel"}
              </p>
              {!state.forcedOff && (
                <button
                  type="button"
                  className={`btn btn-sm ${state.enabled ? "btn-outline btn-error" : "btn-primary"}`}
                  disabled={busy}
                  onClick={() => {
                    if (state.enabled && !confirm("Вимкнути доступ усім асистентам? Токени лишаться, але не діятимуть.")) return;
                    run(() => api("/api/admin/access/tokens/switch", { method: "POST", body: { enabled: !state.enabled } }));
                  }}
                >
                  {state.enabled ? "Вимкнути для всіх" : "Увімкнути"}
                </button>
              )}
            </section>

            {issued && (
              <section className="bg-green-50 border border-green-300 rounded-lg p-4 space-y-3">
                <h2 className="font-semibold">Токен для: {issued.name}</h2>
                <p className="text-sm">Скопіюйте зараз: після закриття його вже не можна буде побачити.</p>
                <code className="block p-3 bg-white border border-green-200 rounded text-sm break-all">{issued.token}</code>
                <div className="flex gap-2">
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    onClick={() =>
                      navigator.clipboard.writeText(issued.token).then(
                        () => setCopied(true),
                        () => setError("Не вдалося скопіювати. Виділіть токен і скопіюйте вручну"),
                      )
                    }
                  >
                    {copied ? "Скопійовано" : "Копіювати"}
                  </button>
                  <button type="button" className="btn btn-sm btn-ghost" onClick={() => setIssued(null)}>
                    Закрити
                  </button>
                </div>
              </section>
            )}

            <section className="bg-white rounded-lg border border-gray-200 p-4 space-y-3">
              <h2 className="text-lg font-semibold">Видати токен</h2>
              <form
                className="flex flex-wrap items-end gap-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  issue();
                }}
              >
                <label className="text-sm">
                  <span className="block mb-1">Людина і роль</span>
                  <select
                    className="select select-bordered select-sm w-72 max-w-full"
                    value={holderKey}
                    onChange={(e) => setHolderKey(e.target.value)}
                    required
                  >
                    <option value="">Оберіть…</option>
                    {(Object.keys(MCP_ROLE_LABELS) as McpRole[]).map((role) => {
                      const people = state.holders.filter((h) => h.role === role);
                      return people.length ? (
                        <optgroup key={role} label={MCP_ROLE_LABELS[role]}>
                          {people.map((h) => (
                            <option key={h.id} value={`${role}:${h.id}`}>
                              {h.name}
                            </option>
                          ))}
                        </optgroup>
                      ) : null;
                    })}
                  </select>
                </label>
                <label className="text-sm">
                  <span className="block mb-1">Назва (необовʼязково)</span>
                  <input
                    className="input input-bordered input-sm w-60 max-w-full"
                    value={label}
                    maxLength={100}
                    placeholder="Claude адміністратора"
                    onChange={(e) => setLabel(e.target.value)}
                  />
                </label>
                <label className="text-sm">
                  <span className="block mb-1">Строк дії</span>
                  <select
                    className="select select-bordered select-sm"
                    value={ttlDays}
                    onChange={(e) => setTtlDays(Number(e.target.value))}
                  >
                    {MCP_KEY_TTL_OPTIONS.map((d) => (
                      <option key={d} value={d}>
                        {d} днів
                      </option>
                    ))}
                  </select>
                </label>
                <button type="submit" className="btn btn-sm btn-primary" disabled={busy || !holder || !state.configured}>
                  Видати
                </button>
              </form>
              {holder ? (
                <p className="text-sm text-gray-600">
                  {MCP_ROLE_SCOPES[holder.role]}. Ліміт: {MCP_ROLE_LIMITS[holder.role].callsPerMinute} викликів на хвилину
                  {MCP_ROLE_LIMITS[holder.role].clientsPerDay != null &&
                    `, до ${MCP_ROLE_LIMITS[holder.role].clientsPerDay} карток клієнток на добу`}
                  .
                </p>
              ) : (
                <p className="text-sm text-gray-600">
                  У списку лише ті, кому роль уже призначено: у посаді («Роль асистента») або карткою «Майстер» у «Команді».
                </p>
              )}
            </section>

            <section>
              <div className="flex items-center justify-between gap-3 mb-3">
                <h2 className="text-lg font-semibold">Токени</h2>
                {oldCount > 0 && (
                  <label className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      className="checkbox checkbox-sm"
                      checked={showOld}
                      onChange={(e) => setShowOld(e.target.checked)}
                    />
                    Показати відкликані й прострочені ({oldCount})
                  </label>
                )}
              </div>
              <div className="bg-white rounded-lg border border-gray-200 overflow-x-auto">
                {visibleKeys.length === 0 ? (
                  <p className="p-4 text-gray-500 text-sm">Чинних токенів немає</p>
                ) : (
                  <table className="w-full text-sm">
                    <thead className="bg-gray-50 text-left">
                      <tr>
                        {["Людина", "Роль", "Токен", "Стан", "Діє до", "Останній виклик", "Дії"].map((h) => (
                          <th key={h} className="px-4 py-2 font-medium whitespace-nowrap">
                            {h}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {visibleKeys.map((k) => (
                        <tr key={k.id} className="border-t border-gray-100 align-top">
                          <td className="px-4 py-2">
                            {k.holderName}
                            <div className="text-xs text-gray-500">{k.label}</div>
                          </td>
                          <td className="px-4 py-2">{MCP_ROLE_LABELS[k.role]}</td>
                          <td className="px-4 py-2 font-mono whitespace-nowrap">{k.keyPrefix}…</td>
                          <td className="px-4 py-2">
                            <span className={`font-medium ${STATUS_CLASS[k.status]}`}>{MCP_KEY_STATUS_LABELS[k.status]}</span>
                            {k.status === "blocked" && <div className="text-xs text-gray-600">{k.blockedReason}</div>}
                            {k.revokedAt && (
                              <div className="text-xs text-gray-500">
                                {when(k.revokedAt)}, {k.revokedByName}. {k.revokedReason}
                              </div>
                            )}
                          </td>
                          <td className="px-4 py-2 whitespace-nowrap">{when(k.expiresAt)}</td>
                          <td className="px-4 py-2 whitespace-nowrap">{when(k.lastUsedAt)}</td>
                          <td className="px-4 py-2 whitespace-nowrap">
                            {k.status === "blocked" && (
                              <button
                                type="button"
                                className="btn btn-ghost btn-xs"
                                disabled={busy}
                                onClick={() =>
                                  run(() => api(`/api/admin/access/tokens/${k.id}`, { method: "PATCH", body: { action: "unblock" } }))
                                }
                              >
                                Розблокувати
                              </button>
                            )}
                            {!k.revokedAt && (
                              <button
                                type="button"
                                className="btn btn-ghost btn-xs text-error"
                                disabled={busy}
                                onClick={() => {
                                  if (!confirm(`Відкликати токен «${k.label}»? Асистент втратить доступ одразу, повернути токен не можна.`)) return;
                                  run(() => api(`/api/admin/access/tokens/${k.id}`, { method: "PATCH", body: { action: "revoke" } }));
                                }}
                              >
                                Відкликати
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
              <p className="mt-2 text-xs text-gray-500">
                Про перевищення лімітів бот @ZVITY_HoB_bot пише користувачам із роллю «Керівник», які натиснули в ньому
                /start.
              </p>
            </section>

            <section>
              <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
                <h2 className="text-lg font-semibold">Журнал дій</h2>
                <select
                  aria-label="Чий журнал показати"
                  className="select select-bordered select-sm w-72 max-w-full"
                  value={auditKeyId}
                  onChange={(e) => {
                    const id = e.target.value;
                    setAuditKeyId(id);
                    run(() => loadAudit(id), false);
                  }}
                >
                  <option value="">Усі токени</option>
                  {state.keys.map((k) => (
                    <option key={k.id} value={k.id}>
                      {k.holderName} · {k.keyPrefix}…
                    </option>
                  ))}
                </select>
              </div>
              <div className="bg-white rounded-lg border border-gray-200 overflow-x-auto">
                {audit.length === 0 ? (
                  <p className="p-4 text-gray-500 text-sm">Записів ще немає</p>
                ) : (
                  <table className="w-full text-sm">
                    <thead className="bg-gray-50 text-left">
                      <tr>
                        {["Час", "Хто", "Дія", "Подробиці", "Результат", "IP"].map((h) => (
                          <th key={h} className="px-4 py-2 font-medium">
                            {h}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {audit.map((a) => (
                        <tr key={a.id} className="border-t border-gray-100 align-top">
                          <td className="px-4 py-2 whitespace-nowrap">{when(a.createdAt)}</td>
                          <td className="px-4 py-2">{a.actorName ?? "Невідомий токен"}</td>
                          <td className="px-4 py-2">{TOOL_LABELS[a.tool] ?? a.tool}</td>
                          <td className="px-4 py-2 break-words">
                            {[
                              a.args,
                              a.clientIds.length > 0 && `клієнток: ${a.clientIds.length}`,
                              a.taskIds.length > 0 && `завдань: ${a.taskIds.length}`,
                              a.rowCount != null && `рядків: ${a.rowCount}`,
                            ]
                              .filter(Boolean)
                              .join(" · ") || "—"}
                          </td>
                          <td className="px-4 py-2">
                            <span className={a.result === "ok" ? "text-green-700" : "text-red-700"}>{RESULT_LABELS[a.result]}</span>
                            {a.error && <div className="text-xs text-gray-600">{a.error}</div>}
                          </td>
                          <td className="px-4 py-2 font-mono text-xs">{a.ip ?? "—"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
              {auditCursor && (
                <button
                  type="button"
                  className="btn btn-sm btn-ghost mt-2"
                  disabled={busy}
                  onClick={() => run(() => loadAudit(auditKeyId, auditCursor), false)}
                >
                  Показати ще
                </button>
              )}
            </section>
          </>
        )}
      </div>
    </main>
  );
}
