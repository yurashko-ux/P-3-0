// Дубль документів Каси Kresco в Altegio — механізм переходу.
// Працює лише в режимі «Kresco головний» (lib/kresco-mode). Доки режим «Altegio головний»,
// документи Kresco, як і раніше, лишаються лише в Kresco.
// Скасування документа працює в обох режимах: якщо документ уже має дубль в Altegio — дубль видаляється.

import { prisma } from "@/lib/prisma";
import { isKrescoMaster } from "@/lib/kresco-mode";
import {
  createAltegioFinanceOperation,
  createAltegioTransferOperation,
  deleteAltegioFinanceOperation,
  findAltegioExpenseIdByTitle,
} from "@/lib/altegio/finance-transactions-create";

/** Статті, куди йдуть документи зі статтею, якої в Altegio немає (назва статті — в коментарі). */
const FALLBACK_EXPENSE_TITLES = ["Інші витрати"];
const FALLBACK_INCOME_TITLES = ["Інші доходи", "Інший дохід"];

type MirrorDoc = {
  id: string;
  type: string;
  status: string;
  source: string;
  syncStatus: string;
  amountUah: number;
  currency: string;
  amountFx: number | null;
  counterCurrency: string | null;
  counterAmountFx: number | null;
  occurredAt: Date;
  accountId: number | null;
  accountTitle: string | null;
  counterAccountId: number | null;
  counterAccountTitle: string | null;
  purposeTitle: string | null;
  purposeExternalId: number | null;
  comment: string | null;
  altegioTransactionId: number | null;
  altegioCounterTransactionId: number | null;
};

const MIRROR_SELECT = {
  id: true,
  type: true,
  status: true,
  source: true,
  syncStatus: true,
  amountUah: true,
  currency: true,
  amountFx: true,
  counterCurrency: true,
  counterAmountFx: true,
  occurredAt: true,
  accountId: true,
  accountTitle: true,
  counterAccountId: true,
  counterAccountTitle: true,
  purposeTitle: true,
  purposeExternalId: true,
  comment: true,
  altegioTransactionId: true,
  altegioCounterTransactionId: true,
} as const;

function fxLabel(currency: string | null, amount: number | null): string | null {
  if (!amount || !(amount > 0)) return null;
  if (currency === "USD") return `${amount}$`;
  if (currency === "EUR") return `${amount}€`;
  return null;
}

/**
 * Коментар для Altegio. Сума валюти — першою («200$»): за нею Каса Kresco і зведення читають валютну касу.
 * Знаки валют з коментаря людини прибираємо, щоб вони не підмінили суму.
 */
