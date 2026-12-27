// web/app/admin/direct/_components/AdminToolsModal.tsx
// Модальне вікно з усіма адмін-інструментами та тестами

"use client";

import { useState } from "react";
import Link from "next/link";
import { exportInstagramToAltegioBatchAction } from "../actions/export-instagram-to-altegio";
import { setAdminSessionAction } from "../actions/admin-session";

function parseExportEndpointParams(baseEndpoint: string, offset: number) {
  const query = baseEndpoint.includes('?') ? baseEndpoint.split('?').slice(1).join('?') : '';
  const sp = new URLSearchParams(query);
  return {
    offset,
    limit: Math.max(1, Math.min(5000, Number(sp.get('limit') ?? '40') || 40)),
    delayMs: Math.max(0, Math.min(2000, Number(sp.get('delayMs') ?? '200') || 200)),
  };
}

async function parseJsonOrText(res: Response): Promise<{ ok?: boolean; error?: string; authDebug?: Record<string, unknown>; [k: string]: unknown }> {
  const text = await res.text();
  if (!text?.trim()) return { ok: false, error: `HTTP ${res.status}` };
  try {
    return JSON.parse(text);
  } catch {
    return { ok: false, error: text };
  }
}

function formatApiError(data: { error?: string; authDebug?: Record<string, unknown> }, res: Response): string {
  let msg = String(data.error || `HTTP ${res.status}`);
  if (data.authDebug) msg += `\nauthDebug: ${JSON.stringify(data.authDebug)}`;
  return msg;
}

const KYIV_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

function formatDailyReportDayLabel(kyivDay: string | null | undefined): string {
  if (!kyivDay) return "сьогодні";
  const [y, m, d] = kyivDay.split("-");
  return `${d}.${m}.${y}`;
}

