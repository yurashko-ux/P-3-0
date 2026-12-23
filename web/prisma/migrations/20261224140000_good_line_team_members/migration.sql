-- Виконавці товару в записі працівниками Kresco (як teamMemberIdsJson у рядках послуг).
-- Тригер заповнює зі staffIdsJson (номери Altegio), якщо код не передав працівників сам.

ALTER TABLE "salon_appointment_good_lines" ADD COLUMN IF NOT EXISTS "teamMemberIdsJson" TEXT;

DROP TRIGGER IF EXISTS "salon_appointment_good_lines_fill_team_members" ON "salon_appointment_good_lines";
CREATE TRIGGER "salon_appointment_good_lines_fill_team_members"
  BEFORE INSERT OR UPDATE OF "staffIdsJson", "teamMemberIdsJson" ON "salon_appointment_good_lines"
  FOR EACH ROW EXECUTE FUNCTION kresco_fill_line_team_members();

UPDATE "salon_appointment_good_lines"
  SET "teamMemberIdsJson" = kresco_staff_json_to_team_members("staffIdsJson")
  WHERE "teamMemberIdsJson" IS NULL AND "staffIdsJson" IS NOT NULL;
