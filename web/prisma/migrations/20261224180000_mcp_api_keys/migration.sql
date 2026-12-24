-- Токени доступу для асистентів команди (MCP / API) і журнал їхніх дій
-- CreateTable
CREATE TABLE "mcp_api_keys" (
    "id" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "userId" TEXT,
    "teamMemberId" TEXT,
    "holderName" TEXT NOT NULL,
    "keyPrefix" TEXT NOT NULL,
    "keyHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "lastUsedAt" TIMESTAMP(3),
    "createdByName" TEXT NOT NULL,
    "blockedAt" TIMESTAMP(3),
    "blockedReason" TEXT,
    "revokedAt" TIMESTAMP(3),
    "revokedByName" TEXT,
    "revokedReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "mcp_api_keys_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mcp_audit_logs" (
    "id" TEXT NOT NULL,
    "keyId" TEXT,
    "userId" TEXT,
    "memberId" TEXT,
    "actorName" TEXT,
    "role" TEXT,
    "tool" TEXT NOT NULL,
    "args" TEXT,
    "clientIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "taskIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "rowCount" INTEGER,
    "result" TEXT NOT NULL,
    "error" TEXT,
    "ip" TEXT,
    "durationMs" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "mcp_audit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "mcp_api_keys_keyHash_key" ON "mcp_api_keys"("keyHash");

-- CreateIndex
CREATE INDEX "mcp_api_keys_userId_idx" ON "mcp_api_keys"("userId");

-- CreateIndex
CREATE INDEX "mcp_api_keys_teamMemberId_idx" ON "mcp_api_keys"("teamMemberId");

-- CreateIndex
CREATE INDEX "mcp_api_keys_createdAt_idx" ON "mcp_api_keys"("createdAt");

-- CreateIndex
CREATE INDEX "mcp_audit_logs_createdAt_idx" ON "mcp_audit_logs"("createdAt");

-- CreateIndex
CREATE INDEX "mcp_audit_logs_keyId_createdAt_idx" ON "mcp_audit_logs"("keyId", "createdAt");

-- AddForeignKey
ALTER TABLE "mcp_api_keys" ADD CONSTRAINT "mcp_api_keys_userId_fkey" FOREIGN KEY ("userId") REFERENCES "app_users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mcp_api_keys" ADD CONSTRAINT "mcp_api_keys_teamMemberId_fkey" FOREIGN KEY ("teamMemberId") REFERENCES "team_members"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Один невідкликаний токен на людину в ролі (Prisma не вміє часткових індексів у схемі)
CREATE UNIQUE INDEX "mcp_api_keys_live_user_role_key" ON "mcp_api_keys"("userId", "role") WHERE "revokedAt" IS NULL AND "userId" IS NOT NULL;
CREATE UNIQUE INDEX "mcp_api_keys_live_member_role_key" ON "mcp_api_keys"("teamMemberId", "role") WHERE "revokedAt" IS NULL AND "teamMemberId" IS NOT NULL;