/** null = скасовано; error = невалідний ввід; {} = сьогодні; { day } = обраний день */
function parseDailyReportDayPromptInput(
  raw: string | null,
): { day?: string; error?: string } | null {
  if (raw === null) return null;
  const trimmed = raw.trim().replace(/\//g, "-");
  if (!trimmed) return {};
  if (!KYIV_DAY_RE.test(trimmed)) {
    return { error: "Невірний формат дати. Очікується YYYY-MM-DD" };
  }
  return { day: trimmed };
}

/** Fetch з cookies; зрозуміла помилка при таймауті/розриві з'єднання. */
async function adminToolsFetch(
  url: string,
  options: RequestInit = {},
  authToken?: string | null,
): Promise<Response> {
  const headers = new Headers(options.headers);
  if (authToken) {
    if (!headers.has('Authorization')) {
      headers.set('Authorization', `Bearer ${authToken}`);
    }
    if (!headers.has('X-Admin-Token')) {
      headers.set('X-Admin-Token', authToken);
    }
  }
  try {
    return await fetch(url, {
      ...options,
      headers,
      credentials: 'include',
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/failed to fetch|network|load failed/i.test(msg)) {
      throw new Error(
        `${msg} — запит занадто довгий або з'єднання обірвалось. Зачекайте деплой і запустіть ще раз (батчі ~40 клієнтів).`
      );
    }
    throw err;
  }
}

interface AdminToolsModalProps {
  isOpen: boolean;
  onClose: () => void;
  isLoading: boolean;
  setIsLoading: (loading: boolean) => void;
  showCopyableAlert: (message: string) => void;
  loadData: () => Promise<void>;
  setIsWebhooksModalOpen?: (open: boolean) => void;
  setIsManyChatWebhooksModalOpen?: (open: boolean) => void;
  setIsTelegramMessagesModalOpen?: (open: boolean) => void;
  onActivateColumnWidthEdit?: () => void;
  /** Викликається після успішного очищення візитів — оновлює клієнта в state, щоб таблиця одразу показала порожню консультацію */
  onClearVisitsSuccess?: (data: { clientId: string; instagramUsername?: string | null; clearedConsultation?: boolean; clearedPaid?: boolean }) => void;
  /** Токен з URL (?token=) для авторизації запитів при вході без форми логіну */
  adminTokenFromUrl?: string | null;
}

export function AdminToolsModal({
  isOpen,
  onClose,
  isLoading,
  setIsLoading,
  showCopyableAlert,
  loadData,
  setIsWebhooksModalOpen,
  setIsManyChatWebhooksModalOpen,
  setIsTelegramMessagesModalOpen,
  onActivateColumnWidthEdit,
  onClearVisitsSuccess,
  adminTokenFromUrl,
}: AdminToolsModalProps) {
  if (!isOpen) return null;
  const [isSubmitting, setIsSubmitting] = useState(false);
  const isBusy = isLoading || isSubmitting;

  const urlWithToken = (endpoint: string) => {
    const token = resolveAdminAuthToken();
    if (!token) return endpoint;
    return `${endpoint}${endpoint.includes('?') ? '&' : '?'}token=${encodeURIComponent(token)}`;
  };

  /** Токен для API: cookie (актуальна сесія) → URL → sessionStorage. */
  function readAdminTokenFromCookie(): string | null {
    if (typeof document === 'undefined') return null;
    try {
      const parts = document.cookie.split(';');
      for (const p of parts) {
        const eq = p.indexOf('=');
        if (eq < 0) continue;
        const name = p.slice(0, eq).trim();
        if (name !== 'admin_token') continue;
        return decodeURIComponent(p.slice(eq + 1).trim());
      }
    } catch {
      /* ignore */
    }
    return null;
  }

  function resolveAdminAuthToken(): string | null {
    const fromCookie = readAdminTokenFromCookie();
    if (fromCookie) return fromCookie;
    if (adminTokenFromUrl) return adminTokenFromUrl;
    if (typeof window === 'undefined') return null;
    try {
      const fromStorage = sessionStorage.getItem('direct_admin_token');
      if (fromStorage) return fromStorage;
    } catch {
      /* ignore */
    }
    return null;
  };

  /** Запит ADMIN_PASS і збереження сесії на сервері (cookie). */
  async function promptAndSetAdminSession(): Promise<string | null> {
    const pwd = prompt(
      'Для експорту потрібен ADMIN_PASS.\n\nВведіть пароль (токен) супер-адміна:',
    );
    if (!pwd?.trim()) return null;
    const res = await setAdminSessionAction(pwd.trim());
    if (!res.ok) {
      showCopyableAlert(`❌ ${res.error || 'Невірний пароль'}\n\nПерелогіньтесь: https://p-3-0.vercel.app/admin/login`);
      return null;
    }
    try {
      sessionStorage.setItem('direct_admin_token', pwd.trim());
    } catch {
      /* ignore */
    }
    return pwd.trim();
  }

  /** Кнопка #81: послідовно проходить усі батчі sync-visit-history-from-api до remainingCount=0. */
  const handleVisitHistorySyncAllBatches = async (
    baseEndpoint: string,
    confirmMessage?: string
  ) => {
    if (confirmMessage && !confirm(confirmMessage)) {
      console.log('[AdminToolsModal] ⏹️ Користувач скасував confirm (visit-history all batches)');
      return;
    }

    setIsSubmitting(true);
    const aggregated = {
      batches: 0,
      totalCandidates: 0,
      processed: 0,
      updated: 0,
      skipped: 0,
      errors: 0,
      consultationUpdated: 0,
      paidUpdated: 0,
      consultationCleared: 0,
      paidCleared: 0,
      ms: 0,
    };
    let offset = 0;
    let remaining = 1;
    const maxBatches = 40;
    let lastError: string | null = null;

    try {
      while (remaining > 0 && aggregated.batches < maxBatches) {
        const sep = baseEndpoint.includes('?') ? '&' : '?';
        const url = urlWithToken(`${baseEndpoint}${sep}offset=${offset}`);
        console.log('[AdminToolsModal] ▶️ visit-history batch', {
          batch: aggregated.batches + 1,
          offset,
        });
        const res = await adminToolsFetch(url, { method: 'POST' }, resolveAdminAuthToken());
        const data = await parseJsonOrText(res);

        if (!data.ok) {
          lastError = formatApiError(data, res);
          break;
        }

        const s = (data.stats || {}) as Record<string, number | null | undefined>;
        aggregated.batches += 1;
        if (aggregated.totalCandidates === 0 && typeof s.total === 'number') {
          aggregated.totalCandidates = s.total;
        }
        aggregated.processed += Number(s.processed ?? s.batchSize ?? 0);
        aggregated.updated += Number(s.updated ?? 0);
        aggregated.skipped += Number(s.skipped ?? 0);
        aggregated.errors += Number(s.errors ?? 0);
        aggregated.consultationUpdated += Number(s.consultationUpdated ?? 0);
        aggregated.paidUpdated += Number(s.paidUpdated ?? 0);
        aggregated.consultationCleared += Number(s.consultationCleared ?? 0);
        aggregated.paidCleared += Number(s.paidCleared ?? 0);
        aggregated.ms += Number(s.ms ?? 0);

        remaining = Number(s.remainingCount ?? 0);
        const nextOffset = s.nextBatchOffset;
        if (remaining > 0) {
          offset =
            typeof nextOffset === 'number' && Number.isFinite(nextOffset)
              ? nextOffset
              : offset + Number(s.processed ?? s.batchSize ?? 0);
        }
      }

      const done = remaining <= 0 && !lastError;
      const message =
        (done
          ? '✅ Синхронізація історії візитів завершена (усі батчі)!'
          : lastError
            ? `⚠️ Синхронізацію зупинено через помилку на батчі ${aggregated.batches + 1}`
            : `⚠️ Досягнуто ліміт батчів (${maxBatches}), залишилось: ${remaining}`) +
        `\n\n` +
        `Батчів виконано: ${aggregated.batches}\n` +
        `Всього кандидатів: ${aggregated.totalCandidates}\n` +
        `Оброблено клієнтів: ${aggregated.processed}\n` +
        `Оновлено: ${aggregated.updated}\n` +
        `Консультації оновлено: ${aggregated.consultationUpdated}\n` +
        `Записи оновлено: ${aggregated.paidUpdated}\n` +
        `Консультації очищено (нема в Altegio): ${aggregated.consultationCleared}\n` +
        `Записи очищено: ${aggregated.paidCleared}\n` +
        `Пропущено: ${aggregated.skipped}\n` +
        `Помилок: ${aggregated.errors}\n` +
        `Залишилось: ${remaining}\n` +
        `Загальний час: ${Math.round(aggregated.ms / 1000)} с` +
        (lastError ? `\n\nПомилка: ${lastError}` : '');

      showCopyableAlert(message);
      if (aggregated.updated > 0 || aggregated.consultationCleared > 0 || aggregated.paidCleared > 0) {
        await loadData();
      }
    } catch (err) {
      showCopyableAlert(`Помилка: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleExportInstagramToAltegioAllBatches = async (
    baseEndpoint: string,
    confirmMessage?: string
  ) => {
    if (confirmMessage && !confirm(confirmMessage)) {
      console.log('[AdminToolsModal] ⏹️ Користувач скасував confirm (export-instagram all batches)');
      return;
    }

    setIsSubmitting(true);
    let authToken = resolveAdminAuthToken();
    const aggregated = {
      batches: 0,
      totalTargets: 0,
      processed: 0,
      updated: 0,
      skippedNoPhone: 0,
      skippedNoIgNormalized: 0,
      fetchedNotFound: 0,
      errors: 0,
      ms: 0,
    };
    let offset = 0;
    let remaining = 1;
    const maxBatches = 50;
    let lastError: string | null = null;

    try {
      while (remaining > 0 && aggregated.batches < maxBatches) {
        const batchParams = parseExportEndpointParams(baseEndpoint, offset);
        console.log('[AdminToolsModal] ▶️ export-instagram batch (server action)', {
          batch: aggregated.batches + 1,
          offset,
        });
        const data = await exportInstagramToAltegioBatchAction({
          ...batchParams,
          adminToken: authToken,
        });

        if (!data.ok && data.error === 'Unauthorized' && aggregated.batches === 0) {
          const newToken = await promptAndSetAdminSession();
          if (newToken) {
            authToken = newToken;
            const retry = await exportInstagramToAltegioBatchAction({
              ...batchParams,
              adminToken: authToken,
            });
            if (retry.ok) {
              Object.assign(data, retry);
            } else {
              const dbg = (retry as { authDebug?: Record<string, unknown> }).authDebug;
              lastError = String(retry.error || 'Unknown error');
              if (dbg) lastError += `\nauthDebug: ${JSON.stringify(dbg)}`;
              break;
            }
          } else {
            lastError = 'Unauthorized — сесія не встановлена';
            break;
          }
        }

        if (!data.ok) {
          const dbg = (data as { authDebug?: Record<string, unknown> }).authDebug;
          lastError = String(data.error || 'Unknown error');
          if (dbg) lastError += `\nauthDebug: ${JSON.stringify(dbg)}`;
          break;
        }

        const s = (data.stats || {}) as Record<string, number | boolean | null | undefined>;
        aggregated.batches += 1;
        if (aggregated.totalTargets === 0 && typeof s.targets === 'number') {
          aggregated.totalTargets = s.targets;
        }
        aggregated.processed += Number(s.processed ?? 0);
        aggregated.updated += Number(s.updated ?? 0);
        aggregated.skippedNoPhone += Number(s.skippedNoPhone ?? 0);
        aggregated.skippedNoIgNormalized += Number(s.skippedNoIgNormalized ?? 0);
        aggregated.fetchedNotFound += Number(s.fetchedNotFound ?? 0);
        aggregated.errors += Number(s.errors ?? 0);
        aggregated.ms += Number(s.ms ?? 0);

        remaining = Number(s.remainingCount ?? 0);
        const nextOffset = s.nextBatchOffset;
        if (remaining > 0) {
          offset =
            typeof nextOffset === 'number' && Number.isFinite(nextOffset)
              ? nextOffset
              : offset + Number(s.processed ?? 0);
        }
      }

      const done = remaining <= 0 && !lastError;
      const message =
        (done
          ? '✅ Експорт Instagram в Altegio завершено (усі батчі)!'
          : lastError
            ? `⚠️ Експорт зупинено через помилку на батчі ${aggregated.batches + 1}`
            : `⚠️ Досягнуто ліміт батчів (${maxBatches}), залишилось: ${remaining}`) +
        `\n\n` +
        `Батчів виконано: ${aggregated.batches}\n` +
        `Цільові (реальний IG): ${aggregated.totalTargets}\n` +
        `Оброблено клієнтів: ${aggregated.processed}\n` +
        `Експортовано: ${aggregated.updated}\n` +
        `Пропущено (нема телефону): ${aggregated.skippedNoPhone}\n` +
        `Пропущено (не нормалізувався IG): ${aggregated.skippedNoIgNormalized}\n` +
        `404/не знайдено: ${aggregated.fetchedNotFound}\n` +
        `Помилок: ${aggregated.errors}\n` +
        `Залишилось: ${remaining}\n` +
        `Загальний час: ${Math.round(aggregated.ms / 1000)} с` +
        (lastError ? `\n\nПомилка: ${lastError}` : '');

      showCopyableAlert(message);
    } catch (err) {
      showCopyableAlert(`Помилка: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setIsSubmitting(false);
    }
  };

  /** Зберегти реальний Instagram з переписки (direct_messages) для всіх клієнтів з placeholder. */
  const handleRecoverInstagramFromMessagesAllBatches = async (
    baseEndpoint: string,
    confirmMessage?: string
  ) => {
    if (confirmMessage && !confirm(confirmMessage)) {
      console.log('[AdminToolsModal] ⏹️ Користувач скасував confirm (recover-instagram all batches)');
      return;
    }

    setIsSubmitting(true);
    const aggregated = {
      batches: 0,
      totalTargets: 0,
      processed: 0,
      recovered: 0,
      skippedNoHandle: 0,
      skippedSame: 0,
      skippedDuplicate: 0,
      mergedLead: 0,
      errors: 0,
      ms: 0,
    };
    let offset = 0;
    let remaining = 1;
    const maxBatches = 50;
    let lastError: string | null = null;

    try {
      while (remaining > 0 && aggregated.batches < maxBatches) {
        const sep = baseEndpoint.includes('?') ? '&' : '?';
        const url = urlWithToken(`${baseEndpoint}${sep}offset=${offset}`);
        console.log('[AdminToolsModal] ▶️ recover-instagram batch', {
          batch: aggregated.batches + 1,
          offset,
        });
        const res = await adminToolsFetch(url, { method: 'POST' }, resolveAdminAuthToken());
        const data = await parseJsonOrText(res);

        if (!data.ok) {
          lastError = formatApiError(data, res);
          break;
        }

        const s = (data.stats || {}) as Record<string, number | null | undefined>;
        aggregated.batches += 1;
        if (aggregated.totalTargets === 0 && typeof s.totalTargets === 'number') {
          aggregated.totalTargets = s.totalTargets;
        }
        aggregated.processed += Number(s.processed ?? 0);
        aggregated.recovered += Number(s.recovered ?? 0);
        aggregated.skippedNoHandle += Number(s.skippedNoHandle ?? 0);
        aggregated.skippedSame += Number(s.skippedSame ?? 0);
        aggregated.skippedDuplicate += Number(s.skippedDuplicate ?? 0);
        aggregated.mergedLead += Number(s.mergedLead ?? 0);
        aggregated.errors += Number(s.errors ?? 0);
        aggregated.ms += Number(s.ms ?? 0);

        remaining = Number(s.remainingCount ?? 0);
        const nextOffset = s.nextBatchOffset;
        if (remaining > 0) {
          offset =
            typeof nextOffset === 'number' && Number.isFinite(nextOffset)
              ? nextOffset
              : offset + Number(s.processed ?? 0);
        }
      }

      const done = remaining <= 0 && !lastError;
      const message =
        (done
          ? '✅ Instagram з переписки збережено для всіх клієнтів (усі батчі)!'
          : lastError
            ? `⚠️ Зупинено через помилку на батчі ${aggregated.batches + 1}`
            : `⚠️ Досягнуто ліміт батчів (${maxBatches}), залишилось: ${remaining}`) +
        `\n\n` +
        `Батчів виконано: ${aggregated.batches}\n` +
        `Кандидатів (placeholder + переписка): ${aggregated.totalTargets}\n` +
        `Оброблено: ${aggregated.processed}\n` +
        `Збережено Instagram: ${aggregated.recovered}\n` +
        `Злито з лідами: ${aggregated.mergedLead}\n` +
        `Пропущено (нема handle в rawData): ${aggregated.skippedNoHandle}\n` +
        `Пропущено (вже ок / same): ${aggregated.skippedSame}\n` +
        `Пропущено (дублікат IG): ${aggregated.skippedDuplicate}\n` +
        `Помилок: ${aggregated.errors}\n` +
        `Залишилось: ${remaining}\n` +
        `Загальний час: ${Math.round(aggregated.ms / 1000)} с` +
        (lastError ? `\n\nПомилка: ${lastError}` : '');

      showCopyableAlert(message);
      if (aggregated.recovered > 0 || aggregated.mergedLead > 0) {
        await loadData();
      }
    } catch (err) {
      showCopyableAlert(`Помилка: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setIsSubmitting(false);
    }
  };

  /** Backfill Instagram з Altegio: автоланцюг батчів до remainingCount=0. */
  const handleBackfillInstagramFromAltegioAllBatches = async (
    baseEndpoint: string,
    confirmMessage?: string
  ) => {
    if (confirmMessage && !confirm(confirmMessage)) {
      console.log('[AdminToolsModal] ⏹️ Користувач скасував confirm (backfill-instagram all batches)');
      return;
    }

    setIsSubmitting(true);
    const aggregated = {
      batches: 0,
      totalTargets: 0,
      processed: 0,
      updated: 0,
      skippedNoIgInAltegio: 0,
      skippedNoChange: 0,
      fetchedNotFound: 0,
      errors: 0,
      ms: 0,
    };
    let offset = 0;
    let remaining = 1;
    const maxBatches = 50;
    let lastError: string | null = null;

    try {
      while (remaining > 0 && aggregated.batches < maxBatches) {
        const sep = baseEndpoint.includes('?') ? '&' : '?';
        const url = urlWithToken(`${baseEndpoint}${sep}offset=${offset}`);
        console.log('[AdminToolsModal] ▶️ backfill-instagram batch', {
          batch: aggregated.batches + 1,
          offset,
        });
        const res = await adminToolsFetch(url, { method: 'POST' }, resolveAdminAuthToken());
        const data = await parseJsonOrText(res);

        if (!data.ok) {
          lastError = formatApiError(data, res);
          break;
        }

        const s = (data.stats || {}) as Record<string, number | boolean | null | undefined>;
        aggregated.batches += 1;
        if (aggregated.totalTargets === 0 && typeof s.targetsWithTechnicalIg === 'number') {
          aggregated.totalTargets = s.targetsWithTechnicalIg;
        }
        aggregated.processed += Number(s.processed ?? 0);
        aggregated.updated += Number(s.updated ?? 0);
        aggregated.skippedNoIgInAltegio += Number(s.skippedNoIgInAltegio ?? 0);
        aggregated.skippedNoChange += Number(s.skippedNoChange ?? 0);
        aggregated.fetchedNotFound += Number(s.fetchedNotFound ?? 0);
        aggregated.errors += Number(s.errors ?? 0);
        aggregated.ms += Number(s.ms ?? 0);

        remaining = Number(s.remainingCount ?? s.remainingApprox ?? 0);
        const nextOffset = s.nextBatchOffset;
        if (remaining > 0) {
          offset =
            typeof nextOffset === 'number' && Number.isFinite(nextOffset)
              ? nextOffset
              : offset + Number(s.processed ?? 0);
        }
      }

      const done = remaining <= 0 && !lastError;
      const message =
        (done
          ? '✅ Backfill Instagram з Altegio завершено (усі батчі)!'
          : lastError
            ? `⚠️ Backfill зупинено через помилку на батчі ${aggregated.batches + 1}`
            : `⚠️ Досягнуто ліміт батчів (${maxBatches}), залишилось: ${remaining}`) +
        `\n\n` +
        `Батчів виконано: ${aggregated.batches}\n` +
        `З технічним IG: ${aggregated.totalTargets}\n` +
        `Оброблено клієнтів: ${aggregated.processed}\n` +
        `Оновлено: ${aggregated.updated}\n` +
        `Пропущено (нема IG в Altegio): ${aggregated.skippedNoIgInAltegio}\n` +
        `Пропущено (без змін): ${aggregated.skippedNoChange}\n` +
        `404/не знайдено: ${aggregated.fetchedNotFound}\n` +
        `Помилок: ${aggregated.errors}\n` +
        `Залишилось: ${remaining}\n` +
        `Загальний час: ${Math.round(aggregated.ms / 1000)} с` +
        (lastError ? `\n\nПомилка: ${lastError}` : '') +
        (aggregated.skippedNoIgInAltegio > 0 && aggregated.updated === 0
          ? '\n\n💡 Якщо «нема IG в Altegio» — спочатку #87 (експорт IG в Altegio), або IG ще не заповнений в картці Altegio.'
          : '');

      showCopyableAlert(message);
      if (aggregated.updated > 0) {
        await loadData();
      }
    } catch (err) {
      showCopyableAlert(`Помилка: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setIsSubmitting(false);
    }
  };

  /** Звірка з Altegio (API) для клієнтів інциденту 21.12: автоланцюг батчів (кнопки №114 / №115). */
  const handleAltegioApiReconcileAllBatches = async (
    baseEndpoint: string,
    method: "GET" | "POST",
    confirmMessage?: string
  ) => {
    if (confirmMessage && !confirm(confirmMessage)) return;
    setIsSubmitting(true);
    const rows: any[] = [];
    let offset: number | null = 0;
    let total = 0;
    let lastError: string | null = null;
    let batches = 0;
    try {
      while (offset !== null && batches < 20) {
        const sep = baseEndpoint.includes("?") ? "&" : "?";
        const url = urlWithToken(`${baseEndpoint}${sep}offset=${offset}`);
        const res = await adminToolsFetch(url, { method }, resolveAdminAuthToken());
        const data = await parseJsonOrText(res);
        if (!data.ok) {
          lastError = formatApiError(data, res);
          break;
        }
        batches += 1;
        total = Number(data.total ?? total);
        rows.push(...(Array.isArray(data.rows) ? data.rows : []));
        if (Number(data.processed ?? 0) === 0) {
          lastError = "Батч не обробив жодного клієнта — перевірте логи";
          break;
        }
        offset = typeof data.nextOffset === "number" ? data.nextOffset : null;
      }
      const apply = method === "POST";
      const withChanges = rows.filter((r) => r.changes && Object.keys(r.changes).length > 0);
      const datesDiffer = rows.filter(
        (r) =>
          r.dates &&
          ((r.dates.consultation?.to && r.dates.consultation.from !== r.dates.consultation.to) ||
            (r.dates.paid?.to && r.dates.paid.from !== r.dates.paid.to))
      );
      const skipped = rows.filter((r) => r.skipped);
      const errors = rows.filter((r) => r.error);
      const fmt = (d: any) => `${d.from ?? "—"} → ${d.to ?? "—"}`;
      const lines = rows
        .filter((r) => (r.changes && Object.keys(r.changes).length > 0) || datesDiffer.includes(r) || r.error)
        .map((r) => {
          const parts: string[] = [];
          if (r.changes?.state) parts.push(`стан: ${fmt(r.changes.state)}`);
          if (r.changes?.serviceMasterName) parts.push(`майстер: ${fmt(r.changes.serviceMasterName)}`);
          if (r.changes?.consultationMasterName) parts.push(`майстер конс.: ${fmt(r.changes.consultationMasterName)}`);
          if (r.dates?.consultation?.to && r.dates.consultation.from !== r.dates.consultation.to)
            parts.push(`дата конс.: ${fmt(r.dates.consultation)}`);
          if (r.dates?.paid?.to && r.dates.paid.from !== r.dates.paid.to) parts.push(`дата запису: ${fmt(r.dates.paid)}`);
          if (r.error) parts.push(`помилка: ${r.error}`);
          const card = r.cardRecord ? ` [картка: ${r.cardRecord.day}, ${r.cardRecord.type === "consultation" ? "конс." : "запис"}, ${r.cardRecord.attendance}]` : "";
          return `• ${r.name || r.id} (Altegio ${r.altegioClientId ?? "—"})${card}\n    ${parts.join("; ")}`;
        });
      const head = apply
        ? `✍️ Застосовано звірку з Altegio (API)`
        : `🔎 Сухий прогін звірки з Altegio (API) — нічого не записано`;
      showCopyableAlert(
        `${lastError ? `⚠️ Зупинено: ${lastError}\n\n` : ""}${head}\n\n` +
          `Клієнтів у списку: ${total}, оброблено: ${rows.length}\n` +
          `Стан/майстер ${apply ? "виправлено" : "відрізняються"}: ${withChanges.length}\n` +
          `Дати відрізняються від Altegio: ${datesDiffer.length}${apply ? " (виправляє self-heal)" : " (виправить №115)"}\n` +
          `Пропущено: ${skipped.length}, помилок: ${errors.length}\n\n` +
          (lines.length ? lines.join("\n") : "Розбіжностей немає") +
          (skipped.length
            ? `\n\nПропущені:\n${skipped.map((r) => `• ${r.name || r.id}: ${r.skipped}`).join("\n")}`
            : "")
      );
      if (apply) await loadData();
    } catch (err) {
      showCopyableAlert(`Помилка: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setIsSubmitting(false);
    }
  };

  /** Очистка технічних IG: автоланцюг батчів. */
  const handleCleanupTechnicalInstagramAllBatches = async (
    baseEndpoint: string,
    confirmMessage?: string
  ) => {
    if (confirmMessage && !confirm(confirmMessage)) return;

    setIsSubmitting(true);
    const aggregated = {
      batches: 0,
      totalTargets: 0,
      processed: 0,
      updatedFromAltegio: 0,
      mergedWithLead: 0,
      setPlaceholder: 0,
      errors: 0,
      ms: 0,
    };
    let remaining = 1;
    const maxBatches = 50;
    let lastError: string | null = null;

    try {
      while (remaining > 0 && aggregated.batches < maxBatches) {
        const url = urlWithToken(baseEndpoint);
        const res = await adminToolsFetch(url, { method: 'POST' }, resolveAdminAuthToken());
        const data = await parseJsonOrText(res);
        if (!data.ok) {
          lastError = formatApiError(data, res);
          break;
        }
        const s = (data.stats || {}) as Record<string, number | null | undefined>;
        aggregated.batches += 1;
        if (aggregated.totalTargets === 0 && typeof s.targetsTechnical === 'number') {
          aggregated.totalTargets = s.targetsTechnical;
        }
        aggregated.processed += Number(s.processed ?? 0);
        aggregated.updatedFromAltegio += Number(s.updatedFromAltegio ?? 0);
        aggregated.mergedWithLead += Number(s.mergedWithLead ?? 0);
        aggregated.setPlaceholder += Number(s.setPlaceholder ?? 0);
        aggregated.errors += Number(s.errors ?? 0);
        aggregated.ms += Number(s.ms ?? 0);
        remaining = Number(s.remainingCount ?? 0);
        if (Number(s.processed ?? 0) === 0 && remaining > 0) {
          lastError = 'Батч не обробив рядків — перевірте логи';
          break;
        }
      }

      const done = remaining <= 0 && !lastError;
      showCopyableAlert(
        (done ? '✅ Очистка технічних Instagram завершена!' : lastError ? `⚠️ Зупинено: ${lastError}` : `⚠️ Ліміт батчів (${maxBatches}), залишилось: ${remaining}`) +
          `\n\nТехнічних на старті: ${aggregated.totalTargets}\n` +
          `Оброблено: ${aggregated.processed}\n` +
          `З Altegio: ${aggregated.updatedFromAltegio}\n` +
          `Злито з лідами: ${aggregated.mergedWithLead}\n` +
          `Placeholder __no_ig__: ${aggregated.setPlaceholder}\n` +
          `Залишилось технічних: ${remaining}\n` +
          `Помилок: ${aggregated.errors}\n` +
          `Час: ${Math.round(aggregated.ms / 1000)} с`
      );
      if (aggregated.updatedFromAltegio > 0 || aggregated.mergedWithLead > 0 || aggregated.setPlaceholder > 0) {
        await loadData();
      }
    } catch (err) {
      showCopyableAlert(`Помилка: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleEndpoint = async (
    endpoint: string,
    method: "GET" | "POST" = "POST",
    confirmMessage?: string,
    successMessage?: (data: any) => string,
    body?: any,
    onSuccess?: (data: any) => void,
    skipLoadDataAfterSuccess?: boolean
  ) => {
    // Fallback: старий JS-чанк міг викликати fetch замість Server Action
    if (endpoint.includes('export-instagram-to-altegio')) {
      await handleExportInstagramToAltegioAllBatches(endpoint, confirmMessage);
      return;
    }

    if (confirmMessage && !confirm(confirmMessage)) {
      console.log('[AdminToolsModal] ⏹️ Користувач скасував confirm', { endpoint, method });
      return;
    }

    console.log('[AdminToolsModal] ▶️ Запуск endpoint', { endpoint, method, hasBody: Boolean(body) });
    setIsSubmitting(true);
    try {
      const options: RequestInit = { method };
      if (body) {
        options.headers = { 'Content-Type': 'application/json' };
        options.body = JSON.stringify(body);
      }

      const url = urlWithToken(endpoint);
      console.log('[AdminToolsModal] 🌐 Fetch start', { url, method });
      const res = await adminToolsFetch(url, options, resolveAdminAuthToken());
      console.log('[AdminToolsModal] 🌐 Fetch done', { url, status: res.status, ok: res.ok });
      const data = await parseJsonOrText(res);

      if (data.ok) {
        onSuccess?.(data);
        const message = successMessage
          ? successMessage(data)
          : `✅ Операція завершена!\n\n${JSON.stringify(data, null, 2)}`;
        showCopyableAlert(message);
        if (!skipLoadDataAfterSuccess) {
          await loadData();
        }
      } else {
        const dbg = (data as { authDebug?: Record<string, unknown> }).authDebug;
        const dbgLine = dbg ? `\nauthDebug: ${JSON.stringify(dbg)}` : '';
        showCopyableAlert(`❌ Помилка: ${data.error || "Невідома помилка"}${dbgLine}\n\n${JSON.stringify(data, null, 2)}`);
      }
    } catch (err) {
      console.error('[AdminToolsModal] ❌ Endpoint error', { endpoint, method, err });
      showCopyableAlert(`Помилка: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handlePromptEndpoint = async (
    endpoint: string,
    method: "GET" | "POST" = "POST",
    promptMessage: string,
    promptValue?: string,
    successMessage?: (data: any) => string
  ) => {
    const input = prompt(promptMessage, promptValue);
    if (!input || !input.trim()) {
      return;
    }
    
    setIsSubmitting(true);
    try {
      const options: RequestInit = { method };
      if (method === "POST") {
        options.headers = { 'Content-Type': 'application/json' };
        options.body = JSON.stringify({ [promptValue || 'input']: input.trim() });
      }
      
      const url = urlWithToken(endpoint);
      const res = await adminToolsFetch(url, options, resolveAdminAuthToken());
      const data = await parseJsonOrText(res);

      if (data.ok) {
        const message = successMessage
          ? successMessage(data)
          : `✅ Операція завершена!\n\n${JSON.stringify(data, null, 2)}`;
        showCopyableAlert(message);
        await loadData();
      } else {
        const dbg = (data as { authDebug?: Record<string, unknown> }).authDebug;
        const dbgLine = dbg ? `\nauthDebug: ${JSON.stringify(dbg)}` : '';
        showCopyableAlert(`❌ Помилка: ${data.error || "Невідома помилка"}${dbgLine}\n\n${JSON.stringify(data, null, 2)}`);
      }
    } catch (err) {
      showCopyableAlert(`Помилка: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setIsSubmitting(false);
    }
  };

  // Кількість кнопок: 122. При додаванні нової кнопки завжди додавати її в кінець відповідної категорії та оновлювати цю кількість у коментарі.
  const tools = [
    {
      category: "Тести",
      items: [
        {
          icon: "📥",
          label: "Тестово завантажити клієнта по Altegio ID",
          endpoint: "/api/admin/direct/load-client-from-altegio",
          method: "POST" as const,
          prompt: "Введіть Altegio Client ID:",
          isPrompt: true,
          successMessage: (data: any) => {
            const s = data?.stats || {};
            return (
              `✅ ${data?.message ?? 'Готово'}\n\n` +
              `Створено: ${s.created ? 'так' : 'ні'}\n` +
              `Оновлено: ${s.updated ? 'так' : 'ні'}\n` +
              `Записів у KV: ${s.recordsPushedToKV ?? 0}\n` +
              `Sync visit history: ${s.syncVisitHistory?.updated ?? 0} оновлено\n` +
              `\n${JSON.stringify(data, null, 2)}`
            );
          },
        },
        {
          icon: "🗑️",
          label: "Видалити всіх тестових без консультації та запису (масово)",
          endpoint: "/api/admin/direct/cleanup-test-clients",
          method: "POST" as const,
          isPreviewFirst: true,
          isTestClientsCleanup: true,
          successMessage: (data: any) => {
            const s = data?.stats || {};
            const list = (data?.deletedClients || [])
              .slice(0, 15)
              .map(
                (c: { name?: string; instagramUsername?: string }) =>
                  `  • ${c.name || '—'} (@${c.instagramUsername || '—'})`
              )
              .join('\n');
            const skipped = (data?.skippedClients || [])
              .map(
                (c: {
                  name?: string;
                  instagramUsername?: string;
                  altegioClientId?: number | null;
                  visitSummary?: string | null;
                }) => {
                  const altegio =
                    c.altegioClientId != null ? `Altegio ID ${c.altegioClientId}` : 'без Altegio ID';
                  const visits = c.visitSummary ? ` — ${c.visitSummary}` : '';
                  return `  • ${c.name || '—'} (@${c.instagramUsername || '—'}, ${altegio})${visits}`;
                }
              )
              .join('\n');
            return (
              `✅ ${data?.message ?? 'Готово'}\n\n` +
              `Всього в базі: ${s.totalClients ?? 0}\n` +
              `Тестових за іменем: ${s.testByName ?? s.foundToDelete ?? 0}\n` +
              `До видалення (без візитів): ${s.foundToDelete ?? 0}\n` +
              `Видалено: ${s.deleted ?? 0}\n` +
              `Пропущено (є консультація/запис): ${s.skippedWithVisits ?? 0}\n` +
              `Помилок: ${s.errors ?? 0}\n\n` +
              (list ? `Видалені:\n${list}\n\n` : '') +
              (skipped
                ? `Пропущені (видали візити в Altegio → #81 → знову #2):\n${skipped}\n\n`
                : '') +
              `${JSON.stringify(data, null, 2)}`
            );
          },
        },
        {
          icon: "💳",
          label: "Тест автозведення вхідних платежів",
          pagePath: "/admin/tools/incoming-reconcile",
        },
        {
          icon: "💰",
          label: "Тест: баланси клієнтів (картка Altegio)",
          endpoint: "/api/admin/altegio/client-balances",
          method: "POST" as const,
          confirm:
            "Завантажити клієнтів з ненульовим балансом з картки Altegio?\n\nbalance = Сплачено − Продано (не депозитні рахунки). Плюсові та мінусові.",
          body: { excludeZero: true, limit: 100, maxPages: 50, previewLimit: 30 },
          successMessage: (data: any) => {
            const r = data?.result || {};
            const lines = (r.preview || [])
              .slice(0, 25)
              .map(
                (item: {
                  clientName?: string | null;
                  clientPhone?: string | null;
                  clientId?: number;
                  balance?: number;
                }) => {
                  const bal = Number(item.balance || 0);
                  const sign = bal > 0 ? "+" : "";
                  return `  • ${item.clientName || "—"} (${item.clientPhone || item.clientId || "—"}): ${sign}${bal.toLocaleString("uk-UA")} грн`;
                },
              )
              .join("\n");
            return (
              `✅ Баланси клієнтів (картка Altegio)\n\n` +
              `Джерело: clients/search (поле balance)\n` +
              `Стратегія: ${r.searchStrategy ?? "—"}\n` +
              `Локація: ${r.companyId ?? "—"}\n` +
              `Переглянуто клієнтів: ${r.clientsScanned ?? 0}\n` +
              `Сторінок API: ${r.pagesFetched ?? 0}\n` +
              `Ненульових балансів: ${r.totalNonZero ?? 0} (+${r.totalPositive ?? 0} / −${r.totalNegative ?? 0})\n` +
              `Сума балансів: ${Number(r.sumBalance || 0).toLocaleString("uk-UA")} грн\n` +
              (lines ? `\nКлієнти:\n${lines}\n` : "") +
              `\n${JSON.stringify(data, null, 2)}`
            );
          },
        },
        {
          icon: "🏦",
          label: "Тест: рахунки клієнта (deposits Altegio)",
          endpoint: "/api/admin/altegio/client-deposits",
          method: "POST" as const,
          confirm:
            "Завантажити рахунки з модуля «Рахунки клієнта» (ФОП, завдатки тощо)?\n\nincludeZeroBalance=1 — включно з балансом 0. deposits/chain недоступний → обхід deposits/company по клієнтах (до ~3000).",
          body: {
            includeZeroBalance: true,
            balanceFrom: 0,
            limit: 100,
            maxPages: 50,
            maxClientsToScan: 3000,
            previewLimit: 40,
          },
          successMessage: (data: any) => {
            const r = data?.result || {};
            const lines = (r.preview || [])
              .slice(0, 30)
              .map(
                (item: {
                  clientName?: string | null;
                  clientPhone?: string | null;
                  clientId?: number | null;
                  depositTypeTitle?: string | null;
                  balance?: number;
                }) =>
                  `  • ${item.clientName || "—"} (${item.clientPhone || item.clientId || "—"}) — ${item.depositTypeTitle || "тип?"}: ${Number(item.balance || 0).toLocaleString("uk-UA")} грн`,
              )
              .join("\n");
            return (
              `✅ Рахунки клієнта (deposits API)\n\n` +
              `Джерело: ${
                r.source === "deposits_chain"
                  ? "deposits/chain"
                  : "deposits/company (по клієнтах)"
              }\n` +
              `Локація: ${r.companyId ?? "—"}\n` +
              `Перевірено клієнтів: ${r.clientsChecked ?? 0}\n` +
              `Клієнтів з рахунками: ${r.clientsWithAccounts ?? "—"}\n` +
              `Записів (типів рахунків): ${r.totalDeposits ?? 0}\n` +
              `Сума балансів: ${Number(r.totalBalance || 0).toLocaleString("uk-UA")} грн\n` +
              `includeZeroBalance: ${r.includeZeroBalance ? "так" : "ні"}\n` +
              (lines ? `\nРахунки:\n${lines}\n` : "") +
              `\n${JSON.stringify(data, null, 2)}`
            );
          },
        },
        {
          icon: "💬",
          label: "Тест: недавні Direct з Instagram",
          endpoint: "/api/admin/direct/instagram-recent-messages",
          method: "POST" as const,
          confirm:
            "Забрати Direct з Instagram за останні 3 дні?\n\nЯкщо лід ще не в таблиці (напр. після даунтайму Vercel) — створить картку. Для лідів лише з вихідними (echo) — додатково шукає діалог за Instagram id. Допише в історію повідомлення, яких ще немає. Нічого в Instagram не надсилається.",
          onSuccess: () => {
            try {
              window.dispatchEvent(new Event("direct-leads-refresh"));
            } catch {
              /* ignore */
            }
          },
          successMessage: (data: any) => {
            const lines = (data?.preview || [])
              .map((item: {
                time?: string;
                direction?: string;
                username?: string | null;
                name?: string | null;
                text?: string;
                status?: string;
              }) => {
                const dir = item.direction === "outgoing" ? "Вихідне" : "Вхідне";
                const who = item.username ? `@${item.username}` : item.name || "без ніка";
                return `${item.time || "—"} · ${dir} · ${who} · ${item.status || "—"}\n${item.text || ""}`;
              })
              .join("\n\n");
            return (
              `Direct за ${data?.lookbackDays ?? 3} дні${data?.instagramUsername ? ` @${data.instagramUsername}` : ""}\n\n` +
              `Діалогів: ${data?.conversations ?? 0}\n` +
              `Повідомлень: ${data?.messages ?? 0}\n` +
              `Вхідні: ${data?.incoming ?? 0}\n` +
              `Вихідні: ${data?.outgoing ?? 0}\n` +
              `Нових лідів створено: ${data?.createdLeads ?? 0}\n` +
              `Діалогів без вхідних підтягнуто: ${data?.orphanOutgoingRecovered ?? 0}\n` +
              `Перших вхідних відновлено: ${data?.recoveredIncoming ?? 0}\n` +
              `Записано в історію: ${data?.saved ?? 0}\n` +
              `Вже були: ${data?.duplicates ?? 0}\n` +
              `Без клієнта в таблиці: ${data?.unmatched ?? 0}\n\n` +
              `Превʼю (спочатку нові, до ${data?.preview?.length ?? 0}):\n\n` +
              (lines || "Повідомлень не знайдено.") +
              `\n\nВідкрийте «Ліди» або натисніть «Оновити» там — список підтягнеться заново.`
            );
          },
        },
        {
          icon: "📡",
          label: "Підключити вебхук Instagram",
          endpoint: "/api/admin/direct/instagram-webhook-setup",
          method: "POST" as const,
          confirm:
            "Підписати сторінку Home of Beauty Lviv на нові Direct?\n\nСтару переписку не читаємо. У вікні буде адреса і код, які треба вставити в застосунок Kresco.",
          successMessage: (data: any) => {
            const fields = (data?.subscribedFields || []).join(", ") || "ще не видно";
            return (
              `Адреса для Meta:\n${data?.callbackUrl || ""}\n\n` +
              `Код перевірки:\n${data?.verifyToken || ""}\n\n` +
              `Поля: messages, comments, message_echoes, message_reactions, messaging_referral\n` +
              `Сторінка підписана на: ${fields}\n` +
              `Instagram: ${data?.instagramUsername ? `@${data.instagramUsername}` : "—"}\n` +
              `Перевірка підпису: ${data?.signatureCheck ? "увімкнена" : "ще немає INSTAGRAM_APP_SECRET"}`
            );
          },
        },
        {
          icon: "📨",
          label: "Останні вебхуки Instagram",
          endpoint: "/api/admin/direct/instagram-webhook-log",
          method: "GET" as const,
          successMessage: (data: any) => {
            const lines = (data?.events || [])
              .slice(0, 20)
              .map((event: {
                time?: string;
                direction?: string;
                username?: string | null;
                name?: string | null;
                text?: string;
                status?: string;
              }) => {
                const dir = event.direction === "outgoing" ? "Вихідне" : "Вхідне";
                const who = event.username ? `@${event.username}` : event.name || "без ніка";
                return `${event.time || "—"} · ${dir} · ${who} · ${event.status || "—"}\n${event.text || ""}`;
              })
              .join("\n\n");
            return `Останні події: ${data?.count ?? 0}\n\n${lines || "Поки порожньо. Напиши салону з особистого Instagram і натисни ще раз."}`;
          },
        },
        {
          icon: "🧬",
          label: "Сирий JSON вебхуків Instagram (діагностика ad_id)",
          endpoint: "/api/admin/direct/instagram-webhook-raw-log",
          method: "GET" as const,
          successMessage: (data: any) => {
            const lines = (data?.events || [])
              .map((event: { time?: string; body?: string }) => `── ${event.time || "—"} ──\n${event.body || ""}`)
              .join("\n\n");
            return `Повний сирий JSON, останні: ${data?.count ?? 0}\n\n${lines || "Поки порожньо."}`;
          },
        },
      ],
    },
    {
      category: "Банк / платежі",
      items: [
        {
          icon: "📋",
          label: "Синхронізувати статті витрат Altegio",
          endpoint: "/api/admin/altegio/payment-purposes-import",
          method: "POST" as const,
          confirm: "Імпортувати статті витрат з Altegio у локальну БД?",
          body: { dryRun: false, maxPages: 5 },
          successMessage: (data: any) => {
            const r = data?.result || {};
            const purposes = (r.purposes || []) as Array<{ title?: string; externalId?: string }>;
            const titles = purposes
              .slice(0, 20)
              .map((p) => `  • ${p.title || "—"}`)
              .join("\n");
            const findPurpose = (pred: (title: string) => boolean) =>
              purposes.find((p) => pred(String(p.title || "").toLowerCase()));
            const terminal = findPurpose((t) => t.includes("термінал"));
            const transferOut = findPurpose((t) => t.includes("переміщ") && !t.includes("+"));
            const transferIn = findPurpose((t) => t.includes("переміщ") && t.includes("+"));
            const terminalLine = terminal
              ? `✅ Стаття «Термінал» знайдена (id ${terminal.externalId})`
              : "⚠️ Стаття «Термінал» не знайдена — якщо щойно створили в Altegio, додайте ALTEGIO_TERMINAL_EXPENSE_ID у Vercel або зробіть тестовий платіж з цією статтею";
            const transferOutLine = transferOut
              ? `✅ Стаття «Переміщення» знайдена (id ${transferOut.externalId})`
              : "⚠️ Стаття «Переміщення» не знайдена";
            const transferInLine = transferIn
              ? `✅ Стаття «Переміщення +» знайдена (id ${transferIn.externalId})`
              : "⚠️ Стаття «Переміщення +» не знайдена — перевірте назву в Altegio (група «Інші доходи»)";
            return (
              `✅ Статті витрат Altegio\n\n` +
              `Знайдено: ${r.foundPurposes ?? 0}\n` +
              `З каталогу API: ${r.catalogCount ?? "—"}\n` +
              `Лише з транзакцій: ${r.transactionOnlyCount ?? "—"}\n` +
              `Збережено/оновлено: ${r.upserted ?? 0}\n` +
              `${terminalLine}\n` +
              `${transferOutLine}\n` +
              `${transferInLine}\n` +
              (titles ? `\nПерші 20:\n${titles}\n` : "") +
              `\n${JSON.stringify(data, null, 2)}`
            );
          },
        },
        {
          icon: "🤖",
          label: "РКО термінал: автоплатежі Altegio (червень 2026)",
          endpoint: "/api/admin/bank/automatic-altegio-payments/run",
          method: "POST" as const,
          confirm: "Створити автоматичні платежі РКО (термінал) за червень 2026?",
          body: {
            acquiring: false,
            terminal: true,
            kyivMonth: "2026-06",
            sendTelegram: true,
          },
          successMessage: (data: any) =>
            `✅ Автоматичні платежі (період: ${data?.period ?? "2026-06"})\n\n` +
            `РКО (термінал): знайдено ${data?.terminal?.scanned ?? 0}, створено ${data?.terminal?.created ?? 0}, пропущено ${data?.terminal?.skipped ?? 0}, помилок ${data?.terminal?.failed ?? 0}\n` +
            `Зведення UI: звʼязано ${data?.terminal?.reconciliation?.linked ?? 0}\n\n` +
            `${JSON.stringify(data, null, 2)}`,
        },
      ],
    },
    {
      category: "Синхронізація",
      items: [
        {
          icon: "🔗",
          label: "Синхронізувати з KeyCRM",
          endpoint: "/api/admin/direct/sync-keycrm",
          method: "POST" as const,
          confirm: "Синхронізувати клієнтів з KeyCRM?",
        },
        {
          icon: "⬇️",
          label: "Завантажити з Altegio",
          endpoint: "/api/admin/direct/sync-altegio-bulk",
          method: "POST" as const,
          confirm: "Завантажити всіх клієнтів з Altegio?",
          successMessage: (data: any) => {
            const s = data?.stats || {};
            const sync = s.syncVisitHistory || {};
            const backfill = s.backfillBreakdown || {};
            const toUpdate = data?.clientsToUpdate ?? [];
            const fallback = s.syncedAllNewFallback ? '\n(fallback: оновлювали всіх «Новий» з Direct)' : '';
            const namesList = toUpdate.length > 0
              ? '\n\nКлієнти зі статусом «Новий», яких оновлювали' + fallback + ':\n' + toUpdate.map((c: { name?: string }) => `  • ${c?.name ?? '—'}`).join('\n')
              : '';
            return `✅ Синхронізація завершена!\n\nСтворено: ${s.totalCreated ?? 0}\nІснуючих: ${s.totalSkippedExisting ?? 0}\nКлієнтів «Новий»: ${s.clientsToUpdateCount ?? 0}\nSync visit: ${sync.updated ?? 0} оновлено\nBackfill: ${backfill.updated ?? 0}\nПропущено (немає Instagram): ${s.totalSkippedNoInstagram ?? 0}${namesList}\n\n${JSON.stringify(data, null, 2)}`;
          },
        },
        {
          icon: "🔍",
          label: "Скільки залишилось імпортувати з Altegio",
          endpoint: "/api/admin/direct/import-altegio-full",
          method: "GET" as const,
          successMessage: (data: any) =>
            `📊 Статус імпорту:\n\nЗ Altegio: ${data.fetchedFromAltegio ?? 0}\nВже в Direct: ${data.alreadyInDirect ?? 0}\nЗалишилось імпортувати: ${data.toImportCount ?? 0}\n\n${data.message ?? ''}`,
        },
        {
          icon: "📥",
          label: "Імпорт з Altegio (100)",
          endpoint: "/api/admin/direct/import-altegio-full",
          method: "POST" as const,
          confirm: "Імпортувати до 100 клієнтів з Altegio? Існуючі не змінюються.",
          body: { max_clients: 100 },
          successMessage: (data: any) => {
            const s = data.stats || {};
            const rem = (s as { remainingToImport?: number }).remainingToImport;
            const sync = s.syncVisitHistory || {};
            return `✅ Імпорт завершено!\n\nЗ Altegio: ${s.fetchedFromAltegio ?? 0}\nВже в Direct: ${s.alreadyInDirect ?? 0}\nНових імпортовано: ${s.imported ?? 0}\nЗаписів в KV: ${s.visitRecordsPushedToKV ?? 0}\nSync visit history: ${sync.updated ?? 0} оновлено${rem ? `\nЗалишилось: ${rem} (запустіть імпорт ще раз)` : ''}${(s as { skipped404?: number }).skipped404 ? `\nПропущено (404): ${(s as { skipped404?: number }).skipped404}` : ''}\n\n${s.errors?.length ? `Помилки: ${s.errors.slice(0, 5).join('; ')}${s.errors.length > 5 ? ` ... ще ${s.errors.length - 5}` : ''}` : ''}`;
          },
        },
        {
          icon: "📦",
          label: "Імпорт всієї бази з Altegio",
          endpoint: "/api/admin/direct/import-altegio-full",
          method: "POST" as const,
          confirm: "Імпортувати ВСЮ базу клієнтів з Altegio? До 40 за запит (обмеження Vercel). Запустіть кілька разів, якщо багато нових.",
          body: { all: true },
          successMessage: (data: any) => {
            const s = data.stats || {};
            const rem = (s as { remainingToImport?: number }).remainingToImport;
            const sync = s.syncVisitHistory || {};
            return `✅ Імпорт всієї бази завершено!\n\nЗ Altegio: ${s.fetchedFromAltegio ?? 0}\nВже в Direct: ${s.alreadyInDirect ?? 0}\nНових імпортовано: ${s.imported ?? 0}\nЗаписів в KV: ${s.visitRecordsPushedToKV ?? 0}\nSync visit history: ${sync.updated ?? 0} оновлено${rem ? `\nЗалишилось: ${rem} — запустіть імпорт ще раз` : ''}${(s as { skipped404?: number }).skipped404 ? `\nПропущено (404): ${(s as { skipped404?: number }).skipped404}` : ''}\n\n${s.errors?.length ? `Помилки: ${s.errors.slice(0, 5).join('; ')}${s.errors.length > 5 ? ` ... ще ${s.errors.length - 5}` : ''}` : ''}`;
          },
        },
        {
          icon: "🔄",
          label: "Синхронізувати сьогоднішні вебхуки",
          endpoint: "/api/admin/direct/sync-today-webhooks",
          method: "POST" as const,
          confirm: "Синхронізувати вебхуки за сьогодні?",
        },
        {
          icon: "📱",
          label: "Синхронізувати ManyChat вебхуки",
          endpoint: "/api/admin/direct/sync-manychat-webhooks",
          method: "POST" as const,
          confirm: "Синхронізувати вебхуки ManyChat?",
        },
        {
          icon: "⚠️",
          label: "Синхронізувати без Instagram",
          endpoint: "/api/admin/direct/sync-missing-instagram",
          method: "POST" as const,
          confirm: "Синхронізувати клієнтів без Instagram з вебхуків?",
        },
        {
          icon: "📱",
          label: "Синхронізувати telegramNotificationSent",
          endpoint: "/api/admin/direct/sync-telegram-notification-sent",
          method: "POST" as const,
          confirm: "Синхронізувати telegramNotificationSent для клієнтів з missing_instagram_*?",
          successMessage: (data: any) =>
            `✅ Синхронізація завершена!\n\nВсього клієнтів: ${data.results.total}\nОновлено: ${data.results.updated}\nВже встановлено: ${data.results.alreadySet}\nБез Altegio ID: ${data.results.noAltegioId}\nНе знайдено в логах: ${data.results.notFoundInLogs}\nПомилок: ${data.results.errors}\n\n${
              data.results.details && data.results.details.length > 0
                ? `Деталі:\n${data.results.details
                    .slice(0, 20)
                    .map((d: any) => `  - ${d.instagramUsername || d.clientId} (${d.status})${d.altegioClientId ? ` - Altegio ID: ${d.altegioClientId}` : ''}`)
                    .join("\n")}${data.results.details.length > 20 ? `\n... і ще ${data.results.details.length - 20} клієнтів` : ""}\n\n`
                : ""
            }${JSON.stringify(data, null, 2)}`,
        },
        {
          icon: "🔗",
          label: "Зберегти Instagram з переписки (всі клієнти)",
          endpoint: "/api/admin/direct/recover-instagram-from-messages?limit=80",
          method: "POST" as const,
          isRecoverInstagramBulkAll: true,
          confirm:
            "Зберегти реальний Instagram з переписки ManyChat для ВСІХ клієнтів з технічним ніком?\n\n" +
            "Кандидати: __no_ig__*, altegio_*, missing_*, no_instagram_*\n\n" +
            "Джерела (по IG / subscriber_id, НЕ по ПІБ):\n" +
            "1) ig_username у rawData повідомлень\n" +
            "2) лід з тим самим subscriber_id і реальним IG → злиття\n" +
            "3) ManyChat getInfo(subscriber_id)\n\n" +
            "Батчі 80 клієнтів, автоматично до завершення.",
          successMessage: (data: any) =>
            `✅ Збереження Instagram з переписки завершено!\n\nКандидатів: ${data.stats?.totalTargets ?? data.total ?? 0}\nЗбережено: ${data.stats?.recovered ?? data.recovered ?? 0}\n\n${JSON.stringify(data, null, 2)}`,
        },
        {
          icon: "🔄",
          label: "Оновити стани",
          endpoint: "/api/admin/direct/update-states-from-records",
          method: "POST" as const,
          confirm: "Оновити стани всіх клієнтів на основі записів з вебхуків?",
          successMessage: (data: any) =>
            `✅ Оновлення станів завершено!\n\nВсього клієнтів: ${data.stats.totalClients}\nОновлено: ${data.stats.updated}\nПропущено: ${data.stats.skipped}\nПомилок: ${data.stats.errors}\n\n${JSON.stringify(data, null, 2)}`,
        },
        {
          icon: "📅",
          label: "Синхронізувати дати консультацій",
          endpoint: "/api/admin/direct/sync-consultation-booking-dates?limit=80",
          method: "POST" as const,
          confirm: "Кнопка #13. Синхронізувати consultationBookingDate для батчу до 80 клієнтів без дати консультації?\n\nЗа замовчуванням кнопка бере лише клієнтів без consultationBookingDate, щоб швидко закривати реальні пропуски. Якщо залишаться ще клієнти — натисніть кнопку повторно.",
          successMessage: (data: any) =>
            `✅ Синхронізація дат консультацій завершена!\n\nРежим: ${data.results.mode === 'all' ? 'вся база' : 'тільки без consultationBookingDate'}\nВсього кандидатів: ${data.results.total}\nОброблено в цьому запуску: ${data.results.processed}\nОновлено: ${data.results.updated}\nПропущено: ${data.results.skipped}\nПомилок: ${data.results.errors}\nЗалишилось: ${data.results.remainingCount ?? 0}${typeof data.results.batchOffset === 'number' ? `\nПоточний offset батчу: ${data.results.batchOffset}` : ''}${typeof data.results.nextBatchOffset === 'number' ? `\nНаступний offset батчу: ${data.results.nextBatchOffset}` : ''}\n\n${
              data.results.details && data.results.details.length > 0
                ? `Деталі (перші 20):\n${data.results.details
                    .slice(0, 20)
                    .map((d: any) => `  - ${d.instagramUsername || d.clientId}: ${d.oldConsultationBookingDate || 'null'} -> ${d.newConsultationBookingDate}`)
                    .join("\n")}${data.results.details.length > 20 ? `\n... і ще ${data.results.details.length - 20} клієнтів` : ""}\n\n`
                : ""
            }${JSON.stringify(data, null, 2)}`,
        },
        {
          icon: "💰",
          label: "Синхронізувати витрати та візити",
          endpoint: "/api/admin/direct/sync-spent-visits",
          method: "POST" as const,
          confirm: "Синхронізувати spent та visits з Altegio API для всіх клієнтів?",
          successMessage: (data: any) =>
            `✅ Синхронізація завершена!\n\nВсього клієнтів: ${data.stats.totalClients}\nОновлено: ${data.stats.updated}\nПропущено: ${data.stats.skipped}\nПомилок: ${data.stats.errors}\n\n${JSON.stringify(data, null, 2)}`,
        },
        {
          icon: "⏰",
          label: "Перевірити статус cron job (sync-direct-altegio-metrics)",
          endpoint: "/api/admin/direct/cron-sync-direct-altegio-metrics-status",
          method: "GET" as const,
          successMessage: (data: any) => {
            let message = `📊 Статус cron job: sync-direct-altegio-metrics\n\n`;
            message += `Оточення: ${data.env?.ALTEGIO_COMPANY_ID || 'немає даних'}\n\n`;

            const lastRun = data.lastRun;
            if (!lastRun) {
              message += `❌ Cron job ніколи не запускався або KV не зберіг heartbeat.\n\n`;
              message += `Можливі причини:\n`;
              message += `• ALTEGIO_COMPANY_ID не налаштовано в Vercel → lastVisitAt не синхронізується\n`;
              message += `• Cron працює тільки на Production (не Preview)\n`;
              message += `• Перевірте Vercel Dashboard → Cron Jobs\n`;
              message += `• Ручний запуск: GET /api/cron/sync-direct-altegio-metrics?secret=CRON_SECRET\n`;
              message += `\n${JSON.stringify(data, null, 2)}`;
              return message;
            }
            const phase = lastRun.phase;
            const via = lastRun.via || 'unknown';
            const startedAt = lastRun.startedAt;
            const finishedAt = lastRun.finishedAt;
            const stats = lastRun.stats;
            
            message += `Фаза: ${phase === 'start' ? '🟡 Запущено (в процесі)' : phase === 'done' ? '✅ Завершено' : phase}\n`;
            message += `Запущено через: ${via === 'vercel' ? '✅ Vercel Cron' : via === 'secret' ? '🔑 Secret (ручний)' : via}\n`;
            message += `Початок: ${startedAt ? new Date(startedAt).toLocaleString('uk-UA') : 'немає'}\n`;
            message += `Завершення: ${finishedAt ? new Date(finishedAt).toLocaleString('uk-UA') : phase === 'start' ? '⏳ В процесі...' : 'немає'}\n\n`;
            
            if (stats) {
              message += `Статистика:\n`;
              message += `  Всього клієнтів: ${stats.totalClients || 0}\n`;
              message += `  З Altegio ID: ${stats.targets || 0}\n`;
              message += `  Оброблено: ${stats.processed || 0}\n`;
              message += `  Оновлено: ${stats.updated || 0}\n`;
              message += `  lastVisitAt оновлено: ${stats.lastVisitUpdated ?? '—'}\n`;
              message += `  lastVisitMap (Altegio): ${stats.lastVisitMapSize ?? '—'} клієнтів\n`;
              message += `  Знайдено в map (з ${stats.targets ?? 0}): ${stats.lastVisitFoundInMap ?? '—'}\n`;
              message += `  Вже однакове (пропущено): ${stats.lastVisitSkippedAlreadySame ?? '—'}\n`;
              message += `  Пропущено (немає змін): ${stats.skippedNoChange || 0}\n`;
              message += `  Помилок: ${stats.errors || 0}\n`;
              message += `  Час виконання: ${stats.ms ? Math.round(stats.ms / 1000) : 0} сек\n`;
            }
            
            if (finishedAt) {
              const finishedDate = new Date(finishedAt);
              const today = new Date();
              const isToday = finishedDate.toDateString() === today.toDateString();
              const hoursAgo = Math.round((today.getTime() - finishedDate.getTime()) / (1000 * 60 * 60));
              
              message += `\n⏰ Останній запуск: ${isToday ? '✅ Сьогодні' : '❌ Не сьогодні'} (${hoursAgo} годин тому)\n`;
              message += `Розклад: щогодини (0 * * * *)\n`;
            }
            
            message += `\n${JSON.stringify(data, null, 2)}`;
            return message;
          },
        },
        {
          icon: "👥",
          label: "Backfill майстри (Головний (Інші))",
          endpoint: "/api/admin/direct/backfill-masters-display",
          method: "POST" as const,
          confirm: "Оновити consultationMasterName та serviceMasterName через Visit Details API для існуючих записів?",
          successMessage: (data: any) =>
            `✅ Backfill майстрів завершено!\n\nВсього клієнтів: ${data.results?.totalClients ?? 0}\nЗаписів у логу: ${data.results?.recordsInLog ?? 0}\nКонсультації оновлено: ${data.results?.consultationUpdated ?? 0}\nМайстер послуг оновлено: ${data.results?.serviceUpdated ?? 0}\nПропущено: ${data.results?.consultationSkipped ?? 0} / ${data.results?.serviceSkipped ?? 0}\nПомилок: ${data.results?.errors ?? 0}\n\n${JSON.stringify(data, null, 2)}`,
        },
        {
          icon: "🔥",
          label: "Backfill paidRecordsInHistoryCount",
          endpoint: "/api/admin/direct/backfill-paid-records-in-history?force=true",
          method: "POST" as const,
          confirm: "Заповнити paidRecordsInHistoryCount (вогник) для клієнтів з paidServiceDate через Altegio API GET /records (bulk)?",
          successMessage: (data: any) =>
            `✅ Backfill paidRecordsInHistoryCount завершено!\n\nВсього: ${data.stats?.total ?? 0}\nОновлено: ${data.stats?.updated ?? 0}\nПомилок: ${data.stats?.errors ?? 0}\nПропущено: ${data.stats?.skipped ?? 0}\n\n${JSON.stringify(data, null, 2)}`,
        },
        {
          icon: "🔁",
          label: "Backfill paidServiceIsRebooking",
          endpoint: "/api/admin/direct/backfill-paid-service-is-rebooking?force=true",
          method: "POST" as const,
          confirm: "Заповнити paidServiceIsRebooking (перезапис) для клієнтів з paidServiceDate та paidServiceRecordCreatedAt через Altegio API?",
          successMessage: (data: any) =>
            `✅ Backfill paidServiceIsRebooking завершено!\n\nВсього: ${data.stats?.total ?? 0}\nОновлено: ${data.stats?.updated ?? 0}\nПомилок: ${data.stats?.errors ?? 0}\nПропущено: ${data.stats?.skipped ?? 0}\n\n${JSON.stringify(data, null, 2)}`,
        },
        {
          icon: "📥",
          label: "Завантажити нові дані по існуючих майстрах",
          endpoint: "/api/admin/direct/backfill-masters-display",
          method: "POST" as const,
          confirm: "Оновити дані майстрів (Visit Details) для всіх клієнтів з записами?",
          successMessage: (data: any) =>
            `✅ Дані майстрів оновлено!\n\nВсього клієнтів: ${data.results?.totalClients ?? 0}\nЗаписів у логу: ${data.results?.recordsInLog ?? 0}\nКонсультації оновлено: ${data.results?.consultationUpdated ?? 0}\nМайстер послуг оновлено: ${data.results?.serviceUpdated ?? 0}\nПропущено: ${data.results?.consultationSkipped ?? 0} / ${data.results?.serviceSkipped ?? 0}\nПомилок: ${data.results?.errors ?? 0}\n\n${JSON.stringify(data, null, 2)}`,
        },
        {
          icon: "💰",
          label: "Оновити суми по майстрах з API (breakdown візиту)",
          endpoint: "/api/admin/direct/backfill-visit-breakdown",
          method: "POST" as const,
          confirm: "Отримати breakdown по майстрах (суми з API GET /visits + visit/details) для клієнтів з paidServiceDate і зберегти в БД? Після цього колонка «Майстер» покаже правильні суми.",
          successMessage: (data: any) =>
            `✅ Backfill breakdown завершено!\n\nВсього клієнтів з paidServiceDate: ${data.total ?? 0}\nОновлено: ${data.updated ?? 0}\nПомилок: ${data.errors ?? 0}\n\n${JSON.stringify(data, null, 2)}`,
        },
      ],
    },
    {
      category: "Очищення та виправлення",
      items: [
        {
          icon: "🗑️",
          label: "Видалити дублікати стану 'client'",
          endpoint: "/api/admin/direct/remove-duplicate-client-states",
          method: "POST" as const,
          confirm: "Видалити дублікати стану 'client'?",
        },
        {
          icon: "🗑️",
          label: "Видалити дублікати consultation- станів",
          endpoint: "/api/admin/direct/remove-duplicate-consultation-states",
          method: "POST" as const,
          confirm: "Видалити дублікати consultation- станів?",
        },
        {
          icon: "🧹",
          label: "Очистити paidServiceDate для консультацій",
          endpoint: "/api/admin/direct/cleanup-paid-service-dates",
          method: "POST" as const,
          confirm: "Очистити помилково встановлені paidServiceDate для клієнтів з консультаціями?",
          successMessage: (data: any) =>
            `✅ Очищення завершено!\n\nВсього клієнтів: ${data.total}\nОчищено: ${data.cleaned}\n\n${
              data.cleanedClients && data.cleanedClients.length > 0
                ? `Очищені клієнти:\n${data.cleanedClients.map((c: string) => `  - ${c}`).join("\n")}\n\n`
                : ""
            }${JSON.stringify(data, null, 2)}`,
        },
      ],
    },
    {
      category: "Синхронізація дат",
      items: [
        {
          icon: "✅",
          label: "Синхронізувати paidServiceDate з вебхуків",
          endpoint: "/api/admin/direct/sync-paid-service-dates",
          method: "POST" as const,
          confirm: "Синхронізувати paidServiceDate з вебхуків для платних послуг?",
          successMessage: (data: any) =>
            `✅ Синхронізація завершена!\n\nВсього клієнтів: ${data.results.total}\nОновлено: ${data.results.updated}\nПропущено: ${data.results.skipped}\nПомилок: ${data.results.errors}\n\n${
              data.results.details && data.results.details.length > 0
                ? `Оновлені клієнти:\n${data.results.details
                    .slice(0, 20)
                    .map((d: any) => `  - ${d.instagramUsername || d.altegioClientId} (${d.reason})`)
                    .join("\n")}${data.results.details.length > 20 ? `\n... і ще ${data.results.details.length - 20} клієнтів` : ""}\n\n`
                : ""
            }${JSON.stringify(data, null, 2)}`,
        },
        {
          icon: "✅",
          label: "Синхронізувати consultationAttended з вебхуків",
          endpoint: "/api/admin/direct/sync-consultation-attendance",
          method: "POST" as const,
          confirm: "Синхронізувати consultationAttended з вебхуків для консультацій?",
          successMessage: (data: any) =>
            `✅ Синхронізація завершена!\n\nВсього клієнтів: ${data.results.total}\nОновлено: ${data.results.updated}\nПропущено: ${data.results.skipped}\nПомилок: ${data.results.errors}\n\n${
              data.results.details && data.results.details.length > 0
                ? `Оновлені клієнти:\n${data.results.details
                    .slice(0, 20)
                    .map((d: any) => `  - ${d.instagramUsername || d.altegioClientId}: ${d.oldConsultationAttended} -> ${d.newConsultationAttended} (${d.reason})`)
                    .join("\n")}${data.results.details.length > 20 ? `\n... і ще ${data.results.details.length - 20} клієнтів` : ""}\n\n`
                : ""
            }${JSON.stringify(data, null, 2)}`,
        },
        {
          icon: "👤",
          label: "Синхронізувати клієнта (консультація + запис + сума + статуси)",
          endpoint: "/api/admin/direct/sync-consultation-for-client",
          method: "POST" as const,
          prompt: "Введіть Altegio ID клієнта для повної синхронізації (консультація, запис, сума, статуси):",
          isPrompt: true,
          successMessage: (data: any) => {
            const r = data.result || {};
            const c = r.consultation || {};
            const p = r.paidService || {};
            const b = r.breakdown || {};
            const s = r.state || {};
            const consultStatusLabel =
              c.attendanceStatus === 'cancelled'
                ? 'скасовано'
                : c.attendanceStatus === 'no-show'
                  ? 'клієнт не прийшов'
                  : c.attendanceStatus === 'confirmed'
                    ? 'клієнт підтвердив'
                    : c.attendanceStatus === 'arrived'
                      ? 'прийшов'
                      : c.attendanceUpdated
                        ? String(c.attendance)
                        : null;
            const consultAttendedLine = c.attendanceUpdated
              ? `оновлено → ${consultStatusLabel ?? c.attendance}`
              : 'без змін';
            return `✅ Синхронізація для клієнта завершена!\n\nКлієнт: ${data.clientName || data.altegioClientId}\nAltegio ID: ${data.altegioClientId}\n\nКонсультація:\n- дата: ${c.bookingDateUpdated ? `оновлено → ${c.bookingDate} (${c.bookingDateSource || 'api'})` : 'без змін'}\n- статус: ${consultAttendedLine}\n\nЗапис:\n- дата: ${p.dateUpdated ? `оновлено → ${p.date} (${p.dateSource || 'api'})` : 'без змін'}\n- attended: ${p.attendanceUpdated ? `оновлено → ${p.attendance}` : 'без змін'}\n\nСума: ${b.updated ? `оновлено → ${b.totalCost} грн` : 'без змін'}\n\nСтатус (state): ${s.updated ? `оновлено → ${s.state}` : 'без змін'}\n\n${JSON.stringify(data, null, 2)}`;
          },
        },
        {
          icon: "📅",
          label: "Backfill дат створення записів (KV → БД)",
          endpoint: "/api/admin/direct/backfill-record-created-at",
          method: "POST" as const,
          confirm:
            "Заповнити consultationRecordCreatedAt та paidServiceRecordCreatedAt з KV для клієнтів, у яких ці поля порожні?\n\nЗа замовчуванням оновлюємо тільки порожні поля.\nДля примусового перезапису — додайте ?force=1 до URL.",
          successMessage: (data: any) => {
            const s = data?.stats || {};
            return `✅ Backfill дат створення завершено!\n\nВсього клієнтів: ${s.totalClients ?? 0}\nconsultationRecordCreatedAt оновлено: ${s.consultationUpdated ?? 0}\npaidServiceRecordCreatedAt оновлено: ${s.paidServiceUpdated ?? 0}\nПропущено (вже є): ${s.skippedConsultExists ?? 0} / ${s.skippedPaidExists ?? 0}\nБез altegioClientId: ${s.skippedNoAltegioId ?? 0}\nПомилок: ${s.errors ?? 0}\nЧас: ${s.ms ?? 0} мс\n\n${JSON.stringify(data, null, 2)}`;
          },
        },
      ],
    },
    {
      category: "Об'єднання дублікатів",
      items: [
        {
          icon: "🔗",
          label: "Об'єднати дублікати по імені",
          endpoint: "/api/admin/direct/merge-duplicates-by-name",
          method: "POST" as const,
          confirm: "Об'єднати дублікати клієнтів з однаковим іменем та прізвищем?",
        },
      ],
    },
    {
      category: "Діагностика",
      items: [
        {
          icon: "🔍",
          label: "Діагностика дублікатів 'client'",
          endpoint: "/api/admin/direct/diagnose-duplicate-clients",
          method: "GET" as const,
        },
        {
          icon: "🔍",
          label: "Діагностика клієнта",
          endpoint: "/api/admin/direct/diagnose-client",
          method: "POST" as const,
          prompt: "Введіть Instagram username (наприклад: @tania.pidgaina) або повне ім'я клієнтки (наприклад: таня підгайна):",
          isPrompt: true,
        },
        {
          icon: "🔍",
          label: "Діагностика записів",
          endpoint: "/api/admin/direct/debug-records",
          method: "GET" as const,
        },
        {
          icon: "🔍",
          label: "Діагностика нагадувань",
          endpoint: "/api/admin/direct/test-reminder-debug",
          method: "GET" as const,
        },
        {
          icon: "🔍",
          label: "Перевірити дані",
          endpoint: "/api/admin/direct/check-data",
          method: "GET" as const,
        },
        {
          icon: "🔍",
          label: "Перевірити стан клієнта",
          endpoint: "/api/admin/direct/check-client-state",
          method: "GET" as const,
          prompt: "Введіть Altegio ID клієнта для перевірки стану:",
          isPrompt: true,
        },
        {
          icon: "💰",
          label: "Оновити breakdown для одного клієнта",
          endpoint: "/api/admin/direct/backfill-visit-breakdown",
          method: "POST" as const,
          prompt: "Введіть Altegio ID клієнта (altegioClientId) для оновлення breakdown і суми:",
          isPrompt: true,
          successMessage: (data: any) =>
            `✅ Backfill для одного клієнта:\n\nПричина: ${data.reason}\n${data.client ? `Клієнт: ${JSON.stringify(data.client, null, 2)}\n` : ""}${data.totalCost != null ? `Сума: ${data.totalCost} грн\n` : ""}\n${JSON.stringify(data, null, 2)}`,
        },
        {
          icon: "🔍",
          label: "Тест пошуку адміна",
          endpoint: "/api/admin/direct/test-start-command",
          method: "GET" as const,
          prompt: "Введіть Telegram username для перевірки (наприклад: kolachnykv):",
          isPrompt: true,
        },
        {
          icon: "🔍",
          label: "Пошук вебхуків",
          endpoint: "/api/admin/direct/search-webhooks",
          method: "GET" as const,
          prompt: "Введіть Instagram username клієнта (без @):",
          isPrompt: true,
        },
        {
          icon: "🧪",
          label: "Тест ManyChat API Key",
          endpoint: "/api/admin/direct/test-manychat-api-key",
          method: "GET" as const,
        },
        {
          icon: "🧪",
          label: "Тест KeyCRM Messages",
          endpoint: "/api/admin/direct/test-keycrm-messages",
          method: "GET" as const,
        },
        {
          icon: "🧪",
          label: "Тест клієнта Altegio",
          endpoint: "/api/admin/direct/test-altegio-client",
          method: "POST" as const,
          prompt: "Введіть Altegio Client ID для тестування (наприклад, 176404915):",
          isPrompt: true,
        },
        {
          icon: "🔗",
          label: "Тест вебхука Altegio",
          endpoint: "/api/admin/direct/test-altegio-webhook",
          method: "POST" as const,
          prompt: "Введіть Altegio Client ID для тестування вебхука (наприклад, 176404915):",
          isPrompt: true,
        },
        {
          icon: "🧪",
          label: "Тест KV",
          endpoint: "/api/admin/direct/test-kv",
          method: "GET" as const,
        },
        {
          icon: "📋",
          label: "Останні вебхуки",
          endpoint: "/api/altegio/webhook?limit=20",
          method: "GET" as const,
          successMessage: (data: any) => {
            const clientEvents = data.lastClientEvents || [];
            return `Останні вебхуки Altegio:\n\n` +
              `Всього подій: ${data.eventsCount}\n` +
              `Події по клієнтах: ${data.clientEventsCount || 0}\n` +
              `Події по записах: ${data.recordEventsCount || 0}\n\n` +
              (clientEvents.length > 0 
                ? `Останні події по клієнтах:\n${clientEvents.map((e: any, i: number) => 
                    `${i + 1}. ${e.status} - Client ID: ${e.clientId}, Name: ${e.clientName || '—'}\n` +
                    `   Custom fields: ${e.hasCustomFields ? '✅' : '❌'}, Type: ${e.customFieldsType}, IsArray: ${e.customFieldsIsArray}\n` +
                    `   Received: ${new Date(e.receivedAt).toLocaleString('uk-UA')}`
                  ).join('\n\n')}\n\n`
                : '❌ Немає подій по клієнтах\n\n'
              ) +
              `Повна відповідь:\n${JSON.stringify(data, null, 2)}`;
          },
        },
        {
          icon: "🔧",
          label: "Запустити міграцію Telegram Chat ID",
          endpoint: "/api/admin/direct/run-telegram-chat-id-migration",
          method: "POST" as const,
          confirm: "Виконати міграцію зміни типу telegramChatId з Int на BigInt?",
        },
      ],
    },
    {
      category: "Таблиці та перегляди",
      items: [
        {
          icon: "📊",
          label: "Таблиця вебхуків Altegio",
          endpoint: "modal:webhooks",
          method: "GET" as const,
          isModal: true,
        },
        {
          icon: "📱",
          label: "Сирі вебхуки ManyChat",
          endpoint: "modal:manychat-webhooks",
          method: "GET" as const,
          isModal: true,
        },
        {
          icon: "💬",
          label: "Повідомлення Telegram бота",
          endpoint: "modal:telegram-messages",
          method: "GET" as const,
          isModal: true,
        },
      ],
    },
    {
      category: "Нагадування",
      items: [
        {
          icon: "📱",
          label: "Тест нагадування",
          endpoint: "/api/admin/direct/test-reminder",
          method: "POST" as const,
          confirm: "Надіслати повторне нагадування?\n\nНатисніть OK для повторного нагадування (Недодзвон)\nНатисніть Скасувати для нового нагадування",
          isConfirmWithType: true,
        },
      ],
    },
    {
      category: "Webhook",
      items: [
        {
          icon: "🔗",
          label: "Перевірити webhook",
          endpoint: "/api/admin/direct/check-telegram-webhook",
          method: "GET" as const,
        },
        {
          icon: "⚙️",
          label: "Налаштувати webhook",
          endpoint: "/api/admin/direct/check-telegram-webhook",
          method: "POST" as const,
          confirm: "Налаштувати webhook для HOB_client_bot на спеціальний endpoint (/api/telegram/direct-reminders-webhook)?",
          successMessage: (data: any) => {
            if (typeof window !== 'undefined') {
              const currentUrl = window.location.origin;
              const webhookUrl = `${currentUrl}/api/telegram/direct-reminders-webhook`;
              return `✅ Webhook налаштовано успішно!\n\nURL: ${webhookUrl}\n\nТепер повідомлення від HOB_client_bot будуть оброблятися через спеціальний endpoint.\n\nПовна відповідь:\n${JSON.stringify(data, null, 2)}`;
            }
            return `✅ Webhook налаштовано успішно!\n\nПовна відповідь:\n${JSON.stringify(data, null, 2)}`;
          },
        },
      ],
    },
    {
      category: "Міграція та відновлення",
      items: [
        {
          icon: "🚀",
          label: "Мігрувати дані",
          endpoint: "/api/admin/direct/migrate-data",
          method: "POST" as const,
          confirm: "Виконати міграцію даних з KV → Postgres?",
        },
        {
          icon: "🔄",
          label: "Відновити дані з KV",
          endpoint: "/api/admin/direct/recover-all-data",
          method: "POST" as const,
          confirm: "Відновити всі дані з KV в Postgres?",
        },
        {
          icon: "👥",
          label: "Мігрувати майстрів",
          endpoint: "/api/admin/direct/migrate-masters",
          method: "POST" as const,
          confirm: "Мігрувати майстрів з mock-data в базу даних?",
        },
        {
          icon: "🔧",
          label: "Відновити індекс",
          endpoint: "/api/admin/direct/rebuild-index",
          method: "POST" as const,
          confirm: "Відновити індекс клієнтів?",
        },
        {
          icon: "🔍",
          label: "Перевірити міграцію",
          endpoint: "/api/admin/direct/check-migration",
          method: "GET" as const,
        },
        {
          icon: "📋",
          label: "Мігрувати статуси (Новий → Лід/Клієнт)",
          endpoint: "/api/admin/direct/migrate-statuses-lead-client",
          method: "POST" as const,
          confirm: "Оновити statusId для клієнтів з 'Новий': з Altegio → Клієнт, без Altegio → Лід?",
          successMessage: (data: any) =>
            `✅ Міграція статусів завершена!\n\nОновлено: ${data.results?.total ?? 0}\n→ Лід: ${data.results?.toLead ?? 0}\n→ Клієнт: ${data.results?.toClient ?? 0}\n\n${JSON.stringify(data, null, 2)}`,
        },
      ],
    },
    {
      category: "Виправлення",
      items: [
        {
          icon: "🔧",
          label: "Виправити пропущені консультації",
          endpoint: "/api/admin/direct/fix-missed-consultations",
          method: "POST" as const,
          confirm: "Виправити пропущені консультації в історії станів?",
        },
        {
          icon: "🗑️",
          label: "Очистити згенеровані",
          endpoint: "/api/admin/direct/cleanup-altegio-generated",
          method: "POST" as const,
          isPreviewFirst: true,
        },
      ],
    },
    {
      category: "Повідомлення",
      items: [
        {
          icon: "📨",
          label: "Відправити повідомлення",
          endpoint: "/api/admin/direct/send-missing-instagram-notifications",
          method: "POST" as const,
          confirm: "Відправити Telegram повідомлення для всіх клієнтів без Instagram?",
        },
      ],
    },
    {
      category: "Відновлення",
      items: [
        {
          icon: "♻️",
          label: "Відновити клієнта",
          endpoint: "/api/admin/direct/recover-client",
          method: "POST" as const,
        },
      ],
    },
    {
      // Додаємо в КІНЕЦЬ, щоб не зсувати нумерацію існуючих кнопок
      category: "Імена",
      items: [
        {
          icon: "🧩",
          label: "Виправити імена з records:log",
          endpoint: "/api/admin/direct/fix-names-from-records",
          method: "POST" as const,
          confirm: "Виправити плейсхолдерні імена ({{full_name}}) з Altegio records log для всіх клієнтів?",
          successMessage: (data: any) =>
            `✅ Виправлення імен завершено!\n\nВсього клієнтів: ${data.stats.totalClients}\nКандидатів: ${data.stats.candidates}\nОновлено: ${data.stats.updated}\nНе знайдено в records:log: ${data.stats.notFoundInLog}\n\n${JSON.stringify(data, null, 2)}`,
        },
      ],
    },
    // ВАЖЛИВО: додаємо нові кнопки в кінець, щоб не зсувати існуючу глобальну нумерацію.
    {
      category: "Синхронізація (майстри)",
      items: [
        {
          icon: "🧑‍🎨",
          label: "Завантажити майстрів в колонку «Майстер»",
          endpoint: "/api/admin/direct/sync-service-masters",
          method: "POST" as const,
          confirm:
            "Заповнити колонку «Майстер» (serviceMasterName) для клієнтів на основі Altegio records?\n\nЗа замовчуванням оновлюємо тільки порожні значення. (Щоб перерахувати всіх — запустіть endpoint з ?all=true&force=true)",
          successMessage: (data: any) =>
            `✅ Синхронізація майстрів завершена!\n\nВсього клієнтів: ${data.results.totalClients}\nПеревірено: ${data.results.checked}\nОновлено: ${data.results.updated}\nБез Altegio ID: ${data.results.skippedNoAltegioId}\nПропущено (вже заповнено): ${data.results.skippedOnlyMissing}\nНемає груп: ${data.results.skippedNoGroups}\nНемає майстра в групі: ${data.results.skippedNoStaff}\nБез змін: ${data.results.skippedNoChange}\nПомилок: ${data.results.errors}\n\n${JSON.stringify(data, null, 2)}`,
        },
        {
          icon: "🔍",
          label: "Діагностика: знайти адміністраторів в колонці «Майстер»",
          endpoint: "/api/admin/direct/debug-master-column",
          method: "GET" as const,
          successMessage: (data: any) =>
            `🔍 Діагностика колонки "Майстер":\n\nВсього клієнтів: ${data.totalClients}\nАдміністраторів/дірект-менеджерів: ${data.adminMasters?.length || 0}\n${data.adminMasters?.map((m: any) => `  - ${m.name} (${m.role})`).join('\n') || ''}\n\nЗнайдено проблем: ${data.issuesFound}\n\n${data.issues?.slice(0, 30).map((i: any) => `  - ${i.instagramUsername || 'no instagram'} (Altegio ${i.altegioClientId || 'no id'}): ${i.issue}`).join('\n') || 'Проблем не знайдено'}${data.issues?.length > 30 ? `\n... і ще ${data.issues.length - 30}` : ''}\n\n${data.note || ''}`,
        },
        {
          icon: "🔍",
          label: "Знайти адміністраторів в колонці «Майстер» (dryRun)",
          endpoint: "/api/admin/direct/cleanup-admin-masters?dryRun=1",
          method: "GET" as const,
          successMessage: (data: any) =>
            `🔍 Знайдено ${data.found} клієнтів з адміністраторами в serviceMasterName:\n\n${data.clients?.slice(0, 20).map((c: any) => `  - ${c.instagramUsername || 'no instagram'} (Altegio ${c.altegioClientId || 'no id'}): "${c.serviceMasterName}"`).join('\n')}${data.clients?.length > 20 ? `\n... і ще ${data.clients.length - 20}` : ''}\n\n${data.note}\n\nДля застосування змін використайте кнопку "Очистити адміністраторів з колонки «Майстер»".`,
        },
        {
          icon: "📊",
          label: "Аудит сум записів (DB vs KV)",
          endpoint: "/api/admin/direct/audit-breakdown",
          method: "GET" as const,
          successMessage: (data: any) => {
            const s = data?.summary || {};
            return (
              `📊 Аудит сум записів\n\n` +
              `Джерело правди — вебхуки (KV). Якщо DB (API) не збігається з KV, у UI показуємо дані з KV.\n\n` +
              `Підсумок:\n` +
              `  • Записів з платною датою: ${s.totalWithPaidRecord || 0}\n` +
              `  • Є дані в KV: ${s.withKvData || 0}\n` +
              `  • DB і KV узгоджені: ${s.dbMatchesKv || 0}\n` +
              `  • Розбіжність (DB≠KV): ${s.mismatchedDbVsKv || 0}\n` +
              `  • Без даних в KV: ${s.noKvData || 0}\n\n` +
              (data?.mismatchedSample?.length
                ? `Записи з розбіжністю (для перевірки в Altegio):\n${data.mismatchedSample
                    .slice(0, 10)
                    .map((r: any) => `  - ${r.fullName} (@${r.instagram}): DB=${r.fromDb?.breakdownTotal || 0} грн, KV=${r.fromKv?.totalCost || 0} грн`)
                    .join('\n')}\n\n`
                : '') +
              `${JSON.stringify(data, null, 2)}`
            );
          },
        },
        {
          icon: "🧹",
          label: "Очистити адміністраторів з колонки «Майстер»",
          endpoint: "/api/admin/direct/cleanup-admin-masters?dryRun=0",
          method: "GET" as const,
          confirm:
            "Очистити serviceMasterName для клієнтів, де встановлено адміністраторів або дірект-менеджерів?\n\nВАЖЛИВО: Це очистить тільки serviceMasterName (колонка «Майстер»). consultationMasterName (колонка «Запис на консультацію») не зміниться, бо адміністратори можуть проводити консультації.\n\nПродовжити?",
          successMessage: (data: any) =>
            `✅ Очищення завершено!\n\nЗнайдено: ${data.found}\nОчищено: ${data.cleaned}\nПомилок: ${data.errors}\n\n${data.note}`,
        },
      ],
    },
    // ВАЖЛИВО: додаємо нові кнопки ТІЛЬКИ в кінець, щоб не зсувати існуючу глобальну нумерацію.
    {
      category: "Імена (Altegio)",
      items: [
        {
          icon: "🪪",
          label: "Виправити імена з Altegio API",
          endpoint: "/api/admin/direct/fix-names-from-altegio",
          method: "POST" as const,
          confirm:
            "Оновити імена клієнтів з Altegio API (по altegioClientId), якщо поточне імʼя виглядає як інстаграмне/плейсхолдер?\n\nЦе НЕ чіпає Instagram username і НЕ змінює історію повідомлень.",
          successMessage: (data: any) =>
            `✅ Виправлення імен з Altegio API завершено!\n\nВсього клієнтів: ${data.stats.totalClients}\nКандидатів: ${data.stats.candidates}\nОновлено: ${data.stats.updated}\n404/не знайдено: ${data.stats.fetched404}\nПомилок запитів: ${data.stats.fetchedErrors}\nБез імені в Altegio: ${data.stats.noNameInAltegio}\n\n${JSON.stringify(data, null, 2)}`,
        },
      ],
    },
    // ВАЖЛИВО: додаємо нові кнопки ТІЛЬКИ в кінець, щоб не зсувати існуючу глобальну нумерацію.
    {
      category: "Instagram (аватарки)",
      items: [
        {
          icon: "🖼️",
          label: "Backfill аватарок Instagram (Graph → KV)",
          endpoint: "/api/admin/direct/backfill-instagram-avatars?onlyMissing=1&delayMs=150",
          method: "POST" as const,
          confirm:
            "Запустити backfill аватарок Instagram через Instagram Graph?\n\nManyChat для аватарок вимкнено. Беремо profile_pic з Graph (IGSID / діалог) і зберігаємо в KV.\n\nЗа замовчуванням: onlyMissing=1 (пропускаємо валідні URL в KV).\n\nПідказка: для примусового перезапису — endpoint з &force=1.\n\nМоже зайняти кілька хвилин.",
          successMessage: (data: any) => {
            const s = data?.stats || {};
            const sample = Array.isArray(data?.samples) ? data.samples : [];
            const sampleLines = sample.slice(0, 15).map((x: any) => `  - ${x.username} (${x.action})`).join("\n");
            return (
              `✅ Backfill завершено (Graph)!\n\n` +
              `Клієнтів у базі: ${s.clientsTotal || 0}\n` +
              `Унікальних username: ${s.usernamesUnique || 0}\n` +
              `Оброблено username: ${s.processed || 0}\n` +
              `Пропущено (вже в KV): ${s.skippedExisting || 0}\n` +
              `З аватаркою: ${s.withAvatar || 0}\n` +
              `Збережено: ${s.saved || 0}\n` +
              `Невдало: ${s.failed || 0}\n\n` +
              (sampleLines ? `Приклади:\n${sampleLines}\n\n` : '') +
              `${JSON.stringify(data, null, 2)}`
            );
          },
        },
      ],
    },
    // ВАЖЛИВО: додаємо нові кнопки ТІЛЬКИ в кінець, щоб не зсувати існуючу глобальну нумерацію.
    {
      category: "Телефони (Altegio)",
      items: [
        {
          icon: "📞",
          label: "Backfill телефонів (Altegio → Prisma)",
          endpoint: "/api/admin/direct/backfill-altegio-phones?onlyMissing=1&delayMs=250",
          method: "POST" as const,
          confirm:
            "Запустити backfill телефонів з Altegio в Prisma?\n\nЗа замовчуванням: onlyMissing=1 (оновлюємо тільки порожні телефони).\n\nПідказка: для примусового перезапису — додайте &force=1.\n\nМоже зайняти кілька хвилин (залежить від кількості клієнтів).",
          successMessage: (data: any) => {
            const s = data?.stats || {};
            const sample = Array.isArray(data?.samples) ? data.samples : [];
            const sampleLines = sample
              .slice(0, 15)
              .map((x: any) => `  - ${x.instagramUsername} (Altegio ID: ${x.altegioClientId}) (${x.action})`)
              .join("\n");
            return (
              `✅ Backfill телефонів завершено!\n\n` +
              `Всього клієнтів: ${s.totalClients || 0}\n` +
              `З Altegio ID: ${s.targets || 0}\n` +
              `Оброблено: ${s.processed || 0}\n` +
              `Оновлено: ${s.updated || 0}\n` +
              `Пропущено (без Altegio ID): ${s.skippedNoAltegioId || 0}\n` +
              `Пропущено (вже було): ${s.skippedExists || 0}\n` +
              `Пропущено (нема телефону): ${s.skippedNoPhone || 0}\n` +
              `Пропущено (без змін): ${s.skippedNoChange || 0}\n` +
              `404/не знайдено: ${s.fetchedNotFound || 0}\n` +
              `Помилок: ${s.errors || 0}\n` +
              `Час: ${s.ms || 0} ms\n\n` +
              (sampleLines ? `Приклади:\n${sampleLines}\n\n` : "") +
              `${JSON.stringify(data, null, 2)}`
            );
          },
        },
      ],
    },
    // ВАЖЛИВО: додаємо нові кнопки ТІЛЬКИ в кінець, щоб не зсувати існуючу глобальну нумерацію.
    {
      category: "Instagram → Altegio",
      items: [
        {
          icon: "📤",
          label: "Експорт Instagram в Altegio (Prisma → custom field)",
          endpoint: "/api/admin/direct/export-instagram-to-altegio?delayMs=200&limit=40",
          method: "POST" as const,
          isExportInstagramBulkAll: true,
          confirm:
            "Запустити експорт Instagram username з Prisma в Altegio?\n\nЛише клієнти з реальним Instagram (не altegio_*, missing_*, no_instagram_*) та altegioClientId.\n\nЗавжди перезаписує custom field «Instagram user name» (instagram-user-name) в Altegio.\n\nБатчі 200 клієнтів запускаються автоматично один за одним до завершення.\n\nПотрібні права Client Database в Altegio для PUT client.",
        },
      ],
    },
    // ВАЖЛИВО: додаємо нові кнопки ТІЛЬКИ в кінець, щоб не зсувати існуючу глобальну нумерацію.
    {
      category: "Телефонія (Binotel)",
      items: [
        {
          icon: "🔌",
          label: "Тест Binotel API",
          endpoint: "/api/admin/binotel/test",
          method: "GET" as const,
          successMessage: (data: any) =>
            `✅ Binotel API доступний!\n\n${data.message ?? ""}\nСпівробітників: ${data.employeesCount ?? "—"}\n\n${JSON.stringify(data, null, 2)}`,
        },
        {
          icon: "📋",
          label: "Зразок дзвінків Binotel (24 год)",
          endpoint: "/api/admin/binotel/fetch-calls-sample",
          method: "GET" as const,
          successMessage: (data: any) =>
            `📋 Зразок дзвінків за останні 24 год\n\n` +
            `Лінія: ${data.targetLine ?? "—"}\n` +
            `Вхідних всього: ${data.counts?.incomingTotal ?? 0}\n` +
            `Вхідних (відфільтровано): ${data.counts?.incomingFiltered ?? 0}\n` +
            `Вихідних: ${data.counts?.outgoingTotal ?? 0}\n\n` +
            (data.sampleIncoming ? `Структура вхідного (ключі): ${data.sampleIncoming.allKeys?.join(", ") ?? "—"}\n\n` : "") +
            `${JSON.stringify(data, null, 2)}`,
        },
        {
          icon: "🔄",
          label: "Синхронізувати історію Binotel",
          endpoint: "/api/admin/binotel/sync-calls?daysBack=10&maxCalls=80",
          method: "POST" as const,
          confirm: "Синхронізувати історію дзвінків з Binotel з 01.03.2026?\n\nПеріод: 10 днів (01.03 — сьогодні). Макс. 80 дзвінків за один запит. Якщо є більше — натисніть знову.\n\nДзвінки з лінії 0930007800 будуть збережені в Direct.",
          successMessage: (data: any) =>
            `✅ Синхронізація Binotel завершена!\n\n` +
            `Період: ${data.daysBack ?? 0} днів | maxCalls: ${data.maxCalls ?? 80}\n` +
            `Синхронізовано: ${data.synced ?? 0}\n` +
            `Збіг з клієнтами: ${data.matched ?? 0}\n` +
            `Пропущено (вже було): ${data.skipped ?? 0}\n` +
            `Помилок: ${data.errors ?? 0}\n` +
            (data.truncated ? `\n⚠️ Є ще дзвінки — натисніть кнопку знову для продовження.\n` : "") +
            `\n${JSON.stringify(data, null, 2)}`,
        },
        {
          icon: "🔍",
          label: "rawData з БД (діагностика записів)",
          endpoint: "/api/admin/binotel/raw-call-from-db",
          method: "GET" as const,
          successMessage: (data: any) =>
            `🔍 rawData останнього дзвінка з БД\n\n` +
            (data.call ? `generalCallID: ${data.call.generalCallID}\n` : "") +
            (data.recordingRelatedKeys?.length ? `Ключі, пов'язані з записом: ${data.recordingRelatedKeys.join(", ")}\n\n` : "") +
            `${JSON.stringify(data, null, 2)}`,
        },
        {
          icon: "📞",
          label: "Backfill orphan Binotel calls",
          endpoint: "/api/admin/binotel/backfill-orphan-calls",
          method: "POST" as const,
          confirm: "Прив'язати дзвінки без клієнта (clientId = null) до Binotel-лідів?\n\nДля кожного номера без клієнта створюється Binotel-лід (або знаходиться існуючий).",
          successMessage: (data: any) =>
            `✅ Backfill orphan calls завершено!\n\n` +
            `Orphan-записів: ${data.orphansTotal ?? 0}\n` +
            `Оброблено: ${data.processed ?? 0}\n` +
            `Помилок: ${data.errors ?? 0}\n\n` +
            `${JSON.stringify(data, null, 2)}`,
        },
        {
          icon: "🗑️",
          label: "Видалити дзвінки не по цільовій лінії",
          endpoint: "/api/admin/binotel/cleanup-wrong-line-calls",
          method: "POST" as const,
          confirm:
            "Видалити з БД дзвінки з лінії 0990078780 та інших (не 0930007800)?\n\n" +
            "Також будуть видалені Binotel-ліди, що створені тільки з цих дзвінків.",
          successMessage: (data: any) =>
            `✅ Cleanup завершено!\n\n` +
            `Цільова лінія: ${data.targetLine ?? "0930007800"}\n` +
            `Дзвінків видалено: ${data.callsDeleted ?? 0} з ${data.callsTotal ?? 0}\n` +
            `Orphan Binotel-лідів видалено: ${data.clientsDeleted ?? 0}\n\n` +
            `${JSON.stringify(data, null, 2)}`,
        },
        {
          icon: "📋",
          label: "Останні вебхуки Binotel",
          endpoint: "/api/admin/binotel/webhooks?limit=20",
          method: "GET" as const,
          successMessage: (data: any) =>
            `Останні вебхуки Binotel:\n\n` +
            `Всього подій: ${data.eventsCount ?? 0}\n\n` +
            (data.lastWebhooks?.length > 0
              ? data.lastWebhooks
                  .map(
                    (e: any, i: number) =>
                      `${i + 1}. ${e.receivedAt} | ${e.externalNumber ?? "—"} | ${e.callType ?? "—"} | ${e.disposition ?? "—"}${e.skipped ? " (пропущено)" : ""}\n   generalCallID: ${e.generalCallID ?? "—"}`
                  )
                  .join("\n\n") + "\n\n"
              : "❌ Немає збережених вебхуків\n\n") +
            `Повна відповідь:\n${JSON.stringify(data, null, 2)}`,
        },
        {
          icon: "📤",
          label: "Відправити тестовий вебхук Binotel",
          endpoint: "/api/admin/binotel/test-webhook",
          method: "POST" as const,
          successMessage: (data: any) =>
            `✅ ${data.message ?? "Готово"}\n\n` +
            `URL: ${data.webhookUrl ?? "—"}\n` +
            `Статус: ${data.responseStatus ?? "—"}\n\n` +
            (data.hint ? `${data.hint}\n\n` : "") +
            `${JSON.stringify(data, null, 2)}`,
        },
      ],
    },
    {
      category: "Візити (Altegio)",
      items: [
        {
          icon: "📅",
          label: "Оновити lastVisitAt (Altegio → Prisma, FORCE)",
          endpoint: "/api/admin/direct/sync-last-visit?onlyMissing=0&delayMs=150",
          method: "POST" as const,
          confirm:
            "Оновити lastVisitAt для ВСІХ клієнтів з Altegio?\n\nFORCE режим: onlyMissing=0 — перезаписуємо lastVisitAt, якщо в Altegio є новіша дата.\n\nЦе потрібно для коректної колонки «Днів з останнього візиту».\n\nupdatedAt НЕ змінюємо.\n\nМоже зайняти кілька хвилин.",
          successMessage: (data: any) => {
            const s = data?.stats || {};
            const sample = Array.isArray(data?.samples) ? data.samples : [];
            const sampleLines = sample
              .slice(0, 15)
              .map((x: any) => `  - Altegio ID: ${x.altegioClientId} (${x.action}) ${x.lastVisitAt ? `→ ${x.lastVisitAt}` : ''}`)
              .join("\n");
            return (
              `✅ Синхронізація lastVisitAt завершена!\n\n` +
              `Всього клієнтів: ${s.totalClients || 0}\n` +
              `З Altegio ID: ${s.targets || 0}\n` +
              `Оброблено: ${s.processed || 0}\n` +
              `Оновлено: ${s.updated || 0}\n` +
              `Пропущено (без Altegio ID): ${s.skippedNoAltegioId || 0}\n` +
              `Пропущено (нема lastVisit в Altegio): ${s.skippedNoLastVisit || 0}\n` +
              `Пропущено (вже було): ${s.skippedExists || 0}\n` +
              `Пропущено (без змін): ${s.skippedNoChange || 0}\n` +
              `Помилок: ${s.errors || 0}\n` +
              `Час: ${s.ms || 0} ms\n\n` +
              (sampleLines ? `Приклади:\n${sampleLines}\n\n` : "") +
              `${JSON.stringify(data, null, 2)}`
            );
          },
        },
        {
          icon: "📥",
          label: "Backfill records:log з Altegio API",
          endpoint: "/api/admin/direct/backfill-records-log",
          method: "POST" as const,
          confirm:
            "Завантажити записи (GET /records) з Altegio для клієнтів без історії в KV та додати в altegio:records:log?\n\nДо 40 клієнтів за запит. Запустіть кілька разів, якщо багато клієнтів без історії.",
          successMessage: (data: any) => {
            const s = data?.stats || {};
            const rem = s.remainingCount ?? 0;
            const sample = s.sampleLog?.length ? `\nПриклад (перші клієнти):\n${s.sampleLog.map((x: any) => `  altegioId=${x.altegioId}: records=${x.recordsCount}, pushed=${x.pushedForClient}`).join('\n')}\n` : '';
            return (
              `✅ Backfill records:log завершено!\n\n` +
              `Клієнтів до обробки: ${s.clientsToProcess ?? 0}\n` +
              `Вже оброблено (attempted): ${s.alreadyAttempted ?? 0}\n` +
              `Оброблено за запит: ${s.processed ?? 0}\n` +
              `Записів додано в KV: ${s.recordsPushed ?? 0}\n` +
              (rem > 0 ? `Залишилось: ${rem} — запустіть ще раз\n` : '') +
              `Помилок: ${s.errors ?? 0}` +
              sample +
              `\n${data?.message || ''}\n\n${JSON.stringify(data, null, 2)}`
            );
          },
        },
        {
          icon: "🔍",
          label: "Діагностика Altegio records API (для одного клієнта)",
          endpoint: "/api/admin/direct/debug-altegio-records",
          method: "GET" as const,
          isPrompt: true,
          prompt: "Введіть Altegio Client ID (altegioClientId) для перевірки відповіді records API:",
          successMessage: (data: any) => {
            const eps = data?.endpoints || {};
            const lines = Object.entries(eps).map(([k, v]: [string, any]) =>
              `  ${k}: ${v.error ? `помилка: ${v.error}` : `${v.recordsCount ?? 0} записів`}`
            );
            return (
              `Діагностика records API для altegioClientId=${data?.altegioClientId}\n\n` +
              `Endpoint'и:\n${lines.join('\n')}\n\n` +
              `${JSON.stringify(data, null, 2)}`
            );
          },
        },
        {
          icon: "📋",
          label: "Синхронізувати історію візитів з API (консультації + записи)",
          endpoint: "/api/admin/direct/sync-visit-history-from-api?delayMs=150&limit=40&onlyWithVisits=1",
          method: "POST" as const,
          isVisitHistoryBulkAll: true,
          confirm:
            "Кнопка #81. Синхронізувати історію візитів (консультації + платні записи) з Altegio API?\n\nАвтоматично пройде ВСІ батчі по 40 клієнтів (у кого є консультація або запис у Креско). Якщо візиту немає в Altegio — поля очищаються.\n\nМоже зайняти 15–30 хвилин. Не закривайте вкладку до завершення.",
          successMessage: (data: any) => {
            const s = data?.stats || {};
            return (
              `✅ Завантаження історії візитів завершено (батч)!\n\n` +
              `Всього кандидатів: ${s.total || 0}\n` +
              `Поточний offset: ${s.batchOffset ?? 0}\n` +
              `Оброблено в батчі: ${s.processed ?? s.batchSize ?? 0}\n` +
              `Оновлено: ${s.updated || 0}\n` +
              `Консультації оновлено: ${s.consultationUpdated || 0}\n` +
              `Записи оновлено: ${s.paidUpdated || 0}\n` +
              `Консультації очищено (нема в Altegio): ${s.consultationCleared || 0}\n` +
              `Записи очищено: ${s.paidCleared || 0}\n` +
              `Пропущено: ${s.skipped || 0}\n` +
              `Помилок: ${s.errors || 0}\n` +
              `Залишилось: ${s.remainingCount ?? 0}\n` +
              (s.remainingCount > 0 ? `Наступний offset: ${s.nextBatchOffset ?? '—'} (натисніть #81 ще раз)\n` : '✅ Усі кандидати оброблено.\n') +
              `Час: ${s.ms || 0} ms\n\n` +
              (data?.message || '') +
              `\n\n${JSON.stringify(data, null, 2)}`
            );
          },
        },
        {
          icon: "📋",
          label: "Завантажити історію візитів для одного клієнта (з Altegio API)",
          endpoint: "/api/admin/direct/sync-visit-history-from-api",
          method: "POST" as const,
          isPrompt: true,
          prompt: "Введіть Altegio Client ID (для відновлення запису після скидання прапорця):",
          successMessage: (data: any) => {
            const s = data?.stats || {};
            return (
              `✅ Завантаження історії візитів для клієнта завершено!\n\n` +
              `Консультації оновлено: ${s.consultationUpdated || 0}\n` +
              `Записи оновлено: ${s.paidUpdated || 0}\n` +
              `Консультації очищено: ${s.consultationCleared || 0}\n` +
              `Записи очищено: ${s.paidCleared || 0}\n\n` +
              (s.paidUpdated ? '✅ Платний запис відновлено з Altegio.\n\n' : s.paidCleared ? '⚠️ Платний запис не знайдено в Altegio (візит видалено).\n\n' : '') +
              `${JSON.stringify(data, null, 2)}`
            );
          },
        },
        {
          icon: "🧹",
          label: "Перевірити візити в Altegio та очистити видалені (один клієнт)",
          endpoint: "/api/admin/direct/clear-deleted-visits-for-client",
          method: "POST" as const,
          isPrompt: true,
          prompt: "Введіть Altegio Client ID (ID клієнта в Altegio):",
          successMessage: (data: any) =>
            `✅ ${data?.message ?? 'Готово'}\n\nКлієнт: ${data?.instagramUsername ?? data?.clientId ?? ''}\nКонсультацію очищено: ${data?.clearedConsultation ? 'так' : 'ні'}\nПлатний запис очищено: ${data?.clearedPaid ? 'так' : 'ні'}\n\n${JSON.stringify(data, null, 2)}`,
        },
        {
          icon: "↩️",
          label: "Скинути прапорець «Видалено в Altegio» (дозволити синхронізацію)",
          endpoint: "/api/admin/direct/reset-deleted-in-altegio-flag",
          method: "POST" as const,
          isPrompt: true,
          prompt: "Введіть Altegio Client ID (ID клієнта в Altegio):",
          successMessage: (data: any) => {
            const typeLabel = { paid: 'платний запис', consultation: 'консультацію', both: 'консультацію та платний запис' }[data?.resetType || 'both'] || data?.resetType;
            return `✅ ${data?.message ?? 'Готово'}\n\nКлієнт: ${data?.instagramUsername ?? data?.clientId ?? ''}\nСкинуто: ${typeLabel}\n\n📌 Щоб підтягнути дані з Altegio, запустіть:\n«Завантажити історію візитів з API» (бере дані напряму з Altegio).\n\n⚠️ Якщо запис видалено в Altegio (404), відновити неможливо — потрібно створити новий запис в Altegio.\n\n${JSON.stringify(data, null, 2)}`;
          },
        },
      ],
    },
    {
      category: "Instagram (Altegio → Direct)",
      items: [
        {
          icon: "📸",
          label: "Backfill Instagram з профілю Altegio (технічні altegio_*)",
          endpoint: "/api/admin/direct/backfill-instagram-from-altegio-profile?delayMs=250&limit=200",
          method: "POST" as const,
          isBackfillInstagramBulkAll: true,
          confirm:
            "Оновити Instagram у Direct з картки клієнта в Altegio для рядків з технічним username (altegio_*, missing_*, no_instagram_*)?\n\nБатчі 200 клієнтів запускаються автоматично один за одним.\n\nЯкщо в Altegio немає Instagram — рядок пропускається (тоді спочатку #87 експорт в Altegio, або ручне введення).",
        },
        {
          icon: "🧹",
          label: "Очистити технічні Instagram (→ реальні / __no_ig__)",
          endpoint: "/api/admin/direct/cleanup-technical-instagram?delayMs=80&limit=40&skipAltegio=1",
          method: "POST" as const,
          isCleanupTechnicalInstagramBulkAll: true,
          confirm:
            "Замінити технічні instagramUsername (altegio_*, missing_*, no_instagram_*)?\n\nБез повторного запиту в Altegio (skipAltegio=1) — лише злиття з лідами по телефону + __no_ig__.\n\nБатчі 40 клієнтів, автоматично до завершення.\n\nIG з Altegio — кнопка Backfill (#87 на скріні візитів).",
        },
      ],
    },
    {
      category: "Клієнти (Altegio)",
      items: [
        {
          icon: "💰",
          label: "Депозитні рахунки з балансом > 0 (Altegio)",
          endpoint: "/api/admin/altegio/client-deposits",
          method: "POST" as const,
          confirm: "Завантажити депозитні рахунки з позитивним балансом (модуль «Рахунки клієнта»)?",
          body: { balanceFrom: 0.01, limit: 50, maxPages: 30, previewLimit: 30 },
          successMessage: (data: any) => {
            const r = data?.result || {};
            const lines = (r.preview || [])
              .slice(0, 20)
              .map(
                (item: {
                  clientName?: string | null;
                  clientPhone?: string | null;
                  clientId?: number | null;
                  depositTypeTitle?: string | null;
                  balance?: number;
                }) =>
                  `  • ${item.clientName || "—"} — ${item.depositTypeTitle || "—"}: ${Number(item.balance || 0).toLocaleString("uk-UA")} грн`,
              )
              .join("\n");
            return (
              `✅ Клієнтські баланси Altegio\n\n` +
              `Джерело: ${
                r.source === "deposits_chain"
                  ? "deposits/chain API"
                  : r.source === "deposits_location"
                    ? "deposits/company (по клієнтах)"
                    : "clients/search"
              }\n` +
              `Мережа (chain_id): ${r.chainId ?? "—"}\n` +
              (r.chainCandidatesTried?.length
                ? `Перевірені chain_id: ${r.chainCandidatesTried.join(", ")}\n`
                : "") +
              `Локація (company_id): ${r.companyId ?? "—"}\n` +
              (r.clientsChecked != null ? `Перевірено клієнтів (deposits/company): ${r.clientsChecked}\n` : "") +
              (r.locationDepositsForbidden != null
                ? `Відповіді 403 (deposits/company): ${r.locationDepositsForbidden}\n`
                : "") +
              `Рахунків з балансом ≥ ${r.balanceFrom ?? 0.01}: ${r.totalDeposits ?? 0}\n` +
              `Сума балансів: ${Number(r.totalBalance || 0).toLocaleString("uk-UA")} грн\n` +
              `Сторінок API: ${r.pagesFetched ?? 0}\n` +
              (lines ? `\nТоп клієнтів:\n${lines}\n` : "") +
              `\n${JSON.stringify(data, null, 2)}`
            );
          },
        },
        {
          icon: "🔍",
          label: "Діагностика deposits API (Altegio)",
          endpoint: "/api/admin/altegio/client-deposits?diagnose=1",
          method: "GET" as const,
          confirm:
            "Швидка перевірка прав User Token на deposits/chain та deposits/company (~5 запитів до Altegio)?",
          successMessage: (data: any) => {
            const d = data?.diagnostics || {};
            const up = d.userPermissions || {};
            const chainLines = (d.chainProbes || [])
              .map(
                (p: { chainId?: number; httpStatus?: number; message?: string; itemsCount?: number }) =>
                  `  chain ${p.chainId}: HTTP ${p.httpStatus ?? "?"} — ${p.message}${p.itemsCount != null ? ` (${p.itemsCount} рах.)` : ""}`,
              )
              .join("\n");
            const loc = d.locationProbe;
            const locLine = loc
              ? `  client ${loc.clientId}: HTTP ${loc.httpStatus ?? "?"} — ${loc.message}${loc.itemsCount != null ? ` (${loc.itemsCount} рах.)` : ""}`
              : "  —";
            const recs = (d.recommendations || []).map((r: string) => `  • ${r}`).join("\n");
            return (
              `🔍 Діагностика deposits API\n\n` +
              `Локація: ${d.companyId ?? "—"}\n` +
              `chain_id кандидати: ${(d.chainCandidates || []).join(", ") || "—"}\n\n` +
              `Права User Token (GET /user/permissions):\n` +
              `  clients_deposits_access: ${up.clients_deposits_access ?? up.fetchError ?? "?"}\n` +
              `  create: ${up.clients_deposits_create_access ?? "?"}\n` +
              `  history: ${up.clients_deposits_history_access ?? "?"}\n` +
              `  topup: ${up.clients_deposits_topup_access ?? "?"}\n\n` +
              `deposits/chain:\n${chainLines || "  —"}\n\n` +
              `deposits/company (1 клієнт):\n${locLine}\n\n` +
              (recs ? `Рекомендації:\n${recs}\n\n` : "") +
              `${JSON.stringify(data, null, 2)}`
            );
          },
        },
      ],
    },
    {
      category: "Звіти Telegram",
      items: [
        {
          icon: "🔗",
          label: "Зареєструвати webhook звітів (@ZVITY_HoB_bot)",
          endpoint: "/api/admin/reports/register-webhook",
          method: "POST" as const,
          confirm: "Зареєструвати webhook https://p-3-0.vercel.app/api/telegram/reports-webhook ?",
          successMessage: (data: any) =>
            `✅ Webhook звітів\n\n` +
            `URL: ${data?.webhookUrl ?? "—"}\n` +
            `Зареєстровано: ${data?.registered ? "так" : "ні"}\n` +
            `Pending updates: ${data?.pendingUpdateCount ?? 0}\n\n` +
            `${JSON.stringify(data, null, 2)}`,
        },
        {
          icon: "📊",
          label: "Тест: щоденний звіт (тільки мені / розробнику, обрати день)",
          endpoint: "/api/admin/reports/test-daily",
          method: "POST" as const,
          isDailyReportDayPrompt: true,
          body: { mode: "me" },
          successMessage: (data: any) =>
            `✅ Щоденний звіт надіслано\n\n` +
            `День: ${data?.kyivDay ?? "—"}\n` +
            `Отримувачів: ${data?.recipientCount ?? 0}\n` +
            `Надіслано: ${data?.sent ?? 0}\n\n` +
            `${data?.text ?? ""}`,
        },
        {
          icon: "📢",
          label: "Тест: щоденний звіт (усім з доступом, обрати день)",
          endpoint: "/api/admin/reports/test-daily",
          method: "POST" as const,
          isDailyReportDayPrompt: true,
          body: { mode: "all" },
          successMessage: (data: any) => {
            const deliveries = Array.isArray(data?.deliveries) ? data.deliveries : [];
            const deliveryLines = deliveries.length
              ? deliveries
                  .map(
                    (item: any) =>
                      `  ${item.ok ? "✅" : "❌"} ${item.name || "—"} (${item.chatId})${
                        item.error ? `: ${item.error}` : ""
                      }`,
                  )
                  .join("\n")
              : "";
            return (
              `✅ Розсилка щоденного звіту\n\n` +
              `День: ${data?.kyivDay ?? "—"}\n` +
              `Отримувачів: ${data?.recipientCount ?? 0}\n` +
              `Надіслано: ${data?.sent ?? 0}\n` +
              `Помилок: ${data?.failed ?? 0}\n` +
              (deliveryLines ? `\nДоставка:\n${deliveryLines}\n` : "") +
              (data?.errors?.length ? `\nПомилки:\n${data.errors.join("\n")}` : "")
            );
          },
        },
        {
          icon: "📨",
          label: "Тест: щоденний звіт (конкретний login, обрати день)",
          endpoint: "/api/admin/reports/test-daily",
          method: "POST" as const,
          isDailyReportLoginPrompt: true,
          body: { mode: "user" },
          successMessage: (data: any) => {
            const deliveries = Array.isArray(data?.deliveries) ? data.deliveries : [];
            const deliveryLines = deliveries.length
              ? deliveries
                  .map(
                    (item: any) =>
                      `  ${item.ok ? "✅" : "❌"} ${item.name || "—"} (${item.chatId})${
                        item.error ? `: ${item.error}` : ""
                      }`,
                  )
                  .join("\n")
              : "";
            return (
              `✅ Тест звіту для ${data?.targetLabel ?? "користувача"}\n\n` +
              `День: ${data?.kyivDay ?? "—"}\n` +
              `Надіслано: ${data?.sent ?? 0}\n` +
              `Помилок: ${data?.failed ?? 0}\n` +
              (deliveryLines ? `\nДоставка:\n${deliveryLines}\n` : "") +
              (data?.errors?.length ? `\nПомилки:\n${data.errors.join("\n")}` : "")
            );
          },
        },
        {
          icon: "👥",
          label: "Діагностика: хто отримує щоденний звіт",
          endpoint: "/api/admin/reports/recipients",
          method: "GET" as const,
          successMessage: (data: any) => {
            const recipients = Array.isArray(data?.recipients) ? data.recipients : [];
            const candidates = Array.isArray(data?.candidates) ? data.candidates : [];
            const lines = [
              `✅ Отримувачі щоденного звіту`,
              ``,
              `Активних отримувачів: ${data?.recipientCount ?? recipients.length}`,
              recipients.length
                ? recipients
                    .map((item: any) => `  • ${item.name} (${item.chatId})`)
                    .join("\n")
                : "  (немає)",
              ``,
              `Усі користувачі:`,
              candidates.length
                ? candidates
                    .map(
                      (item: any) =>
                        `  • ${item.name} [${item.functionName ?? "—"}]: ${
                          item.eligible ? "✅" : "❌"
                        } ${item.reason} (доступ: ${item.telegramDailyReport}, chat: ${
                          item.chatId ?? "—"
                        })`,
                    )
                    .join("\n")
                : "  (немає)",
            ];
            return lines.join("\n");
          },
        },
        {
          icon: "⏱️",
          label: "Діагностика: час щоденного звіту",
          endpoint: "/api/admin/reports/daily-schedule",
          method: "GET" as const,
          successMessage: (data: any) => {
            const last = data?.lastRun || null;
            const lastLine = last
              ? `Останній запуск:\n  звіт за: ${last.kyivDay ?? "—"}\n  день запуску: ${
                  last.runKyivDay ?? "—"
                }\n  розклад: ${last.schedule ?? "—"}\n  час: ${
                  last.nowKyiv ?? "—"
                }\n  sent: ${last.sent ?? 0}\n  failed: ${last.failed ?? 0}\n  via: ${last.via ?? "—"}`
              : "Останній запуск: —";
            return (
              `✅ Час щоденного звіту\n\n` +
              `Розклад: ${data?.schedule ?? "—"}\n` +
              `Джерело: ${data?.scheduleSource ?? "—"}\n` +
              `Зараз (Kyiv): ${data?.nowKyiv ?? "—"}\n` +
              `День: ${data?.kyivDay ?? "—"}\n\n` +
              `${lastLine}\n\n` +
              `${JSON.stringify(data, null, 2)}`
            );
          },
        },
        {
          icon: "🕒",
          label: "Налаштувати час щоденного звіту (HH:MM)",
          endpoint: "/api/admin/reports/daily-schedule",
          method: "POST" as const,
          prompt: "Введіть час у форматі HH:MM (Kyiv), напр. 13:30:",
          isPrompt: true,
          successMessage: (data: any) => {
            const last = data?.lastRun || null;
            const lastLine = last
              ? `Останній запуск:\n  звіт за: ${last.kyivDay ?? "—"}\n  день запуску: ${
                  last.runKyivDay ?? "—"
                }\n  розклад: ${last.schedule ?? "—"}\n  час: ${
                  last.nowKyiv ?? "—"
                }\n  sent: ${last.sent ?? 0}\n  failed: ${last.failed ?? 0}`
              : "Останній запуск: —";
            return (
              `✅ Час щоденного звіту оновлено\n\n` +
              `Новий час: ${data?.schedule ?? "—"}\n` +
              `Зараз (Kyiv): ${data?.nowKyiv ?? "—"}\n` +
              `День: ${data?.kyivDay ?? "—"}\n\n` +
              `${lastLine}\n\n` +
              `${JSON.stringify(data, null, 2)}`
            );
          },
        },
        {
          icon: "📣",
          label: "Тест: маркетинговий звіт зірочки за вчора (група Таргет)",
          endpoint: "/api/admin/reports/test-marketing",
          method: "POST" as const,
          confirm:
            "Надіслати маркетинговий звіт за вчора в групу HomeBeauty / Таргет?\n\nНулі теж відправляються.",
          successMessage: (data: any) =>
            `✅ Маркетинговий звіт за вчора надіслано в групу\n\n` +
            `День: ${data?.kyivDay ?? "—"}\n` +
            `Чат: ${data?.chatId ?? "—"}\n` +
            `Ліди: ${data?.leads ?? 0}\n` +
            `Консультації створені: ${data?.consultationsCreated ?? 0}\n` +
            `Прийшли: ${data?.consultationsAttended ?? 0}\n` +
            `Не прийшли: ${data?.consultationsNoShow ?? 0}\n` +
            `Платні записи створені: ${data?.paidRecordsCreated ?? 0}\n\n` +
            `${data?.text ?? ""}`,
        },
      ],
    },
    {
      category: "Instagram Direct",
      items: [
        {
          icon: "🔎",
          label: "Перевірити, чи токен бачить Instagram салону",
          endpoint: "/api/admin/direct/instagram-token-check",
          method: "GET" as const,
          successMessage: (data: any) => {
            if (data?.seesInstagram) {
              const username = data.instagramUsername ? `@${data.instagramUsername}` : "без ніка";
              const match = data.matchesSalon ? "Це акаунт салону." : "Це не @homebeauty.lviv.";
              return (
                `Токен бачить сторінку${data.pageName ? ` «${data.pageName}»` : ""}.\n` +
                `Instagram: ${username}. ${match}`
              );
            }
            if (data?.seesPage) {
              return `Токен бачить сторінку${data.pageName ? ` «${data.pageName}»` : ""}, але Instagram не віддала.\n${data.error || ""}`;
            }
            return `Токен не бачить сторінку.\n${data.error || "Невідома відповідь Meta."}`;
          },
        },
        {
          icon: "🔎",
          label: "Перевірити дозволи й підписку Facebook (коментарі, повідомлення)",
          endpoint: "/api/admin/direct/facebook-comments-setup",
          method: "GET" as const,
          successMessage: (data: any) =>
            `Коментарі Facebook: ${(data?.subscribedFields || []).includes("feed") ? "підключено" : "не підключено"}\n` +
            `Повідомлення Facebook: ${(data?.subscribedFields || []).includes("messages") ? "підключено" : "не підключено"}\n` +
            `Секрет застосунку: ${data?.signatureCheck ? "є" : "немає, події не приймаються"}\n` +
            `Сторінка підписана на: ${(data?.subscribedFields || []).join(", ") || "нічого"}\n` +
            `Дозволи: ${(data?.granted || []).join(", ") || "Meta не віддала"}\n` +
            `Бракує: ${data?.missing ? data.missing.join(", ") || "нічого" : "невідомо"}\n\n` +
            `Адреса для Meta:\n${data?.callbackUrl || ""}\n\nКод перевірки:\n${data?.verifyToken || ""}`,
        },
        {
          icon: "📡",
          label: "Підключити коментарі й повідомлення Facebook",
          endpoint: "/api/admin/direct/facebook-comments-setup",
          method: "POST" as const,
          confirm:
            "Підписати сторінку Home of Beauty Lviv на коментарі й повідомлення Facebook?\n\nЦе зміна в Meta. Наявні підписки сторінки зберігаються, нікому нічого не надсилаємо.",
          successMessage: (data: any) =>
            `${data?.changed ? "Підключено." : "Уже було підключено."}\n` +
            `Сторінка підписана на: ${(data?.subscribedFields || []).join(", ")}`,
        },
      ],
    },
    {
      category: "Клієнти (метрики Kresco)",
      items: [
        {
          icon: "⚖️",
          label: "Звірити візити й витрати: Kresco ↔ Altegio",
          endpoint: "/api/admin/direct/client-metrics-compare",
          method: "GET" as const,
          successMessage: (data: any) =>
            `⚖️ Звірка метрик\n\nЗвірено клієнтів: ${data.compared}\nРозбіжності у візитах: ${data.visitsDiff}\nРозбіжності у витратах: ${data.spentDiff}\n\n${JSON.stringify(data.rows, null, 2)}`,
        },
      ],
    },
    {
      category: "Стани Direct (журнал Kresco)",
      items: [
        {
          icon: "🧭",
          label: "Звірити картки Direct із журналом",
          endpoint: "/api/admin/direct/journal-state-compare",
          method: "GET" as const,
          successMessage: (data: any) =>
            `🧭 Звірка станів за ${data.days} днів\n\nКлієнтів: ${data.compared}\nЗбіглось: ${data.matched}\n\nКонсультації: ${JSON.stringify(data.counts.consultation)}\nПлатні: ${JSON.stringify(data.counts.paid)}\nДеталі: ${JSON.stringify(data.details)}\n\nСухий прогін (нічого не записано): клієнтів ${data.plan.clients}, поля ${JSON.stringify(data.plan.byField)}\n${JSON.stringify(data.plan.rows, null, 2)}\n\n${JSON.stringify(data.samples, null, 2)}\n\n${JSON.stringify(data.detailSamples, null, 2)}`,
        },
        {
          icon: "✍️",
          label: "Застосувати: записати в картки Direct дані журналу (спершу №110)",
          endpoint: "/api/admin/direct/journal-state-compare",
          method: "POST" as const,
          confirm: "Кнопка №111. Записати в картки Direct дати, суми й майстрів із журналу? Спершу перегляньте сухий прогін у кнопці №110.",
          successMessage: (data: any) =>
            `✍️ Оновлено карток: ${data.applied}\nПоля: ${JSON.stringify(data.plan.byField)}`,
        },
      ],
    },
    {
      category: "Завдатки (реєстр Kresco)",
      items: [
        {
          icon: "💰",
          label: "Звірити реєстр завдатків зі знімком Altegio",
          endpoint: "/api/admin/deposits/ledger-sync",
          method: "GET" as const,
          successMessage: (data: any) =>
            data.ready
              ? `💰 Сухий прогін від ${data.startDay}\n\nРахунків: ${data.accounts}, без старту: ${data.notAnchored}\nПоповнення: ${JSON.stringify(data.topups)}\nСписання: ${JSON.stringify(data.spends)}\nБез рахунку: ${data.unassigned.length}\n\nРеєстр: ${data.totalLedger}\nAltegio: ${data.totalAltegio}\nРозбіжностей: ${data.diffCount}\n\n${JSON.stringify(data.diffs, null, 2)}`
              : `💰 ${data.reason}`,
        },
        {
          icon: "✍️",
          label: "Застосувати: записати старт і рухи в реєстр завдатків (спершу №112)",
          endpoint: "/api/admin/deposits/ledger-sync",
          method: "POST" as const,
          confirm: "Кнопка №113. Записати в реєстр завдатків старт зі знімка й нові рухи? Спершу перегляньте сухий прогін у кнопці №112.",
          successMessage: (data: any) =>
            data.ready ? `✍️ Записано рухів: ${data.applied}\nРозбіжностей: ${data.diffCount}` : `💰 ${data.reason}`,
        },
      ],
    },
    {
      category: "Звірка з Altegio (API)",
      items: [
        {
          icon: "🔎",
          label: "Звірити з Altegio (API): клієнти після збою 21.12 — сухий прогін",
          endpoint: "/api/admin/direct/reconcile-from-altegio-api",
          method: "GET" as const,
          isAltegioApiReconcile: true,
        },
        {
          icon: "✍️",
          label: "Застосувати звірку з Altegio (API) для клієнтів після збою 21.12 (спершу №114)",
          endpoint: "/api/admin/direct/reconcile-from-altegio-api",
          method: "POST" as const,
          isAltegioApiReconcile: true,
          confirm: "Кнопка №115. Записати в картки стан, майстрів і дати з Altegio (API)? Спершу перегляньте сухий прогін у кнопці №114.",
        },
      ],
    },
    {
      // Додаємо в КІНЕЦЬ, щоб не зсувати нумерацію існуючих кнопок. Інструменти дня перемикання на Kresco.
      category: "Перехід на Kresco",
      items: [
        {
          icon: "⚖️",
          label: "Завдатки: вирівняти реєстр за Altegio — сухий прогін",
          endpoint: "/api/admin/deposits/align",
          method: "GET" as const,
          successMessage: (data: any) =>
            `⚖️ Вирівнювання реєстру завдатків (сухий прогін, нічого не записано)\n\nЗнімок Altegio: ${data.snapshotAt || "немає"}${data.snapshotStale ? " ⚠️ застарий" : ""}\nРахунків: ${data.accounts}, без знімка: ${data.withoutSnapshot}\nРеєстр: ${data.totalLedger}\nAltegio: ${data.totalAltegio}\nРозбіжностей: ${data.diffCount} на ${data.diffSum}\n\n${(data.rows || []).map((r: any) => `${r.clientName || r.altegioClientId}: реєстр ${r.ledger} → Altegio ${r.altegio} (${r.delta > 0 ? "+" : ""}${r.delta})`).join("\n")}`,
        },
        {
          icon: "✍️",
          label: "Завдатки: вирівняти реєстр за Altegio — застосувати (лише в день перемикання, спершу №116)",
          endpoint: "/api/admin/deposits/align",
          method: "POST" as const,
          confirm:
            "Кнопка №117. Дописати в реєстр завдатків рядки «Вирівняно за Altegio», щоб залишки дорівнювали знімку Altegio? Це крок дня перемикання на Kresco. Спершу перегляньте сухий прогін у кнопці №116.",
          successMessage: (data: any) =>
            `✍️ Вирівняно рахунків: ${data.applied}\nРеєстр тепер дорівнює Altegio: ${data.totalAltegio}`,
        },
        {
          icon: "🏦",
          label: "Банк: порівняти доходи Altegio з оплатами Kresco за 30 днів (безготівка)",
          endpoint: `/api/admin/bank/payment-reconciliation/income-source-compare?from=${new Date(Date.now() - 29 * 86400000).toLocaleDateString("en-CA", { timeZone: "Europe/Kyiv" })}`,
          method: "GET" as const,
          successMessage: (data: any) => {
            const uah = (kop: any) => (Number(kop || 0) / 100).toLocaleString("uk-UA");
            const t = data.totals || {};
            const line = (r: any) => `${r.kyivDay} ${r.payerName}: ${uah(r.amountKop)} (${r.note || r.kind})`;
            return `🏦 Доходи ${data.dateFrom} — ${data.dateTo}\n\nAltegio: ${uah(t.altegioKop)} (${t.altegioRows} рядків)\nKresco: ${uah(t.krescoKop)} (${t.krescoRows} рядків)\nЗбіглося: ${t.matchedRows}\nДнів з різницею: ${t.daysWithDiff}\n\nЛише в Altegio (${t.onlyAltegio}):\n${(data.onlyAltegio || []).map(line).join("\n") || "—"}\n\nЛише в Kresco (${t.onlyKresco}):\n${(data.onlyKresco || []).map(line).join("\n") || "—"}\n\nРізні день/сума/рахунок (${t.mismatched}):\n${(data.mismatched || []).map((m: any) => `${line(m.altegio)} ↔ ${m.kresco.kyivDay} ${uah(m.kresco.amountKop)} [${(m.reasons || []).join(", ")}]`).join("\n") || "—"}`;
          },
        },
        {
          icon: "🔀",
          label: "Перемикач переходу на Kresco: режим і список готовності",
          endpoint: "page:kresco-switch",
          method: "GET" as const,
          pagePath: "/admin/kresco-switch",
        },
        {
          icon: "📦",
          label: "Склад: порівняти залишки Kresco з Altegio",
          endpoint: "/api/admin/warehouse/compare-altegio",
          method: "GET" as const,
          successMessage: (data: any) =>
            `📦 Залишки Kresco ↔ Altegio (сума по товару, усі склади)\n\nТоварів в Altegio: ${data.goodsAltegio}\nКарток Kresco: ${data.productsKresco}\nРозбіжностей: ${data.diffCount}${data.notInKresco ? ` (з них немає в Kresco: ${data.notInKresco})` : ""}\n\n${(data.rows || []).map((r: any) => `${r.title}: Kresco ${r.kresco} / Altegio ${r.altegio} (${r.diff > 0 ? "+" : ""}${r.diff})`).join("\n")}`,
        },
      ],
    },
  ];

  return (
    <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50">
      <div className="bg-white rounded-lg shadow-xl max-w-6xl w-full max-h-[90vh] overflow-y-auto m-4">
        <div className="sticky top-0 bg-white border-b p-4 flex justify-between items-center">
          <h2 className="text-2xl font-bold">🔧 Інструменти адміністратора <span className="text-xs text-gray-400 font-normal">v68-sa</span></h2>
          <div className="flex items-center gap-2">
            {/* Кнопки навігації */}
            <Link href="/admin/campaigns" className="btn btn-xs btn-ghost" onClick={onClose}>
              📋 Кампанії
            </Link>
            <button
              type="button"
              className="btn btn-xs btn-ghost"
              onClick={() => {
                onActivateColumnWidthEdit?.();
                onClose();
              }}
            >
              📏 Редагувати розміри таблиці
            </button>
            <Link href="/admin/campaigns/new" className="btn btn-xs btn-ghost" onClick={onClose}>
              ✨ Нова кампанія
            </Link>
            <Link href="/admin/debug" className="btn btn-xs btn-ghost" onClick={onClose}>
              🧪 Тестова сторінка
            </Link>
            <Link href="/admin/debug/altegio-sale-payment" className="btn btn-xs btn-ghost" onClick={onClose}>
              🧾 Sale payment test
            </Link>
            <Link href="/admin/altegio" className="btn btn-xs btn-ghost" onClick={onClose}>
              📊 Альтеджіо
            </Link>
            <Link href="/admin/photo-reports" className="btn btn-xs btn-ghost" onClick={onClose}>
              📸 Фото-звіти
            </Link>
            {/* Кнопка закриття */}
            <button
              type="button"
              onClick={onClose}
              className="btn btn-sm btn-circle btn-ghost"
              disabled={isBusy}
            >
              ✕
            </button>
          </div>
        </div>
        
        <div className="p-6">
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-3">
            {tools.flatMap((category, categoryIndex) => 
              category.items.map((item, itemIndex) => {
                const globalIndex = tools.slice(0, categoryIndex).reduce((sum, cat) => sum + cat.items.length, 0) + itemIndex + 1;
                const handleClick = () => {
                    console.log('[AdminToolsModal] 🖱️ Клік по кнопці', {
                      buttonNumber: globalIndex,
                      label: item.label,
                      endpoint: item.endpoint,
                      method: item.method,
                    });

                    const pagePath = (item as { pagePath?: string }).pagePath;
                    if (pagePath) {
                      if (typeof window !== "undefined") {
                        window.location.href = pagePath;
                      }
                      onClose();
                      return;
                    }

                    // Обробка модальних вікон
                    if (item.isModal) {
                      if (item.endpoint === "modal:webhooks" && setIsWebhooksModalOpen) {
                        setIsWebhooksModalOpen(true);
                        onClose();
                        return;
                      }
                      if (item.endpoint === "modal:manychat-webhooks" && setIsManyChatWebhooksModalOpen) {
                        setIsManyChatWebhooksModalOpen(true);
                        onClose();
                        return;
                      }
                      if (item.endpoint === "modal:telegram-messages" && setIsTelegramMessagesModalOpen) {
                        setIsTelegramMessagesModalOpen(true);
                        onClose();
                        return;
                      }
                    }

                    // Обробка test-reminder з типом
                    if (item.isConfirmWithType) {
                      const type = confirm(item.confirm || "") ? 'repeat' : 'new';
                      handleEndpoint(
                        item.endpoint,
                        item.method,
                        undefined,
                        undefined,
                        { type }
                      );
                      return;
                    }

                    // Щоденний звіт: prompt login (кнопка #100)
                    if ((item as { isDailyReportLoginPrompt?: boolean }).isDailyReportLoginPrompt) {
                      const loginInput = prompt("Login користувача (наприклад vika):");
                      if (loginInput === null) return;
                      const login = loginInput.trim().toLowerCase();
                      if (!login) {
                        showCopyableAlert("Login обовʼязковий.");
                        return;
                      }
                      const parsed = parseDailyReportDayPromptInput(
                        prompt("День звіту (YYYY-MM-DD, Europe/Kyiv). Enter = сьогодні:"),
                      );
                      if (parsed === null) return;
                      if (parsed.error) {
                        showCopyableAlert(parsed.error);
                        return;
                      }
                      const requestBody: Record<string, unknown> = {
                        ...((item as { body?: Record<string, unknown> }).body || {}),
                        login,
                        ...(parsed.day ? { day: parsed.day } : {}),
                      };
                      handleEndpoint(
                        item.endpoint,
                        item.method,
                        undefined,
                        item.successMessage,
                        requestBody,
                        undefined,
                        true,
                      );
                      return;
                    }

                    // Щоденний звіт: prompt дати (кнопки #97–#98)
                    if ((item as { isDailyReportDayPrompt?: boolean }).isDailyReportDayPrompt) {
                      const parsed = parseDailyReportDayPromptInput(
                        prompt("День звіту (YYYY-MM-DD, Europe/Kyiv). Enter = сьогодні:"),
                      );
                      if (parsed === null) return;
                      if (parsed.error) {
                        showCopyableAlert(parsed.error);
                        return;
                      }
                      const itemBody = (item as { body?: Record<string, unknown> }).body || {};
                      const requestBody: Record<string, unknown> = {
                        ...itemBody,
                        ...(parsed.day ? { day: parsed.day } : {}),
                      };
                      if (itemBody.mode === "me") {
                        const chatInput = prompt(
                          "Chat ID (Enter = авто з підписників після /start):",
                        );
                        if (chatInput === null) return;
                        const chatTrimmed = chatInput.trim();
                        if (chatTrimmed) {
                          const chatId = Number(chatTrimmed);
                          if (!Number.isFinite(chatId) || chatId <= 0) {
                            showCopyableAlert("Невірний chat ID. Очікується число, наприклад 395536991.");
                            return;
                          }
                          requestBody.chatId = chatId;
                        }
                      }
                      const dayLabel = formatDailyReportDayLabel(parsed.day);
                      if (itemBody.mode === "all") {
                        if (
                          !confirm(
                            `Надіслати звіт за ${dayLabel} УСІМ підписникам @ZVITY_HoB_bot?`,
                          )
                        ) {
                          return;
                        }
                      }
                      handleEndpoint(
                        item.endpoint,
                        item.method,
                        undefined,
                        item.successMessage,
                        requestBody,
                        undefined,
                        true,
                      );
                      return;
                    }

                    // Обробка cleanup-altegio-generated / cleanup-test-clients з preview
                    if (item.isPreviewFirst) {
                      setIsSubmitting(true);
                      fetch(urlWithToken(item.endpoint))
                        .then(res => parseJsonOrText(res))
                        .then(previewData => {
                          if (previewData.ok) {
                            const isTestCleanup = Boolean(
                              (item as { isTestClientsCleanup?: boolean }).isTestClientsCleanup
                            );
                            const count = (previewData as { stats?: { toDelete?: number } }).stats?.toDelete ?? 0;
                            const skippedCount =
                              (previewData as { stats?: { skippedWithVisits?: number } }).stats
                                ?.skippedWithVisits ?? 0;
                            const previewClients = (previewData as { clients?: Array<{ name?: string; instagramUsername?: string }> }).clients || [];
                            const skippedClients = (previewData as {
                              skippedClients?: Array<{
                                name?: string;
                                instagramUsername?: string;
                                altegioClientId?: number | null;
                                visitSummary?: string | null;
                              }>;
                            }).skippedClients || [];

                            const formatSkippedLine = (c: {
                              name?: string;
                              instagramUsername?: string;
                              altegioClientId?: number | null;
                              visitSummary?: string | null;
                            }) => {
                              const altegio =
                                c.altegioClientId != null ? `Altegio ID ${c.altegioClientId}` : 'без Altegio ID';
                              const visits = c.visitSummary ? ` — ${c.visitSummary}` : '';
                              return `  • ${c.name || '—'} (@${c.instagramUsername || '—'}, ${altegio})${visits}`;
                            };

                            if (isTestCleanup && skippedCount > 0) {
                              const skippedList = skippedClients.map(formatSkippedLine).join('\n');
                              const skippedMore =
                                skippedClients.length < skippedCount
                                  ? `\n  … у відповіді API показано ${skippedClients.length} з ${skippedCount}`
                                  : '';
                              showCopyableAlert(
                                `⏭️ Пропущено ${skippedCount} тестових — є консультація або запис.\n\n` +
                                  `Спочатку видали ці візити в Altegio, потім #81 (синхронізація), знову #2:\n\n` +
                                  `${skippedList}${skippedMore}`
                              );
                            }

                            if (count === 0) {
                              if (isTestCleanup && skippedCount > 0) {
                                alert(
                                  'Немає клієнтів для видалення зараз.\n\nСписок пропущених — у попередньому вікні (можна скопіювати).'
                                );
                              } else {
                                alert('✅ Немає клієнтів для видалення');
                              }
                              setIsSubmitting(false);
                              return;
                            }

                            const previewList = previewClients
                              .slice(0, 12)
                              .map((c) => `  • ${c.name || '—'} (@${c.instagramUsername || '—'})`)
                              .join('\n');
                            const more =
                              previewClients.length > 12
                                ? `\n  … та ще ${previewClients.length - 12}`
                                : '';
                            const confirmMessage = isTestCleanup
                              ? `Знайдено ${count} тестових клієнтів БЕЗ консультації та запису.\n\n` +
                                (skippedCount > 0
                                  ? `Пропущено (є візити): ${skippedCount} — список у попередньому вікні.\n\n`
                                  : '') +
                                (previewList ? `Список до видалення:\n${previewList}${more}\n\n` : '') +
                                `⚠️ Усі ${count} карток будуть ВИДАЛЕНІ з Креско одразу.\n\nПродовжити?`
                              : `Знайдено ${count} клієнтів з Altegio, які мають згенерований Instagram username (починається з "altegio_").\n\nВидалити їх?`;
                            if (confirm(confirmMessage)) {
                              handleEndpoint(
                                item.endpoint,
                                "POST" as const,
                                undefined,
                                (item as { successMessage?: (data: unknown) => string }).successMessage
                              );
                            } else {
                              setIsSubmitting(false);
                            }
                          } else {
                            showCopyableAlert(`Помилка перегляду: ${previewData.error || 'Невідома помилка'}\n\n${JSON.stringify(previewData, null, 2)}`);
                            setIsSubmitting(false);
                          }
                        })
                        .catch(err => {
                          alert(`Помилка: ${err instanceof Error ? err.message : String(err)}`);
                          setIsSubmitting(false);
                        });
                      return;
                    }

                    // Обробка prompt
                    if (item.isPrompt && item.prompt) {
                      const input = prompt(item.prompt);
                      if (!input || !input.trim()) return;
                      
                      if (item.endpoint.includes('diagnose-client')) {
                        const isInstagram = input.startsWith('@') || input.includes('_') || /^[a-z0-9._]+$/i.test(input);
                        handleEndpoint(
                          item.endpoint,
                          item.method,
                          undefined,
                          undefined,
                          isInstagram
                            ? { instagramUsername: input.replace('@', '') }
                            : { fullName: input }
                        );
                      } else if (item.endpoint.includes('clear-deleted-visits-for-client')) {
                        const altegioId = parseInt(input.trim(), 10);
                        if (!Number.isFinite(altegioId)) {
                          showCopyableAlert('Введіть коректний Altegio Client ID (число).');
                          return;
                        }
                        handleEndpoint(
                          item.endpoint,
                          item.method,
                          undefined,
                          item.successMessage,
                          { altegioClientId: altegioId },
                          (data) => onClearVisitsSuccess?.(data),
                          true
                        );
                      } else if (item.endpoint.includes('sync-visit-history-from-api') && item.isPrompt) {
                        const altegioId = parseInt(input.trim(), 10);
                        if (!Number.isFinite(altegioId)) {
                          showCopyableAlert('Введіть коректний Altegio Client ID (число).');
                          return;
                        }
                        handleEndpoint(
                          `${item.endpoint}?altegioClientId=${altegioId}&delayMs=150`,
                          item.method,
                          undefined,
                          item.successMessage
                        );
                      } else if (item.endpoint.includes('reset-deleted-in-altegio-flag')) {
                        const altegioId = parseInt(input.trim(), 10);
                        if (!Number.isFinite(altegioId)) {
                          showCopyableAlert('Введіть коректний Altegio Client ID (число).');
                          return;
                        }
                        const typeInput = prompt('Що скинути?\n\n1 = тільки платний запис (Запис)\n2 = тільки консультацію\n3 = обидва\n\nВведіть номер (Enter = платний запис):', '1');
                        if (typeInput === null) return; // Користувач натиснув Скасувати
                        const typeMap: Record<string, 'paid' | 'consultation' | 'both'> = {
                          '1': 'paid',
                          '2': 'consultation',
                          '3': 'both',
                        };
                        const resetType = typeMap[(typeInput || '1').trim()] ?? 'paid';
                        handleEndpoint(
                          item.endpoint,
                          item.method,
                          undefined,
                          item.successMessage,
                          { altegioClientId: altegioId, type: resetType }
                        );
                      } else if (item.endpoint.includes('search-webhooks')) {
                        handleEndpoint(
                          `${item.endpoint}?instagram=${encodeURIComponent(input.trim().replace('@', ''))}`,
                          item.method
                        );
                      } else if (item.endpoint.includes('test-altegio-webhook')) {
                        const format = prompt('Виберіть формат custom_fields:\n1. array_title_value\n2. array_name_value\n3. object_keys\n4. object_camel\n5. object_spaces\n\nВведіть номер (1-5) або залиште порожнім:');
                        const formatMap: Record<string, string> = {
                          '1': 'array_title_value',
                          '2': 'array_name_value',
                          '3': 'object_keys',
                          '4': 'object_camel',
                          '5': 'object_spaces',
                        };
                        const customFieldsFormat = format && formatMap[format] ? formatMap[format] : 'array_title_value';
                        handleEndpoint(
                          item.endpoint,
                          item.method,
                          undefined,
                          undefined,
                          { clientId: input.trim(), customFieldsFormat }
                        );
                      } else if (item.endpoint.includes('check-client-state')) {
                        handleEndpoint(
                          `${item.endpoint}?altegioClientId=${encodeURIComponent(input.trim())}`,
                          item.method
                        );
                      } else if (item.endpoint.includes('sync-consultation-for-client')) {
                        const altegioId = parseInt(input.trim(), 10);
                        if (!Number.isFinite(altegioId)) {
                          showCopyableAlert('Введіть коректний Altegio Client ID (число).');
                          return;
                        }
                        handleEndpoint(
                          item.endpoint,
                          item.method,
                          undefined,
                          item.successMessage,
                          { altegioClientId: altegioId }
                        );
                      } else if (item.endpoint.includes('load-client-from-altegio')) {
                        const altegioId = parseInt(input.trim(), 10);
                        if (!Number.isFinite(altegioId)) {
                          showCopyableAlert('Введіть коректний Altegio Client ID (число).');
                          return;
                        }
                        handleEndpoint(
                          `${item.endpoint}?altegioClientId=${altegioId}`,
                          item.method,
                          undefined,
                          item.successMessage
                        );
                      } else if (item.endpoint.includes('debug-altegio-records')) {
                        const altegioId = parseInt(input.trim(), 10);
                        if (!Number.isFinite(altegioId)) {
                          showCopyableAlert('Введіть коректний Altegio Client ID (число).');
                          return;
                        }
                        handleEndpoint(
                          `${item.endpoint}?altegioClientId=${altegioId}`,
                          "GET" as const,
                          undefined,
                          item.successMessage
                        );
                      } else if (item.endpoint.includes('backfill-visit-breakdown') && item.isPrompt) {
                        handleEndpoint(
                          `${item.endpoint}?altegioClientId=${encodeURIComponent(input.trim())}`,
                          item.method,
                          undefined,
                          item.successMessage
                        );
                      } else if (item.endpoint.includes('test-start-command')) {
                        handleEndpoint(
                          `${item.endpoint}?username=${encodeURIComponent(input.trim())}`,
                          item.method
                        );
                      } else if (item.endpoint.includes('reports/daily-schedule')) {
                        handleEndpoint(
                          item.endpoint,
                          item.method,
                          undefined,
                          item.successMessage,
                          { time: input.trim() }
                        );
                      } else if (item.endpoint.includes('check-telegram-webhook') && item.method === 'POST') {
                        if (typeof window !== 'undefined') {
                          const currentUrl = window.location.origin;
                          const webhookUrl = `${currentUrl}/api/telegram/direct-reminders-webhook`;
                          handleEndpoint(
                            item.endpoint,
                            item.method,
                            item.confirm,
                            item.successMessage,
                            { url: webhookUrl }
                          );
                        }
                      } else {
                        handleEndpoint(
                          item.endpoint,
                          item.method,
                          undefined,
                          undefined,
                          { client_id: input.trim() }
                        );
                      }
                    } else if ((item as { isAltegioApiReconcile?: boolean }).isAltegioApiReconcile) {
                      handleAltegioApiReconcileAllBatches(item.endpoint, item.method, item.confirm);
                    } else if ((item as { isVisitHistoryBulkAll?: boolean }).isVisitHistoryBulkAll) {
                      handleVisitHistorySyncAllBatches(item.endpoint, item.confirm);
                    } else if ((item as { isBackfillInstagramBulkAll?: boolean }).isBackfillInstagramBulkAll) {
                      handleBackfillInstagramFromAltegioAllBatches(item.endpoint, item.confirm);
                    } else if ((item as { isRecoverInstagramBulkAll?: boolean }).isRecoverInstagramBulkAll) {
                      handleRecoverInstagramFromMessagesAllBatches(item.endpoint, item.confirm);
                    } else if ((item as { isCleanupTechnicalInstagramBulkAll?: boolean }).isCleanupTechnicalInstagramBulkAll) {
                      handleCleanupTechnicalInstagramAllBatches(item.endpoint, item.confirm);
                    } else if (
                      (item as { isExportInstagramBulkAll?: boolean }).isExportInstagramBulkAll ||
                      item.endpoint.includes('export-instagram-to-altegio')
                    ) {
                      handleExportInstagramToAltegioAllBatches(item.endpoint, item.confirm);
                    } else if (item.endpoint.includes('sync-altegio-bulk')) {
                      const skipInput = prompt('Skip? Altegio: 0,40,80… | «Новий» з Direct: 0,80,160…', '0');
                      const skipVal = typeof skipInput === 'string' && skipInput.trim() !== '' ? parseInt(skipInput.trim(), 10) : 0;
                      const skipNum = Number.isFinite(skipVal) && skipVal >= 0 ? skipVal : 0;
                      const modeInput = prompt('Тільки «Новий» з Direct (80 за раз)? 2=так, 1=ні (Altegio батч)', '2');
                      const fallbackOnly = modeInput === '2';
                      const incompleteInput = fallbackOnly ? prompt('Тільки з порожніми visits/lastVisitAt (пропущені)? 3=так, Enter=всі', '3') : null;
                      const syncIncompleteOnly = incompleteInput === '3';
                      handleEndpoint(
                        item.endpoint,
                        item.method,
                        item.confirm,
                        item.successMessage,
                        { max_clients: 40, skip: skipNum, fallbackNewOnly: fallbackOnly, syncIncompleteOnly }
                      );
                    } else {
                      handleEndpoint(
                        item.endpoint,
                        item.method,
                        item.confirm,
                        item.successMessage,
                        (item as any).body,
                        (item as { onSuccess?: (data: any) => void }).onSuccess
                      );
                    }
                  };

                  return (
                    <button
                      key={`${categoryIndex}-${itemIndex}`}
                      type="button"
                      className="flex flex-col items-center justify-center p-2 border border-blue-500 rounded-lg bg-white hover:bg-blue-50 transition-colors disabled:opacity-50 disabled:cursor-not-allowed min-h-[60px] relative"
                      onClick={handleClick}
                      disabled={isBusy}
                      title={item.confirm || item.prompt || item.label}
                    >
                      <div className="absolute top-1 left-1 text-[10px] text-gray-500 font-bold">{globalIndex}</div>
                      <div className="text-2xl mb-1">{item.icon}</div>
                      <div className="text-[10px] text-center text-blue-700 font-medium leading-tight px-1">
                        {item.label}
                      </div>
                    </button>
                  );
                })
            )}
          </div>
        </div>
        
        <div className="sticky bottom-0 bg-white border-t p-4 flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="btn btn-sm"
            disabled={isBusy}
          >
            Закрити
          </button>
        </div>
      </div>
    </div>
  );
}
