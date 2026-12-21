// Звірка карток Direct із записами Altegio (напряму з API) для клієнтів, зачеплених
// інцидентом 21.12.2026 (крони переписали їх застарілими вебхуками з KV).
// GET — сухий прогін (нічого не записує). POST — застосування.
// Батчами: ?offset=N (відповідь містить nextOffset). Кнопки №110 / №111 в AdminToolsModal.

import { NextRequest, NextResponse } from 'next/server';
import { isDirectAdminAuthorizedAsync } from '@/lib/direct-admin-auth';
import {
  INCIDENT_2026_12_21_CLIENT_IDS,
  reconcileClientsFromAltegioApi,
} from '@/lib/direct-altegio-api-reconcile';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 300;

const BATCH_LIMIT = 15;

async function handle(req: NextRequest, apply: boolean) {
  if (!(await isDirectAdminAuthorizedAsync(req))) {
    return NextResponse.json({ ok: false, error: 'Unauthorized' }, { status: 401 });
  }
  const offset = Math.max(0, parseInt(req.nextUrl.searchParams.get('offset') || '0', 10) || 0);
  try {
    const result = await reconcileClientsFromAltegioApi(INCIDENT_2026_12_21_CLIENT_IDS, {
      apply,
      offset,
      limit: BATCH_LIMIT,
    });
    return NextResponse.json({ ok: true, apply, ...result });
  } catch (err) {
    console.error('[api/admin/direct/reconcile-from-altegio-api] Помилка:', err);
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : 'Помилка звірки з Altegio' },
      { status: 500 }
    );
  }
}

export async function GET(req: NextRequest) {
  // Одноразове застосування без POST (для запуску через захищене посилання деплою):
  // лише з явним ?apply=confirm-2026-12-21. Будь-який інший GET — сухий прогін.
  const applyViaGet = req.nextUrl.searchParams.get('apply') === 'confirm-2026-12-21';
  return handle(req, applyViaGet);
}

export async function POST(req: NextRequest) {
  return handle(req, true);
}
