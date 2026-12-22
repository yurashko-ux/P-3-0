-- Штрихкод виробника (EAN/UPC) у картці товару: сканер на прийомці й переобліку знаходить товар без нашої QR-етикетки
ALTER TABLE "warehouse_products" ADD COLUMN IF NOT EXISTS "barcode" TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS "warehouse_products_barcode_key" ON "warehouse_products"("barcode");
