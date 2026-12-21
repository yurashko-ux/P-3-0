// web/lib/cron-auth.ts
// Спільна перевірка авторизації для cron-ендпоінтів.
//
// Vercel Cron НЕ надсилає заголовок `x-vercel-cron` — він надсилає
// `Authorization: Bearer <CRON_SECRET>` (якщо CRON_SECRET задано в env) та
// `user-agent: vercel-cron/1.0`. Тому основна перевірка — Bearer-токен.
// `x-vercel-cron: 1` лишаємо для зворотної сумісності; `?secret=` — для ручного запуску.
// Значення секрету/заголовків НІКОЛИ не логуємо.

import type { NextRequest } from 'next/server';
import { timingSafeEqual } from 'crypto';

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}

export type CronAuthVia = 'bearer' | 'x-vercel-cron' | 'secret-param' | 'admin-cookie' | null;

export function getCronAuthVia(req: NextRequest, opts: { allowAdminCookie?: boolean } = {}): CronAuthVia {
  const envSecret = process.env.CRON_SECRET || '';

  if (envSecret) {
    const auth = req.headers.get('authorization') || '';
    if (auth.startsWith('Bearer ') && safeEqual(auth.slice(7).trim(), envSecret)) return 'bearer';
  }

  if (req.headers.get('x-vercel-cron') === '1') return 'x-vercel-cron';

  if (envSecret) {
    const urlSecret = req.nextUrl.searchParams.get('secret') || '';
    if (urlSecret && safeEqual(urlSecret, envSecret)) return 'secret-param';
  }

  if (opts.allowAdminCookie) {
    const adminPass = process.env.ADMIN_PASS || '';
    const adminToken = req.cookies.get('admin_token')?.value || '';
    if (adminPass && adminToken && safeEqual(adminToken, adminPass)) return 'admin-cookie';
  }

  return null;
}

export function isAuthorizedCron(req: NextRequest, opts: { allowAdminCookie?: boolean } = {}): boolean {
  return getCronAuthVia(req, opts) !== null;
}

/** Безпечна діагностика (без значень секретів) — для логів при відмові. */
export function cronAuthDiagnostics(req: NextRequest) {
  return {
    hasCronSecretEnv: Boolean(process.env.CRON_SECRET),
    hasAuthorizationHeader: Boolean(req.headers.get('authorization')),
    isVercelCronUserAgent: (req.headers.get('user-agent') || '').startsWith('vercel-cron/'),
    hasXVercelCron: req.headers.get('x-vercel-cron') === '1',
    hasSecretParam: req.nextUrl.searchParams.has('secret'),
  };
}
