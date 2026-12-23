-- Розрахунки із зарплати: виплати, премії, утримання, залишок на старт
CREATE TABLE IF NOT EXISTS "team_pay_entries" (
    "id" TEXT NOT NULL,
    "teamMemberId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "amountUah" DOUBLE PRECISION NOT NULL,
    "kyivDay" TEXT NOT NULL,
    "comment" TEXT,
    "financeDocumentId" TEXT,
    "altegioTransactionId" TEXT,
    "ownsDocument" BOOLEAN NOT NULL DEFAULT false,
    "accountTitle" TEXT,
    "createdByUserId" TEXT,
    "createdByName" TEXT,
    "voidedAt" TIMESTAMP(3),
    "voidedByName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "team_pay_entries_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "team_pay_entries_financeDocumentId_key" ON "team_pay_entries"("financeDocumentId");
CREATE UNIQUE INDEX IF NOT EXISTS "team_pay_entries_altegioTransactionId_key" ON "team_pay_entries"("altegioTransactionId");
CREATE INDEX IF NOT EXISTS "team_pay_entries_teamMemberId_kyivDay_idx" ON "team_pay_entries"("teamMemberId", "kyivDay");
CREATE INDEX IF NOT EXISTS "team_pay_entries_kind_idx" ON "team_pay_entries"("kind");

DO $$ BEGIN
  ALTER TABLE "team_pay_entries" ADD CONSTRAINT "team_pay_entries_teamMemberId_fkey"
    FOREIGN KEY ("teamMemberId") REFERENCES "team_members"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
