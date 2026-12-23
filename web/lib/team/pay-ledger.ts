// Розрахунки із зарплати: скільки салон винен кожному працівнику.
// До виплати = залишок на старт + нараховано зі схем (чеки) + премії − утримання − виплати.
// Виплата — або новий документ розходу «Зарплата співробітникам» у Kresco,
// або прив'язка вже наявної виплати (документ банку чи фіноперація Altegio) до працівника.

import { prisma } from "@/lib/prisma";
import { kyivCalendarTodayYmd } from "@/lib/direct-kyiv-today";
import { buildPayrollMonth } from "@/lib/team/pay-accrual-month";
import { createFinanceDocument, listFinanceFormOptions } from "@/lib/finance/documents-kresco";

/** З цього дня ведемо розрахунки; борг на цей день вносимо записом «Залишок на старт». */
export const PAY_LEDGER_START_DAY = "2026-12-01";

/** Стаття витрат Altegio «Зарплата співробітникам». */
const SALARY_EXPENSE_EXTERNAL_ID = 3;

export type PayEntryKind = "opening" | "payout" | "bonus" | "deduction";
const KINDS: PayEntryKind[] = ["opening", "payout", "bonus", "deduction"];

export const PAY_ENTRY_KIND_LABEL: Record<PayEntryKind, string> = {
  opening: "Залишок на старт",
  payout: "Виплата",
  bonus: "Премія",
  deduction: "Утримання",
};

export type PayActor = { userId: string | null; name: string };

export type PayLedgerPerson = {
  id: string;
  name: string;
  opening: number;
  accrued: number;
  bonus: number;
  deduction: number;
  paid: number;
  balance: number;
};

export type PayLedgerEntry = {
  id: string;
  teamMemberId: string;
  personName: string;
  kind: PayEntryKind;
  amountUah: number;
  kyivDay: string;
  comment: string | null;
  accountTitle: string | null;
  source: "kresco" | "bank" | "altegio" | null;
  /** Виплату створено тут: скасування скасує й розхід Каси */
  ownsDocument: boolean;
  createdByName: string | null;
  createdAt: string;
};

export type UnassignedPayout = {
  /** doc:<id> або altegio:<id> */
  key: string;
  source: "kresco" | "bank" | "altegio";
  kyivDay: string;
  amountUah: number;
  accountTitle: string | null;
  comment: string | null;
};

export type PayLedger = {
  startDay: string;
  people: PayLedgerPerson[];
  entries: PayLedgerEntry[];
  unassigned: UnassignedPayout[];
  totals: Omit<PayLedgerPerson, "id" | "name">;
};

function money(n: number): number {
  return Math.round(n * 100) / 100;
}

function monthsBetween(fromDay: string, toDay: string): string[] {
  const out: string[] = [];
  let [y, m] = fromDay.slice(0, 7).split("-").map(Number);
  const [ty, tm] = toDay.slice(0, 7).split("-").map(Number);
  while (y < ty || (y === ty && m <= tm)) {
    out.push(`${y}-${String(m).padStart(2, "0")}`);
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
  }
  return out;
}

function cleanComment(text: string | null | undefined): string | null {
  const t = String(text || "").replace(/\s+/g, " ").trim();
  return t ? t.slice(0, 160) : null;
}

