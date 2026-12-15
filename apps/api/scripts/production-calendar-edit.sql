BEGIN;

CREATE OR REPLACE FUNCTION production_calendar.set_day_status(
  target_date date,
  target_position integer,
  target_engineer text,
  expected_status text,
  next_status text
) RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $function$
DECLARE
  roster production_calendar.monthly_roster%ROWTYPE;
  current_day production_calendar.engineer_days%ROWTYPE;
BEGIN
  IF target_date IS NULL OR target_date < DATE '2026-01-01' OR target_date >= DATE '2027-01-01'
     OR (next_status IS NOT NULL AND next_status NOT IN (
       'work', 'vacation', 'sick_leave', 'business_trip', 'training_or_onboarding'
     )) THEN
    RETURN 'invalid';
  END IF;

  SELECT * INTO roster FROM production_calendar.monthly_roster
  WHERE month_start = date_trunc('month', target_date::timestamp)::date
    AND roster_position = target_position AND engineer_key = target_engineer
  FOR UPDATE;
  IF NOT FOUND THEN RETURN 'missing'; END IF;

  SELECT * INTO current_day FROM production_calendar.engineer_days
  WHERE engineer_key = roster.engineer_key AND schedule_date = target_date
  FOR UPDATE;
  IF FOUND AND (current_day.service IS DISTINCT FROM roster.service
    OR current_day.shift_number IS DISTINCT FROM roster.shift_number) THEN
    RETURN 'conflict';
  END IF;
  IF current_day.status IS DISTINCT FROM expected_status THEN RETURN 'conflict'; END IF;
  IF current_day.status IS NOT DISTINCT FROM next_status THEN RETURN 'saved'; END IF;

  IF next_status IS NULL THEN
    DELETE FROM production_calendar.engineer_days
    WHERE engineer_key = roster.engineer_key AND schedule_date = target_date;
  ELSIF current_day.status IS NULL THEN
    INSERT INTO production_calendar.engineer_days (
      engineer_key, schedule_date, service, shift_number, status, roster_position, roster_color
    ) VALUES (
      roster.engineer_key, target_date, roster.service, roster.shift_number, next_status,
      roster.roster_position, roster.roster_color
    )
    ON CONFLICT (engineer_key, schedule_date) DO NOTHING;
    IF NOT FOUND THEN RETURN 'conflict'; END IF;
  ELSE
    UPDATE production_calendar.engineer_days SET status = next_status
    WHERE engineer_key = roster.engineer_key AND schedule_date = target_date;
  END IF;
  RETURN 'saved';
END;
$function$;

REVOKE ALL ON FUNCTION production_calendar.set_day_status(date, integer, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION production_calendar.set_day_status(date, integer, text, text, text) TO portal_calendar_reader;

CREATE OR REPLACE FUNCTION production_calendar.add_shift_engineer(
  target_month date, target_service text, target_shift integer, engineer_name text
) RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $function$
DECLARE
  target_key text;
  next_position integer;
BEGIN
  IF target_month IS NULL OR target_month < DATE '2026-01-01' OR target_month >= DATE '2027-01-01'
     OR extract(day FROM target_month) <> 1
     OR (target_shift IS NULL AND target_service IS DISTINCT FROM 'Дневная смена 5/2')
     OR (target_shift IS NOT NULL AND target_shift NOT BETWEEN 1 AND 4)
     OR engineer_name IS NULL OR char_length(btrim(engineer_name)) NOT BETWEEN 3 AND 120 THEN
    RETURN 'invalid';
  END IF;
  engineer_name := regexp_replace(btrim(engineer_name), '[[:space:]]+', ' ', 'g');
  PERFORM pg_advisory_xact_lock(hashtext('production_calendar.add_shift_engineer'));
  IF NOT EXISTS (SELECT 1 FROM production_calendar.monthly_roster
    WHERE month_start = target_month AND service = target_service
      AND shift_number IS NOT DISTINCT FROM target_shift) THEN
    RETURN 'missing';
  END IF;

  target_key := replace(lower(engineer_name), 'ё', 'е');
  IF EXISTS (SELECT 1 FROM production_calendar.monthly_roster
    WHERE month_start = target_month AND engineer_key = target_key) THEN
    RETURN 'duplicate';
  END IF;
  SELECT COALESCE(max(roster_position), 0) + 1 INTO next_position
  FROM production_calendar.monthly_roster WHERE month_start = target_month;

  INSERT INTO production_calendar.engineers (engineer_key, full_name, service, shift_number)
  VALUES (target_key, engineer_name, target_service, target_shift)
  ON CONFLICT (engineer_key) DO NOTHING;
  INSERT INTO production_calendar.monthly_roster (
    month_start, roster_position, engineer_key, display_name, service, shift_number
  ) VALUES (target_month, next_position, target_key, engineer_name, target_service, target_shift);
  RETURN 'saved';
END;
$function$;

REVOKE ALL ON FUNCTION production_calendar.add_shift_engineer(date, text, integer, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION production_calendar.add_shift_engineer(date, text, integer, text) TO portal_calendar_reader;

COMMIT;
