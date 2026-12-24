-- Архів складських операцій Altegio (етап 2.10)
CREATE TABLE IF NOT EXISTS "altegio_storage_transaction_archive" (
  "id" TEXT NOT NULL,
  "companyId" TEXT NOT NULL,
  "altegioId" INTEGER NOT NULL,
  "documentId" INTEGER,
  "typeId" INTEGER,
  "typeTitle" TEXT,
  "kyivDay" TEXT NOT NULL,
  "occurredAt" TIMESTAMP(3),
  "goodId" INTEGER,
  "goodTitle" TEXT,
  "storageId" INTEGER,
  "storageTitle" TEXT,
  "amount" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "costPerUnit" DOUBLE PRECISION,
  "cost" DOUBLE PRECISION,
  "discount" DOUBLE PRECISION,
  "recordId" INTEGER,
  "clientId" INTEGER,
  "masterId" INTEGER,
  "deleted" BOOLEAN NOT NULL DEFAULT false,
  "rawData" JSONB NOT NULL,
  "syncedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "altegio_storage_transaction_archive_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "altegio_storage_transaction_archive_companyId_altegioId_key" ON "altegio_storage_transaction_archive"("companyId", "altegioId");
CREATE INDEX IF NOT EXISTS "altegio_storage_transaction_archive_companyId_kyivDay_idx" ON "altegio_storage_transaction_archive"("companyId", "kyivDay");
CREATE INDEX IF NOT EXISTS "altegio_storage_transaction_archive_goodId_idx" ON "altegio_storage_transaction_archive"("goodId");
CREATE INDEX IF NOT EXISTS "altegio_storage_transaction_archive_documentId_idx" ON "altegio_storage_transaction_archive"("documentId");