/** Виплати ЗП з початку розрахунків, ще не прив'язані до працівника. */
async function loadUnassignedPayouts(linkedDocIds: Set<string>, linkedTxIds: Set<string>): Promise<UnassignedPayout[]> {
  const [docs, txs] = await Promise.all([
    prisma.financeDocument.findMany({
      where: {
        type: "expense",
        status: { not: "void" },
        kyivDay: { gte: PAY_LEDGER_START_DAY },
        OR: [
          { purposeExternalId: SALARY_EXPENSE_EXTERNAL_ID },
          { purposeTitle: { contains: "арплат", mode: "insensitive" } },
        ],
      },
      select: {
        id: true,
        source: true,
        kyivDay: true,
        amountUah: true,
        accountTitle: true,
        comment: true,
        altegioTransactionId: true,
      },
      orderBy: { kyivDay: "asc" },
    }),
    prisma.altegioFinanceTransaction.findMany({
      where: {
        kyivDay: { gte: PAY_LEDGER_START_DAY },
        deletedInAltegio: false,
        amountKopiykas: { lt: 0 },
        OR: [
          { expenseId: SALARY_EXPENSE_EXTERNAL_ID },
          { categoryTitle: { contains: "salar", mode: "insensitive" } },
          { categoryTitle: { contains: "арплат", mode: "insensitive" } },
        ],
      },
      select: { id: true, altegioId: true, kyivDay: true, amountKopiykas: true, accountTitle: true, comment: true },
      orderBy: { kyivDay: "asc" },
    }),
  ]);

  // Документ банку вже має свою фіноперацію в Altegio — показуємо лише документ.
  const txIdsOfDocs = new Set(docs.map((d) => d.altegioTransactionId).filter((id): id is number => id != null));
  const out: UnassignedPayout[] = [];
  for (const doc of docs) {
    if (linkedDocIds.has(doc.id)) continue;
    out.push({
      key: `doc:${doc.id}`,
      source: doc.source === "kresco" ? "kresco" : "bank",
      kyivDay: doc.kyivDay,
      amountUah: money(doc.amountUah),
      accountTitle: doc.accountTitle,
      comment: cleanComment(doc.comment),
    });
  }
  for (const tx of txs) {
    if (linkedTxIds.has(tx.id) || txIdsOfDocs.has(tx.altegioId)) continue;
    out.push({
      key: `altegio:${tx.id}`,
      source: "altegio",
      kyivDay: tx.kyivDay,
      amountUah: money(Math.abs(Number(tx.amountKopiykas)) / 100),
      accountTitle: tx.accountTitle,
      comment: cleanComment(tx.comment),
    });
  }
  return out.sort((a, b) => a.kyivDay.localeCompare(b.kyivDay));
}

