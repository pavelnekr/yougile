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
  IF target_date IS NULL OR target_date < DATE '1900-01-01' OR target_date > DATE '9999-12-31'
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
  IF target_month IS NULL OR target_month < DATE '1900-01-01' OR target_month > DATE '9999-12-31'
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

CREATE OR REPLACE FUNCTION production_calendar.remove_shift_engineer(
  target_month date, target_position integer, target_engineer text
) RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $function$
DECLARE
  roster production_calendar.monthly_roster%ROWTYPE;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('production_calendar.add_shift_engineer'));
  DELETE FROM production_calendar.monthly_roster r
  WHERE r.month_start = target_month AND r.roster_position = target_position AND r.engineer_key = target_engineer
  RETURNING r.* INTO roster;
  IF NOT FOUND THEN RETURN 'missing'; END IF;

  IF NOT EXISTS (
    SELECT 1 FROM production_calendar.monthly_roster r
    WHERE r.month_start = target_month AND r.engineer_key = roster.engineer_key
      AND r.service = roster.service AND r.shift_number IS NOT DISTINCT FROM roster.shift_number
  ) THEN
    DELETE FROM production_calendar.engineer_days d
    WHERE d.engineer_key = roster.engineer_key AND d.service = roster.service
      AND d.shift_number IS NOT DISTINCT FROM roster.shift_number
      AND d.schedule_date >= target_month AND d.schedule_date < (target_month + interval '1 month')::date;
  END IF;
  RETURN 'removed';
END;
$function$;

REVOKE ALL ON FUNCTION production_calendar.remove_shift_engineer(date, integer, text) FROM PUBLIC;

-- Статья 112 ТК РФ и постановления Правительства РФ № 1466 (2026) и № 1187 (2027).
CREATE OR REPLACE FUNCTION production_calendar.federal_calendar_exceptions(target_year integer)
RETURNS TABLE (day date, kind text, label text)
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog
AS $function$
  SELECT make_date(target_year, h.month_number, h.day_number), 'holiday', h.label
  FROM (VALUES
    (1, 1, 'Новогодние каникулы'), (1, 2, 'Новогодние каникулы'),
    (1, 3, 'Новогодние каникулы'), (1, 4, 'Новогодние каникулы'),
    (1, 5, 'Новогодние каникулы'), (1, 6, 'Новогодние каникулы'),
    (1, 7, 'Рождество Христово'), (1, 8, 'Новогодние каникулы'),
    (2, 23, 'День защитника Отечества'),
    (3, 8, 'Международный женский день'),
    (5, 1, 'Праздник Весны и Труда'), (5, 9, 'День Победы'),
    (6, 12, 'День России'), (11, 4, 'День народного единства')
  ) AS h(month_number, day_number, label)
  WHERE target_year IN (2026, 2027)
  UNION ALL
  SELECT e.day, e.kind, e.label
  FROM (VALUES
    (DATE '2026-01-09', 'day_off', 'Выходной перенесён с 3 января'),
    (DATE '2026-03-09', 'day_off', 'Выходной перенесён с 8 марта'),
    (DATE '2026-05-11', 'day_off', 'Выходной перенесён с 9 мая'),
    (DATE '2026-12-31', 'day_off', 'Выходной перенесён с 4 января'),
    (DATE '2027-02-20', 'working_weekend', 'Рабочая суббота · выходной перенесён на 22 февраля'),
    (DATE '2027-02-22', 'day_off', 'Выходной перенесён с 20 февраля'),
    (DATE '2027-05-03', 'day_off', 'Выходной перенесён с 1 мая'),
    (DATE '2027-05-10', 'day_off', 'Выходной перенесён с 9 мая'),
    (DATE '2027-06-14', 'day_off', 'Выходной перенесён с 12 июня'),
    (DATE '2027-11-05', 'day_off', 'Выходной перенесён со 2 января'),
    (DATE '2027-12-31', 'day_off', 'Выходной перенесён с 3 января')
  ) AS e(day, kind, label)
  WHERE extract(year FROM e.day) = target_year
  ORDER BY 1;
$function$;

-- Функция читает только общедоступные даты и не обращается к таблицам.
GRANT EXECUTE ON FUNCTION production_calendar.federal_calendar_exceptions(integer) TO PUBLIC;

