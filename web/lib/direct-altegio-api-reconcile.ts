// web/lib/direct-altegio-api-reconcile.ts
// Звірка карток Direct із записами Altegio, прочитаними НАПРЯМУ з API (без KV-логу вебхуків).
//
// Навіщо: 21.12.2026 о 19:00 UTC крони update-direct-states і sync-paid-service-dates отримали
// 10 000 застарілих вебхуків із KV і переписали частині клієнтів стан, майстрів, дати та відвідування.
// Тут для кожного клієнта беремо записи з API Altegio (джерело правди) і порівнюємо з карткою.
//
// Правила (з .cursorrules / «Стани Direct»):
// - Картка показує найближчий майбутній запис; якщо його немає — останній минулий.
// - Стан звіряємо лише для клієнтів, яким його змінив збій (INCIDENT_PREVIOUS_STATE):
//   консультація → consultation-booked / consultation (прийшла) / consultation-no-show;
//   платний запис → determineStateFromServices; записів в Altegio немає → стан до збою.
// - Майстер послуги — з платного запису; майстер консультації — з консультації
//   (адміністратор Вікторія Колачник на консультації — норма).
// - Ручні/життєві стани (inactive, binotel-lead, restored, all-good, too-expensive) не чіпаємо.
//
// Запити до БД на батч: 1 findMany + по 1 update лише для змінених клієнтів (+ для apply —
// self-heal дат/відвідувань, що робить свої запити, як і reconcile на сторінці Direct).

import { prisma } from '@/lib/prisma';
import {
  loadAltegioRecordGroupsForClient,
  reconcileDirectClientRecordsFromAltegio,
} from '@/lib/direct-reconcile-altegio-record-status';
import {
  filterRealConsultationRecordGroups,
  filterRealPaidRecordGroups,
  kyivDayFromISO,
  pickConsultStaffFromGroup,
  pickNonAdminStaffFromGroup,
  type RecordGroup,
} from '@/lib/altegio/records-grouping';
import { determineStateFromServices } from '@/lib/direct-state-helper';
import { logStateChange } from '@/lib/direct-state-log';
import { runWithAltegioDeadline } from '@/lib/altegio/client';

/** Клієнти, яких змінили крони 21.12.2026 о 19:00 UTC (зібрано з логів Vercel). */
export const INCIDENT_2026_12_21_CLIENT_IDS: string[] = [
  // cron/update-direct-states
  'direct_1784877547283_w4powbdh0', 'direct_1785314133522_g6j535iob', 'direct_1785598170995_6nr8pa8eo',
  'direct_1785927029299_yjwgd4vlh', 'direct_1786304668573_ic80gwimg', 'direct_1786356218995_cftpynh5i',
  'direct_1786438494303_f92pt7v25', 'direct_1786544028644_j9hn4npr5', 'direct_1786554464144_dktsnfmb5',
  'direct_1788434705038_q7ugzh2i0', 'direct_1788453547367_zs4fwqenc', 'direct_1789418834880_72pnpkpsn',
  'direct_1789550602819_bvezszh8m', 'direct_1789736338647_d3mn4lbdw', 'direct_1789909361056_mc9hyy0zl',
  'direct_1790067737232_aomxmmc17', 'direct_1790174153695_bxcio09dz', 'direct_1790241541417_gwuobkokq',
  'direct_1790276993099_z35blpd7a', 'direct_1790490377348_jhj9zvrii', 'direct_1790675229608_f358f3dk2',
  'direct_1790681108697_zlal5sk7x', 'direct_1790940326478_yto4ehwzh', 'direct_1791030011405_lk7cqvq2e',
  'direct_1791224637162_eea67wxjx', 'direct_1791275530192_hyfn6bnw6', 'direct_1791439033913_rr24jbe6f',
  'direct_1791651784871_5ydx9eu1c', 'direct_1791759076744_kekatl0m6', 'direct_1791960802961_f74l1qt0h',
  'direct_1791962651229_q93oav0is', 'direct_1792145692194_3dapbexjw', 'direct_1792354054388_g9f5yj8ry',
  'direct_1792414377586_fzfj4ekdc', 'direct_1792428000248_03kw09eyr', 'direct_1792573462399_dqe7nb9e6',
  'direct_1792576105946_etqygsod5', 'direct_1792670633131_5tr302wg9', 'direct_1792832111028_udrrxruni',
  'direct_1792871916069_of8vp4udq', 'direct_1793221444662_uox7ixsn6', 'direct_1793431914322_kmz348jt8',
  'direct_1793817069008_97br0gm1g', 'direct_1794049250888_gnhnupu2e', 'direct_1794049322192_kh1xrvnoh',
  'direct_1794063285593_2a7ecuiw1', 'direct_1794315941607_bou0w4kk5', 'direct_1794319675525_t11ks8voy',
  'direct_1794917356532_kddfp1w0j', 'direct_1794994562997_kmux8e83v', 'direct_1795266574848_lf3uhd3i0',
  'direct_1795273719292_qcbhvztkm', 'direct_1795518100293_wt0bqzbch', 'direct_1796031662012_z8nhtjbkv',
  'direct_1796056839405_07w3ss4wl', 'direct_1796148525115_g7epldzye', 'direct_1796840647831_qien1gdt8',
  'direct_1796913277581_w9kihjhe8', 'direct_1797148815104_ipdtzsm24', 'direct_1797235668995_11pa36cr2',
  'direct_1797623474456_ee8t9sjpv', 'direct_1797696565151_368whu0iw',
  // cron/sync-paid-service-dates (ті, кого немає вище)
  'direct_1788441623345_3jnwj6t1r', 'direct_1788446759098_pfxnww0mg', 'direct_1788514618602_8kj1i7tfs',
  'direct_1789555479280_ntklebazc', 'direct_1789659919132_20usu0nba', 'direct_1789997876710_umz26pusy',
  'direct_1790327603370_jok9o3krh', 'direct_1790490386578_13l7nbmf4', 'direct_1790943706186_oz7eut804',
  'direct_1790958718009_jl960kcax', 'direct_1791030054845_ei6ty4era', 'direct_1791374885652_pw39j9m7u',
  'direct_1791379796753_42v6skcwc', 'direct_1792494847177_jg2ew2r2z', 'direct_1792655956557_ihxxdwkw7',
  'direct_1792919552383_wpfojweud', 'direct_1792958563576_jjnvk8umx', 'direct_1794245152561_9gnm92kv7',
  'direct_1794313726871_2er718qms', 'direct_1795868822291_tpwh7jm8h', 'direct_1796738491633_bicehwe7m',
  'direct_1797010237902_50qyzmnyj', 'direct_1797078516259_ou3vinich', 'direct_1797189589021_j848vr73b',
  'direct_1797248192669_9e1z2g0iq', 'direct_1797407493804_mprebi4ds', 'direct_1797802005694_elpkxxigo',
];

