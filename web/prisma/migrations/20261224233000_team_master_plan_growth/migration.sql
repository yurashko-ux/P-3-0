-- План майстра рахується автоматично: середнє за 3 місяці плюс відсоток зростання
ALTER TABLE "team_master_plans" ADD COLUMN IF NOT EXISTS "growthPct" DOUBLE PRECISION;