CREATE OR REPLACE FUNCTION production_calendar.generate_calendar_year(target_year integer)
RETURNS TABLE (outcome text, months_added integer, days_added integer, problem text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $function$
DECLARE
  first_day date;
  last_day date;
  source_month date;
  missing_months date[];
  unsupported_service text;
  missing_anchors text;
  has_five_day_schedule boolean;
  inserted_months integer;
  inserted_days integer;
BEGIN
  IF target_year IS NULL OR target_year NOT BETWEEN 1900 AND 9999 THEN
    RETURN QUERY SELECT 'invalid'::text, 0, 0, NULL::text;
    RETURN;
  END IF;
  first_day := make_date(target_year, 1, 1);
  last_day := make_date(target_year, 12, 31);
  PERFORM pg_advisory_xact_lock(hashtext('production_calendar.add_shift_engineer'));

  SELECT array_agg(m.month::date) INTO missing_months
  FROM generate_series(first_day::timestamp, last_day::timestamp, interval '1 month') AS m(month)
  WHERE NOT EXISTS (
    SELECT 1 FROM production_calendar.monthly_roster r WHERE r.month_start = m.month::date
  );
  IF missing_months IS NOT NULL THEN
    SELECT max(r.month_start) INTO source_month FROM production_calendar.monthly_roster r WHERE r.month_start < first_day;
    IF source_month IS NULL THEN
      RETURN QUERY SELECT 'missing_roster'::text, 0, 0, NULL::text;
      RETURN;
    END IF;
  END IF;

  WITH assignments AS (
    SELECT DISTINCT r.service, r.shift_number
    FROM production_calendar.monthly_roster r
    WHERE r.month_start BETWEEN first_day AND last_day OR r.month_start = source_month
  )
  SELECT min(a.service) FILTER (WHERE NOT (
           (a.shift_number IS NULL AND (
             strpos(a.service, '5/2') > 0 OR a.service = 'Дежурная служба 1/3 (L1)'
           ))
           OR (a.shift_number IS NOT NULL AND a.shift_number BETWEEN 1 AND 4 AND strpos(a.service, '1/3') > 0)
         )),
         string_agg(a.service || ' · смена ' || a.shift_number, ', ' ORDER BY a.service, a.shift_number)
         FILTER (WHERE a.shift_number IS NOT NULL AND NOT EXISTS (
           SELECT 1 FROM production_calendar.engineer_days d
           WHERE d.service = a.service AND d.shift_number = a.shift_number
             AND d.schedule_date < first_day AND d.status = 'work'
         )),
         bool_or(a.shift_number IS NULL)
  INTO unsupported_service, missing_anchors, has_five_day_schedule
  FROM assignments a;
  IF unsupported_service IS NOT NULL THEN
    RETURN QUERY SELECT 'unsupported_service'::text, 0, 0, unsupported_service;
    RETURN;
  END IF;
  IF missing_anchors IS NOT NULL THEN
    RETURN QUERY SELECT 'missing_anchor'::text, 0, 0, missing_anchors;
    RETURN;
  END IF;
  IF has_five_day_schedule AND NOT EXISTS (
    SELECT 1 FROM production_calendar.federal_calendar_exceptions(target_year)
  ) THEN
    RETURN QUERY SELECT 'missing_official_calendar'::text, 0, 0, NULL::text;
    RETURN;
  END IF;

  WITH inserted AS (
    INSERT INTO production_calendar.monthly_roster (
      month_start, roster_position, engineer_key, display_name, service, shift_number, roster_color
    )
    SELECT m.month, r.roster_position, r.engineer_key, r.display_name, r.service, r.shift_number, r.roster_color
    FROM unnest(missing_months) AS m(month)
    CROSS JOIN production_calendar.monthly_roster r
    WHERE r.month_start = source_month
    ON CONFLICT (month_start, roster_position) DO NOTHING
    RETURNING month_start
  )
  SELECT count(DISTINCT month_start)::integer INTO inserted_months FROM inserted;

  WITH anchors AS (
    SELECT d.service, d.shift_number, max(d.schedule_date) AS anchor
    FROM production_calendar.engineer_days d
    WHERE d.schedule_date < first_day AND d.status = 'work' AND d.shift_number IS NOT NULL
    GROUP BY d.service, d.shift_number
  )
  INSERT INTO production_calendar.engineer_days (
    engineer_key, schedule_date, service, shift_number, status, roster_position, roster_color
  )
  SELECT r.engineer_key, day.date::date, r.service, r.shift_number, 'work', r.roster_position, r.roster_color
  FROM production_calendar.monthly_roster r
  LEFT JOIN anchors a ON a.service = r.service AND a.shift_number = r.shift_number
  CROSS JOIN LATERAL generate_series(
    r.month_start::timestamp,
    r.month_start::timestamp + interval '1 month' - interval '1 day',
    interval '1 day'
  ) AS day(date)
  LEFT JOIN production_calendar.federal_calendar_exceptions(target_year) e ON e.day = day.date::date
  WHERE r.month_start BETWEEN first_day AND last_day
    AND CASE WHEN r.shift_number IS NULL THEN COALESCE(e.kind = 'working_weekend', extract(isodow FROM day.date) <= 5)
             ELSE (day.date::date - a.anchor) % 4 = 0
        END
  ON CONFLICT (engineer_key, schedule_date) DO NOTHING;
  GET DIAGNOSTICS inserted_days = ROW_COUNT;

  RETURN QUERY SELECT 'saved'::text, inserted_months, inserted_days, NULL::text;
END;
$function$;

REVOKE ALL ON FUNCTION production_calendar.generate_calendar_year(integer) FROM PUBLIC;

COMMIT;

-- Выполните отдельно, подставив роль подключения из проверки в портале.
-- GRANT EXECUTE ON FUNCTION production_calendar.set_day_status(date, integer, text, text, text) TO "роль_подключения";
-- GRANT EXECUTE ON FUNCTION production_calendar.add_shift_engineer(date, text, integer, text) TO "роль_подключения";
-- GRANT EXECUTE ON FUNCTION production_calendar.remove_shift_engineer(date, integer, text) TO "роль_подключения";
-- GRANT EXECUTE ON FUNCTION production_calendar.generate_calendar_year(integer) TO "роль_подключения";
