-- Етап відмови від Altegio: номер рахунку Altegio в оплатах, документах і перерахунках каси — необов'язковий.
-- Головний ключ — власний рахунок Kresco (financeAccountId). Тригери тепер працюють в обидва боки:
--   є номер Altegio → ставимо власний рахунок (як і раніше, поточний код не змінюється);
--   немає номера Altegio, але є власний рахунок → номер Altegio беремо з довідника (якщо він там є).

ALTER TABLE "salon_checkout_payments" ALTER COLUMN "accountId" DROP NOT NULL;
ALTER TABLE "finance_documents" ALTER COLUMN "accountId" DROP NOT NULL;
ALTER TABLE "cash_till_counts" ALTER COLUMN "accountId" DROP NOT NULL;

CREATE INDEX IF NOT EXISTS "salon_checkout_payments_financeAccountId_idx" ON "salon_checkout_payments"("financeAccountId");
CREATE INDEX IF NOT EXISTS "finance_documents_financeAccountId_idx" ON "finance_documents"("financeAccountId");
CREATE INDEX IF NOT EXISTS "finance_documents_counterFinanceAccountId_idx" ON "finance_documents"("counterFinanceAccountId");
CREATE INDEX IF NOT EXISTS "cash_till_counts_financeAccountId_idx" ON "cash_till_counts"("financeAccountId");

-- Номер Altegio і назва власного рахунку (для рядка без номера Altegio).
CREATE OR REPLACE FUNCTION kresco_finance_account_altegio_id(p_id TEXT) RETURNS INTEGER AS $$
  SELECT "altegioAccountId" FROM "finance_accounts" WHERE "id" = p_id;
$$ LANGUAGE sql STABLE;

CREATE OR REPLACE FUNCTION kresco_finance_account_title(p_id TEXT) RETURNS TEXT AS $$
  SELECT "title" FROM "finance_accounts" WHERE "id" = p_id;
$$ LANGUAGE sql STABLE;

