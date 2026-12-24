// web/app/admin/finance-report/page.tsx
import {
  fetchFinanceSummary,
  fetchGoodsSalesSummary,
  fetchExpensesSummary,
  fetchFinanceTransactionDetail,
  type AltegioFinanceTransaction,
  type FinanceSummary,
  type GoodsSalesSummary,
  type ExpensesSummary,
} from "@/lib/altegio";
import {
  getDepositsAttributedToMonth,
  type DepositAttributedItem,
} from "@/lib/altegio/deposit-attribution";
import { getEncashmentDeposits, isVisitMonthMode, type EncashmentDepositLine } from "@/lib/finance/encashment-deposits";
import { revenueWeightedUsdWorkingRate } from "@/lib/fx/monthly-rate";
import { fetchHairReceiptsForReport } from "@/lib/finance/hair-receipts";
import { getLeadsMonthStats, type LeadsMonthStats } from "@/lib/finance/leads-month-stats";
import { withFinanceReportArchive } from "@/lib/finance/report-archive";
import {
  fetchKrescoExpensesSummary,
  fetchKrescoFinanceSummary,
  fetchKrescoGoodsSummary,
} from "@/lib/finance/report-kresco";
import { EditCostButton } from "./_components/EditCostButton";
import { EditExpensesButton } from "./_components/EditExpensesButton";
import { EditExpenseField } from "./_components/EditExpenseField";
import { EditExchangeRateField } from "./_components/EditExchangeRateField";
import { EditNumberField } from "./_components/EditNumberField";
import { CollapsibleSection } from "./_components/CollapsibleSection";
import { CollapsibleGroup } from "./_components/CollapsibleGroup";
import { EditableCostCell } from "./_components/EditableCostCell";
import { EditCostIconButton } from "./_components/EditCostIconButton";
import { EncashmentPaymentsPanel } from "./_components/EncashmentPaymentsPanel";
import { EncashmentOwnerConfirmedPanel } from "./_components/EncashmentOwnerConfirmedPanel";
import {
  getPreviousMonth,
  getWarehouseBalanceForReportMonth,
  getWarehouseGoodsHairSplit,
  type WarehouseBalanceSource,
  type WarehouseGoodsHairSplit,
} from "@/lib/finance/warehouse-balance";
import {
  compareFinanceReportSnapshot,
  readFinanceReportSignature,
  type FinanceReportAuditChange,
  type FinanceReportSignature,
} from "@/lib/finance/report-signature";
import Link from "next/link";
import {
  fetchFinanceReportDiscountDetails,
  fetchFinanceReportDiscountTotal,
} from "@/lib/finance/finance-report-discounts";
import {
  buildFinanceExpenseBreakdowns,
  type FinanceExpenseBreakdownItem,
} from "@/lib/finance/expense-breakdown";
import { isHiddenExpenseRow, loadHiddenStaffIndex } from "@/lib/team/hidden-staff";
import {
  getEncashmentConfirmationSummary,
  type EncashmentConfirmationSummary,
} from "@/lib/finance/encashment-confirmation";
import { resolveCanRevokeEncashment } from "@/lib/finance/require-finance-report-access";
import {
  sumConfirmedEncashmentUah,
  formatEncashmentReceiptDisplayUah,
} from "@/lib/finance/encashment-receipt-totals";
import {
  encashmentOwnerParts,
  shouldIncludeFopOrekhovskaInEncashment,
} from "@/lib/finance/fop-orekhovska-payments";
import type { DiscountVisitDetail } from "@/lib/altegio/records";
import { buildAltegioClientsSearchUrl } from "@/app/admin/direct/_components/direct-client-table-activity";
import { getAuthContext, hasPermission } from "@/lib/auth-rbac";
import { unstable_noStore as noStore } from "next/cache";
import { cookies, headers } from "next/headers";

export const dynamic = "force-dynamic";

function formatDateISO(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function formatDateHuman(value: string | Date | number): string {
  // Завжди нормалізуємо в Date, навіть якщо вхід може бути number або іншим типом
  const d = new Date(value as any);
  return d.toLocaleDateString("uk-UA", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  });
}

function formatMoney(value: number): string {
  const rounded = Math.round(value);
  return new Intl.NumberFormat("uk-UA", {
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
    useGrouping: true,
  })
    .format(rounded)
    .replace(/[\u00A0\u202F]/g, " ");
}

function getAltegioClientUrl(client: Pick<DiscountVisitDetail, "clientId" | "clientName" | "clientLastName">): string | null {
  const clientName = String(client.clientName || client.clientLastName || "").trim();
  const query = clientName || (client.clientId ? String(client.clientId) : "");
  if (!query) return null;
  return buildAltegioClientsSearchUrl(query);
}

