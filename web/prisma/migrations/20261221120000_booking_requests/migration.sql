-- Заявки на запис з WhatsApp-бота (сірі блоки в журналі)
CREATE TABLE IF NOT EXISTS "booking_requests" (
    "id" TEXT NOT NULL,
    "botRequestId" TEXT NOT NULL,
    "waId" TEXT NOT NULL,
    "clientName" TEXT,
    "service" TEXT NOT NULL,
    "kyivDay" TEXT NOT NULL,
    "time" TEXT NOT NULL,
    "datetime" TIMESTAMP(3) NOT NULL,
    "seanceLength" INTEGER NOT NULL DEFAULT 7200,
    "photoCount" INTEGER NOT NULL DEFAULT 0,
    "altegioStaffId" INTEGER,
    "leadSourceCode" TEXT,
    "status" TEXT NOT NULL DEFAULT 'new',
    "appointmentId" TEXT,
    "directClientId" TEXT,
    "handledBy" TEXT,
    "handledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "booking_requests_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "booking_requests_botRequestId_key" ON "booking_requests"("botRequestId");
CREATE INDEX IF NOT EXISTS "booking_requests_kyivDay_status_idx" ON "booking_requests"("kyivDay", "status");
CREATE INDEX IF NOT EXISTS "booking_requests_waId_idx" ON "booking_requests"("waId");