export function buildAltegioComment(parts: {
  fx: string | null;
  articleNote: string | null;
  comment: string | null;
}): string | null {
  const userComment = String(parts.comment || "")
    .replace(/[$€єЄ]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  const text = [parts.fx, parts.articleNote, userComment || null, "Kresco"].filter(Boolean).join(" · ");
  return text.slice(0, 1000) || null;
}

/** Що саме піде в Altegio (без запиту) — для перевірки й логів. */
export async function planAltegioMirror(doc: MirrorDoc) {
  if (doc.type === "transfer") {
    return {
      kind: "transfer" as const,
      amount: doc.amountUah,
      sourceComment: buildAltegioComment({ fx: fxLabel(doc.currency, doc.amountFx), articleNote: null, comment: doc.comment }),
      targetComment: buildAltegioComment({
        fx: fxLabel(doc.counterCurrency, doc.counterAmountFx ?? (doc.counterCurrency === doc.currency ? doc.amountFx : null)),
        articleNote: null,
        comment: doc.comment,
      }),
    };
  }
  const direction: "in" | "out" = doc.type === "income" ? "in" : "out";
  let expenseId = doc.purposeExternalId && doc.purposeExternalId > 0 ? doc.purposeExternalId : null;
  let purposeTitle = doc.purposeTitle || "Стаття";
  let articleNote: string | null = null;
  if (!expenseId) {
    // Стаття створена лише в Kresco: в Altegio — «Інші витрати/доходи», назва статті в коментарі.
    const fallbackTitles = direction === "out" ? FALLBACK_EXPENSE_TITLES : FALLBACK_INCOME_TITLES;
    expenseId = await findAltegioExpenseIdByTitle(fallbackTitles);
    if (!expenseId) throw new Error(`В Altegio немає статті «${fallbackTitles[0]}» для статті Kresco «${purposeTitle}»`);
    articleNote = `Стаття Kresco: ${purposeTitle}`;
    purposeTitle = fallbackTitles[0];
  }
  return {
    kind: "single" as const,
    direction,
    expenseId,
    purposeTitle,
    amount: doc.amountUah,
    comment: buildAltegioComment({ fx: fxLabel(doc.currency, doc.amountFx), articleNote, comment: doc.comment }),
  };
}

/** Продублювати документ Kresco в Altegio. Без режиму «Kresco головний» нічого не робить (якщо не force). */
export async function mirrorFinanceDocumentToAltegio(
  documentId: string,
  opts: { force?: boolean } = {},
): Promise<{ mirrored: boolean; error?: string }> {
  if (!opts.force && !(await isKrescoMaster())) return { mirrored: false };

  const doc = (await prisma.financeDocument.findUnique({
    where: { id: documentId },
    select: MIRROR_SELECT,
  })) as MirrorDoc | null;
  if (!doc) throw new Error("Документ не знайдено");
  // Kresco — створені вручну; bank — документи зведення банку після перемикання (без операції Altegio).
  if (doc.source !== "kresco" && doc.source !== "bank") throw new Error("Дублюються лише документи, створені в Kresco");
  if (doc.status === "void") throw new Error("Документ скасовано");
  if (doc.altegioTransactionId) return { mirrored: true };
  // Рахунок лише в Kresco (немає номера Altegio) — в Altegio нема куди дублювати.
  if (!doc.accountId || (doc.type === "transfer" && !doc.counterAccountId)) {
    console.log(`[finance/documents-mirror] Документ ${doc.id}: рахунок лише в Kresco — в Altegio не дублюємо`);
    return { mirrored: false };
  }

  try {
    const plan = await planAltegioMirror(doc);
    if (plan.kind === "transfer") {
      if (!doc.counterAccountId) throw new Error("Немає рахунку призначення");
      const { source, target } = await createAltegioTransferOperation({
        sourceAccountId: doc.accountId,
        sourceAccountTitle: doc.accountTitle,
        targetAccountId: doc.counterAccountId,
        targetAccountTitle: doc.counterAccountTitle,
        amount: plan.amount,
        date: doc.occurredAt,
        sourceComment: plan.sourceComment,
        targetComment: plan.targetComment,
      });
      await prisma.financeDocument.update({
        where: { id: doc.id },
        data: {
          altegioTransactionId: source.altegioId,
          altegioCounterTransactionId: target.altegioId,
          syncStatus: "synced",
          syncError: null,
        },
      });
      console.log(`[finance/mirror] Переміщення ${doc.id} → Altegio #${source.altegioId}/#${target.altegioId}`);
    } else {
      const tx = await createAltegioFinanceOperation({
        accountId: doc.accountId,
        accountTitle: doc.accountTitle,
        expenseId: plan.expenseId,
        purposeTitle: plan.purposeTitle,
        direction: plan.direction,
        amount: plan.amount,
        date: doc.occurredAt,
        comment: plan.comment,
      });
      await prisma.financeDocument.update({
        where: { id: doc.id },
        data: { altegioTransactionId: tx.altegioId, syncStatus: "synced", syncError: null },
      });
      console.log(`[finance/mirror] ${doc.type} ${doc.id} → Altegio #${tx.altegioId} (${plan.purposeTitle})`);
    }
    return { mirrored: true };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[finance/mirror] Документ ${doc.id} не продубльовано в Altegio:`, message);
    await prisma.financeDocument.update({
      where: { id: doc.id },
      data: { syncStatus: "error", syncError: message.slice(0, 500) },
    });
    return { mirrored: false, error: message };
  }
}

/**
 * Скасувати документ Kresco. Дубль в Altegio (якщо є) видаляється; виплата ЗП, створена цим документом, теж скасовується.
 * Документи банку тут не скасовуються — вони живуть у зведенні.
 */
export async function voidFinanceDocument(documentId: string, actorName: string): Promise<void> {
  const doc = await prisma.financeDocument.findUnique({
    where: { id: documentId },
    select: { id: true, source: true, status: true, altegioTransactionId: true, altegioCounterTransactionId: true },
  });
  if (!doc) throw new Error("Документ не знайдено");
  if (doc.source !== "kresco") throw new Error("Скасувати можна лише документ, створений у Kresco");
  if (doc.status === "void") return;

  // Спершу Altegio: якщо видалити не вдалось, документ лишається, щоб не було розходження.
  for (const altegioId of [doc.altegioCounterTransactionId, doc.altegioTransactionId]) {
    if (altegioId && altegioId > 0) await deleteAltegioFinanceOperation(altegioId);
  }
  await prisma.financeDocument.update({
    where: { id: doc.id },
    data: { status: "void", syncError: `Скасовано: ${actorName}` },
  });
  await prisma.teamPayEntry.updateMany({
    where: { financeDocumentId: doc.id, ownsDocument: true, voidedAt: null },
    data: { voidedAt: new Date(), voidedByName: actorName },
  });
  console.log(`[finance/mirror] Документ ${doc.id} скасовано (${actorName})`);
}