export async function buildPayLedger(): Promise<PayLedger> {
  const today = kyivCalendarTodayYmd();
  const months = monthsBetween(PAY_LEDGER_START_DAY, today);

  const [members, rows, ...payrolls] = await Promise.all([
    prisma.teamMember.findMany({
      where: { hiddenAt: null },
      orderBy: [{ order: "asc" }, { name: "asc" }],
      select: { id: true, name: true },
    }),
    prisma.teamPayEntry.findMany({
      where: { voidedAt: null, kyivDay: { gte: PAY_LEDGER_START_DAY } },
      orderBy: [{ kyivDay: "desc" }, { createdAt: "desc" }],
      include: {
        teamMember: { select: { name: true } },
      },
    }),
    ...months.map((month) => buildPayrollMonth(month)),
  ]);

  const accrued = new Map<string, number>();
  for (const payroll of payrolls) {
    for (const [personId, amount] of Object.entries(payroll.totals)) {
      accrued.set(personId, (accrued.get(personId) || 0) + (Number(amount) || 0));
    }
  }

  const docIds = rows.map((r) => r.financeDocumentId).filter((id): id is string => Boolean(id));
  const docSources = new Map(
    (
      await prisma.financeDocument.findMany({
        where: { id: { in: docIds } },
        select: { id: true, source: true },
      })
    ).map((d) => [d.id, d.source]),
  );

  const byPerson = new Map<string, PayLedgerPerson>();
  const ensure = (id: string, name: string) => {
    let person = byPerson.get(id);
    if (!person) {
      person = { id, name, opening: 0, accrued: 0, bonus: 0, deduction: 0, paid: 0, balance: 0 };
      byPerson.set(id, person);
    }
    return person;
  };
  for (const member of members) ensure(member.id, member.name);

  const entries: PayLedgerEntry[] = [];
  for (const row of rows) {
    const kind = (KINDS.includes(row.kind as PayEntryKind) ? row.kind : "payout") as PayEntryKind;
    const person = ensure(row.teamMemberId, row.teamMember.name);
    if (kind === "opening") person.opening += row.amountUah;
    else if (kind === "bonus") person.bonus += row.amountUah;
    else if (kind === "deduction") person.deduction += row.amountUah;
    else person.paid += row.amountUah;

    const docSource = row.financeDocumentId ? docSources.get(row.financeDocumentId) : null;
    entries.push({
      id: row.id,
      teamMemberId: row.teamMemberId,
      personName: row.teamMember.name,
      kind,
      amountUah: money(row.amountUah),
      kyivDay: row.kyivDay,
      comment: row.comment,
      accountTitle: row.accountTitle,
      source: row.altegioTransactionId
        ? "altegio"
        : docSource
          ? docSource === "kresco"
            ? "kresco"
            : "bank"
          : null,
      ownsDocument: row.ownsDocument,
      createdByName: row.createdByName,
      createdAt: row.createdAt.toISOString(),
    });
  }

  const totals = { opening: 0, accrued: 0, bonus: 0, deduction: 0, paid: 0, balance: 0 };
  const people = [...byPerson.values()].map((person) => {
    person.accrued = money(accrued.get(person.id) || 0);
    person.opening = money(person.opening);
    person.bonus = money(person.bonus);
    person.deduction = money(person.deduction);
    person.paid = money(person.paid);
    person.balance = money(person.opening + person.accrued + person.bonus - person.deduction - person.paid);
    totals.opening += person.opening;
    totals.accrued += person.accrued;
    totals.bonus += person.bonus;
    totals.deduction += person.deduction;
    totals.paid += person.paid;
    totals.balance += person.balance;
    return person;
  });
  for (const key of Object.keys(totals) as Array<keyof typeof totals>) totals[key] = money(totals[key]);

  const linkedDocIds = new Set(docIds);
  const linkedTxIds = new Set(rows.map((r) => r.altegioTransactionId).filter((id): id is string => Boolean(id)));
  const unassigned = await loadUnassignedPayouts(linkedDocIds, linkedTxIds);

  return { startDay: PAY_LEDGER_START_DAY, people, entries, unassigned, totals };
}

/** Рахунки для виплати — ті самі, що в документах Каси. */
export async function listPayoutAccounts(): Promise<
  Array<{ id: number | null; financeAccountId: string; title: string }>
> {
  const options = await listFinanceFormOptions();
  return options.accounts.map((a) => ({ id: a.id, financeAccountId: a.financeAccountId, title: a.title }));
}

async function salaryPurposeId(): Promise<string> {
  const options = await listFinanceFormOptions();
  const purpose =
    options.purposes.find((p) => p.externalId === SALARY_EXPENSE_EXTERNAL_ID && /зарплат/i.test(p.title)) ||
    options.purposes.find((p) => p.externalId === SALARY_EXPENSE_EXTERNAL_ID);
  if (!purpose) throw new Error("Статтю «Зарплата співробітникам» не знайдено");
  return purpose.id;
}

function parseAmount(value: unknown, allowNegative: boolean): number {
  const amount = money(Number(String(value ?? "").replace(",", ".").replace(/\s+/g, "")) || 0);
  if (allowNegative ? amount === 0 : !(amount > 0)) throw new Error("Вкажіть суму");
  return amount;
}

function parseDay(value: unknown): string {
  const day = String(value || "").trim() || kyivCalendarTodayYmd();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error("Дата у форматі РРРР-ММ-ДД");
  return day;
}

