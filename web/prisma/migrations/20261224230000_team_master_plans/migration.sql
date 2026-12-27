-- Місячні плани продажів майстрів (Команда → KPI майстрів)
CREATE TABLE "team_master_plans" (
    "id" TEXT NOT NULL,
    "teamMemberId" TEXT NOT NULL,
    "month" TEXT NOT NULL,
    "servicesUah" DOUBLE PRECISION,
    "hairUah" DOUBLE PRECISION,
    "goodsUah" DOUBLE PRECISION,
    "turnoverUah" DOUBLE PRECISION,
    "updatedByName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "team_master_plans_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "team_master_plans_month_idx" ON "team_master_plans"("month");
CREATE UNIQUE INDEX "team_master_plans_teamMemberId_month_key" ON "team_master_plans"("teamMemberId", "month");

ALTER TABLE "team_master_plans" ADD CONSTRAINT "team_master_plans_teamMemberId_fkey" FOREIGN KEY ("teamMemberId") REFERENCES "team_members"("id") ON DELETE CASCADE ON UPDATE CASCADE;
