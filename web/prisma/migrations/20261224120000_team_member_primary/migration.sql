-- Етап відмови від Altegio: працівник Kresco (TeamMember) — головний ключ майстра.
-- Номер майстра Altegio в учасниках запису і графіку стає необов'язковим.
-- Тригери працюють в обидва боки:
--   є номер Altegio → працівник Kresco (як і раніше, поточний код не змінюється);
--   немає номера Altegio, але є працівник → номер Altegio з картки працівника (якщо він там є).
-- Виконавці послуги: поруч зі staffIdsJson (номери Altegio) — teamMemberIdsJson (працівники Kresco).

ALTER TABLE "salon_appointment_participants" ALTER COLUMN "altegioStaffId" DROP NOT NULL;
ALTER TABLE "team_work_days" ALTER COLUMN "altegioStaffId" DROP NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS "salon_appointment_participants_appointmentId_teamMemberId_key"
  ON "salon_appointment_participants"("appointmentId", "teamMemberId");
CREATE UNIQUE INDEX IF NOT EXISTS "team_work_days_teamMemberId_kyivDay_key"
  ON "team_work_days"("teamMemberId", "kyivDay");

CREATE OR REPLACE FUNCTION kresco_fill_team_member_id() RETURNS trigger AS $$
DECLARE
  v_staff INTEGER;
BEGIN
  -- Немає номера Altegio: працівник Kresco головний, номер Altegio — з його картки (нуль/порожнє не перезаписуємо порожнім)
  IF NEW."altegioStaffId" IS NULL OR NEW."altegioStaffId" <= 0 THEN
    IF NEW."teamMemberId" IS NOT NULL THEN
      SELECT t."altegioStaffId" INTO v_staff FROM "team_members" t WHERE t."id" = NEW."teamMemberId";
      IF v_staff IS NOT NULL AND v_staff > 0 THEN
        NEW."altegioStaffId" := v_staff;
      END IF;
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' AND NEW."teamMemberId" IS NOT NULL THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE'
     AND NEW."altegioStaffId" IS NOT DISTINCT FROM OLD."altegioStaffId"
     AND NEW."teamMemberId" IS NOT NULL THEN
    RETURN NEW;
  END IF;
  SELECT t."id" INTO NEW."teamMemberId" FROM "team_members" t WHERE t."altegioStaffId" = NEW."altegioStaffId";
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- Виконавці послуги працівниками Kresco
ALTER TABLE "salon_appointment_lines" ADD COLUMN IF NOT EXISTS "teamMemberIdsJson" TEXT;

-- JSON-масив номерів Altegio → JSON-масив id працівників Kresco (той самий порядок; без працівника — пропускаємо)
CREATE OR REPLACE FUNCTION kresco_staff_json_to_team_members(p_json TEXT) RETURNS TEXT AS $$
DECLARE
  v_result TEXT;
BEGIN
  IF p_json IS NULL OR btrim(p_json) = '' THEN
    RETURN NULL;
  END IF;
  SELECT COALESCE(json_agg(t."id" ORDER BY x.ord)::text, '[]')
    INTO v_result
    FROM json_array_elements_text(p_json::json) WITH ORDINALITY AS x(val, ord)
    JOIN "team_members" t ON t."altegioStaffId" = NULLIF(x.val, '')::int;
  RETURN v_result;
EXCEPTION WHEN others THEN
  RETURN NULL;
END;
$$ LANGUAGE plpgsql STABLE;

CREATE OR REPLACE FUNCTION kresco_fill_line_team_members() RETURNS trigger AS $$
BEGIN
  -- Код сам передав працівників Kresco — не чіпаємо
  IF TG_OP = 'INSERT' AND NEW."teamMemberIdsJson" IS NOT NULL THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE'
     AND (NEW."staffIdsJson" IS NOT DISTINCT FROM OLD."staffIdsJson"
          OR NEW."teamMemberIdsJson" IS DISTINCT FROM OLD."teamMemberIdsJson") THEN
    RETURN NEW;
  END IF;
  NEW."teamMemberIdsJson" := kresco_staff_json_to_team_members(NEW."staffIdsJson");
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "salon_appointment_lines_fill_team_members" ON "salon_appointment_lines";
CREATE TRIGGER "salon_appointment_lines_fill_team_members"
  BEFORE INSERT OR UPDATE OF "staffIdsJson", "teamMemberIdsJson" ON "salon_appointment_lines"
  FOR EACH ROW EXECUTE FUNCTION kresco_fill_line_team_members();

UPDATE "salon_appointment_lines"
  SET "teamMemberIdsJson" = kresco_staff_json_to_team_members("staffIdsJson")
  WHERE "teamMemberIdsJson" IS NULL AND "staffIdsJson" IS NOT NULL;
