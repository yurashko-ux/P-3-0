// web/lib/altegio/client.ts
// Базовий HTTP-клієнт для Alteg.io API з retry логікою та rate limiting
// Детальні логи (URL, заголовки) виводяться тільки при DEBUG_ALTEGIO=1

import { AsyncLocalStorage } from "node:async_hooks";
import { altegioUrl, altegioHeaders, ALTEGIO_ENV } from "./env";

const DEBUG_ALTEGIO = process.env.DEBUG_ALTEGIO === '1' || process.env.DEBUG_ALTEGIO === 'true';

export type AltegioResponse<T = any> = {
  success?: boolean;
  data?: T;
  meta?: any;
  error?: string;
};

export class AltegioHttpError extends Error {
  readonly status: number;
  readonly responseBody: string;
  readonly retryAfter: string | null;
  readonly statusText: string;

  constructor(status: number, statusText: string, body: string, retryAfter: string | null) {
    const prefix = `Altegio ${status} ${statusText}`.trim();
    super(body ? `${prefix}: ${body}` : prefix);
    this.name = "AltegioHttpError";
    this.status = status;
    this.statusText = statusText;
    this.responseBody = body;
    this.retryAfter = retryAfter;
  }
}

/**
 * Розшифровка «fetch failed» / UND_ERR_* для логів і фінзвіту (Node/undici додає cause).
 */
export function formatAltegioNetworkFailure(err: unknown): string {
  if (err == null) {
    return "невідома помилка";
  }
  if (!(err instanceof Error)) {
    return String(err);
  }
  const chunks: string[] = [err.message || err.name];
  const cause = err.cause;
  if (cause instanceof Error) {
    chunks.push(`cause: ${cause.message}`);
  } else if (cause != null && typeof cause === "object" && "code" in cause) {
    chunks.push(`code: ${String((cause as { code?: unknown }).code)}`);
  }
  const errno = err as NodeJS.ErrnoException;
  if (typeof errno.code === "string" && errno.code) {
    chunks.push(`syscall: ${errno.code}`);
  }
  return chunks.filter(Boolean).join(" · ");
}

// ── Дедлайн і спільний rate-limit бар'єр ───────────────────────────────────
// Altegio на 429 просить чекати ~60 с. Раніше кожен паралельний запит окремо спав 60 с і
// повторював до 5 разів — функції з лімітом 300 с (deposit-tab-data, reconcile-visible-records,
// cron фінансів) так і вмирали по тайм-ауту. Тепер:
//  1) після 429 інші запити цього інстансу чекають той самий проміжок, а не б'ють API ще раз;
//  2) маршрут може задати дедлайн (runWithAltegioDeadline) — якщо очікування за нього вийде,
//     altegioFetch одразу кидає AltegioHttpError, і маршрут віддає часткову відповідь/помилку.
const altegioDeadlineStore = new AsyncLocalStorage<{ deadline: number }>();
let altegioRateLimitedUntil = 0;

/** Виконати fn з дедлайном для всіх викликів altegioFetch усередині (включно з вкладеними). */
export function runWithAltegioDeadline<T>(budgetMs: number, fn: () => Promise<T>): Promise<T> {
  const deadline = Date.now() + Math.max(0, budgetMs);
  const outer = altegioDeadlineStore.getStore();
  // Вкладений дедлайн не може бути пізнішим за зовнішній.
  return altegioDeadlineStore.run({ deadline: outer ? Math.min(outer.deadline, deadline) : deadline }, fn);
}

function altegioRemainingMs(): number {
  const store = altegioDeadlineStore.getStore();
  return store ? store.deadline - Date.now() : Infinity;
}

export function isAltegioDeadlineError(err: unknown): boolean {
  return err instanceof AltegioHttpError && err.statusText === "Deadline";
}

async function waitForAltegioRateLimit(path: string): Promise<void> {
  const waitMs = altegioRateLimitedUntil - Date.now();
  if (waitMs <= 0) return;
  if (waitMs > altegioRemainingMs() - 1000) {
    throw new AltegioHttpError(429, "Deadline", `rate limit ще ${Math.ceil(waitMs / 1000)} с, дедлайн запиту раніше (${path.slice(0, 60)})`, null);
  }
  await new Promise((resolve) => setTimeout(resolve, waitMs));
}

/**
 * Базовий клієнт для Alteg.io API з retry логікою та rate limiting
 * Rate limit: 200 запитів/хвилину або 5/секунду
 */
