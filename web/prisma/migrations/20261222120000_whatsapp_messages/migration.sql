-- Історія переписок WhatsApp-бота
CREATE TABLE IF NOT EXISTS "whatsapp_messages" (
    "id" TEXT NOT NULL,
    "wamid" TEXT,
    "waId" TEXT NOT NULL,
    "direction" TEXT NOT NULL,
    "type" TEXT,
    "text" TEXT,
    "mediaId" TEXT,
    "name" TEXT,
    "sentBy" TEXT,
    "status" TEXT,
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "whatsapp_messages_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "whatsapp_messages_wamid_key" ON "whatsapp_messages"("wamid");
CREATE INDEX IF NOT EXISTS "whatsapp_messages_waId_createdAt_idx" ON "whatsapp_messages"("waId", "createdAt");
CREATE INDEX IF NOT EXISTS "whatsapp_messages_createdAt_idx" ON "whatsapp_messages"("createdAt");