/**
 * Стан ДО збою для клієнтів, яким крони 21.12 змінили state (з логів Vercel).
 * Стан звіряємо лише для них: ставимо стан за Altegio, а якщо записів в Altegio немає — повертаємо цей.
 * Іншим клієнтам state не чіпаємо (збій його не змінював).
 */
const INCIDENT_PREVIOUS_STATE: Record<string, string> = {
  direct_1785598170995_6nr8pa8eo: 'client', direct_1786356218995_cftpynh5i: 'client',
  direct_1786438494303_f92pt7v25: 'consultation', direct_1786554464144_dktsnfmb5: 'client',
  direct_1788434705038_q7ugzh2i0: 'client', direct_1789736338647_d3mn4lbdw: 'consultation-booked',
  direct_1790174153695_bxcio09dz: 'client', direct_1790241541417_gwuobkokq: 'client',
  direct_1790490377348_jhj9zvrii: 'hair-extension', direct_1790681108697_zlal5sk7x: 'other-services',
  direct_1791275530192_hyfn6bnw6: 'consultation', direct_1791651784871_5ydx9eu1c: 'client',
  direct_1791759076744_kekatl0m6: 'client', direct_1792428000248_03kw09eyr: 'message',
  direct_1792670633131_5tr302wg9: 'message', direct_1792832111028_udrrxruni: 'other-services',
  direct_1792871916069_of8vp4udq: 'hair-extension', direct_1794049250888_gnhnupu2e: 'other-services',
  direct_1794315941607_bou0w4kk5: 'other-services', direct_1794319675525_t11ks8voy: 'client',
  direct_1794917356532_kddfp1w0j: 'client', direct_1794994562997_kmux8e83v: 'client',
  direct_1796056839405_07w3ss4wl: 'message', direct_1796840647831_qien1gdt8: 'message',
  direct_1797623474456_ee8t9sjpv: 'consultation-booked', direct_1797696565151_368whu0iw: 'consultation-booked',
  direct_1797010237902_50qyzmnyj: 'client', direct_1797407493804_mprebi4ds: 'client',
  direct_1797802005694_elpkxxigo: 'client',
};

/** Стани, які ставлять вручну або життєвий цикл бази — звірка з записами їх не перезаписує. */
const PROTECTED_STATES = new Set(['inactive', 'binotel-lead', 'restored', 'all-good', 'too-expensive']);

