// Поповнення завдатку з журналу: залишок веде реєстр Kresco, в Altegio — дубль, коли запис увімкнено.

import { prisma } from "@/lib/prisma";
import { listPaymentAccounts } from "@/lib/finance/own-accounts";
import { topUpClientDepositInAltegio } from "@/lib/altegio/deposit-topup-write";
import { appendDepositTopUp, ensureKrescoDepositAccount, listClientDepositOptions } from "@/lib/deposits/store";
import { isJournalAltegioWriteSkipped } from "@/lib/journal/altegio-write-gate";
import { isKrescoMaster } from "@/lib/kresco-mode";

function toMoney(n: number): number {
  return Math.round(n * 100) / 100;
}

function isDepositAccountTitle(title: string): boolean {
  const t = String(title || "").toLowerCase();
  return /депозит|deposit|рахунок клієнт|personal account|loyalty/.test(t);
}

export type DepositTopUpFromAppointmentInput = {
  appointmentId: string;
  /** Номер завдатку Altegio — для старих викликів; головний — depositAccountId */
  depositId?: number | null;
  /** Власний номер завдатку Kresco */
  depositAccountId?: string | null;
  amount: number;
  /** Номер рахунку Altegio — для старих викликів; головний — financeAccountId */
  accountId?: number;
  financeAccountId?: string | null;
  accountTitle?: string;
  comment?: string;
};