export async function createPayEntry(
  input: {
    teamMemberId: unknown;
    kind: unknown;
    amount: unknown;
    kyivDay?: unknown;
    comment?: unknown;
    accountId?: unknown;
    /** Власний рахунок Kresco (головний); accountId — номер Altegio для старих викликів */
    financeAccountId?: unknown;
  },
  actor: PayActor,
) {
  const kind = String(input.kind || "") as PayEntryKind;
  if (!KINDS.includes(kind)) throw new Error("Невідомий тип запису");
  const member = await prisma.teamMember.findUnique({
    where: { id: String(input.teamMemberId || "") },
    select: { id: true, name: true },
  });
  if (!member) throw new Error("Оберіть працівника");

  const amount = parseAmount(input.amount, kind === "opening");
  const kyivDay = kind === "opening" ? PAY_LEDGER_START_DAY : parseDay(input.kyivDay);
  if (kyivDay < PAY_LEDGER_START_DAY) throw new Error(`Розрахунки ведемо з ${PAY_LEDGER_START_DAY}`);
  const comment = cleanComment(input.comment as string);

  if (kind === "payout") {
    const accountId = Number(input.accountId) || 0;
    const financeAccountId = typeof input.financeAccountId === "string" ? input.financeAccountId.trim() : "";
    if (!financeAccountId && !(accountId > 0)) throw new Error("Оберіть рахунок, з якого виплата");
    // Розхід Каси з тією ж датою, що й виплата; час — полудень за Києвом.
    const doc = await createFinanceDocument({
      type: "expense",
      amount,
      accountId,
      financeAccountId: financeAccountId || null,
      purposeId: await salaryPurposeId(),
      occurredAt: new Date(`${kyivDay}T12:00:00+02:00`),
      comment: `ЗП: ${member.name}${comment ? `. ${comment}` : ""}`,
      createdBy: actor.name,
    });
    try {
      const entry = await prisma.teamPayEntry.create({
        data: {
          teamMemberId: member.id,
          kind,
          amountUah: doc.amountUah,
          kyivDay: doc.kyivDay,
          comment,
          financeDocumentId: doc.id,
          ownsDocument: true,
          accountTitle: doc.accountTitle,
          createdByUserId: actor.userId,
          createdByName: actor.name,
        },
      });
      console.log(`[team/pay-ledger] Виплата ${doc.amountUah} грн → ${member.name}, doc=${doc.id}, ${actor.name}`);
      return entry;
    } catch (err) {
      // Без запису розрахунків документ лишився б «нічиїм» — скасовуємо його.
      const { voidFinanceDocument } = await import("@/lib/finance/documents-altegio-mirror");
      await voidFinanceDocument(doc.id, actor.name).catch(() => undefined);
      throw err;
    }
  }

  if (kind === "opening") {
    // Один залишок на старт на людину: новий замінює попередній.
    await prisma.teamPayEntry.updateMany({
      where: { teamMemberId: member.id, kind: "opening", voidedAt: null },
      data: { voidedAt: new Date(), voidedByName: actor.name },
    });
  }

  const entry = await prisma.teamPayEntry.create({
    data: {
      teamMemberId: member.id,
      kind,
      amountUah: amount,
      kyivDay,
      comment,
      createdByUserId: actor.userId,
      createdByName: actor.name,
    },
  });
  console.log(`[team/pay-ledger] ${PAY_ENTRY_KIND_LABEL[kind]} ${amount} грн → ${member.name}, ${actor.name}`);
  return entry;
}