const BATCH_TIME_BUDGET_MS = 200_000;
const PER_CLIENT_API_BUDGET_MS = 40_000;

type FieldDiff = { from: string | null; to: string | null };

export type AltegioApiReconcileRow = {
  id: string;
  altegioClientId: number | null;
  name: string;
  /** Запис, який показує картка (за правилом «найближчий майбутній, інакше останній минулий»). */
  cardRecord: { day: string; type: 'consultation' | 'paid'; attendance: string; master: string | null } | null;
  changes: Partial<Record<'state' | 'serviceMasterName' | 'consultationMasterName', FieldDiff>>;
  /** Довідково: дати в картці проти API (виправляє self-heal під час застосування). */
  dates: {
    consultation: FieldDiff;
    paid: FieldDiff;
  };
  skipped?: string;
  applied?: boolean;
  selfHeal?: Record<string, boolean>;
  error?: string;
};

function groupTime(g: RecordGroup): number {
  return new Date(g.datetime || g.kyivDay || 0).getTime();
}

/** Найближчий майбутній (від сьогодні за Києвом), інакше останній минулий. */
function pickCardGroup(groups: RecordGroup[], todayKyiv: string): RecordGroup | null {
  if (groups.length === 0) return null;
  const future = groups.filter((g) => (g.kyivDay || '') >= todayKyiv).sort((a, b) => groupTime(a) - groupTime(b));
  if (future.length > 0) return future[0];
  return [...groups].sort((a, b) => groupTime(b) - groupTime(a))[0];
}

function stateFromGroup(g: RecordGroup): string | null {
  if (g.groupType === 'consultation') {
    if (g.attendanceStatus === 'no-show') return 'consultation-no-show';
    if (g.attendanceStatus === 'arrived') return 'consultation';
    if (g.attendanceStatus === 'cancelled') return null; // скасована консультація — стан не виводимо
    return 'consultation-booked';
  }
  return determineStateFromServices(g.services) || 'other-services';
}

function masterFromGroup(g: RecordGroup | null): { staffName: string; staffId: number | null } | null {
  if (!g) return null;
  const picked = g.groupType === 'consultation' ? pickConsultStaffFromGroup(g) : pickNonAdminStaffFromGroup(g, 'latest');
  return picked?.staffName?.trim() ? { staffName: picked.staffName.trim(), staffId: picked.staffId ?? null } : null;
}

function dayOf(d: Date | string | null | undefined): string | null {
  if (!d) return null;
  const iso = d instanceof Date ? d.toISOString() : String(d);
  return Number.isNaN(new Date(iso).getTime()) ? null : kyivDayFromISO(new Date(iso).toISOString());
}

