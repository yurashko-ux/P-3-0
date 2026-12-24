-- Послуга лише в Kresco: під якою послугою Altegio дублювати рядок запису
ALTER TABLE "salon_services" ADD COLUMN "altegioWriteAsServiceId" INTEGER;
ALTER TABLE "salon_services" ADD COLUMN "altegioWriteAsTitle" TEXT;

-- Перенос ручного винятку з коду (ALTEGIO_WRITE_AS): «Капсульне - загущення (від 50г) 1-н майстер»
UPDATE "salon_services"
SET "altegioWriteAsServiceId" = 11940102, "altegioWriteAsTitle" = 'Капсульне нарощування волосся загущення'
WHERE "id" = '6d66ecd8-0b60-4f01-9094-1c3817bf4ec1' AND "altegioWriteAsServiceId" IS NULL;
