-- Офлайн-джерела лідів (QR на флаєрах): номер QR і події «сканування» / «написав у WhatsApp».
ALTER TABLE "lead_sources" ADD COLUMN IF NOT EXISTS "qrNumber" INTEGER;
CREATE UNIQUE INDEX IF NOT EXISTS "lead_sources_qrNumber_key" ON "lead_sources"("qrNumber");

CREATE TABLE IF NOT EXISTS "lead_source_qr_events" (
    "id" TEXT NOT NULL,
    "sourceCode" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "waId" TEXT,
    "userAgent" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "lead_source_qr_events_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "lead_source_qr_events_type_sourceCode_waId_key" ON "lead_source_qr_events"("type", "sourceCode", "waId");
CREATE INDEX IF NOT EXISTS "lead_source_qr_events_sourceCode_createdAt_idx" ON "lead_source_qr_events"("sourceCode", "createdAt");
CREATE INDEX IF NOT EXISTS "lead_source_qr_events_waId_idx" ON "lead_source_qr_events"("waId");