export async function altegioFetch<T = any>(
  path: string,
  options: RequestInit = {},
  retries = 5,
  delay = 350,
  timeoutMs = 45000,
  /** Для b2b-v2 (напр. /locations/.../products/...) передайте `altegioUrlV2` з `@/lib/altegio/env` */
  buildUrl: (p: string) => string = altegioUrl,
): Promise<T> {
  let url = buildUrl(path);

  if (DEBUG_ALTEGIO) {
    console.log(`[altegio/client] Initial URL: ${url}, path: ${path}`);
  }

  // Partner ID може передаватися як query параметр або окремий заголовок
  // Для публічних програм: якщо є PARTNER_TOKEN
  // Для непублічних програм: якщо є APPLICATION_ID або PARTNER_ID (ID філії)
  const hasPartnerToken = !!ALTEGIO_ENV.PARTNER_TOKEN;
  const applicationId = ALTEGIO_ENV.APPLICATION_ID || '';
  const partnerId = ALTEGIO_ENV.PARTNER_ID || applicationId || (hasPartnerToken ? ALTEGIO_ENV.PARTNER_TOKEN : '');

  // НЕ додаємо partner_id в query для endpoint'ів з company_id в URL
  // (бо company_id вже вказує на конкретну філію, і partner_id може конфліктувати)
  const hasCompanyIdInPath = /\/company\/\d+/.test(path);
  /** b2b-v2 locations: у шляху вже є location_id */
  const hasLocationsPath = /\/locations\/\d+/.test(path);
  /** deposits/chain: chain_id у шляху; partner_id у query ламає відповідь */
  const hasDepositsPath = /\/deposits\//.test(path);

  // Додаємо Partner ID як query параметр тільки якщо:
  // 1. Є Partner ID
  // 2. URL не містить partner_id вже
  // 3. URL не містить company_id в шляху (бо тоді company_id вже вказує на філію)
  if (
    partnerId &&
    !url.includes("partner_id=") &&
    !url.includes("partnerId=") &&
    !hasCompanyIdInPath &&
    !hasLocationsPath &&
    !hasDepositsPath
  ) {
    const separator = url.includes('?') ? '&' : '?';
    url = `${url}${separator}partner_id=${encodeURIComponent(partnerId)}`;
    if (DEBUG_ALTEGIO) console.log(`[altegio/client] Added partner_id to URL: ${url}`);
  } else if (DEBUG_ALTEGIO) {
    console.log(
      `[altegio/client] Skipped partner_id: company=${hasCompanyIdInPath}, locations=${hasLocationsPath}, deposits=${hasDepositsPath}, has_partner_qs=${url.includes("partner_id=")}`,
    );
  }

  const headers = altegioHeaders();
  // Важливо: наші заголовки (Accept, Authorization) мають пріоритет
  // options.headers може додати додаткові заголовки, але не перезаписувати обов'язкові
  // Accept: application/vnd.api.v2+json — використовується для v1 endpoints (GET /visits/{id}, GET /records).
  // Документація Altegio використовує цей заголовок у curl-прикладах, v1 API його підтримує.
  const finalHeaders = {
    ...headers,
    ...options.headers,
    // Гарантуємо, що Accept header завжди присутній
    Accept: headers.Accept || "application/vnd.api.v2+json",
    Authorization: headers.Authorization || headers.Authorization,
  };

  let lastError: AltegioHttpError | null = null;

  for (let attempt = 0; attempt <= retries; attempt++) {
    let timeoutId: ReturnType<typeof setTimeout> | null = null;
    let abortHandler: (() => void) | null = null;
    try {
      // Затримка між повторними спробами
      if (attempt > 0) {
        await new Promise(resolve => setTimeout(resolve, delay * attempt));
      }
      await waitForAltegioRateLimit(path);
      const remaining = altegioRemainingMs();
      if (remaining <= 500) {
        throw new AltegioHttpError(0, "Deadline", `дедлайн запиту вичерпано (${path.slice(0, 60)})`, null);
      }
      const effectiveTimeoutMs = Number.isFinite(remaining) ? Math.min(timeoutMs || remaining, remaining - 250) : timeoutMs;

      if (DEBUG_ALTEGIO) {
        console.log('[altegio/client] Making request:', {
          url,
          programType: hasPartnerToken ? 'Public (with Partner Token)' : 'Non-public (User Token only)',
          urlWithParams: url.includes('partner_id') ? '✅ Partner ID in URL' : '❌ No Partner ID in URL (OK for non-public)',
          headers: Object.keys(finalHeaders),
          acceptHeader: finalHeaders['Accept'] || '❌ MISSING!',
          hasAcceptHeader: !!finalHeaders['Accept'],
          hasPartnerToken,
          hasPartnerId: !!partnerId,
          partnerIdValue: partnerId ? partnerId.substring(0, 10) + '...' : 'not set (OK for non-public)',
          authorizationHeader: finalHeaders['Authorization']?.substring(0, 80) + '...',
          partnerIdHeaders: {
            'X-Partner-ID': finalHeaders['X-Partner-ID'],
            'Partner-ID': finalHeaders['Partner-ID'],
            'X-Partner-Id': finalHeaders['X-Partner-Id'],
            'X-PartnerId': finalHeaders['X-PartnerId'],
            'Authorization': finalHeaders['Authorization']?.includes('Partner') ? 'Contains Partner ID' : 'No Partner ID in Auth',
          },
        });
      }

      const controller = new AbortController();
      if (effectiveTimeoutMs > 0) {
        timeoutId = setTimeout(() => {
          controller.abort(new Error(`Altegio request timeout after ${effectiveTimeoutMs}ms`));
        }, effectiveTimeoutMs);
      }

      if (options.signal) {
        if (options.signal.aborted) {
          controller.abort(options.signal.reason);
        } else {
          abortHandler = () => controller.abort(options.signal?.reason);
          options.signal.addEventListener('abort', abortHandler, { once: true });
        }
      }

      const response = await fetch(url, {
        ...options,
        headers: finalHeaders,
        cache: 'no-store',
        signal: controller.signal,
      });

      // Обробка rate limiting (429 Too Many Requests)
      if (response.status === 429) {
        const retryAfter = response.headers.get('Retry-After');
        const parsedRetry = retryAfter ? parseInt(retryAfter, 10) * 1000 : NaN;
        const waitTime = Number.isFinite(parsedRetry) && parsedRetry > 0 ? parsedRetry : 5000;
        const firstToNotice = altegioRateLimitedUntil < Date.now();
        altegioRateLimitedUntil = Math.max(altegioRateLimitedUntil, Date.now() + waitTime);
        if (attempt >= retries || waitTime > altegioRemainingMs() - 1000) {
          throw new AltegioHttpError(
            429,
            attempt >= retries ? "Too Many Requests" : "Deadline",
            `rate limit Altegio (${Math.ceil(waitTime / 1000)} с)`,
            retryAfter,
          );
        }
        // Один рядок на інстанс замість рядка від кожного паралельного запиту.
        if (firstToNotice) console.warn(`[altegio] Rate limited, waiting ${waitTime}ms`);
        continue; // waitForAltegioRateLimit на наступній спробі дочекається бар'єру
      }

      if (!response.ok) {
        const body = await response.text().catch(() => '');
        lastError = new AltegioHttpError(
          response.status,
          response.statusText,
          body,
          response.headers.get('retry-after')
        );

        // Якщо помилка не 5xx або 429, не повторюємо
        if (response.status < 500 && response.status !== 429) {
          throw lastError;
        }

        // Для 5xx помилок повторюємо
        if (attempt < retries) {
          continue;
        }
        throw lastError;
      }

      // Успішна відповідь
      const json = await response.json().catch(() => ({}));
      return json as T;
    } catch (err) {
      const isAbortError =
        err instanceof Error &&
        (err.name === 'AbortError' || /timeout/i.test(err.message) || /aborted/i.test(err.message));

      if (isAbortError) {
        const timeoutError = new AltegioHttpError(0, 'Timeout', String(err instanceof Error ? err.message : err), null);
        if (attempt < retries) {
          lastError = timeoutError;
          continue;
        }
        throw timeoutError;
      }

      if (err instanceof AltegioHttpError) {
        lastError = err;
        if (err.statusText === "Deadline") throw err;
        if (attempt < retries && (err.status >= 500 || err.status === 429)) {
          continue;
        }
        throw err;
      }

      // Інші помилки (мережа, TLS, DNS — часто лише «fetch failed» без деталей у message)
      const netDetail = formatAltegioNetworkFailure(err);
      if (attempt < retries) {
        console.warn(
          `[altegio/client] Мережна спроба ${attempt + 1}/${retries + 1} для ${path.slice(0, 80)}…:`,
          netDetail,
        );
        lastError = new AltegioHttpError(0, 'Network Error', netDetail, null);
        continue;
      }
      throw new AltegioHttpError(0, 'Network Error', netDetail, null);
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
      if (options.signal && abortHandler) {
        options.signal.removeEventListener('abort', abortHandler);
      }
    }
  }

  throw lastError || new Error('Failed to fetch after retries');
}

