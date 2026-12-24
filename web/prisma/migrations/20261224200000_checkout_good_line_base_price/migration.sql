-- Базова ціна товару в рядку чека (для знижок на товари після перемикання на Kresco)
ALTER TABLE "salon_checkout_good_lines" ADD COLUMN IF NOT EXISTS "basePrice" DOUBLE PRECISION;