CREATE OR REPLACE FUNCTION kresco_fill_payment_finance_account() RETURNS trigger AS $$
BEGIN
  IF NEW."paymentKind" = 'deposit' THEN
    NEW."financeAccountId" := NULL;
    RETURN NEW;
  END IF;
  -- Код змінив лише власний рахунок → номер Altegio підтягуємо з довідника.
  IF TG_OP = 'UPDATE' AND NEW."financeAccountId" IS NOT NULL
     AND NEW."financeAccountId" IS DISTINCT FROM OLD."financeAccountId"
     AND NEW."accountId" IS NOT DISTINCT FROM OLD."accountId" THEN
    NEW."accountId" := kresco_finance_account_altegio_id(NEW."financeAccountId");
    IF COALESCE(btrim(NEW."accountTitle"), '') = '' THEN
      NEW."accountTitle" := kresco_finance_account_title(NEW."financeAccountId");
    END IF;
  ELSIF COALESCE(NEW."accountId", 0) > 0 THEN
    NEW."financeAccountId" := kresco_ensure_finance_account(NEW."accountId", NEW."accountTitle");
  ELSIF NEW."financeAccountId" IS NOT NULL THEN
    NEW."accountId" := kresco_finance_account_altegio_id(NEW."financeAccountId");
    IF COALESCE(btrim(NEW."accountTitle"), '') = '' THEN
      NEW."accountTitle" := kresco_finance_account_title(NEW."financeAccountId");
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION kresco_fill_document_finance_account() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW."financeAccountId" IS NOT NULL
     AND NEW."financeAccountId" IS DISTINCT FROM OLD."financeAccountId"
     AND NEW."accountId" IS NOT DISTINCT FROM OLD."accountId" THEN
    NEW."accountId" := kresco_finance_account_altegio_id(NEW."financeAccountId");
    IF COALESCE(btrim(NEW."accountTitle"), '') = '' THEN
      NEW."accountTitle" := kresco_finance_account_title(NEW."financeAccountId");
    END IF;
  ELSIF COALESCE(NEW."accountId", 0) > 0 THEN
    NEW."financeAccountId" := kresco_ensure_finance_account(NEW."accountId", NEW."accountTitle");
  ELSIF NEW."financeAccountId" IS NOT NULL THEN
    NEW."accountId" := kresco_finance_account_altegio_id(NEW."financeAccountId");
    IF COALESCE(btrim(NEW."accountTitle"), '') = '' THEN
      NEW."accountTitle" := kresco_finance_account_title(NEW."financeAccountId");
    END IF;
  END IF;

  IF TG_OP = 'UPDATE' AND NEW."counterFinanceAccountId" IS NOT NULL
     AND NEW."counterFinanceAccountId" IS DISTINCT FROM OLD."counterFinanceAccountId"
     AND NEW."counterAccountId" IS NOT DISTINCT FROM OLD."counterAccountId" THEN
    NEW."counterAccountId" := kresco_finance_account_altegio_id(NEW."counterFinanceAccountId");
    IF COALESCE(btrim(NEW."counterAccountTitle"), '') = '' THEN
      NEW."counterAccountTitle" := kresco_finance_account_title(NEW."counterFinanceAccountId");
    END IF;
  ELSIF COALESCE(NEW."counterAccountId", 0) > 0 THEN
    NEW."counterFinanceAccountId" := kresco_ensure_finance_account(NEW."counterAccountId", NEW."counterAccountTitle");
  ELSIF NEW."counterFinanceAccountId" IS NOT NULL THEN
    NEW."counterAccountId" := kresco_finance_account_altegio_id(NEW."counterFinanceAccountId");
    IF COALESCE(btrim(NEW."counterAccountTitle"), '') = '' THEN
      NEW."counterAccountTitle" := kresco_finance_account_title(NEW."counterFinanceAccountId");
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION kresco_fill_count_finance_account() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW."financeAccountId" IS NOT NULL
     AND NEW."financeAccountId" IS DISTINCT FROM OLD."financeAccountId"
     AND NEW."accountId" IS NOT DISTINCT FROM OLD."accountId" THEN
    NEW."accountId" := kresco_finance_account_altegio_id(NEW."financeAccountId");
    IF COALESCE(btrim(NEW."accountTitle"), '') = '' THEN
      NEW."accountTitle" := kresco_finance_account_title(NEW."financeAccountId");
    END IF;
  ELSIF COALESCE(NEW."accountId", 0) > 0 THEN
    NEW."financeAccountId" := kresco_ensure_finance_account(NEW."accountId", NEW."accountTitle");
  ELSIF NEW."financeAccountId" IS NOT NULL THEN
    NEW."accountId" := kresco_finance_account_altegio_id(NEW."financeAccountId");
    IF COALESCE(btrim(NEW."accountTitle"), '') = '' THEN
      NEW."accountTitle" := kresco_finance_account_title(NEW."financeAccountId");
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "salon_checkout_payments_fill_finance_account" ON "salon_checkout_payments";
CREATE TRIGGER "salon_checkout_payments_fill_finance_account"
  BEFORE INSERT OR UPDATE OF "accountId", "paymentKind", "financeAccountId" ON "salon_checkout_payments"
  FOR EACH ROW EXECUTE FUNCTION kresco_fill_payment_finance_account();

DROP TRIGGER IF EXISTS "finance_documents_fill_finance_account" ON "finance_documents";
CREATE TRIGGER "finance_documents_fill_finance_account"
  BEFORE INSERT OR UPDATE OF "accountId", "counterAccountId", "financeAccountId", "counterFinanceAccountId" ON "finance_documents"
  FOR EACH ROW EXECUTE FUNCTION kresco_fill_document_finance_account();

DROP TRIGGER IF EXISTS "cash_till_counts_fill_finance_account" ON "cash_till_counts";
CREATE TRIGGER "cash_till_counts_fill_finance_account"
  BEFORE INSERT OR UPDATE OF "accountId", "financeAccountId" ON "cash_till_counts"
  FOR EACH ROW EXECUTE FUNCTION kresco_fill_count_finance_account();
