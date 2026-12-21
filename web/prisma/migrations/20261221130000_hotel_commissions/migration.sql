-- Комісії адміністраторам готелів (офлайн-джерела QR)
ALTER TABLE "lead_sources" ADD COLUMN IF NOT EXISTS "contactName" TEXT;
ALTER TABLE "lead_sources" ADD COLUMN IF NOT EXISTS "commissionPercent" DOUBLE PRECISION;

CREATE TABLE IF NOT EXISTS "hotel_commission_payouts" (
    "id" TEXT NOT NULL,
    "sourceCode" TEXT NOT NULL,
    "amount" DOUBLE PRECISION NOT NULL,
    "kyivDay" TEXT NOT NULL,
    "accountId" INTEGER,
    "accountTitle" TEXT,
    "financeDocumentId" TEXT,
    "comment" TEXT,
    "createdBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "hotel_commission_payouts_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "hotel_commission_payouts_sourceCode_idx" ON "hotel_commission_payouts"("sourceCode");

CREATE TABLE IF NOT EXISTS "hotel_commissions" (
    "id" TEXT NOT NULL,
    "sourceCode" TEXT NOT NULL,
    "directClientId" TEXT NOT NULL,
    "waId" TEXT,
    "appointmentId" TEXT NOT NULL,
    "kyivDay" TEXT NOT NULL,
    "clientName" TEXT,
    "checkTotal" DOUBLE PRECISION NOT NULL,
    "percent" DOUBLE PRECISION NOT NULL,
    "amount" DOUBLE PRECISION NOT NULL,
    "payoutId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "hotel_commissions_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "hotel_commissions_appointmentId_key" ON "hotel_commissions"("appointmentId");
CREATE UNIQUE INDEX IF NOT EXISTS "hotel_commissions_sourceCode_directClientId_key" ON "hotel_commissions"("sourceCode", "directClientId");
CREATE INDEX IF NOT EXISTS "hotel_commissions_sourceCode_idx" ON "hotel_commissions"("sourceCode");
CREATE INDEX IF NOT EXISTS "hotel_commissions_payoutId_idx" ON "hotel_commissions"("payoutId");
DO $$ BEGIN
  ALTER TABLE "hotel_commissions" ADD CONSTRAINT "hotel_commissions_payoutId_fkey" FOREIGN KEY ("payoutId") REFERENCES "hotel_commission_payouts"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