export async function reconcileClientsFromAltegioApi(
  clientIds: string[],
  opts: { apply: boolean; offset: number; limit: number }
): Promise<{
  total: number;
  offset: number;
  processed: number;
  nextOffset: number | null;
  rows: AltegioApiReconcileRow[];
}> {
  const total = clientIds.length;
  const slice = clientIds.slice(opts.offset, opts.offset + opts.limit);
  if (slice.length === 0) return { total, offset: opts.offset, processed: 0, nextOffset: null, rows: [] };

  const clients = await prisma.directClient.findMany({
    where: { id: { in: slice } },
    select: {
      id: true,
      altegioClientId: true,
      firstName: true,
      lastName: true,
      instagramUsername: true,
      state: true,
      serviceMasterName: true,
      consultationMasterName: true,
      consultationBookingDate: true,
      paidServiceDate: true,
    },
  });
  const byId = new Map(clients.map((c) => [c.id, c]));
  const todayKyiv = kyivDayFromISO(new Date().toISOString());
  const startedAt = Date.now();
  const rows: AltegioApiReconcileRow[] = [];
  let processed = 0;

  for (const id of slice) {
    if (Date.now() - startedAt > BATCH_TIME_BUDGET_MS - PER_CLIENT_API_BUDGET_MS) break;
    processed++;
    const c = byId.get(id);
    const emptyDates = { consultation: { from: null, to: null }, paid: { from: null, to: null } };
    if (!c) {
      rows.push({ id, altegioClientId: null, name: '', cardRecord: null, changes: {}, dates: emptyDates, skipped: 'клієнта немає в БД' });
      continue;
    }
    const name = [c.firstName, c.lastName].filter(Boolean).join(' ') || c.instagramUsername;
    const row: AltegioApiReconcileRow = {
      id,
      altegioClientId: c.altegioClientId,
      name,
      cardRecord: null,
      changes: {},
      dates: {
        consultation: { from: dayOf(c.consultationBookingDate), to: null },
        paid: { from: dayOf(c.paidServiceDate), to: null },
      },
    };
    rows.push(row);
    if (!c.altegioClientId) {
      row.skipped = 'немає Altegio ID';
      continue;
    }

    try {
      const { allGroups, dataSource, apiConfirmed } = await runWithAltegioDeadline(PER_CLIENT_API_BUDGET_MS, () =>
        loadAltegioRecordGroupsForClient(c.altegioClientId as number, { strategy: 'api-first' })
      );
      if (!apiConfirmed) {
        row.skipped = 'Altegio не відповів — пропущено';
        continue;
      }
      const groups = (dataSource === 'api' ? allGroups : []) as RecordGroup[];
      const consultGroups = filterRealConsultationRecordGroups(groups);
      const paidGroups = filterRealPaidRecordGroups(groups);
      const cardGroup = pickCardGroup([...consultGroups, ...paidGroups], todayKyiv);
      const cardConsult = pickCardGroup(consultGroups, todayKyiv);
      const cardPaid = pickCardGroup(paidGroups, todayKyiv);
      row.dates.consultation.to = cardConsult?.kyivDay || null;
      row.dates.paid.to = cardPaid?.kyivDay || null;

      const update: Record<string, unknown> = {};
      if (cardGroup) {
        row.cardRecord = {
          day: cardGroup.kyivDay,
          type: cardGroup.groupType,
          attendance: cardGroup.attendanceStatus,
          master: masterFromGroup(cardGroup)?.staffName ?? null,
        };
      } else {
        row.skipped = 'в Altegio немає консультацій чи платних записів';
      }

      // Стан — лише для клієнтів, яким його змінив збій: за Altegio, інакше — як було до збою.
      const previousState = INCIDENT_PREVIOUS_STATE[id];
      if (previousState && !PROTECTED_STATES.has(c.state || '')) {
        const expectedState = (cardGroup && stateFromGroup(cardGroup)) || previousState;
        if (expectedState !== c.state) {
          row.changes.state = { from: c.state, to: expectedState };
          update.state = expectedState;
        }
      }
      // Майстер послуги — лише з платного запису (для консультацій поле свідомо порожнє).
      const paidMaster = masterFromGroup(cardPaid);
      if (paidMaster && paidMaster.staffName !== (c.serviceMasterName || '').trim()) {
        row.changes.serviceMasterName = { from: c.serviceMasterName, to: paidMaster.staffName };
        update.serviceMasterName = paidMaster.staffName;
        update.serviceMasterAltegioStaffId = paidMaster.staffId;
      }
      const consultMaster = masterFromGroup(cardConsult);
      if (consultMaster && consultMaster.staffName !== (c.consultationMasterName || '').trim()) {
        row.changes.consultationMasterName = { from: c.consultationMasterName, to: consultMaster.staffName };
        update.consultationMasterName = consultMaster.staffName;
      }

      if (opts.apply) {
        if (Object.keys(update).length > 0) {
          await prisma.directClient.update({ where: { id }, data: update });
          if (update.state) {
            await logStateChange(id, String(update.state), c.state, 'altegio-api-reconcile-2026-12-21', {
              altegioClientId: c.altegioClientId,
              cardDay: cardGroup?.kyivDay ?? null,
            });
          }
        }
        // Дати, відвідування й суми — наявний self-heal з API (той самий, що на сторінці Direct).
        // Altegio відповів, тож записи, яких там немає, self-heal може очистити (allowClear).
        const heal = await runWithAltegioDeadline(PER_CLIENT_API_BUDGET_MS, () =>
          reconcileDirectClientRecordsFromAltegio(c.altegioClientId as number)
        );
        row.selfHeal = Object.fromEntries(Object.entries(heal).filter(([, v]) => v === true)) as Record<string, boolean>;
        row.applied = true;
      }
    } catch (err) {
      row.error = err instanceof Error ? err.message : String(err);
      console.warn('[direct-altegio-api-reconcile] Помилка клієнта', { id, altegioClientId: c.altegioClientId, error: row.error });
    }
  }

  const nextOffset = opts.offset + processed < total ? opts.offset + processed : null;
  console.log('[direct-altegio-api-reconcile] Батч завершено', {
    apply: opts.apply,
    offset: opts.offset,
    processed,
    total,
    withChanges: rows.filter((r) => Object.keys(r.changes).length > 0).length,
    errors: rows.filter((r) => r.error).length,
  });
  return { total, offset: opts.offset, processed, nextOffset, rows };
}