/** Прив'язати виплату, внесену в банку чи Altegio, до працівника. */
export async function linkPayout(input: { teamMemberId: unknown; key: unknown; comment?: unknown }, actor: PayActor) {
  const member = await prisma.teamMember.findUnique({
    where: { id: String(input.teamMemberId || "") },
    select: { id: true, name: true },
  });
  if (!member) throw new Error("Оберіть працівника");
  const [source, id] = String(input.key || "").split(":");
  const comment = cleanComment(input.comment as string);

  if (source === "doc") {
    const doc = await prisma.financeDocument.findUnique({
      where: { id },
      select: { id: true, type: true, status: true, amountUah: true, kyivDay: true, accountTitle: true },
    });
    if (!doc || doc.type !== "expense" || doc.status === "void") throw new Error("Документ не знайдено");
    if (doc.kyivDay < PAY_LEDGER_START_DAY) throw new Error(`Розрахунки ведемо з ${PAY_LEDGER_START_DAY}`);
    const entry = await prisma.teamPayEntry.create({
      data: {
        teamMemberId: member.id,
        kind: "payout",
        amountUah: money(doc.amountUah),
        kyivDay: doc.kyivDay,
        comment,
        financeDocumentId: doc.id,
        accountTitle: doc.accountTitle,
        createdByUserId: actor.userId,
        createdByName: actor.name,
      },
    });
    console.log(`[team/pay-ledger] Прив'язано документ ${doc.id} (${doc.amountUah} грн) → ${member.name}, ${actor.name}`);
    return entry;
  }

  if (source === "altegio") {
    const tx = await prisma.altegioFinanceTransaction.findUnique({
      where: { id },
      select: { id: true, kyivDay: true, amountKopiykas: true, accountTitle: true, deletedInAltegio: true },
    });
    if (!tx || tx.deletedInAltegio || !(Number(tx.amountKopiykas) < 0)) throw new Error("Фіноперацію не знайдено");
    if (tx.kyivDay < PAY_LEDGER_START_DAY) throw new Error(`Розрахунки ведемо з ${PAY_LEDGER_START_DAY}`);
    const amount = money(Math.abs(Number(tx.amountKopiykas)) / 100);
    const entry = await prisma.teamPayEntry.create({
      data: {
        teamMemberId: member.id,
        kind: "payout",
        amountUah: amount,
        kyivDay: tx.kyivDay,
        comment,
        altegioTransactionId: tx.id,
        accountTitle: tx.accountTitle,
        createdByUserId: actor.userId,
        createdByName: actor.name,
      },
    });
    console.log(`[team/pay-ledger] Прив'язано фіноперацію Altegio ${tx.id} (${amount} грн) → ${member.name}, ${actor.name}`);
    return entry;
  }

  throw new Error("Невідоме джерело виплати");
}

/** Скасувати запис. Виплату, створену тут, скасовує разом із документом Каси; прив'язку — просто знімає. */
export async function voidPayEntry(entryId: unknown, actor: PayActor) {
  const entry = await prisma.teamPayEntry.findUnique({ where: { id: String(entryId || "") } });
  if (!entry || entry.voidedAt) throw new Error("Запис не знайдено");

  if (entry.ownsDocument && entry.financeDocumentId) {
    // Скасовує розхід Каси (і його дубль в Altegio, якщо він є) разом із цим записом.
    const { voidFinanceDocument } = await import("@/lib/finance/documents-altegio-mirror");
    await voidFinanceDocument(entry.financeDocumentId, actor.name);
    await prisma.teamPayEntry.updateMany({
      where: { id: entry.id, voidedAt: null },
      data: { voidedAt: new Date(), voidedByName: actor.name },
    });
  } else {
    // Звільняємо документ чи фіноперацію, щоб їх можна було прив'язати знову.
    await prisma.teamPayEntry.update({
      where: { id: entry.id },
      data: {
        voidedAt: new Date(),
        voidedByName: actor.name,
        financeDocumentId: null,
        altegioTransactionId: null,
        comment: [entry.comment, entry.financeDocumentId ? `doc ${entry.financeDocumentId}` : null, entry.altegioTransactionId ? `altegio ${entry.altegioTransactionId}` : null]
          .filter(Boolean)
          .join(" · ")
          .slice(0, 300) || null,
      },
    });
  }
  console.log(`[team/pay-ledger] Скасовано ${entry.kind} ${entry.amountUah} грн (${entry.id}), ${actor.name}`);
}
