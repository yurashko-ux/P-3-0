-- Рахунок надходження для поповнення завдатку (зведення з банком після переходу на Kresco)
ALTER TABLE "client_deposit_ledger_entries" ADD COLUMN "incomeAccountId" INTEGER;
ALTER TABLE "client_deposit_ledger_entries" ADD COLUMN "incomeAccountTitle" TEXT;
