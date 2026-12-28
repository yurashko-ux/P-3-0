-- Денна статистика реклами по оголошеннях (Meta, далі Google)
CREATE TABLE IF NOT EXISTS "ad_daily_stats" (
    "id" TEXT NOT NULL,
    "platform" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "day" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "campaignName" TEXT NOT NULL,
    "adId" TEXT NOT NULL,
    "adName" TEXT NOT NULL,
    "currency" TEXT NOT NULL,
    "spend" DECIMAL(12,2) NOT NULL,
    "impressions" INTEGER NOT NULL DEFAULT 0,
    "reach" INTEGER NOT NULL DEFAULT 0,
    "linkClicks" INTEGER NOT NULL DEFAULT 0,
    "conversations" INTEGER NOT NULL DEFAULT 0,
    "landingPageViews" INTEGER NOT NULL DEFAULT 0,
    "syncedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ad_daily_stats_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "ad_daily_stats_platform_accountId_day_adId_key" ON "ad_daily_stats"("platform", "accountId", "day", "adId");
CREATE INDEX IF NOT EXISTS "ad_daily_stats_day_idx" ON "ad_daily_stats"("day");
CREATE INDEX IF NOT EXISTS "ad_daily_stats_adId_idx" ON "ad_daily_stats"("adId");
