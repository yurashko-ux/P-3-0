// web/app/api/cron/sync-direct-altegio-metrics/route.ts
// Cron (кожні 6 год, з курсором у KV): синхронізація phone/visits/spent з Altegio API для всіх Direct клієнтів з altegioClientId

import { NextRequest, NextResponse } from 'next/server';
import { getAllDirectClients, saveDirectClient } from '@/lib/direct-store';
import { fetchAltegioClientMetrics } from '@/lib/altegio/metrics';
import { saveAltegioMetricsShadow } from '@/lib/direct-client-metrics';
import { kvRead, kvWrite } from '@/lib/kv';
import { getCronAuthVia, cronAuthDiagnostics, isAuthorizedCron } from '@/lib/cron-auth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

// Бюджет часу одного запуску (ліміт функції 300 с) і курсор у KV:
// кожен запуск продовжує з місця, де зупинився попередній (ротація по всіх клієнтах).
const TIME_BUDGET_MS = 240_000;
const CURSOR_KEY = 'direct:cron:sync-direct-altegio-metrics:cursor';

function okCron(req: NextRequest) {
  return isAuthorizedCron(req, { allowAdminCookie: true });
}

async function runSync(req: NextRequest) {
  
  if (!okCron(req)) {
    console.error('[cron/sync-direct-altegio-metrics] ❌ Доступ заборонено', cronAuthDiagnostics(req));
    return NextResponse.json({ ok: false, error: 'forbidden' }, { status: 403 });
  }

  // KV heartbeat: зберігаємо факт запуску крону для діагностики (без PII).
  // Якщо KV недоступний — просто пропускаємо.
  try {
    const via = getCronAuthVia(req, { allowAdminCookie: true }) || 'unknown';
    await kvWrite.setRaw(
      'direct:cron:sync-direct-altegio-metrics:lastRun',
      JSON.stringify({
        phase: 'start',
        via,
        startedAt: new Date().toISOString(),
        delayMs: req.nextUrl.searchParams.get('delayMs') || null,
        limit: req.nextUrl.searchParams.get('limit') || null,
      })
    );
  } catch {}

  const startedAt = Date.now();
  const delayMs = Math.max(0, Math.min(2000, Number(req.nextUrl.searchParams.get('delayMs') || '200') || 200));
  const limit = Math.max(0, Math.min(5000, Number(req.nextUrl.searchParams.get('limit') || '0') || 0));

  console.log('[cron/sync-direct-altegio-metrics] Старт', { delayMs, limit });

  const allClients = await getAllDirectClients();
  const allTargets = allClients
    .filter((c) => {
      const id = c.altegioClientId;
      const n = typeof id === 'number' ? id : typeof id === 'string' ? parseInt(id, 10) : NaN;
      return !Number.isNaN(n) && n > 0;
    })
    .sort((a, b) => String(a.id).localeCompare(String(b.id)));

  // Курсор: id останнього обробленого клієнта. Починаємо з наступного після нього.
  let cursorId = '';
  try {
    const rawCursor = await kvRead.getRaw(CURSOR_KEY);
    if (typeof rawCursor === 'string') cursorId = rawCursor.replace(/^"|"$/g, '');
  } catch {}
  const startIdx = cursorId ? allTargets.findIndex((c) => String(c.id) > cursorId) : 0;
  const targets = startIdx > 0 ? [...allTargets.slice(startIdx), ...allTargets.slice(0, startIdx)] : allTargets;
  let lastProcessedId = '';
  let stoppedByTimeBudget = false;
  

  // lastVisitAt більше не оновлюється кроном — тільки вебхук (attendance=1) та ручна синхронізація.

  let processed = 0;
  let updated = 0;
  let skippedNoAltegioId = allClients.length - targets.length;
  let skippedNoChange = 0;
  let fetchedNotFound = 0;
  let errors = 0;

  const samples: Array<{ directClientId: string; altegioClientId: number; action: string; changedKeys?: string[] }> = [];
  const errorDetails: Array<{ directClientId: string; altegioClientId: number; error: string }> = [];
  const skippedDetails: Array<{ directClientId: string; altegioClientId: number; reason: string; currentSpent?: number | null; nextSpent?: number | null; currentVisits?: number | null; nextVisits?: number | null }> = [];

  for (let i = 0; i < targets.length; i++) {
    const client = targets[i];
    if (!client.altegioClientId) continue;
    if (limit && processed >= limit) break;
    if (Date.now() - startedAt > TIME_BUDGET_MS) {
      stoppedByTimeBudget = true;
      break;
    }
    processed++;
    lastProcessedId = String(client.id);

    try {
      
      const res = await fetchAltegioClientMetrics({ altegioClientId: client.altegioClientId });
      
      
      if (res.ok === false) {
        const errText = res.error || 'unknown_error';
        if (errText.toLowerCase().includes('not found')) {
          fetchedNotFound++;
          continue;
        }
        throw new Error(errText);
      }

      const nextPhone = res.metrics.phone ? res.metrics.phone : null;
      const nextVisits = res.metrics.visits ?? null;
      const nextSpent = res.metrics.spent ?? null;

      
      // Нормалізуємо значення для порівняння (undefined -> null)
      const currentSpentNormalized = client.spent ?? null;
      const currentVisitsNormalized = client.visits ?? null;
      

      const updates: any = {};
      const changedKeys: string[] = [];

      // Значення Altegio лише для звірки: visits/spent рахує recompute-client-metrics.
      await saveAltegioMetricsShadow(client.id, nextVisits, nextSpent);

      // Телефон ведемо в Kresco: з Altegio беремо лише якщо в картці порожньо.
      if (nextPhone && !client.phone?.trim()) {
        updates.phone = nextPhone;
        changedKeys.push('phone');
      }

      // lastVisitAt: оновлюємо, якщо Altegio дав last_visit_date для цього altegioClientId.
      // Не “затираємо” на null, якщо ключ не знайдений (щоб не втрачати дані при часткових вибірках).
      if (changedKeys.length === 0) {
        
        
        // Зберігаємо деталі про пропущених клієнтів для response (тільки перші 50)
        if (skippedDetails.length < 50) {
          skippedDetails.push({
            directClientId: client.id,
            altegioClientId: client.altegioClientId,
            reason: 'no_changes',
            currentSpent: client.spent,
            nextSpent,
            currentVisits: client.visits,
            nextVisits,
          });
        }
        
        skippedNoChange++;
        continue;
      }

      const updatedClient = {
        ...client,
        ...updates,
        // НЕ рухаємо updatedAt (це технічний синк)
        updatedAt: client.updatedAt,
      };


      await saveDirectClient(
        updatedClient,
        'cron-sync-direct-altegio-metrics',
        { altegioClientId: client.altegioClientId, changedKeys },
        { touchUpdatedAt: false, skipAltegioMetricsSync: true }
      );
      

      updated++;
      if (samples.length < 20) {
        samples.push({
          directClientId: client.id,
          altegioClientId: client.altegioClientId,
          action: 'saved',
          changedKeys,
        });
      }
    } catch (err) {
      errors++;
      const msg = err instanceof Error ? err.message : String(err);
      errorDetails.push({ directClientId: client.id, altegioClientId: client.altegioClientId, error: msg });
      console.error('[cron/sync-direct-altegio-metrics] ❌ Помилка', {
        directClientId: client.id,
        altegioClientId: client.altegioClientId,
        error: msg,
      });
    } finally {
      if (delayMs && i < targets.length - 1) {
        await new Promise((r) => setTimeout(r, delayMs));
      }
    }
  }

  // Зберігаємо курсор; якщо пройшли всіх — починаємо наступного разу спочатку.
  try {
    const finishedFullCycle = !stoppedByTimeBudget && !(limit && processed >= limit);
    await kvWrite.setRaw(CURSOR_KEY, finishedFullCycle ? '' : lastProcessedId);
  } catch {}

  const ms = Date.now() - startedAt;
  console.log('[cron/sync-direct-altegio-metrics] ✅ Готово', {
    stoppedByTimeBudget,
    totalClients: allClients.length,
    targets: targets.length,
    processed,
    updated,
    skippedNoAltegioId,
    skippedNoChange,
    fetchedNotFound,
    errors,
    ms,
  });

  try {
    const via = getCronAuthVia(req, { allowAdminCookie: true }) || 'unknown';
    await kvWrite.setRaw(
      'direct:cron:sync-direct-altegio-metrics:lastRun',
      JSON.stringify({
        phase: 'done',
        via,
        finishedAt: new Date().toISOString(),
        stats: {
          totalClients: allClients.length,
          targets: targets.length,
          processed,
          updated,
          skippedNoAltegioId,
          skippedNoChange,
          fetchedNotFound,
          errors,
          ms,
        },
      })
    );
  } catch {}

  return NextResponse.json({
    ok: true,
    stats: {
      totalClients: allClients.length,
      targets: targets.length,
      processed,
      updated,
      skippedNoAltegioId,
      skippedNoChange,
      fetchedNotFound,
      errors,
      ms,
    },
    samples,
    errorDetails: errorDetails.slice(0, 30),
    timestamp: new Date().toISOString(),
  });
}

export async function GET(req: NextRequest) {
  return runSync(req);
}

export async function POST(req: NextRequest) {
  return runSync(req);
}