/** Знижки місяця: виручка Altegio і Kresco вже після знижок, тож у розходи вони не йдуть — лише інформація. */
function DiscountsGroup({ discountAmount, discountDetails }: { discountAmount: number; discountDetails: DiscountVisitDetail[] }) {
  const discountForAccountingTaxes = discountAmount || 0;
  const discountVisitDetails = Array.isArray(discountDetails) ? discountDetails : [];
  const discountDetailsTotal = discountVisitDetails.reduce((sum, row) => sum + (Number(row.discount) || 0), 0);
  const undistributedDiscount = Math.round((discountForAccountingTaxes - discountDetailsTotal) * 100) / 100;
  return (
    <CollapsibleGroup
      title="Знижки (сума вже врахована в обороті)"
      totalFormatted={formatMoney(discountForAccountingTaxes)}
      defaultCollapsed={true}
    >
      {discountForAccountingTaxes > 0 && (
        <div className="flex justify-between items-center bg-red-50 px-1 py-0.5 rounded">
          <span className="text-xs font-medium">Знижки</span>
          <span className="text-xs font-bold">
            {formatMoney(discountForAccountingTaxes)} грн.
          </span>
        </div>
      )}
      {discountVisitDetails.length > 0 && (
        <div className="rounded border border-red-100 bg-white px-1 py-1">
          <div className="mb-1 flex justify-between gap-2 text-[11px] text-gray-500">
            <span>Деталізація знижок по клієнтах і датах візитів</span>
            <span className="font-semibold text-gray-700">
              {discountVisitDetails.length} рядків · деталізовано {formatMoney(discountDetailsTotal)} з {formatMoney(discountForAccountingTaxes)} грн.
            </span>
          </div>
          <div className="space-y-0.5 pr-1">
            {discountVisitDetails.map((row, idx) => {
              const clientUrl = getAltegioClientUrl(row);
              const clientLabel = row.clientName || row.clientLastName;
              return (
                <div
                  key={`${row.visitId || row.recordId || idx}-${row.serviceTitle}-${row.discount}`}
                  className="grid grid-cols-[2rem_1.2fr_0.9fr_1.2fr_auto] items-start gap-2 rounded bg-red-50/60 px-1 py-0.5 text-[11px]"
                >
                  <span className="font-semibold text-gray-600">
                    {row.visitDate ? new Date(row.visitDate).getDate() : "-"}
                  </span>
                  {clientUrl ? (
                    <a
                      href={clientUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="font-medium text-blue-700 underline-offset-2 hover:underline"
                      title={`Відкрити клієнта в Altegio: ${clientLabel}`}
                    >
                      {clientLabel}
                    </a>
                  ) : (
                    <span className="font-medium text-gray-800">{clientLabel}</span>
                  )}
                  <span className="truncate text-gray-600" title={row.staffName || "без майстра"}>
                    {row.staffName || "без майстра"}
                  </span>
                  <span className="truncate text-gray-500" title={row.serviceTitle}>
                    {row.serviceTitle}
                  </span>
                  <span className="font-bold text-red-700">
                    {formatMoney(row.discount)} грн.
                  </span>
                </div>
              );
            })}
            {Math.abs(undistributedDiscount) >= 1 && (
              <div className="grid grid-cols-[2rem_1.2fr_0.9fr_1.2fr_auto] items-start gap-2 rounded bg-yellow-50 px-1 py-0.5 text-[11px]">
                <span className="font-semibold text-yellow-700">-</span>
                <span className="font-medium text-yellow-800">Нерозподілено</span>
                <span className="text-yellow-700">без майстра</span>
                <span className="text-yellow-700">
                  Z-звіт / товари / інші знижки без деталізації в records
                </span>
                <span className="font-bold text-yellow-800">
                  {formatMoney(undistributedDiscount)} грн.
                </span>
              </div>
            )}
          </div>
        </div>
      )}
      {discountForAccountingTaxes > 0 && discountVisitDetails.length === 0 && (
        <p className="rounded bg-yellow-50 px-1 py-0.5 text-[11px] text-yellow-700">
          Деталізація по візитах недоступна: сума знижок взята з агрегованого звіту Altegio.
        </p>
      )}
    </CollapsibleGroup>
  );
}

function getWarehouseBalanceSourceLabel(source: WarehouseBalanceSource): string {
  switch (source) {
    case "legacy_manual":
      return "ручний KV";
    case "manual_anchor_rollforward":
      return "KV попереднього місяця + підписана зміна";
    case "monthly_snapshot":
      return "snapshot Altegio";
    case "live_api":
      return "live Altegio";
    case "native_stock":
      return "склад Kresco";
    case "kresco_month_snapshot":
      return "знімок Kresco";
    case "missing":
    default:
      return "немає даних";
  }
}

/** Стаття «Термінал» (комісія за РКО) з byCategory Altegio. */
function getTerminalExpenseFromApi(expenses: ExpensesSummary | null | undefined): number {
  const bc = expenses?.byCategory;
  if (!bc) return 0;
  return bc["Термінал"] || bc["ТЕРМІНАЛ"] || bc["Terminal"] || 0;
}

/** Стаття «Miscellaneous expenses» з Altegio — у UI показуємо як «Інші витрати». */
function getHospodarskiMiscExpense(expenses: ExpensesSummary | null | undefined): number {
  return expenses?.byCategory?.["Miscellaneous expenses"] || 0;
}

function isEncashmentPurposeLabel(value: unknown): boolean {
  const normalized = String(value || "").trim().toLowerCase();
  if (!normalized) return false;
  return normalized.includes("інкасац") || normalized.includes("инкасац");
}

function normalizeAccountLabel(value: unknown): string {
  return String(value || "").trim().toLowerCase();
}

function isUsdAccountLabel(value: unknown): boolean {
  const normalized = normalizeAccountLabel(value);
  return normalized.includes("долар") || normalized.includes("dollar") || normalized.includes("usd") || normalized.includes("$");
}

function isEurAccountLabel(value: unknown): boolean {
  const normalized = normalizeAccountLabel(value);
  return normalized.includes("євро") || normalized.includes("евро") || normalized.includes("euro") || normalized.includes("eur") || normalized.includes("€");
}

function isCashAccountLabel(value: unknown): boolean {
  const normalized = normalizeAccountLabel(value);
  return normalized.includes("каса") || normalized.includes("cash");
}

function isFopAccountLabel(value: unknown): boolean {
  const normalized = normalizeAccountLabel(value);
  return normalized.includes("фоп") || normalized.includes("fop");
}

function parseLooseNumber(value: string): number | null {
  const normalized = value.replace(/\s+/g, "").replace(",", ".");
  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed : null;
}

function extractCurrencyAmountFromComment(comment: string, currency: "usd" | "eur"): number {
  const raw = String(comment || "").trim();
  if (!raw) return 0;

  const patterns =
    currency === "usd"
      ? [
          /\$\s*([0-9]+(?:[ \u00A0][0-9]{3})*(?:[.,][0-9]+)?)/i,
          /([0-9]+(?:[ \u00A0][0-9]{3})*(?:[.,][0-9]+)?)\s*\$/i,
          /\busd\b\s*([0-9]+(?:[ \u00A0][0-9]{3})*(?:[.,][0-9]+)?)/i,
          /([0-9]+(?:[ \u00A0][0-9]{3})*(?:[.,][0-9]+)?)\s*\busd\b/i,
        ]
      : [
          /€\s*([0-9]+(?:[ \u00A0][0-9]{3})*(?:[.,][0-9]+)?)/i,
          /([0-9]+(?:[ \u00A0][0-9]{3})*(?:[.,][0-9]+)?)\s*€/i,
          /([0-9]+(?:[ \u00A0][0-9]{3})*(?:[.,][0-9]+)?)\s*[єЄ]/i,
          /[єЄ]\s*([0-9]+(?:[ \u00A0][0-9]{3})*(?:[.,][0-9]+)?)/i,
          /\beur\b\s*([0-9]+(?:[ \u00A0][0-9]{3})*(?:[.,][0-9]+)?)/i,
          /([0-9]+(?:[ \u00A0][0-9]{3})*(?:[.,][0-9]+)?)\s*\beur\b/i,
          /\bєвро\b\s*([0-9]+(?:[ \u00A0][0-9]{3})*(?:[.,][0-9]+)?)/i,
          /([0-9]+(?:[ \u00A0][0-9]{3})*(?:[.,][0-9]+)?)\s*\bєвро\b/i,
          /\bевро\b\s*([0-9]+(?:[ \u00A0][0-9]{3})*(?:[.,][0-9]+)?)/i,
          /([0-9]+(?:[ \u00A0][0-9]{3})*(?:[.,][0-9]+)?)\s*\bевро\b/i,
        ];

  for (const pattern of patterns) {
    const match = raw.match(pattern);
    const parsed = match?.[1] ? parseLooseNumber(match[1]) : null;
    if (parsed != null && parsed > 0) return parsed;
  }

  return 0;
}

type EncashmentFactBreakdown = {
  cashUAH: number;
  fopUAH: number;
  usd: number;
  eur: number;
};

async function calculateEncashmentFactBreakdown(
  transactions: AltegioFinanceTransaction[],
): Promise<EncashmentFactBreakdown> {
  const breakdown: EncashmentFactBreakdown = {
    cashUAH: 0,
    fopUAH: 0,
    usd: 0,
    eur: 0,
  };

  for (const transaction of transactions) {
    const amountUAH = Math.abs(Number(transaction?.amount) || 0);
    const accountLabel =
      transaction?.account?.title ||
      transaction?.account?.name ||
      "";

    if (isCashAccountLabel(accountLabel)) {
      breakdown.cashUAH += amountUAH;
      continue;
    }

    if (isUsdAccountLabel(accountLabel)) {
      let comment = String(transaction?.comment || "").trim();
      let parsedAmount = extractCurrencyAmountFromComment(comment, "usd");
      if (parsedAmount <= 0 && typeof transaction?.id === "number") {
        try {
          const detail = await fetchFinanceTransactionDetail(transaction.id);
          comment = String(detail?.comment || "").trim();
          parsedAmount = extractCurrencyAmountFromComment(comment, "usd");
        } catch (err) {
          console.warn(
            `[finance-report] Не вдалося GET деталь транзакції ${transaction.id} (USD для інкасації):`,
            err instanceof Error ? err.message : err,
          );
        }
      }
      breakdown.usd += parsedAmount;
      continue;
    }

    if (isEurAccountLabel(accountLabel)) {
      let comment = String(transaction?.comment || "").trim();
      let parsedAmount = extractCurrencyAmountFromComment(comment, "eur");
      if (parsedAmount <= 0 && typeof transaction?.id === "number") {
        try {
          const detail = await fetchFinanceTransactionDetail(transaction.id);
          comment = String(detail?.comment || "").trim();
          parsedAmount = extractCurrencyAmountFromComment(comment, "eur");
        } catch (err) {
          console.warn(
            `[finance-report] Не вдалося GET деталь транзакції ${transaction.id} (EUR для інкасації):`,
            err instanceof Error ? err.message : err,
          );
        }
      }
      breakdown.eur += parsedAmount;
      continue;
    }

    if (isFopAccountLabel(accountLabel)) {
      breakdown.fopUAH += amountUAH;
    }
  }

  return breakdown;
}

type MonthOption = { month: number; label: string };

/**
 * Місяць фінзвіту за замовчуванням (Europe/Kyiv):
 * 1–15 число — минулий місяць, з 16-го — поточний.
 */
function getDefaultFinanceReportMonth(today: Date = new Date()): { year: number; month: number } {
  const kyivCalendarDay = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Kyiv",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(today);
  const [yearStr, monthStr, dayStr] = kyivCalendarDay.split("-");
  const year = Number(yearStr);
  const month = Number(monthStr);
  const day = Number(dayStr);

  if (day <= 15) {
    const previous = new Date(year, month - 1, 1);
    previous.setMonth(previous.getMonth() - 1);
    return { year: previous.getFullYear(), month: previous.getMonth() + 1 };
  }

  return { year, month };
}

function buildMonthOptions(today: Date): MonthOption[] {
  const options: MonthOption[] = [];
  const baseYear = today.getFullYear();

  const formatter = new Intl.DateTimeFormat("uk-UA", {
    month: "long",
  });

  for (let month = 1; month <= 12; month++) {
    const d = new Date(baseYear, month - 1, 1);
    const rawLabel = formatter.format(d);
    const label =
      rawLabel.charAt(0).toUpperCase() + rawLabel.slice(1);
    options.push({ month, label });
  }

  return options;
}

function monthRange(year: number, month: number): {
  from: string;
  to: string;
} {
  // UTC, щоб межі місяця не зсувались від часового поясу сервера
  const fromDate = new Date(Date.UTC(year, month - 1, 1));
  const toDate = new Date(Date.UTC(year, month, 0)); // останній день місяця
  return {
    from: formatDateISO(fromDate),
    to: formatDateISO(toDate),
  };
}

/**
 * Отримати значення ручного поля витрат з KV
 */
async function getManualExpenseField(
  year: number,
  month: number,
  fieldKey: string,
): Promise<number> {
  try {
    const kvModule = await import("@/lib/kv");
    const kvReadModule = kvModule.kvRead;
    if (kvReadModule && typeof kvReadModule.getRaw === "function") {
      const key = `finance:expenses:${fieldKey}:${year}:${month}`;
      const rawValue = await kvReadModule.getRaw(key);
      if (rawValue !== null && typeof rawValue === "string") {
        try {
          const parsed = JSON.parse(rawValue);
          const value = (parsed as any)?.value ?? parsed;
          const numValue = typeof value === "number" ? value : parseFloat(String(value));
          if (Number.isFinite(numValue) && numValue >= 0) {
            return numValue;
          }
        } catch {
          const numValue = parseFloat(rawValue);
          if (Number.isFinite(numValue) && numValue >= 0) {
            return numValue;
          }
        }
      }
    }
  } catch (err) {
    console.error(`[finance-report] Failed to read manual expense field ${fieldKey}:`, err);
  }
  return 0;
}

async function getSummaryForMonth(
  year: number,
  month: number,
  useKresco = false,
): Promise<{
  summary: FinanceSummary | null;
  goods: GoodsSalesSummary | null;
  expenses: ExpensesSummary | null;
  manualExpenses: number | null;
  manualFields: Record<string, number>; // Ручні поля витрат
  exchangeRate: number; // Курс долара
  exchangeRateSource: "manual" | "weighted" | "none"; // ручне поле або робочий курс, зважений на виручку днів
  leadsStats: LeadsMonthStats | null; // Ліди / консультації / нові клієнти з розділу «Ліди»
  hairReceiptsUah: number | null; // Прийомка волосся за місяць (Altegio, лише товари-волосся)
  warehouseBalance: number; // Баланс складу на останній день місяця
  previousMonthWarehouseBalance: number; // Баланс складу попереднього місяця для звірки руху
  warehouseBalanceDiff: number; // Різниця балансу складу між поточним та попереднім місяцем
  warehouseBalanceSource: WarehouseBalanceSource;
  /** Розбивка балансу складу: Товари / Волосся (null — немає складу волосся або знімка Kresco) */
  warehouseGoodsHairSplit: WarehouseGoodsHairSplit | null;
  /** Та сама розбивка за попередній місяць — для різниці по складах */
  previousWarehouseGoodsHairSplit: WarehouseGoodsHairSplit | null;
  hairPurchaseAmount: number; // Сума для закупівлі волосся з урахуванням різниці складу, округлена до більшого до 10000
  discountAmount: number; // Сума знижки Altegio за період — для інформації в блоці #1, оборот уже після знижок
  discountDetails: DiscountVisitDetail[]; // Деталізація знижок по клієнтах/датах візитів
  salaryBreakdown: FinanceExpenseBreakdownItem[]; // Деталізація ЗП по працівниках/мітках з фінансових транзакцій Altegio
  rentBreakdown: FinanceExpenseBreakdownItem[]; // Деталізація оренди з фінансових транзакцій або ручного fallback
  encashment: number; // Інкасація: Собівартість + Чистий прибуток власника + Оренда (до 11.2026) - Закуплений товар - Інвестиції + Оплачено власницею (ФОП Ореховська; до 10.2026 і з 11.2026) - Повернення + Завдатки
  encashmentFactAltegio: number; // Сума всіх фінансових операцій Altegio з призначенням "Інкасація" за період
  encashmentFactBreakdown: EncashmentFactBreakdown;
  fopOrekhovskaPayments: number; // Сума платежів з ФОП Ореховська (0 з 10.2026)
  ownerProfit: number; // Чистий прибуток власника (profit - management)
  deposits: number; // Завдатки місяця: отримані мінус уже списані в запис у цьому ж місяці
  depositDetails: DepositAttributedItem[];
  encashmentComponents: {
    cost: number; // Собівартість
    ownerProfit: number; // Чистий прибуток власника
    rent: number; // Оренда
    productPurchase: number; // Закуплений товар
    investments: number; // Інвестиції
    fopPayments: number; // Платежі з ФОП Ореховська (0 з 10.2026)
    returns: number; // Повернення
    deposits: number; // Завдатки в інкасації (getEncashmentDeposits)
  };
  encashmentDepositLines: EncashmentDepositLine[]; // Рядки розшифровки інкасації для завдатків
  reportSignature: FinanceReportSignature | null;
  reportAuditChanges: FinanceReportAuditChange[];
  encashmentConfirmationSummary: EncashmentConfirmationSummary;
  error: string | null;
}> {
  const { from, to } = monthRange(year, month);

  // Отримуємо ручні витрати з KV (старе поле для сумісності)
  let manualExpenses: number | null = null;
  try {
    const kvModule = await import("@/lib/kv");
    const kvReadModule = kvModule.kvRead;
    if (kvReadModule && typeof kvReadModule.getRaw === "function") {
      const expensesKey = `finance:expenses:${year}:${month}`;
      const rawValue = await kvReadModule.getRaw(expensesKey);
      if (rawValue !== null && typeof rawValue === "string") {
        try {
          const parsed = JSON.parse(rawValue);
          const value = (parsed as any)?.value ?? parsed;
          const numValue = typeof value === "number" ? value : parseFloat(String(value));
          if (Number.isFinite(numValue) && numValue >= 0) {
            manualExpenses = numValue;
          }
        } catch {
          const numValue = parseFloat(rawValue);
          if (Number.isFinite(numValue) && numValue >= 0) {
            manualExpenses = numValue;
          }
        }
      }
    }
  } catch (err) {
    console.error("[finance-report] Failed to read manual expenses:", err);
  }

  // Отримуємо всі ручні поля витрат паралельно, щоб KV-запити не блокували відкриття звіту по черзі.
  const fieldKeys = [
    "salary", // ЗП
    "rent", // Оренда
    "accounting", // Бухгалтерія
    "direct", // Дірект
    "taxes_extra", // Додаткові податки (якщо API не покриває всю суму)
    "acquiring", // Еквайринг
    "consultations_count", // Кількість Консультацій
    "new_paid_clients", // Нових платних клієнтів
  ];
  const manualFields = Object.fromEntries(
    await Promise.all(
      fieldKeys.map(async (fieldKey) => [
        fieldKey,
        await getManualExpenseField(year, month, fieldKey),
      ]),
    ),
  ) as Record<string, number>;

  // Отримуємо курс долара з KV
  let exchangeRate = 0;
  let exchangeRateSource: "manual" | "weighted" | "none" = "none";
  try {
    const kvModule = await import("@/lib/kv");
    const kvReadModule = kvModule.kvRead;
    if (kvReadModule && typeof kvReadModule.getRaw === "function") {
      const rateKey = `finance:exchange-rate:usd:${year}:${month}`;
      const rawValue = await kvReadModule.getRaw(rateKey);
      if (rawValue !== null && typeof rawValue === "string") {
        try {
          const parsed = JSON.parse(rawValue);
          const value = (parsed as any)?.value ?? parsed;
          const numValue = typeof value === "number" ? value : parseFloat(String(value));
          if (Number.isFinite(numValue) && numValue > 0) {
            exchangeRate = numValue;
          }
        } catch {
          const numValue = parseFloat(rawValue);
          if (Number.isFinite(numValue) && numValue > 0) {
            exchangeRate = numValue;
          }
        }
      }
    }
  } catch (err) {
    console.error("[finance-report] Failed to read exchange rate:", err);
  }
  if (exchangeRate > 0) exchangeRateSource = "manual";

  // Баланс складу Altegio: snapshot/live API рахує мінусові залишки як 0.
  // Поточний і попередній місяць незалежні, тому читаємо їх паралельно.
  const previousMonthData = getPreviousMonth(year, month);
  const [currentWarehouseBalanceData, previousWarehouseBalanceData] = await Promise.all([
    getWarehouseBalanceForReportMonth(year, month),
    getWarehouseBalanceForReportMonth(previousMonthData.year, previousMonthData.month),
  ]);
  const warehouseBalance = currentWarehouseBalanceData.balance;
  const warehouseBalanceSource = currentWarehouseBalanceData.source;
  const previousMonthBalance = previousWarehouseBalanceData.balance;
  
  // Розраховуємо різницю
  const warehouseBalanceDiff = warehouseBalance - previousMonthBalance;

  const [warehouseGoodsHairSplit, previousWarehouseGoodsHairSplit] = await Promise.all([
    getWarehouseGoodsHairSplit(year, month, warehouseBalance),
    getWarehouseGoodsHairSplit(previousMonthData.year, previousMonthData.month, previousMonthBalance),
  ]).catch((err) => {
    console.warn("[finance-report] Розбивка складу Товари/Волосся не вдалася:", err instanceof Error ? err.message : err);
    return [null, null] as const;
  });

  try {
    const financeFetchLabels = [
      "аналітика overall (/company/.../analytics/overall)",
      "продажі товарів (собівартість)",
      "витрати (finance_transactions та fallback)",
    ] as const;

    const summarySettled = await Promise.allSettled([
      useKresco
        ? fetchKrescoFinanceSummary(from, to)
        : withFinanceReportArchive(year, month, "summary", () =>
            fetchFinanceSummary({
              date_from: from,
              date_to: to,
            }),
          ),
    ]);

    const failures: string[] = [];
    if (summarySettled[0].status === "rejected") {
      const reason = summarySettled[0].reason;
      const msg = reason instanceof Error ? reason.message : String(reason);
      console.error(
        `[finance-report] Altegio блок «${financeFetchLabels[0]}» відхилено:`,
        reason,
      );
      failures.push(`${financeFetchLabels[0]}: ${msg}`);
    }

    if (failures.length > 0) {
      throw new Error(failures.join(" · "));
    }

    const summary = (summarySettled[0] as PromiseFulfilledResult<FinanceSummary>).value;

    // Курс: ручне поле має пріоритет, інакше — робочий курс днів, зважений на виручку
    if (!(exchangeRate > 0)) {
      const weightedRate = await revenueWeightedUsdWorkingRate(summary.incomeDaily, from, to).catch((err) => {
        console.warn("[finance-report] Не пораховано середньозважений курс:", err);
        return null;
      });
      if (weightedRate) {
        exchangeRate = weightedRate;
        exchangeRateSource = "weighted";
      }
    }

    const settled = await Promise.allSettled([
      useKresco
        ? fetchKrescoGoodsSummary(from, to)
        : withFinanceReportArchive(year, month, "goods", () =>
            fetchGoodsSalesSummary({
              date_from: from,
              date_to: to,
              salonGoodsRevenueUah: summary.totals?.goods,
              incomeGoodsStatsExtras: summary.incomeGoodsStatsExtras,
            }),
          ),
      useKresco
        ? fetchKrescoExpensesSummary(from, to)
        : withFinanceReportArchive(year, month, "expenses", () =>
            fetchExpensesSummary({
              date_from: from,
              date_to: to,
            }),
          ),
    ]);

    settled.forEach((result, i) => {
      if (result.status === "rejected") {
        const reason = result.reason;
        const msg = reason instanceof Error ? reason.message : String(reason);
        console.error(
          `[finance-report] Altegio блок «${financeFetchLabels[i + 1]}» відхилено:`,
          reason,
        );
        failures.push(`${financeFetchLabels[i + 1]}: ${msg}`);
      }
    });

    if (failures.length > 0) {
      throw new Error(failures.join(" · "));
    }

    const goods = (settled[0] as PromiseFulfilledResult<GoodsSalesSummary>).value;
    const expenses = (settled[1] as PromiseFulfilledResult<ExpensesSummary>).value;

    const encashmentFactAltegio = Array.isArray(expenses?.transactions)
      ? expenses.transactions
          .filter((transaction: any) => {
            const purposeTitle = transaction?.expense?.title || transaction?.expense?.name || transaction?.expense?.category || "";
            const comment = transaction?.comment || "";
            return isEncashmentPurposeLabel(purposeTitle) || isEncashmentPurposeLabel(comment);
          })
          .reduce((sum: number, transaction: any) => sum + Math.abs(Number(transaction?.amount) || 0), 0)
      : 0;
    const encashmentTransactions = Array.isArray(expenses?.transactions)
      ? expenses.transactions.filter((transaction: AltegioFinanceTransaction) => {
          const purposeTitle = transaction?.expense?.title || transaction?.expense?.name || transaction?.expense?.category || "";
          const comment = transaction?.comment || "";
          return isEncashmentPurposeLabel(purposeTitle) || isEncashmentPurposeLabel(comment);
        })
      : [];
    const encashmentFactBreakdown = await withFinanceReportArchive(year, month, "encashment", () =>
      calculateEncashmentFactBreakdown(encashmentTransactions),
    );
    
    // Закупівля волосся потрібна лише на суму фактичного зменшення складу.
    const rawHairPurchaseAmount = warehouseBalanceDiff < 0 ? Math.abs(warehouseBalanceDiff) : 0;
    const hairPurchaseAmount = rawHairPurchaseAmount > 0
      ? Math.ceil(rawHairPurchaseAmount / 10000) * 10000
      : 0;
    
    // Розраховуємо інкасацію: Собівартість + Чистий прибуток власника + Оренда - Закуплений товар - Інвестиції
    // (+ Платежі з ФОП Ореховська лише до 01.10.2026) - Повернення + Завдатки
    const cost = goods?.cost || 0;
    // Шукаємо "Закуплений товар" в різних варіантах назв
    const productPurchase = expenses?.byCategory["Product purchase"] || 
                            expenses?.byCategory["Закуплено товару"] || 
                            expenses?.byCategory["Закуплений товар"] || 
                            0;
    const investments = expenses?.byCategory["Інвестиції в салон"] || 
                       expenses?.byCategory["Инвестиции в салон"] || 
                       expenses?.byCategory["Інвестиції"] ||
                       0;
    const [discountAmount, discountDetails, depositsAttributed, leadsStats, hairReceiptsUah] = await Promise.all([
      withFinanceReportArchive(year, month, "discountTotal", () => fetchFinanceReportDiscountTotal(year, month)),
      withFinanceReportArchive(year, month, "discountDetails", () => fetchFinanceReportDiscountDetails(year, month)),
      withFinanceReportArchive(year, month, "deposits", () => getDepositsAttributedToMonth({ year, month })),
      getLeadsMonthStats(year, month),
      withFinanceReportArchive(year, month, "hairReceipts", () =>
        fetchHairReceiptsForReport({ date_from: from, date_to: to }),
      ).catch((err) => {
        console.warn("[finance-report] Не пораховано прийомку волосся:", err);
        return null;
      }),
    ]);
    const deposits = depositsAttributed.total;
    const depositDetails = depositsAttributed.items;
    const encashmentDeposits = await getEncashmentDeposits({
      year,
      month,
      attributed: depositsAttributed,
      loadAttributed: (y, m) =>
        withFinanceReportArchive(y, m, "deposits", () => getDepositsAttributedToMonth({ year: y, month: m })),
    });
    const management = expenses?.byCategory["Управління"] || expenses?.byCategory["Управление"] || 0;
    
    // Розраховуємо прибуток та чистий прибуток власника
    const services = summary?.totals.services || 0;
    const markup = summary && goods ? (summary.totals.goods - goods.cost) : 0;
    const totalIncome = services + markup;
    
    // Розраховуємо totalExpenses так само, як в UI компоненті, щоб ownerProfit збігався
    const salaryFromAPI = expenses?.byCategory["Зарплата співробітникам"] || expenses?.byCategory["Team salaries"] || 0;
    const rentFromAPI = expenses?.byCategory["Оренда"] || expenses?.byCategory["Rent"] || 0;
    const rentManual = manualFields.rent || 0;
    const rent = rentFromAPI > 0 ? rentFromAPI : rentManual;
    const cmmFromAPI = expenses?.byCategory["Маркетинг"] || expenses?.byCategory["Marketing"] || 0;
    const targetFromAPI = expenses?.byCategory["Таргет оплата роботи маркетологів"] || 0;
    const advertisingFromAPI = expenses?.byCategory["Реклама, Бюджет, ФБ"] || 0;
    const directFromAPI = expenses?.byCategory["Дірект"] || expenses?.byCategory["Direct"] || 0;
    const directManual = manualFields.direct || 0;
    const direct = directFromAPI > 0 ? directFromAPI : directManual;
    const taxesFromAPI = expenses?.byCategory["Податки та збори"] || expenses?.byCategory["Taxes and fees"] || 0;
    const taxesExtraManual = manualFields.taxes_extra || 0;
    const miscExpensesFromAPI = getHospodarskiMiscExpense(expenses);
    const deliveryFromAPI = expenses?.byCategory["Доставка товарів (Нова Пошта)"] || 
                           expenses?.byCategory["Доставка товарів (Каса Нова Пошта)"] ||
                           expenses?.byCategory["Доставка товарів"] ||
                           0;
    const consumablesFromAPI = expenses?.byCategory["Consumables purchase"] || expenses?.byCategory["Закупівля матеріалів"] || 0;
    const stationeryFromAPI = expenses?.byCategory["Канцелярські, миючі товари та засоби"] || 0;
    const salonCleaningFromAPI = expenses?.byCategory["Прибирання салону"] || 0;
    const productsForGuestsFromAPI = expenses?.byCategory["Продукти для гостей"] || 0;
    const hairSalesCommissionFromAPI = expenses?.byCategory["Комісійні % за продаж волосся"] || 0;
    const acquiringFromAPI = expenses?.byCategory["Комісія за еквайринг"] || expenses?.byCategory["Еквайринг"] || expenses?.byCategory["Acquiring"] || 0;
    const acquiringManual = manualFields.acquiring || 0;
    const acquiring = acquiringFromAPI > 0 ? acquiringFromAPI : acquiringManual;
    const terminalFromAPI = getTerminalExpenseFromApi(expenses);
    const utilitiesFromAPI = expenses?.byCategory["Інтернет, CRM і т д."] ||
                           expenses?.byCategory["Інтеренет, CRM, IP і т. д."] ||
                           expenses?.byCategory["Комунальні, Інтеренет, ІР і т. д."] || 
                           expenses?.byCategory["Комунальні, Інтеренет, IP і т. д."] ||
                           0;
    const repairFromAPI = expenses?.byCategory["Ремонт обладнання, інструментів"] || 0;
    const accountingFromAPI = expenses?.byCategory["Бухгалтерія"] || expenses?.byCategory["Accounting"] || 0;
    const accountingManual = manualFields.accounting || 0;
    const accounting = accountingFromAPI > 0 ? accountingFromAPI : accountingManual;
    
    const salary = salaryFromAPI;
    const marketingBaseTotal = cmmFromAPI + targetFromAPI + advertisingFromAPI + direct;
    const marketingTotal = marketingBaseTotal;
    const taxes = taxesFromAPI + taxesExtraManual;
    const otherExpensesTotal = miscExpensesFromAPI + deliveryFromAPI + consumablesFromAPI + stationeryFromAPI + salonCleaningFromAPI + productsForGuestsFromAPI + hairSalesCommissionFromAPI + acquiring + terminalFromAPI + utilitiesFromAPI + repairFromAPI;
    const accountingTaxesTotal = accounting + taxes; // знижки вже в обороті
    const expensesWithoutSalary = rent + marketingTotal + otherExpensesTotal + accountingTaxesTotal;
    const totalExpenses = salary + expensesWithoutSalary;
    const expenseBreakdowns = buildFinanceExpenseBreakdowns(expenses, {
      salary,
      rent,
      rentManual,
    });
    let salaryBreakdown = expenseBreakdowns.salaryBreakdown;
    const rentBreakdown = expenseBreakdowns.rentBreakdown;
    try {
      const hiddenStaff = await loadHiddenStaffIndex();
      salaryBreakdown = salaryBreakdown.filter((row) => !isHiddenExpenseRow(hiddenStaff, row));
    } catch (hideErr) {
      console.warn(
        "[finance-report] Не вдалося прибрати прихованих зі ЗП:",
        hideErr instanceof Error ? hideErr.message : hideErr,
      );
    }
    
    const profit = totalIncome - totalExpenses;
    const ownerProfit = profit - management;
    
    // З 11.2026 оренда й інші витрати власниці — одним рядком «Оплачено власницею» (рахунок «ФОП Ореховська»)
    const ownerParts = encashmentOwnerParts(expenses, rent, year, month);
    const fopOrekhovskaPayments = ownerParts.ownerPaid;
    if (fopOrekhovskaPayments > 0) {
      console.log(
        `[finance-report] ✅ ФОП Ореховська у інкасації (${year}-${month}): ${fopOrekhovskaPayments} грн.`,
      );
    }

    // Розраховуємо інкасацію за формулою:
    // Собівартість + Чистий прибуток власника + Оренда - Закуплений товар - Інвестиції
    // (+ Платежі з ФОП Ореховська лише до 01.10.2026) - Повернення + Завдатки
    // ВАЖЛИВО: Використовуємо той самий ownerProfit, який показується в UI (profit - management)

    // Знаходимо статтю "Повернення"
    const returns = expenses?.byCategory["Повернення"] || 
                   expenses?.byCategory["Returns"] ||
                   expenses?.byCategory["Return"] ||
                   0;
    
    const encashment = cost + ownerProfit + ownerParts.rentInEncashment - productPurchase - investments + fopOrekhovskaPayments - returns + encashmentDeposits.amount;
    
    // Логуємо для діагностики
    const productPurchaseValue = expenses?.byCategory["Product purchase"] || 
                                 expenses?.byCategory["Закуплено товару"] || 
                                 expenses?.byCategory["Закуплений товар"] || 
                                 0;
    const investmentsValue = expenses?.byCategory["Інвестиції в салон"] || 
                            expenses?.byCategory["Инвестиции в салон"] || 
                            expenses?.byCategory["Інвестиції"] ||
                            0;
    
    console.log(`[finance-report] 📊 Інкасація розрахунок:`, {
      cost,
      ownerProfit,
      rent,
      productPurchase,
      productPurchaseValue,
      investments,
      investmentsValue,
      discountAmount,
      fopOrekhovskaPayments,
      returns,
      deposits,
      totalExpenses,
      totalIncome,
      profit,
      management,
      encashment,
      accountingTaxesTotal,
      calculation: `${cost} + ${ownerProfit} + ${ownerParts.rentInEncashment} - ${productPurchase} - ${investments} + ${fopOrekhovskaPayments} - ${returns} + ${encashmentDeposits.amount}`,
      expected: cost + ownerProfit + ownerParts.rentInEncashment - productPurchase - investments + fopOrekhovskaPayments - returns + encashmentDeposits.amount,
      actual: encashment,
      // Додаткова діагностика для перевірки, що ownerProfit правильний
      ownerProfitCalculation: `${profit} - ${management} = ${ownerProfit}`,
      profitCalculation: `${totalIncome} - ${totalExpenses} = ${profit}`,
      allCategories: expenses?.byCategory ? Object.keys(expenses.byCategory).sort() : [],
      encashmentFactBreakdown,
      productPurchaseCategories: expenses?.byCategory ? Object.keys(expenses.byCategory).filter(k => 
        k.toLowerCase().includes("product") || k.toLowerCase().includes("закуп") || k.toLowerCase().includes("purchase")
      ) : [],
      investmentCategories: expenses?.byCategory ? Object.keys(expenses.byCategory).filter(k => 
        k.toLowerCase().includes("інвест") || k.toLowerCase().includes("инвест") || k.toLowerCase().includes("investment")
      ) : [],
      productPurchaseFromCategory: expenses?.byCategory ? {
        "Product purchase": expenses.byCategory["Product purchase"],
        "Закуплено товару": expenses.byCategory["Закуплено товару"],
        "Закуплений товар": expenses.byCategory["Закуплений товар"],
      } : {},
      investmentsFromCategory: expenses?.byCategory ? {
        "Інвестиції в салон": expenses.byCategory["Інвестиції в салон"],
        "Инвестиции в салон": expenses.byCategory["Инвестиции в салон"],
        "Інвестиції": expenses.byCategory["Інвестиції"],
      } : {},
      encashmentFactAltegio,
    });

    const reportSignature = await readFinanceReportSignature(year, month);
    const reportAuditChanges = compareFinanceReportSnapshot(reportSignature, expenses?.transactions);
    if (reportSignature) {
      console.log("[finance-report] Контроль підписаного звіту:", {
        year,
        month,
        signedAt: reportSignature.signedAt,
        snapshotTransactions: reportSignature.transactions.length,
        currentTransactions: Array.isArray(expenses?.transactions) ? expenses.transactions.length : 0,
        changes: reportAuditChanges.length,
      });
    }

    const encashmentConfirmationSummary = await getEncashmentConfirmationSummary(year, month);

    return { 
      summary, 
      goods, 
      expenses, 
      manualExpenses, 
      manualFields, 
      exchangeRate,
      exchangeRateSource,
      leadsStats,
      hairReceiptsUah,
      warehouseBalance,
      previousMonthWarehouseBalance: previousMonthBalance,
      warehouseBalanceDiff,
      warehouseBalanceSource,
      warehouseGoodsHairSplit,
      previousWarehouseGoodsHairSplit,
      hairPurchaseAmount,
      discountAmount,
      discountDetails,
      salaryBreakdown,
      rentBreakdown,
      encashment,
      encashmentFactAltegio,
      encashmentFactBreakdown,
      fopOrekhovskaPayments,
      ownerProfit,
      deposits,
      depositDetails,
      encashmentComponents: {
        cost,
        ownerProfit: ownerProfit, // Використовуємо той самий ownerProfit, що показується в UI
        rent,
        productPurchase,
        investments,
        fopPayments: fopOrekhovskaPayments,
        returns,
        deposits: encashmentDeposits.amount,
      },
      encashmentDepositLines: encashmentDeposits.lines,
      reportSignature,
      reportAuditChanges,
      encashmentConfirmationSummary,
      error: null 
    };
  } catch (e: any) {
    return {
      summary: null,
      goods: null,
      expenses: null,
      manualExpenses: null,
      manualFields: {},
      exchangeRate: 0,
      exchangeRateSource: "none" as const,
      leadsStats: null,
      hairReceiptsUah: null,
      warehouseBalance: 0,
      previousMonthWarehouseBalance: 0,
      warehouseBalanceDiff: 0,
      warehouseBalanceSource: "missing",
      warehouseGoodsHairSplit: null,
      previousWarehouseGoodsHairSplit: null,
      hairPurchaseAmount: 0,
      discountAmount: 0,
      discountDetails: [],
      salaryBreakdown: [],
      rentBreakdown: [],
      encashment: 0,
      encashmentFactAltegio: 0,
      encashmentFactBreakdown: {
        cashUAH: 0,
        fopUAH: 0,
        usd: 0,
        eur: 0,
      },
      fopOrekhovskaPayments: 0,
      ownerProfit: 0,
      deposits: 0,
      depositDetails: [],
      encashmentComponents: {
        cost: 0,
        ownerProfit: 0,
        rent: 0,
        productPurchase: 0,
        investments: 0,
        fopPayments: 0,
        returns: 0,
        deposits: 0,
      },
      encashmentDepositLines: [],
      reportSignature: null,
      reportAuditChanges: [],
      encashmentConfirmationSummary: await getEncashmentConfirmationSummary(year, month).catch(() => ({
        year,
        month,
        periodStatus: "open" as const,
        periodClosedAt: null,
        buckets: [],
        payments: [],
        ownerChatIdsConfigured: false,
        ownerSetupHint: null,
      })),
      error: String(e?.message || e),
    };
  }
}

export default async function FinanceReportPage({
  searchParams,
}: {
  searchParams?: { year?: string; month?: string; source?: string };
}) {
  // Вимкнути кешування для завжди свіжих даних
  noStore();

  const auth = await getAuthContext(
    new Request("https://p-3-0.local/admin/finance-report", {
      headers: { cookie: cookies().toString() },
    }),
  );
  if (auth?.type === "user" && !hasPermission(auth.permissions, "financeReportSection")) {
    return (
      <main className="mx-auto max-w-2xl px-4 py-10">
        <div className="rounded-2xl border border-red-200 bg-red-50 p-5 text-red-900">
          <h1 className="text-lg font-semibold">Немає доступу до фінансового звіту</h1>
          <p className="mt-2 text-sm">
            У вашій посаді вимкнений доступ до розділу &quot;Фінансовий звіт&quot;.
            Зверніться до адміністратора, щоб увімкнути це право.
          </p>
        </div>
      </main>
    );
  }
  
  const today = new Date();
  const defaultReportMonth = getDefaultFinanceReportMonth(today);

  // Основне джерело — Kresco (листопад 2026 зійшовся з Altegio); Altegio — за ?source=altegio
  const reportSource = searchParams?.source === "altegio" ? "altegio" : "kresco";
  const selectedYear = searchParams?.year
    ? Number(searchParams.year)
    : defaultReportMonth.year;
  const selectedMonth = searchParams?.month
    ? Number(searchParams.month)
    : defaultReportMonth.month;

  const monthOptions = buildMonthOptions(today);
  const currentYear = today.getFullYear();
  const yearOptions = [currentYear, currentYear - 1, currentYear - 2];

  const canRevokeEncashment = await resolveCanRevokeEncashment({
    host: headers().get("host") || "",
    cookieHeader: cookies().toString(),
    auth,
  });

  const {
    summary,
    goods,
    expenses,
    manualExpenses,
    manualFields,
    exchangeRate,
    exchangeRateSource,
    leadsStats,
    hairReceiptsUah,
    warehouseBalance,
    warehouseBalanceDiff,
    warehouseBalanceSource,
    warehouseGoodsHairSplit,
    previousWarehouseGoodsHairSplit,
    hairPurchaseAmount,
    discountAmount,
    discountDetails,
    salaryBreakdown,
    rentBreakdown,
    encashment,
    encashmentFactAltegio,
    encashmentFactBreakdown,
    fopOrekhovskaPayments,
    ownerProfit,
    encashmentComponents,
    encashmentDepositLines,
    deposits,
    depositDetails,
    encashmentConfirmationSummary,
    error,
  } = await getSummaryForMonth(
    selectedYear,
    selectedMonth,
    reportSource === "kresco",
  );

  const warehouseBalanceSourceLabel = getWarehouseBalanceSourceLabel(warehouseBalanceSource);

  // Оборот з 11.2026: лише продажі — послуги + товари. Завдаток — гроші наперед, а не продаж:
  // в оборот він потрапляє через оплачену ним послугу в місяці візиту.
  // До 11.2026 — оборот Altegio як є (з поповненнями завдатків).
  const turnoverTotal = summary
    ? isVisitMonthMode(selectedYear, selectedMonth)
      ? Math.round(((summary.totals.services || 0) + (summary.totals.goods || 0)) * 100) / 100
      : summary.totals.total
    : 0;

  // Дані для компактного дашборду (використовуємо ті ж формули, що й у секції "Прибуток")
  const servicesDashboard = summary?.totals.services || 0;
  const goodsRevenueDashboard = summary?.totals.goods || 0;
  const goodsCostDashboard = goods?.cost || 0;
  const hairGoodsCostDashboard = goods?.hairCost || 0;
  const goodsCostWithoutHairDashboard = Math.max(0, goodsCostDashboard - hairGoodsCostDashboard);
  const goodsCostSourceDashboard = goods?.costSource || "none";
  const totalIncomeDashboard = summary && goods
    ? goodsRevenueDashboard - goodsCostWithoutHairDashboard - hairGoodsCostDashboard
    : 0;
  /** Сумарний дохід = Послуги + Дохід (товар) */
  const combinedIncomeDashboard = servicesDashboard + totalIncomeDashboard;
  // Витрати (ідентично блоку "Прибуток")
  const salaryFromAPI_dashboard = expenses?.byCategory["Зарплата співробітникам"] || expenses?.byCategory["Team salaries"] || 0;
  const rentFromAPI_dashboard = expenses?.byCategory["Оренда"] || expenses?.byCategory["Rent"] || 0;
  const rentManual_dashboard = manualFields.rent || 0;
  const rent_dashboard = rentFromAPI_dashboard > 0 ? rentFromAPI_dashboard : rentManual_dashboard;
  const accountingFromAPI_dashboard = expenses?.byCategory["Бухгалтерія"] || expenses?.byCategory["Accounting"] || 0;
  const accountingManual_dashboard = manualFields.accounting || 0;
  const accounting_dashboard = accountingFromAPI_dashboard > 0 ? accountingFromAPI_dashboard : accountingManual_dashboard;
  const cmmFromAPI_dashboard = expenses?.byCategory["Маркетинг"] || expenses?.byCategory["Marketing"] || 0;
  const targetFromAPI_dashboard = expenses?.byCategory["Таргет оплата роботи маркетологів"] || 0;
  const advertisingFromAPI_dashboard = expenses?.byCategory["Реклама, Бюджет, ФБ"] || 0;
  const directFromAPI_dashboard = expenses?.byCategory["Дірект"] || expenses?.byCategory["Direct"] || 0;
  const directManual_dashboard = manualFields.direct || 0;
  const direct_dashboard = directFromAPI_dashboard > 0 ? directFromAPI_dashboard : directManual_dashboard;
  const taxesFromAPI_dashboard = expenses?.byCategory["Податки та збори"] || expenses?.byCategory["Taxes and fees"] || 0;
  const taxesExtraManual_dashboard = manualFields.taxes_extra || 0;
  const miscExpensesFromAPI_dashboard = getHospodarskiMiscExpense(expenses);
  const deliveryFromAPI_dashboard = expenses?.byCategory["Доставка товарів (Нова Пошта)"] ||
                                   expenses?.byCategory["Доставка товарів (Каса Нова Пошта)"] ||
                                   expenses?.byCategory["Доставка товарів"] ||
                                   0;
  const consumablesFromAPI_dashboard = expenses?.byCategory["Consumables purchase"] || expenses?.byCategory["Закупівля матеріалів"] || 0;
  const stationeryFromAPI_dashboard = expenses?.byCategory["Канцелярські, миючі товари та засоби"] || 0;
  const salonCleaningFromAPI_dashboard = expenses?.byCategory["Прибирання салону"] || 0;
  const productsForGuestsFromAPI_dashboard = expenses?.byCategory["Продукти для гостей"] || 0;
  const hairSalesCommissionFromAPI_dashboard = expenses?.byCategory["Комісійні % за продаж волосся"] || 0;
  const acquiringFromAPI_dashboard = expenses?.byCategory["Комісія за еквайринг"] || expenses?.byCategory["Еквайринг"] || expenses?.byCategory["Acquiring"] || 0;
  const acquiringManual_dashboard = manualFields.acquiring || 0;
  const acquiring_dashboard = acquiringFromAPI_dashboard > 0 ? acquiringFromAPI_dashboard : acquiringManual_dashboard;
  const terminalFromAPI_dashboard = getTerminalExpenseFromApi(expenses);
  const utilitiesFromAPI_dashboard = expenses?.byCategory["Інтернет, CRM і т д."] ||
                                   expenses?.byCategory["Інтеренет, CRM, IP і т. д."] ||
                                   expenses?.byCategory["Комунальні, Інтеренет, ІР і т. д."] ||
                                   expenses?.byCategory["Комунальні, Інтеренет, IP і т. д."] ||
                                   0;
  const repairFromAPI_dashboard = expenses?.byCategory["Ремонт обладнання, інструментів"] || 0;
  const salary_dashboard = salaryFromAPI_dashboard;
  const marketingBaseTotal_dashboard = cmmFromAPI_dashboard + targetFromAPI_dashboard + advertisingFromAPI_dashboard + direct_dashboard;
  const marketingTotal_dashboard = marketingBaseTotal_dashboard;
  const taxes_dashboard = taxesFromAPI_dashboard + taxesExtraManual_dashboard;
  const otherExpensesTotal_dashboard = miscExpensesFromAPI_dashboard + deliveryFromAPI_dashboard + consumablesFromAPI_dashboard + stationeryFromAPI_dashboard + salonCleaningFromAPI_dashboard + productsForGuestsFromAPI_dashboard + hairSalesCommissionFromAPI_dashboard + acquiring_dashboard + terminalFromAPI_dashboard + utilitiesFromAPI_dashboard + repairFromAPI_dashboard;
  const accountingTaxesTotal_dashboard = accounting_dashboard + taxes_dashboard; // знижки вже в обороті
  const expensesWithoutSalary_dashboard = rent_dashboard + marketingTotal_dashboard + otherExpensesTotal_dashboard + accountingTaxesTotal_dashboard;
  const totalExpensesDashboard = salary_dashboard + expensesWithoutSalary_dashboard;
  const profitDashboard = servicesDashboard + totalIncomeDashboard - totalExpensesDashboard;

  const displayMonthLabel = monthOptions.find((m) => m.month === selectedMonth)?.label || "";

  return (
    <div className="mx-auto max-w-6xl px-2 py-2 space-y-2">
      <div className="flex flex-col gap-1 md:flex-row md:items-end md:justify-between">
        <div>
          <Link
            href={`/admin/finance-report?year=${selectedYear}&month=${selectedMonth}${reportSource === "kresco" ? "&source=altegio" : ""}`}
            className="text-xs text-blue-600 underline"
          >
            {reportSource === "kresco" ? "Показати дані Altegio" : "Дані Altegio · показати Kresco"}
          </Link>
          <h1 className="text-base sm:text-lg font-semibold">Фінансовий звіт ({reportSource === "kresco" ? "Kresco" : "Altegio"})</h1>
          {summary && (
            <p className="text-xs text-gray-500">
              Період:{" "}
              {formatDateHuman(summary.range.date_from)} —{" "}
              {formatDateHuman(summary.range.date_to)}
              {process.env.VERCEL_DEPLOYMENT_ID ? (
                <span className="ml-2 text-[10px] opacity-70" title="Ідентифікатор деплою Vercel (перевірка, що відкрита актуальна версія)">
                  deploy {process.env.VERCEL_DEPLOYMENT_ID.slice(0, 8)}
                </span>
              ) : null}
            </p>
          )}
              </div>

        {/* Вибір місяця / року через GET-параметри */}
        <form
          className="flex flex-wrap items-center gap-2 text-xs sm:text-sm"
          method="GET"
        >
          {reportSource === "altegio" ? <input type="hidden" name="source" value="altegio" /> : null}
          <label className="flex items-center gap-1 sm:gap-2">
            <span className="text-gray-600 text-xs sm:text-sm">Місяць:</span>
            <select
              name="month"
              defaultValue={String(selectedMonth)}
              className="select select-bordered select-xs sm:select-sm text-xs"
            >
              {monthOptions.map((opt) => (
                <option key={opt.month} value={opt.month}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>
          <label className="flex items-center gap-1 sm:gap-2">
            <span className="text-gray-600 text-xs sm:text-sm">Рік:</span>
            <select
              name="year"
              defaultValue={String(selectedYear)}
              className="select select-bordered select-xs sm:select-sm text-xs"
            >
              {yearOptions.map((year) => (
                <option key={year} value={year}>
                  {year}
                </option>
              ))}
            </select>
          </label>
          <button type="submit" className="btn btn-xs sm:btn-sm btn-primary text-xs">
            Показати
          </button>
        </form>
                  </div>

      {error && (
        <div className="alert alert-error max-w-xl">
          <span>Помилка при зверненні до Altegio: {error}</span>
                  </div>
      )}

      {summary && (
        <>
          {/* Компактний дашборд (як на прикладі) */}
          <div className="space-y-2">
            <div className="flex flex-col md:flex-row gap-2">
            <section className="card bg-base-100 shadow-sm relative flex-1">
              <div className="absolute top-2 right-2 w-6 h-6 bg-red-500 text-white rounded-full flex items-center justify-center text-sm font-bold z-10">1</div>
              <div className="card-body p-1 sm:p-1.5">
                <div className="overflow-x-auto">
                  <table className="table table-xs w-full border-collapse min-w-[240px]">
                  <colgroup>
                    <col className="w-auto" />
                    <col className="w-28 sm:w-40" />
                    <col className="w-12 sm:w-20" />
                  </colgroup>
                  <thead>
                    <tr className="bg-yellow-300">
                      <th className="text-center text-xs font-semibold px-1 sm:px-2 py-1" colSpan={3}>
                        {displayMonthLabel} {selectedYear}
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {(() => {
                      const turnover = turnoverTotal || 1; // За 100% беремо Оборот
                      const calculatePercent = (value: number) => turnover > 0 ? (value / turnover * 100).toFixed(1) : "0.0";
                      
                      return (
                        <>
                          <tr className="bg-cyan-200">
                            <td className="font-medium whitespace-nowrap px-1 sm:px-2 py-1">Оборот (Виручка)</td>
                            <td className="text-right text-xs font-bold whitespace-nowrap px-1 sm:px-2 py-1">{formatMoney(turnoverTotal)} грн.</td>
                            <td className="text-right text-xs font-semibold whitespace-nowrap px-1 sm:px-2 py-1">100.0%</td>
                          </tr>
                          {/* Депозити з 11.2026: завдатки місяця, не використані в записах цього місяця. Довідково — не в обороті й без % */}
                          {isVisitMonthMode(selectedYear, selectedMonth) && (
                            <tr className="bg-cyan-50">
                              <td className="font-medium whitespace-nowrap px-1 sm:px-2 py-1">Депозити</td>
                              <td className="text-right text-xs font-bold whitespace-nowrap px-1 sm:px-2 py-1">{formatMoney(deposits || 0)} грн.</td>
                              <td className="px-1 sm:px-2 py-1" />
                            </tr>
                          )}
                          <tr className="bg-blue-100">
                            <td className="font-medium whitespace-nowrap px-1 sm:px-2 py-1">Послуги</td>
                            <td className="text-right text-xs font-bold whitespace-nowrap px-1 sm:px-2 py-1">{formatMoney(summary.totals.services)} грн.</td>
                            <td className="text-right text-xs font-semibold whitespace-nowrap px-1 sm:px-2 py-1">{calculatePercent(summary.totals.services)}%</td>
                          </tr>
                          <tr className="bg-green-100">
                            <td className="font-medium whitespace-nowrap px-1 sm:px-2 py-1">Товари</td>
                            <td className="text-right text-xs font-bold whitespace-nowrap px-1 sm:px-2 py-1">{formatMoney(summary.totals.goods)} грн.</td>
                            <td className="text-right text-xs font-semibold whitespace-nowrap px-1 sm:px-2 py-1">{calculatePercent(summary.totals.goods)}%</td>
                          </tr>
                          <tr className="bg-rose-100">
                            <td className="font-medium whitespace-nowrap px-1 sm:px-2 py-1">Собівартість товару</td>
                            <td className="text-right text-xs font-bold whitespace-nowrap px-1 sm:px-2 py-1">
                              <div className="flex items-center justify-end gap-0">
                                {goodsCostSourceDashboard === "manual" || goodsCostSourceDashboard === "none" ? (
                                  <EditCostIconButton year={selectedYear} month={selectedMonth} />
                                ) : null}
                              <EditableCostCell
                                year={selectedYear}
                                month={selectedMonth}
                                currentCost={goodsCostDashboard}
                                displayCost={goodsCostWithoutHairDashboard}
                              />
                              </div>
                            </td>
                            <td className="text-right text-xs font-semibold whitespace-nowrap px-1 sm:px-2 py-1">{calculatePercent(goodsCostWithoutHairDashboard)}%</td>
                          </tr>
                          <tr className="bg-rose-50">
                            <td className="font-medium whitespace-nowrap px-1 sm:px-2 py-1">Собівартість волосся</td>
                            <td className="text-right text-xs font-bold whitespace-nowrap px-1 sm:px-2 py-1">{formatMoney(hairGoodsCostDashboard)} грн.</td>
                            <td className="text-right text-xs font-semibold whitespace-nowrap px-1 sm:px-2 py-1">{calculatePercent(hairGoodsCostDashboard)}%</td>
                          </tr>
                          <tr className="bg-blue-200">
                            <td className="font-medium whitespace-nowrap px-1 sm:px-2 py-1">Дохід (товар)</td>
                            <td className="text-right text-xs font-bold text-blue-900 whitespace-nowrap px-1 sm:px-2 py-1">{formatMoney(totalIncomeDashboard)} грн.</td>
                            <td className="text-right text-xs font-semibold whitespace-nowrap px-1 sm:px-2 py-1">{calculatePercent(totalIncomeDashboard)}%</td>
                          </tr>
                          <tr className="bg-indigo-100">
                            <td className="font-medium whitespace-nowrap px-1 sm:px-2 py-1">Сумарний дохід</td>
                            <td className="text-right text-xs font-bold text-indigo-900 whitespace-nowrap px-1 sm:px-2 py-1">{formatMoney(combinedIncomeDashboard)} грн.</td>
                            <td className="text-right text-xs font-semibold whitespace-nowrap px-1 sm:px-2 py-1">{calculatePercent(combinedIncomeDashboard)}%</td>
                          </tr>
                          <tr className="bg-red-200">
                            <td className="font-medium whitespace-nowrap px-1 sm:px-2 py-1">Розхід</td>
                            <td className="text-right text-xs font-bold text-red-800 whitespace-nowrap px-1 sm:px-2 py-1">{formatMoney(totalExpensesDashboard)} грн.</td>
                            <td className="text-right text-xs font-semibold whitespace-nowrap px-1 sm:px-2 py-1">{calculatePercent(totalExpensesDashboard)}%</td>
                          </tr>
                          <tr className="bg-green-200">
                            <td className="font-medium whitespace-nowrap px-1 sm:px-2 py-1">Прибуток салону</td>
                            <td className="text-right text-xs font-bold text-green-900 whitespace-nowrap px-1 sm:px-2 py-1">{formatMoney(profitDashboard)} грн.</td>
                            <td className="text-right text-xs font-semibold whitespace-nowrap px-1 sm:px-2 py-1">{calculatePercent(profitDashboard)}%</td>
                          </tr>
                        </>
                      );
                    })()}
                  </tbody>
                </table>
                </div>
              </div>
            </section>

            {/* Управління та інвестиції */}
            {(() => {
            // Отримуємо дані з API для Управління та інвестицій
            const productPurchase = expenses?.byCategory["Product purchase"] || 0;
            const investments = expenses?.byCategory["Інвестиції в салон"] || expenses?.byCategory["Инвестиции в салон"] || 0;
            
            // Управління розраховується як Прибуток салону * 15% (беремо з блоку 1)
            const managementCalculated = Math.round(profitDashboard * 0.15);
            
            // Сума для підгрупи "Управління та інвестиції завдатки"
            const managementInvestmentsTotal = managementCalculated + productPurchase + investments + deposits;

            // Розраховуємо дані для статей, які перенесені з блоку 4
            // Розраховуємо Доходи та Розходи для розрахунку Прибутку
            const services = summary?.totals.services || 0;
            const markup = summary && goods ? (summary.totals.goods - goods.cost) : 0;
            const totalIncome = services + markup;
            
            // Розраховуємо Розходи
            const encashment = expenses?.byCategory["Інкасація"] || expenses?.byCategory["Инкасація"] || 0;
            const management = expenses?.byCategory["Управління"] || expenses?.byCategory["Управление"] || 0;
            const salaryFromAPI = expenses?.byCategory["Зарплата співробітникам"] || expenses?.byCategory["Team salaries"] || 0;
            const rentFromAPI = expenses?.byCategory["Оренда"] || expenses?.byCategory["Rent"] || 0;
            const rentManual = manualFields.rent || 0;
            const rent = rentFromAPI > 0 ? rentFromAPI : rentManual;
            const accountingFromAPI = expenses?.byCategory["Бухгалтерія"] || expenses?.byCategory["Accounting"] || 0;
            const accountingManual = manualFields.accounting || 0;
            const accounting = accountingFromAPI > 0 ? accountingFromAPI : accountingManual;
            const cmmFromAPI = expenses?.byCategory["Маркетинг"] || expenses?.byCategory["Marketing"] || 0;
            const targetFromAPI = expenses?.byCategory["Таргет оплата роботи маркетологів"] || 0;
            const advertisingFromAPI = expenses?.byCategory["Реклама, Бюджет, ФБ"] || 0;
            const directFromAPI = expenses?.byCategory["Дірект"] || expenses?.byCategory["Direct"] || 0;
            const directManual = manualFields.direct || 0;
            const direct = directFromAPI > 0 ? directFromAPI : directManual;
            const taxesFromAPI = expenses?.byCategory["Податки та збори"] || expenses?.byCategory["Taxes and fees"] || 0;
            const taxesExtraManual = manualFields.taxes_extra || 0;
            const miscExpensesFromAPI = getHospodarskiMiscExpense(expenses);
            const deliveryFromAPI = expenses?.byCategory["Доставка товарів (Нова Пошта)"] || 
                                   expenses?.byCategory["Доставка товарів (Каса Нова Пошта)"] ||
                                   expenses?.byCategory["Доставка товарів"] ||
                                   0;
            const consumablesFromAPI = expenses?.byCategory["Consumables purchase"] || expenses?.byCategory["Закупівля матеріалів"] || 0;
            const stationeryFromAPI = expenses?.byCategory["Канцелярські, миючі товари та засоби"] || 0;
            const salonCleaningFromAPI = expenses?.byCategory["Прибирання салону"] || 0;
            const productsForGuestsFromAPI = expenses?.byCategory["Продукти для гостей"] || 0;
            const hairSalesCommissionFromAPI = expenses?.byCategory["Комісійні % за продаж волосся"] || 0;
            const acquiringFromAPI = expenses?.byCategory["Комісія за еквайринг"] || expenses?.byCategory["Еквайринг"] || expenses?.byCategory["Acquiring"] || 0;
            const acquiringManual = manualFields.acquiring || 0;
            const acquiring = acquiringFromAPI > 0 ? acquiringFromAPI : acquiringManual;
            const terminalFromAPI = getTerminalExpenseFromApi(expenses);
            const utilitiesFromAPI = expenses?.byCategory["Інтернет, CRM і т д."] ||
                                   expenses?.byCategory["Інтеренет, CRM, IP і т. д."] ||
                                   expenses?.byCategory["Комунальні, Інтеренет, ІР і т. д."] || 
                                   expenses?.byCategory["Комунальні, Інтеренет, IP і т. д."] ||
                                   0;
            const repairFromAPI = expenses?.byCategory["Ремонт обладнання, інструментів"] || 0;

            const salary = salaryFromAPI;
            const marketingBaseTotal = cmmFromAPI + targetFromAPI + advertisingFromAPI + direct;
            const marketingTotal = marketingBaseTotal;
            const taxes = taxesFromAPI + taxesExtraManual;
            const otherExpensesTotal = miscExpensesFromAPI + deliveryFromAPI + consumablesFromAPI + stationeryFromAPI + salonCleaningFromAPI + productsForGuestsFromAPI + hairSalesCommissionFromAPI + acquiring + terminalFromAPI + utilitiesFromAPI + repairFromAPI;
            const accountingTaxesTotal = accounting + taxes; // знижки вже в обороті
            const expensesWithoutSalary = rent + marketingTotal + otherExpensesTotal + accountingTaxesTotal;
            const totalExpenses = salary + expensesWithoutSalary;

            // Розраховуємо Прибуток
            const profit = totalIncome - totalExpenses;
            
            // Розраховуємо Чистий прибуток власника (Прибуток - Управління)
            // Використовуємо managementCalculated замість management з API, щоб узгодити з блоком 1
            const ownerProfitLocal = profit - managementCalculated;
            
            // Отримуємо компоненти для інкасації
            const costLocal = goods?.cost || 0;
            const productPurchaseLocal = expenses?.byCategory["Product purchase"] || 
                                       expenses?.byCategory["Закуплено товару"] || 
                                       expenses?.byCategory["Закуплений товар"] || 
                                       0;
            const investmentsLocal = expenses?.byCategory["Інвестиції в салон"] || 
                                   expenses?.byCategory["Инвестиции в салон"] || 
                                   expenses?.byCategory["Інвестиції"] ||
                                   0;
            const returnsLocal = expenses?.byCategory["Повернення"] || 
                               expenses?.byCategory["Returns"] ||
                               expenses?.byCategory["Return"] ||
                               0;
            
            const includeFopOrekhovska = shouldIncludeFopOrekhovskaInEncashment(selectedYear, selectedMonth);
            const ownerPartsLocal = encashmentOwnerParts(expenses, rent, selectedYear, selectedMonth);
            const fopOrekhovskaPaymentsLocal = ownerPartsLocal.ownerPaid;
            const rentLocal = ownerPartsLocal.rentInEncashment;
            
            // Розраховуємо інкасацію
            const encashmentLocal = costLocal + ownerProfitLocal + rentLocal - productPurchaseLocal - investmentsLocal + fopOrekhovskaPaymentsLocal - returnsLocal + encashmentComponents.deposits;
            const encashmentDifferenceLocal = encashmentFactAltegio - encashmentLocal;
            const ownerConfirmedPayments = encashmentConfirmationSummary.payments.filter(
              (p) => p.status === "owner_confirmed",
            );
            const ownerConfirmedTotalLabel = formatEncashmentReceiptDisplayUah(
              sumConfirmedEncashmentUah(ownerConfirmedPayments),
            );
            
            // Розраховуємо в доларах (якщо курс встановлено)
            const ownerProfitUSD = exchangeRate > 0 ? ownerProfitLocal / exchangeRate : 0;
            // «Потрібно закупити волосся» = продано за собівартістю − закуплено (прийомка), не менше 0.
            // null — прийомку з Altegio не отримано.
            const hairCostForPurchaseDisplay: number | null =
              hairReceiptsUah == null ? null : Math.max(0, hairGoodsCostDashboard - hairReceiptsUah);
            const hairCostForPurchaseDisplayUSD =
              hairCostForPurchaseDisplay != null && exchangeRate > 0 ? hairCostForPurchaseDisplay / exchangeRate : null;

            return (
              <>
                <section className="card bg-base-100 shadow-sm relative flex-1">
                  <div className="absolute top-2 right-2 w-6 h-6 bg-red-500 text-white rounded-full flex items-center justify-center text-sm font-bold z-10">3</div>
                  <div className="card-body p-1.5 space-y-1">
                    <h2 className="card-title text-xs font-semibold mb-1">Управління, закупки, інвестиції, завдатки</h2>

                    {(managementCalculated > 0 || productPurchase > 0 || investments > 0 || deposits > 0) && (
                      <CollapsibleGroup
                        title="Деталізація"
                        totalFormatted={formatMoney(managementInvestmentsTotal)}
                        defaultCollapsed={true}
                      >
                        {/* Управління */}
                        {managementCalculated > 0 && (
                          <div className="flex justify-between items-center bg-gray-50 px-1 py-0.5 rounded">
                            <span className="text-xs font-medium">Управління</span>
                            <span className="text-xs font-bold">
                              {formatMoney(managementCalculated)} грн.
                            </span>
                          </div>
                        )}

                        {/* Закуплено товару */}
                        {productPurchase > 0 && (
                          <div className="flex justify-between items-center bg-gray-50 px-1 py-0.5 rounded">
                            <span className="text-xs font-medium">Закуплено товару</span>
                            <span className="text-xs font-bold">
                              {formatMoney(productPurchase)} грн.
                            </span>
                          </div>
                        )}

                        {/* Інвестиції в салон */}
                        {investments > 0 && (
                          <div className="flex justify-between items-center bg-gray-50 px-1 py-0.5 rounded">
                            <span className="text-xs font-medium">Інвестиції в салон</span>
                            <span className="text-xs font-bold">
                              {formatMoney(investments)} грн.
                            </span>
                          </div>
                        )}

                        {/* Завдатки */}
                        {deposits > 0 && (
                          <div className="flex justify-between items-center bg-gray-50 px-1 py-0.5 rounded">
                            <span className="text-xs font-medium">Завдатки (отримані − списані в запис)</span>
                            <span className="text-xs font-bold">
                              {formatMoney(deposits)} грн.
                            </span>
                          </div>
                        )}
                      </CollapsibleGroup>
                    )}

                    {/* Чистий прибуток власника */}
                    <div className="pt-1 border-t bg-green-200 px-1 py-0.5 rounded">
                      <div className="flex justify-between items-center">
                        <div>
                          <p className="text-xs font-medium">
                            Чистий прибуток власника
                          </p>
                          <p className="text-xs text-gray-400">
                            (Прибуток - Управління)
                          </p>
                        </div>
                        <div className="text-right">
                          {exchangeRate > 0 ? (
                            <>
                              <p className={`text-lg font-bold md:text-xl ${ownerProfitLocal >= 0 ? 'text-green-600' : 'text-red-600'}`}>
                                ${ownerProfitUSD.toFixed(2)} USD
                              </p>
                              <p className="text-xs font-bold text-gray-700 mt-0.5">
                                {formatMoney(ownerProfitLocal)} грн.
                              </p>
                            </>
                          ) : (
                            <p className={`text-lg font-bold md:text-xl ${ownerProfitLocal >= 0 ? 'text-green-600' : 'text-red-600'}`}>
                              {formatMoney(ownerProfitLocal)} грн.
                            </p>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Потрібно закупити волосся */}
                    <div className="pt-1 border-t bg-rose-100 px-1 py-0.5 rounded">
                      <div className="flex justify-between items-center">
                        <p className="text-xs font-medium">Потрібно закупити волосся на суму</p>
                        <div className="text-right">
                          {hairCostForPurchaseDisplay == null ? (
                            <p className="text-xs font-bold">—</p>
                          ) : hairCostForPurchaseDisplayUSD != null ? (
                            <>
                              <p className="text-xs font-bold">${formatMoney(hairCostForPurchaseDisplayUSD)} USD</p>
                              <p className="text-xs text-gray-700">{formatMoney(hairCostForPurchaseDisplay)} грн.</p>
                            </>
                          ) : (
                            <p className="text-xs font-bold">{formatMoney(hairCostForPurchaseDisplay)} грн.</p>
                          )}
                        </div>
                      </div>
                      {/* Звідки береться сума: продано і закуплено волосся (склад — у блоці 4) */}
                      <div className="mt-1 space-y-0.5 text-[11px] text-gray-600">
                        {[
                          { label: "Продано волосся за собівартістю", uah: hairGoodsCostDashboard, signed: false },
                          { label: "Волосся закуплено (прийомка)", uah: hairReceiptsUah, signed: false },
                        ].map((row) => (
                          <div key={row.label} className="flex justify-between">
                            <span>{row.label}</span>
                            <span>
                              {row.uah == null
                                ? "—"
                                : `${row.signed && row.uah > 0 ? "+" : ""}${exchangeRate > 0 ? `$${formatMoney(row.uah / exchangeRate)} · ` : ""}${formatMoney(row.uah)} грн.`}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>

                    {/* Інкасація */}
                    <div className="pt-1 border-t">
                      <CollapsibleSection
                        title="Інкасація"
                        summary={
                          <p className={`text-xs font-semibold ${encashmentLocal >= 0 ? 'text-green-600' : 'text-red-600'}`}>
                            {formatMoney(encashmentLocal)} грн.
                          </p>
                        }
                        defaultCollapsed={true}
                      >
                        <div className="text-xs text-gray-400 mt-1 space-y-0.5">
                          <p>Собівартість {formatMoney(costLocal)} грн.</p>
                          <p>+ Чистий прибуток власника {formatMoney(ownerProfitLocal)} грн.</p>
                          {ownerPartsLocal.ownerMode ? null : <p>+ Оренда {formatMoney(rentLocal)} грн.</p>}
                          <p>- Закуплений товар {formatMoney(productPurchaseLocal)} грн.</p>
                          <p>- Інвестиції {formatMoney(investmentsLocal)} грн.</p>
                          {includeFopOrekhovska ? (
                            <p>+ Платежі з ФОП Ореховська {formatMoney(fopOrekhovskaPaymentsLocal)} грн.</p>
                          ) : null}
                          {ownerPartsLocal.ownerMode ? (
                            <>
                              <p>+ Оплачено власницею (ФОП Ореховська) {formatMoney(fopOrekhovskaPaymentsLocal)} грн.</p>
                              {/* Лише стаття й сума: платежі однієї статті разом */}
                              {Array.from(
                                ownerPartsLocal.ownerPaidItems.reduce(
                                  (map, item) => map.set(item.purpose, (map.get(item.purpose) || 0) + item.amount),
                                  new Map<string, number>(),
                                ),
                              ).map(([purpose, amount]) => (
                                <p key={purpose} className="pl-3 text-[11px]">
                                  · {purpose}: {formatMoney(amount)} грн.
                                </p>
                              ))}
                            </>
                          ) : null}
                          <p>- Повернення {formatMoney(returnsLocal)} грн.</p>
                          {encashmentDepositLines.map((line) => (
                            <p key={line.label}>
                              {line.amount < 0 ? "-" : "+"} {line.label} {formatMoney(Math.abs(line.amount))} грн.
                            </p>
                          ))}
                        </div>
                      </CollapsibleSection>
                    </div>

                    <div className="pt-1 border-t bg-blue-50 px-1 py-0.5 rounded">
                      <CollapsibleSection
                        title="Інкасація факт (Альтеджіо)"
                        summary={
                          <p className="text-xs font-bold">
                            {formatMoney(encashmentFactAltegio)} грн.
                          </p>
                        }
                        defaultCollapsed={true}
                      >
                      <p className="text-xs text-gray-400">
                        Сума всіх платежів з призначенням платежу "Інкасація"
                      </p>
                      <div className="mt-1 text-[11px] text-gray-600 space-y-0.5">
                        <p>Готівка: {formatMoney(encashmentFactBreakdown.cashUAH)} грн.</p>
                        <p>Безготівка: {formatMoney(encashmentFactBreakdown.fopUAH)} грн.</p>
                        <p>Долар $: {formatMoney(encashmentFactBreakdown.usd)} $</p>
                        <p>Євро: {formatMoney(encashmentFactBreakdown.eur)} EUR</p>
                      </div>
                      <EncashmentPaymentsPanel
                        year={selectedYear}
                        month={selectedMonth}
                        initialSummary={encashmentConfirmationSummary}
                        totalEncashmentUah={encashmentLocal}
                      />
                      <div className="mt-1 border-t border-blue-100 pt-1">
                        <div className="flex justify-between items-center gap-3">
                          <p className="text-xs font-medium">Різниця</p>
                          <p className="text-xs font-bold text-green-700">
                            {formatMoney(encashmentDifferenceLocal)} грн.
                          </p>
                        </div>
                        <p className="text-[11px] text-gray-500">
                          Інкасація факт (Альтеджіо) - Інкасація
                        </p>
                      </div>
                      </CollapsibleSection>
                    </div>

                    <div className="pt-1 border-t bg-green-50 px-1 py-0.5 rounded">
                      <CollapsibleSection
                        title="Інкасація отримана власницею"
                        summary={
                          <p className="text-xs font-bold text-green-700">
                            {ownerConfirmedTotalLabel}
                          </p>
                        }
                        defaultCollapsed={true}
                      >
                        <EncashmentOwnerConfirmedPanel
                          year={selectedYear}
                          month={selectedMonth}
                          payments={ownerConfirmedPayments}
                          allPayments={encashmentConfirmationSummary.payments}
                          totalEncashmentUah={encashmentLocal}
                          canRevoke={canRevokeEncashment}
                        />
                      </CollapsibleSection>
                    </div>
                  </div>
                </section>
              </>
            );
          })()}
            </div>

            {/* Управління та інвестиції та Прибуток */}
            <div className="flex flex-col md:flex-row gap-2">
              {/* Розходи за місяць */}
            {(() => {
              return (
                <>
                  <section className="card bg-base-100 shadow-sm relative flex-1">
                    <div className="absolute top-2 right-2 w-6 h-6 bg-red-500 text-white rounded-full flex items-center justify-center text-sm font-bold z-10">2</div>
                    <div className="card-body p-1.5 space-y-1">
                      <h2 className="card-title text-xs font-semibold mb-1">Розходи за місяць</h2>
                    

                    {/* Структура згідно з Excel */}
                    {(() => {
                      // Отримуємо дані з API
                      const encashment = expenses?.byCategory["Інкасація"] || expenses?.byCategory["Инкасація"] || 0;
                      const management = expenses?.byCategory["Управління"] || expenses?.byCategory["Управление"] || 0;
                      const salaryFromAPI = expenses?.byCategory["Зарплата співробітникам"] || expenses?.byCategory["Team salaries"] || 0;
                      const rentFromAPI = expenses?.byCategory["Оренда"] || expenses?.byCategory["Rent"] || 0;
                      const rentManual = manualFields.rent || 0; // Fallback, якщо немає в API
                      const rent = rentFromAPI > 0 ? rentFromAPI : rentManual; // Використовуємо API, якщо є
                      const accountingFromAPI = expenses?.byCategory["Бухгалтерія"] || expenses?.byCategory["Accounting"] || 0;
                      const accountingManual = manualFields.accounting || 0; // Fallback, якщо немає в API
                      const accounting = accountingFromAPI > 0 ? accountingFromAPI : accountingManual; // Використовуємо API, якщо є
                      const cmmFromAPI = expenses?.byCategory["Маркетинг"] || expenses?.byCategory["Marketing"] || 0;
                      const targetFromAPI = expenses?.byCategory["Таргет оплата роботи маркетологів"] || 0;
                      const advertisingFromAPI = expenses?.byCategory["Реклама, Бюджет, ФБ"] || 0;
                      const directFromAPI = expenses?.byCategory["Дірект"] || expenses?.byCategory["Direct"] || 0;
                      const directManual = manualFields.direct || 0; // Fallback, якщо немає в API
                      const direct = directFromAPI > 0 ? directFromAPI : directManual; // Використовуємо API, якщо є
                      const taxesFromAPI = expenses?.byCategory["Податки та збори"] || expenses?.byCategory["Taxes and fees"] || 0;
                      const taxesExtraManual = manualFields.taxes_extra || 0;
                      const miscExpensesFromAPI = getHospodarskiMiscExpense(expenses);
                      const deliveryFromAPI = expenses?.byCategory["Доставка товарів (Нова Пошта)"] || 
                                             expenses?.byCategory["Доставка товарів (Каса Нова Пошта)"] ||
                                             expenses?.byCategory["Доставка товарів"] ||
                                             0;
                      const consumablesFromAPI = expenses?.byCategory["Consumables purchase"] || expenses?.byCategory["Закупівля матеріалів"] || 0;
                      const stationeryFromAPI = expenses?.byCategory["Канцелярські, миючі товари та засоби"] || 0;
                      const salonCleaningFromAPI = expenses?.byCategory["Прибирання салону"] || 0;
                      const productsForGuestsFromAPI = expenses?.byCategory["Продукти для гостей"] || 0;
                      const hairSalesCommissionFromAPI = expenses?.byCategory["Комісійні % за продаж волосся"] || 0;
                      const acquiringFromAPI = expenses?.byCategory["Комісія за еквайринг"] || expenses?.byCategory["Еквайринг"] || expenses?.byCategory["Acquiring"] || 0;
                      const acquiringManual = manualFields.acquiring || 0; // Fallback, якщо немає в API
                      const acquiring = acquiringFromAPI > 0 ? acquiringFromAPI : acquiringManual; // Використовуємо API, якщо є
                      const terminalFromAPI = getTerminalExpenseFromApi(expenses);
                      const utilitiesFromAPI = expenses?.byCategory["Інтернет, CRM і т д."] ||
                                             expenses?.byCategory["Інтеренет, CRM, IP і т. д."] ||
                                             expenses?.byCategory["Комунальні, Інтеренет, ІР і т. д."] || 
                                             expenses?.byCategory["Комунальні, Інтеренет, IP і т. д."] ||
                                             0;
                      const repairFromAPI = expenses?.byCategory["Ремонт обладнання, інструментів"] || 0;

                      // Обчислюємо суми
                      const salary = salaryFromAPI; // Тільки з API, без ручного введення
                      const marketingBaseTotal = cmmFromAPI + targetFromAPI + advertisingFromAPI + direct; // База для CAC: без знижки
                      const marketingTotal = marketingBaseTotal; // Для розходів: маркетинг без знижки
                      const taxes = taxesFromAPI + taxesExtraManual; // Податки з API + додаткові ручні
                      const otherExpensesTotal = miscExpensesFromAPI + deliveryFromAPI + consumablesFromAPI + stationeryFromAPI + salonCleaningFromAPI + productsForGuestsFromAPI + hairSalesCommissionFromAPI + acquiring + terminalFromAPI + utilitiesFromAPI + repairFromAPI;
                      
                      // Розраховуємо розходи БЕЗ Управління, Закуплено товару та Інвестицій (вони винесені в окрему групу)
                      const expensesWithoutManagementAndInvestments = rent + marketingTotal + otherExpensesTotal + accounting + taxes;
                      
                      // Загальний розхід (БЕЗ Управління, Закуплено товару та Інвестицій)
                      const totalExpenses = salary + expensesWithoutManagementAndInvestments;

                      // Знижки вже вираховані з обороту (Altegio і Kresco рахують виручку після знижок) — у розходах їх немає.
                      const accountingTaxesGroupTotal = accounting + taxes;
                      const salaryDetails = Array.isArray(salaryBreakdown) ? salaryBreakdown : [];
                      const rentDetails = Array.isArray(rentBreakdown) ? rentBreakdown : [];

                return (
                  <div className="space-y-1">

                    {/* Загальний розхід (червоний фон) */}
                    <div className="flex justify-between items-center p-1 bg-red-100 border-2 border-red-300 rounded">
                      <span className="text-xs font-bold text-red-800">
                        Розхід
                      </span>
                      <span className="text-xs font-bold text-red-800">
                        {formatMoney(totalExpenses)} грн.
                      </span>
                    </div>

                    {/* ЗП */}
                    <CollapsibleGroup
                      title="ЗП"
                      totalFormatted={formatMoney(salary)}
                      defaultCollapsed={true}
                    >
                      {salaryDetails.length > 0 ? (
                        salaryDetails.map((row) => (
                          <div key={row.key} className="flex justify-between items-center bg-purple-100 px-1 py-0.5 rounded">
                            <span className="text-xs font-medium">{row.label}</span>
                            <span className="text-xs font-bold">
                              {formatMoney(row.amount)} грн.
                            </span>
                          </div>
                        ))
                      ) : (
                        <div className="flex justify-between items-center bg-purple-100 px-1 py-0.5 rounded">
                          <span className="text-xs font-medium">Без деталізації з Altegio</span>
                          <span className="text-xs font-bold">
                            {formatMoney(salary)} грн.
                          </span>
                        </div>
                      )}
                    </CollapsibleGroup>

                    {/* Оренда */}
                    <CollapsibleGroup
                      title="Оренда"
                      totalFormatted={formatMoney(rent)}
                      defaultCollapsed={true}
                    >
                      {rentDetails.length > 0 ? (
                        rentDetails.map((row) => (
                          <div key={row.key} className="flex justify-between items-center bg-pink-100 px-1 py-0.5 rounded">
                            <div className="flex items-center gap-1">
                              <span className="text-xs font-medium">{row.label}</span>
                              {row.source === "manual" && (
                                <EditExpenseField
                                  year={selectedYear}
                                  month={selectedMonth}
                                  fieldKey="rent"
                                  label="Оренда"
                                  currentValue={rentManual}
                                />
                              )}
                            </div>
                            <span className="text-xs font-bold">
                              {formatMoney(row.amount)} грн.
                            </span>
                          </div>
                        ))
                      ) : rent > 0 ? (
                        <div className="flex justify-between items-center bg-pink-100 px-1 py-0.5 rounded">
                          <span className="text-xs font-medium">Оренда без деталізації</span>
                          <span className="text-xs font-bold">
                            {formatMoney(rent)} грн.
                          </span>
                        </div>
                      ) : (
                        <div className="flex justify-between items-center bg-pink-100 px-1 py-0.5 rounded">
                          <div className="flex items-center gap-1">
                            <span className="text-xs font-medium">Оренда</span>
                            <EditExpenseField
                              year={selectedYear}
                              month={selectedMonth}
                              fieldKey="rent"
                              label="Оренда"
                              currentValue={rentManual}
                            />
                          </div>
                          <span className="text-xs font-bold">
                            {formatMoney(rentManual)} грн.
                          </span>
                        </div>
                      )}
                    </CollapsibleGroup>

                    {/* Marketing/Advertising Group */}
                    <CollapsibleGroup
                      title="Marketing/Advertising"
                      totalFormatted={formatMoney(marketingTotal)}
                      defaultCollapsed={true}
                    >
                      {cmmFromAPI > 0 && (
                        <div className="flex justify-between items-center bg-yellow-100 px-1 py-0.5 rounded">
                          <span className="text-xs font-medium">CMM</span>
                          <span className="text-xs font-bold">
                            {formatMoney(cmmFromAPI)} грн.
                          </span>
                        </div>
                      )}
                      {targetFromAPI > 0 && (
                        <div className="flex justify-between items-center bg-cyan-100 px-1 py-0.5 rounded">
                          <span className="text-xs font-medium">Таргет (ведення)</span>
                          <span className="text-xs font-bold">
                            {formatMoney(targetFromAPI)} грн.
                          </span>
                        </div>
                      )}
                      {advertisingFromAPI > 0 && (
                        <div className="flex justify-between items-center bg-indigo-100 px-1 py-0.5 rounded">
                          <span className="text-xs font-medium">Реклама бюджет ФБ</span>
                          <span className="text-xs font-bold">
                            {formatMoney(advertisingFromAPI)} грн.
                          </span>
                        </div>
                      )}
                      {direct > 0 && (
                        <div className="flex justify-between items-center bg-teal-100 px-1 py-0.5 rounded">
                          <span className="text-xs font-medium">Дірект</span>
                          <span className="text-xs font-bold">
                            {formatMoney(direct)} грн.
                          </span>
                        </div>
                      )}
                      {direct === 0 && (
                        <div className="flex justify-between items-center bg-teal-100 px-1 py-0.5 rounded">
                          <div className="flex items-center gap-1">
                            <span className="text-xs font-medium">Дірект</span>
                            <EditExpenseField
                              year={selectedYear}
                              month={selectedMonth}
                              fieldKey="direct"
                              label="Дірект"
                              currentValue={directManual}
                            />
                          </div>
                          <span className="text-xs font-bold">
                            {formatMoney(directManual)} грн.
                          </span>
                        </div>
                      )}
                    </CollapsibleGroup>

                    {/* Other Expenses Group */}
                    <CollapsibleGroup
                      key={`hospodarski-${selectedYear}-${selectedMonth}`}
                      title="Господарські розходи"
                      totalFormatted={formatMoney(otherExpensesTotal)}
                      defaultCollapsed={true}
                    >
                      {miscExpensesFromAPI > 0 && (
                        <div className="flex justify-between items-center bg-orange-100 px-1 py-0.5 rounded">
                          <span className="text-xs font-medium">Інші витрати</span>
                          <span className="text-xs font-bold">{formatMoney(miscExpensesFromAPI)} грн.</span>
                        </div>
                      )}
                      {repairFromAPI > 0 && (
                        <div className="flex justify-between items-center bg-amber-50 px-1 py-0.5 rounded">
                          <span className="text-xs font-medium">Ремонт обладнання, інструментів</span>
                          <span className="text-xs font-bold">
                            {formatMoney(repairFromAPI)} грн.
                          </span>
                        </div>
                      )}
                      {deliveryFromAPI > 0 && (
                        <div className="flex justify-between items-center bg-amber-100 px-1 py-0.5 rounded">
                          <span className="text-xs font-medium">Доставка товарів</span>
                          <span className="text-xs font-bold">
                            {formatMoney(deliveryFromAPI)} грн.
                          </span>
                        </div>
                      )}
                      {consumablesFromAPI > 0 && (
                        <div className="flex justify-between items-center bg-lime-100 px-1 py-0.5 rounded">
                          <span className="text-xs font-medium">Закупівля матеріалів</span>
                          <span className="text-xs font-bold">
                            {formatMoney(consumablesFromAPI)} грн.
                          </span>
                        </div>
                      )}
                      {stationeryFromAPI > 0 && (
                        <div className="flex justify-between items-center bg-emerald-100 px-1 py-0.5 rounded">
                          <span className="text-xs font-medium">Канцелярські, миючі т</span>
                          <span className="text-xs font-bold">
                            {formatMoney(stationeryFromAPI)} грн.
                          </span>
                        </div>
                      )}
                      {salonCleaningFromAPI > 0 && (
                        <div className="flex justify-between items-center bg-green-100 px-1 py-0.5 rounded">
                          <span className="text-xs font-medium">Прибирання салону</span>
                          <span className="text-xs font-bold">
                            {formatMoney(salonCleaningFromAPI)} грн.
                          </span>
                        </div>
                      )}
                      {productsForGuestsFromAPI > 0 && (
                        <div className="flex justify-between items-center bg-sky-100 px-1 py-0.5 rounded">
                          <span className="text-xs font-medium">Продукти для гостей</span>
                          <span className="text-xs font-bold">
                            {formatMoney(productsForGuestsFromAPI)} грн.
                          </span>
                        </div>
                      )}
                      {hairSalesCommissionFromAPI > 0 && (
                        <div className="flex justify-between items-center bg-purple-100 px-1 py-0.5 rounded">
                          <span className="text-xs font-medium">Комісійні % за продаж волосся</span>
                          <span className="text-xs font-bold">
                            {formatMoney(hairSalesCommissionFromAPI)} грн.
                          </span>
                        </div>
                      )}
                      {acquiring > 0 && (
                        <div className="flex justify-between items-center bg-violet-100 px-1 py-0.5 rounded">
                          <span className="text-xs font-medium">Еквайринг</span>
                          <span className="text-xs font-bold">
                            {formatMoney(acquiring)} грн.
                          </span>
                        </div>
                      )}
                      {acquiring === 0 && (
                        <div className="flex justify-between items-center bg-violet-100 px-1 py-0.5 rounded">
                          <div className="flex items-center gap-1">
                            <span className="text-xs font-medium">Еквайринг</span>
                            <EditExpenseField
                              year={selectedYear}
                              month={selectedMonth}
                              fieldKey="acquiring"
                              label="Еквайринг"
                              currentValue={acquiringManual}
                            />
                          </div>
                          <span className="text-xs font-bold">
                            {formatMoney(acquiringManual)} грн.
                          </span>
                        </div>
                      )}
                      {terminalFromAPI > 0 && (
                        <div className="flex justify-between items-center bg-indigo-100 px-1 py-0.5 rounded">
                          <span className="text-xs font-medium">Термінал</span>
                          <span className="text-xs font-bold">
                            {formatMoney(terminalFromAPI)} грн.
                          </span>
                        </div>
                      )}
                      {utilitiesFromAPI > 0 && (
                        <div className="flex justify-between items-center bg-fuchsia-100 px-1 py-0.5 rounded">
                          <span className="text-xs font-medium">Інтернет, CRM і т д.</span>
                          <span className="text-xs font-bold">
                            {formatMoney(utilitiesFromAPI)} грн.
                          </span>
                        </div>
                      )}
                    </CollapsibleGroup>

                    {/* Бухгалтерія, Податки */}
                    <CollapsibleGroup
                      title="Бухгалтерія, Податки"
                      totalFormatted={formatMoney(accountingTaxesGroupTotal)}
                      defaultCollapsed={true}
                    >
                      {/* Бухгалтерія */}
                      {(accounting > 0 || accountingManual > 0) && (
                        <div className="flex justify-between items-center bg-slate-100 px-1 py-0.5 rounded">
                          <span className="text-xs font-medium">Бухгалтерія</span>
                          {accounting > 0 ? (
                            <span className="text-xs font-bold">
                              {formatMoney(accounting)} грн.
                            </span>
                          ) : (
                            <div className="flex items-center gap-1">
                              <EditExpenseField
                                year={selectedYear}
                                month={selectedMonth}
                                fieldKey="accounting"
                                label="Бухгалтерія"
                                currentValue={accountingManual}
                              />
                              <span className="text-xs font-bold">
                                {formatMoney(accountingManual)} грн.
                              </span>
                            </div>
                          )}
                        </div>
                      )}

                      {/* Податки */}
                      <div className="flex justify-between items-center bg-stone-100 px-1 py-0.5 rounded">
                        <div className="flex items-center gap-1">
                          <span className="text-xs font-medium">Податки</span>
                          {taxesFromAPI === 0 && (
                            <EditExpenseField
                              year={selectedYear}
                              month={selectedMonth}
                              fieldKey="taxes_extra"
                              label="Податки (додатково)"
                              currentValue={taxesExtraManual}
                            />
                          )}
                          {taxesFromAPI > 0 && taxesExtraManual > 0 && (
                            <EditExpenseField
                              year={selectedYear}
                              month={selectedMonth}
                              fieldKey="taxes_extra"
                              label="Податки (додатково)"
                              currentValue={taxesExtraManual}
                            />
                          )}
                        </div>
                        <span className="text-xs font-bold">
                          {formatMoney(taxes)} грн.
                        </span>
                      </div>
                    </CollapsibleGroup>

                  </div>
                );
              })()}
                  </div>
                </section>
                </>
              );
            })()}

              {/* Прибуток */}
          {(() => {
            // Розраховуємо Доходи
            const services = summary?.totals.services || 0;
            const markup = summary && goods ? (summary.totals.goods - goods.cost) : 0;
            const totalIncome = services + markup;

            // Розраховуємо Розходи (використовуємо ту саму логіку, що й в блоці "Розходи")
            const encashment = expenses?.byCategory["Інкасація"] || expenses?.byCategory["Инкасація"] || 0;
            const management = expenses?.byCategory["Управління"] || expenses?.byCategory["Управление"] || 0;
            const productPurchase = expenses?.byCategory["Product purchase"] || 0;
            const investments = expenses?.byCategory["Інвестиції в салон"] || expenses?.byCategory["Инвестиции в салон"] || 0;
            const salaryFromAPI = expenses?.byCategory["Зарплата співробітникам"] || expenses?.byCategory["Team salaries"] || 0;
            const rentFromAPI = expenses?.byCategory["Оренда"] || expenses?.byCategory["Rent"] || 0;
            const rentManual = manualFields.rent || 0;
            const rent = rentFromAPI > 0 ? rentFromAPI : rentManual;
            const accountingFromAPI = expenses?.byCategory["Бухгалтерія"] || expenses?.byCategory["Accounting"] || 0;
            const accountingManual = manualFields.accounting || 0;
            const accounting = accountingFromAPI > 0 ? accountingFromAPI : accountingManual;
            const cmmFromAPI = expenses?.byCategory["Маркетинг"] || expenses?.byCategory["Marketing"] || 0;
            const targetFromAPI = expenses?.byCategory["Таргет оплата роботи маркетологів"] || 0;
            const advertisingFromAPI = expenses?.byCategory["Реклама, Бюджет, ФБ"] || 0;
            const directFromAPI = expenses?.byCategory["Дірект"] || expenses?.byCategory["Direct"] || 0;
            const directManual = manualFields.direct || 0;
            const direct = directFromAPI > 0 ? directFromAPI : directManual;
            const taxesFromAPI = expenses?.byCategory["Податки та збори"] || expenses?.byCategory["Taxes and fees"] || 0;
            const taxesExtraManual = manualFields.taxes_extra || 0;
            const miscExpensesFromAPI = getHospodarskiMiscExpense(expenses);
            const deliveryFromAPI = expenses?.byCategory["Доставка товарів (Нова Пошта)"] || 
                                   expenses?.byCategory["Доставка товарів (Каса Нова Пошта)"] ||
                                   expenses?.byCategory["Доставка товарів"] ||
                                   0;
            const consumablesFromAPI = expenses?.byCategory["Consumables purchase"] || expenses?.byCategory["Закупівля матеріалів"] || 0;
            const stationeryFromAPI = expenses?.byCategory["Канцелярські, миючі товари та засоби"] || 0;
            const salonCleaningFromAPI = expenses?.byCategory["Прибирання салону"] || 0;
            const productsForGuestsFromAPI = expenses?.byCategory["Продукти для гостей"] || 0;
            const hairSalesCommissionFromAPI = expenses?.byCategory["Комісійні % за продаж волосся"] || 0;
            const acquiringFromAPI = expenses?.byCategory["Комісія за еквайринг"] || expenses?.byCategory["Еквайринг"] || expenses?.byCategory["Acquiring"] || 0;
            const acquiringManual = manualFields.acquiring || 0;
            const acquiring = acquiringFromAPI > 0 ? acquiringFromAPI : acquiringManual;
            const terminalFromAPI = getTerminalExpenseFromApi(expenses);
            const utilitiesFromAPI = expenses?.byCategory["Інтернет, CRM і т д."] ||
                                   expenses?.byCategory["Інтеренет, CRM, IP і т. д."] ||
                                   expenses?.byCategory["Комунальні, Інтеренет, ІР і т. д."] || 
                                   expenses?.byCategory["Комунальні, Інтеренет, IP і т. д."] ||
                                   0;
            const repairFromAPI = expenses?.byCategory["Ремонт обладнання, інструментів"] || 0;

            const salary = salaryFromAPI;
            const marketingBaseTotal = cmmFromAPI + targetFromAPI + advertisingFromAPI + direct;
            const marketingTotal = marketingBaseTotal;
            const taxes = taxesFromAPI + taxesExtraManual;
            const otherExpensesTotal = miscExpensesFromAPI + deliveryFromAPI + consumablesFromAPI + stationeryFromAPI + salonCleaningFromAPI + productsForGuestsFromAPI + hairSalesCommissionFromAPI + acquiring + terminalFromAPI + utilitiesFromAPI + repairFromAPI;
            const accountingTaxesTotal = accounting + taxes; // знижки вже в обороті
            const expensesWithoutSalary = rent + marketingTotal + otherExpensesTotal + accountingTaxesTotal;
            const totalExpenses = salary + expensesWithoutSalary;

            // Розраховуємо Прибуток
            const profit = totalIncome - totalExpenses;
            
            // Розраховуємо Чистий прибуток власника (Прибуток - Управління)
            const ownerProfitLocal = profit - management;
            
            // Отримуємо компоненти для інкасації локально (щоб використовувати ті самі значення, що в формулі)
            const costLocal = goods?.cost || 0;
            const productPurchaseLocal = expenses?.byCategory["Product purchase"] || 
                                       expenses?.byCategory["Закуплено товару"] || 
                                       expenses?.byCategory["Закуплений товар"] || 
                                       0;
            const investmentsLocal = expenses?.byCategory["Інвестиції в салон"] || 
                                   expenses?.byCategory["Инвестиции в салон"] || 
                                   expenses?.byCategory["Інвестиції"] ||
                                   0;
            const returnsLocal = expenses?.byCategory["Повернення"] || 
                               expenses?.byCategory["Returns"] ||
                               expenses?.byCategory["Return"] ||
                               0;
            
            const ownerPartsLocal = encashmentOwnerParts(expenses, rent, selectedYear, selectedMonth);
            const fopOrekhovskaPaymentsLocal = ownerPartsLocal.ownerPaid;
            
            // Перераховуємо інкасацію використовуючи локальні значення
            const encashmentLocal = costLocal + ownerProfitLocal + ownerPartsLocal.rentInEncashment - productPurchaseLocal - investmentsLocal + fopOrekhovskaPaymentsLocal - returnsLocal + encashmentComponents.deposits;
            
            // Логуємо для діагностики
            console.log(`[finance-report] 📊 Інкасація локальний розрахунок:`, {
              costLocal,
              ownerProfitLocal,
              rent,
              productPurchaseLocal,
              investmentsLocal,
              fopOrekhovskaPaymentsLocal,
              returnsLocal,
              deposits,
              accountingTaxesTotal,
              calculation: `${costLocal} + ${ownerProfitLocal} + ${ownerPartsLocal.rentInEncashment} - ${productPurchaseLocal} - ${investmentsLocal} + ${fopOrekhovskaPaymentsLocal} - ${returnsLocal} + ${encashmentComponents.deposits}`,
              expected: costLocal + ownerProfitLocal + ownerPartsLocal.rentInEncashment - productPurchaseLocal - investmentsLocal + fopOrekhovskaPaymentsLocal - returnsLocal + encashmentComponents.deposits,
              actual: encashmentLocal,
            });
            
            // Розраховуємо в доларах (якщо курс встановлено)
            const profitUSD = exchangeRate > 0 ? profit / exchangeRate : 0;
            // Консультації й нові клієнти: ручне значення перебиває, інакше — з розділу «Ліди»
            const consultationsAuto = !(manualFields.consultations_count > 0) && leadsStats != null;
            const consultationsShown = consultationsAuto ? leadsStats!.consultations : manualFields.consultations_count || 0;
            const newClientsAuto = !(manualFields.new_paid_clients > 0) && leadsStats != null;
            const newClientsShown = newClientsAuto ? leadsStats!.newClients : manualFields.new_paid_clients || 0;
            const ownerProfitUSD = exchangeRate > 0 ? ownerProfitLocal / exchangeRate : 0;

            return (
              <section className="card bg-base-100 shadow-sm relative flex-1">
                <div className="absolute top-2 right-2 w-6 h-6 bg-red-500 text-white rounded-full flex items-center justify-center text-sm font-bold z-10">4</div>
                <div className="card-body p-1.5 space-y-1">
                  <h2 className="card-title text-xs font-semibold mb-1">Прибуток</h2>
                  
                  {/* Курс долара */}
                  <div className="flex justify-between items-center pb-1 border-b bg-cyan-200 px-1 py-0.5 rounded">
                    <span className="text-xs font-medium">
                      Курс долара
                    </span>
                    <div className="flex items-center gap-2">
                      <p className="text-xs font-bold">
                        {exchangeRate > 0 ? `${exchangeRate.toFixed(2)} грн./USD` : 'Не встановлено'}
                        {exchangeRateSource === "weighted" ? (
                          <span className="ml-1 font-normal text-gray-600" title="Робочий курс кожного дня, зважений на виручку дня. Ручне значення перебиває.">
                            (середньозважений)
                          </span>
                        ) : exchangeRateSource === "manual" ? (
                          <span className="ml-1 font-normal text-gray-600">(вручну)</span>
                        ) : null}
                      </p>
                      <EditExchangeRateField
                        year={selectedYear}
                        month={selectedMonth}
                        currentRate={exchangeRate || 0}
                      />
                    </div>
                  </div>

                  {/* Знижки: лише інформація — оборот уже після знижок */}
                  {discountAmount > 0 && (
                    <DiscountsGroup discountAmount={discountAmount} discountDetails={discountDetails} />
                  )}

                  {/* Баланс складу */}
                  <div className="pt-1 border-t bg-blue-100 px-1 py-0.5 rounded">
                    <div className="flex justify-between items-center">
                      <div>
                        <p className="text-xs font-medium">
                          {warehouseBalanceSource === "native_stock" || warehouseBalanceSource === "kresco_month_snapshot"
                            ? "Баланс складу Kresco"
                            : "Баланс складу Altegio"}
                        </p>
                        <p className="text-xs text-gray-400">
                          на {formatDateHuman(monthRange(selectedYear, selectedMonth).to)} · {warehouseBalanceSourceLabel}
                          {" · "}
                          <Link href="/admin/warehouse" className="underline text-blue-700">
                            відкрити склад
                          </Link>
                        </p>
                      </div>
                      <div className="text-right">
                        <p className="text-xs font-bold tabular-nums">{formatMoney(warehouseBalance)} грн.</p>
                        {exchangeRate > 0 ? (
                          <p className="text-xs text-gray-500 tabular-nums">
                            {formatMoney(warehouseBalance / exchangeRate)} $
                          </p>
                        ) : null}
                      </div>
                    </div>
                  </div>

                  {/* Склади: Товари і Волосся (за знімком залишків Kresco; курс — звітного місяця). Без знімка — прочерк. */}
                  {[
                    {
                      key: "hair",
                      title: warehouseGoodsHairSplit?.hairStorageTitle || "Волосся",
                      uah: warehouseGoodsHairSplit?.hairUah ?? null,
                      prevUah: previousWarehouseGoodsHairSplit?.hairUah ?? null,
                    },
                    {
                      key: "goods",
                      title: "Товари",
                      uah: warehouseGoodsHairSplit?.goodsUah ?? null,
                      prevUah: previousWarehouseGoodsHairSplit?.goodsUah ?? null,
                    },
                  ].map((row) => {
                    // Різниця з попереднім місяцем; невідома, якщо немає знімка за будь-який із двох місяців.
                    const diff = row.uah != null && row.prevUah != null ? row.uah - row.prevUah : null;
                    return (
                      <div key={row.key} className="flex justify-between items-center bg-blue-50 px-1 py-0.5 pl-3 rounded">
                        <div>
                          <p className="text-xs font-medium">Склад {row.title}</p>
                          <p className="text-xs text-gray-400">
                            Різниця:{" "}
                            {diff == null ? (
                              "—"
                            ) : (
                              <span className={`font-semibold ${diff >= 0 ? "text-green-600" : "text-red-600"}`}>
                                {diff >= 0 ? "+" : ""}
                                {formatMoney(diff)} грн.
                                {exchangeRate > 0 ? ` (${diff >= 0 ? "+" : ""}${formatMoney(diff / exchangeRate)} $)` : ""}
                              </span>
                            )}
                          </p>
                        </div>
                        <div className="text-right">
                          <p className="text-xs font-bold tabular-nums">{row.uah != null ? `${formatMoney(row.uah)} грн.` : "—"}</p>
                          <p className="text-xs text-gray-500 tabular-nums">
                            {row.uah != null && exchangeRate > 0 ? `${formatMoney(row.uah / exchangeRate)} $` : "—"}
                          </p>
                        </div>
                      </div>
                    );
                  })}
                  
                  {/* Різниця балансу складу */}
                  <div className="pt-1 border-t bg-green-100 px-1 py-0.5 rounded">
                    <div className="flex justify-between items-center">
                      <div>
                        <p className="text-xs font-medium">Різниця</p>
                        <p className="text-xs text-gray-400">{warehouseBalanceDiff >= 0 ? "Склад збільшився" : "Склад зменшився"}</p>
                      </div>
                      <div className="text-right">
                        <p className={`text-xs font-bold ${warehouseBalanceDiff >= 0 ? 'text-green-600' : 'text-red-600'}`}>
                          {warehouseBalanceDiff >= 0 ? '+' : ''}{formatMoney(warehouseBalanceDiff)} грн.
                        </p>
                      </div>
                    </div>
                  </div>
                  
                  {/* Ліди та клієнти: з розділу «Ліди», ручне поле перебиває */}
                  <div className="pt-1 border-t space-y-1">
                    <h3 className="text-xs uppercase text-gray-500 font-semibold">Ліди та клієнти</h3>
                    
                    {/* Кількість лідів — з розділу «Ліди» (нові ліди місяця) */}
                    <div className="flex justify-between items-center bg-gray-50 px-1 py-0.5 rounded">
                      <span className="text-xs font-medium">Кількість лідів</span>
                      <p className="text-xs font-bold">
                        {leadsStats ? `${formatMoney(leadsStats.leads)} шт.` : "—"}
                        {leadsStats ? <span className="ml-1 font-normal text-gray-500">(з Лідів)</span> : null}
                      </p>
                    </div>

                    {/* Кількість Консультацій */}
                    <div className="flex justify-between items-center bg-gray-50 px-1 py-0.5 rounded">
                      <span className="text-xs font-medium">Кількість Консультацій</span>
                      <div className="flex items-center gap-2">
                        <p className="text-xs font-bold">{formatMoney(consultationsShown)} шт.{consultationsAuto ? <span className="ml-1 font-normal text-gray-500">(з Лідів)</span> : null}</p>
                        <EditNumberField
                          year={selectedYear}
                          month={selectedMonth}
                          fieldKey="consultations_count"
                          label="Кількість Консультацій"
                          currentValue={manualFields.consultations_count || 0}
                          unit="шт."
                        />
                      </div>
                    </div>
                    
                    {/* Нових платних клієнтів */}
                    <div className="flex justify-between items-center bg-gray-50 px-1 py-0.5 rounded">
                      <span className="text-xs font-medium">Нових платних клієнтів</span>
                      <div className="flex items-center gap-2">
                        <p className="text-xs font-bold">{formatMoney(newClientsShown)} шт.{newClientsAuto ? <span className="ml-1 font-normal text-gray-500">(з Лідів)</span> : null}</p>
                        <EditNumberField
                          year={selectedYear}
                          month={selectedMonth}
                          fieldKey="new_paid_clients"
                          label="Нових платних клієнтів"
                          currentValue={manualFields.new_paid_clients || 0}
                          unit="шт."
                        />
                      </div>
                    </div>
                    
                    {/* Вартість 1-го нового клієнта (автоматичне поле) */}
                    {(() => {
                      const cmmFromAPI = expenses?.byCategory["Маркетинг"] || expenses?.byCategory["Marketing"] || 0;
                      const targetFromAPI = expenses?.byCategory["Таргет оплата роботи маркетологів"] || 0;
                      const advertisingFromAPI = expenses?.byCategory["Реклама, Бюджет, ФБ"] || 0;
                      const directFromAPI = expenses?.byCategory["Дірект"] || expenses?.byCategory["Direct"] || 0;
                      const directManual = manualFields.direct || 0;
                      const direct = directFromAPI > 0 ? directFromAPI : directManual;
                      const marketingTotal = cmmFromAPI + targetFromAPI + advertisingFromAPI + direct;
                      const newPaidClients = newClientsShown;
                      const costPerClient = newPaidClients > 0 ? marketingTotal / newPaidClients : 0;
                      
                      return (
                        <div className="flex justify-between items-center pt-1 border-t bg-gray-50 px-1 py-0.5 rounded">
                          <div>
                            <p className="text-xs font-medium">Вартість 1-го нового клієнта</p>
                            <p className="text-xs text-gray-400">(Маркетинг {formatMoney(marketingTotal)} грн. / {newPaidClients} шт.)</p>
                          </div>
                          <p className="text-xs font-bold">{formatMoney(costPerClient)} грн.</p>
                        </div>
                      );
                    })()}
                  </div>
                </div>
              </section>
            );
          })()}
            </div>
          </div>

          <section className="card bg-base-100 shadow-sm relative">
            <div className="absolute top-2 right-2 w-6 h-6 bg-red-500 text-white rounded-full flex items-center justify-center text-sm font-bold z-10">5</div>
            <div className="card-body p-1.5">
              <CollapsibleSection
                title="Динаміка виручки по днях"
                summary={
                  <p className="text-xs text-gray-600">
                    Разом:{" "}
                    <span className="font-semibold">
                      {formatMoney(
                        summary.incomeDaily.reduce(
                          (sum, row) => sum + (row.value || 0),
                          0,
                        ),
                      )}{" "}
                      грн.
                    </span>
                  </p>
                }
                defaultCollapsed={true}
              >
                {summary.incomeDaily.length === 0 ? (
                  <p className="text-xs text-gray-500">
                    Немає даних про виручку по днях за вибраний період.
                  </p>
                ) : (
                  <div className="overflow-x-auto mt-2">
                    <table className="table table-xs">
                      <thead>
                        <tr>
                          <th className="text-xs">Дата</th>
                          <th className="text-right text-xs">Виручка, грн.</th>
                        </tr>
                      </thead>
                      <tbody>
                        {summary.incomeDaily.map((row) => (
                          <tr key={row.date}>
                            <td className="text-xs">{formatDateHuman(row.date)}</td>
                            <td className="text-right text-xs">
                              {formatMoney(row.value)} грн.
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </CollapsibleSection>
            </div>
          </section>
        </>
          )}
        </div>
  );
}