export async function topUpDepositFromAppointment(input: DepositTopUpFromAppointmentInput) {
  const appointment = await prisma.salonAppointment.findUnique({
    where: { id: input.appointmentId },
    include: {
      master: { select: { altegioStaffId: true } },
    },
  });
  if (!appointment) throw new Error("Запис не знайдено");
  if (appointment.status === "deleted") throw new Error("Запис видалено");

  // Після перемикання (Kresco головний) поповнення можливе і без номера клієнта Altegio — завдаток за карткою
  const krescoMaster = await isKrescoMaster();
  const clientId = Number(appointment.altegioClientId) || 0;
  if (!(clientId > 0) && !(krescoMaster && appointment.directClientId)) {
    throw new Error("Немає id клієнта Altegio — спочатку привʼяжіть клієнта до запису");
  }

  let ownDepositId = typeof input.depositAccountId === "string" ? input.depositAccountId.trim() : "";
  const amount = toMoney(Number(input.amount) || 0);
  const financeAccountId = typeof input.financeAccountId === "string" ? input.financeAccountId.trim() : "";
  if (!ownDepositId && !(Number(input.depositId) > 0)) {
    // Після перемикання: у клієнта ще немає завдатку — створюємо завдаток Kresco на картці
    const existing = await listClientDepositOptions({
      directClientId: appointment.directClientId,
      altegioClientId: clientId,
    });
    if (existing.length > 0) throw new Error("Оберіть завдаток");
    if (!(krescoMaster && appointment.directClientId)) {
      throw new Error("У клієнта немає завдатку в Altegio — до перемикання на Kresco створіть його в Altegio");
    }
    ownDepositId = (await ensureKrescoDepositAccount({ directClientId: appointment.directClientId })).id;
  }
  if (!(amount > 0)) throw new Error("Сума поповнення має бути більше 0");

  // Рахунок — власний id Kresco (головний) або номер Altegio (старі виклики)
  const accounts = await listPaymentAccounts();
  const account = financeAccountId
    ? accounts.find((a) => a.financeAccountId === financeAccountId)
    : accounts.find((a) => Number(a.id) === (Number(input.accountId) || 0));
  if (!financeAccountId && !(Number(input.accountId) > 0)) {
    throw new Error("Оберіть рахунок (Каса / ФОП), з якого поповнюєте");
  }
  const accountId = Number(account?.id) || 0;
  if (!account) throw new Error("Рахунок не знайдено");
  if (isDepositAccountTitle(account.title)) {
    throw new Error("Для поповнення оберіть касу/ФОП, а не особистий рахунок");
  }
  // Завдаток ведеться в грн: валютну касу (Долар / Євро) для поповнення не приймаємо
  if (/долар|usd|\$|dollar|євро|евро|euro|\beur\b|€/.test(String(account.title || "").toLowerCase())) {
    throw new Error("Для поповнення оберіть гривневу касу/ФОП (завдаток ведеться в грн)");
  }

  // Завдаток і його залишок — з реєстру Kresco.
  const options = await listClientDepositOptions({
    directClientId: appointment.directClientId,
    altegioClientId: clientId,
  });
  const deposit = ownDepositId
    ? options.find((d) => d.depositAccountId === ownDepositId)
    : options.find((d) => d.depositId === (Number(input.depositId) || 0));
  if (!deposit) throw new Error("Завдаток клієнта не знайдено в Kresco");
  // Номер Altegio — лише для дубля; 0 — завдаток лише в Kresco
  const depositId = deposit.depositId;
  if (deposit.blocked) throw new Error("Особистий рахунок заблоковано");

  const masterId =
    appointment.master?.altegioStaffId && appointment.master.altegioStaffId > 0
      ? appointment.master.altegioStaffId
      : appointment.altegioStaffId && appointment.altegioStaffId > 0
        ? appointment.altegioStaffId
        : null;

  // До перемикання — як зараз (змінна середовища). Після перемикання на Kresco поповнення дублюється в Altegio.
  const skipAltegio =
    (isJournalAltegioWriteSkipped() && !krescoMaster) || !(depositId > 0) || !(accountId > 0) || !(clientId > 0);
  if (!(depositId > 0) || !(accountId > 0)) {
    console.log(
      `[journal/deposit-topup] Завдаток чи рахунок лише в Kresco (deposit=${deposit.depositAccountId}, account=${account.financeAccountId}) — в Altegio не дублюємо`,
    );
  }
  const result = skipAltegio
    ? {
        documentId: null,
        depositTransactionId: null,
        paymentTransactionId: null,
        balanceAfter: null as number | null,
        raw: null,
      }
    : await topUpClientDepositInAltegio({
        clientId,
        depositId,
        amount,
        accountId,
        masterId,
        comment: input.comment || `Kresco каса ${appointment.kyivDay}`,
      });

  try {
    // Залишок після поповнення рахує реєстр Kresco, а не відповідь Altegio.
    const entry = await appendDepositTopUp({
      depositAccountId: deposit.depositAccountId,
      altegioClientId: clientId,
      altegioDepositId: depositId,
      amount,
      appointmentId: appointment.id,
      directClientId: appointment.directClientId,
      altegioDocumentId: result.documentId,
      altegioDepositTxId: result.depositTransactionId,
      altegioPaymentTxId: result.paymentTransactionId,
      incomeAccountId: accountId,
      incomeAccountTitle: account.title,
      kyivDay: appointment.kyivDay,
      comment: input.comment || `Поповнення з каси`,
      title: deposit.title,
    });
    result.balanceAfter = entry.balanceAfter;
  } catch (ledgerErr) {
    console.error(
      `[journal/deposit-topup] Ledger не записано${skipAltegio ? "" : " (Altegio уже поповнено)"}:`,
      ledgerErr instanceof Error ? ledgerErr.message : ledgerErr,
    );
    if (skipAltegio) throw ledgerErr;
  }

  // Оновлений список рахунків після поповнення — з реєстру.
  const clientDeposits = await listClientDepositOptions({
    directClientId: appointment.directClientId,
    altegioClientId: clientId,
  });

  console.log(
    `[journal/deposit-topup] appointment=${appointment.id} deposit=${depositId} +${amount} → balanceAfter=${result.balanceAfter ?? "—"}${skipAltegio ? " (лише Kresco)" : ""}`,
  );

  return {
    ...result,
    amount,
    accountId,
    accountTitle: input.accountTitle || account.title,
    depositTitle: deposit.title,
    clientDeposits,
  };
}
