import { Prisma, type PrismaClient } from "@prisma/client";
import { z } from "zod";
import { getDapsDatabase, quoteDapsSchema } from "../daps/database.js";

export const productionCalendarSettingKey = "ltp2:production-calendar";
export const defaultProductionCalendarSchema = "production_calendar";
export const productionCalendarSchema = z.string().trim().regex(/^[A-Za-z_][A-Za-z0-9_]{0,62}$/, "Укажите имя схемы PostgreSQL: латинские буквы, цифры и _, начиная с буквы или _.");

export async function loadProductionCalendarSchema(prisma: PrismaClient) {
  const setting = await prisma.appSetting.findUnique({ where: { key: productionCalendarSettingKey }, select: { value: true } });
  return setting ? productionCalendarSchema.parse(setting.value) : null;
}

export async function getProductionCalendar(prisma: PrismaClient, legacyDb: PrismaClient | null) {
  const saved = await loadProductionCalendarSchema(prisma);
  const db = saved ? await getDapsDatabase(prisma) : legacyDb;
  return { db, schema: Prisma.raw(quoteDapsSchema(saved ?? defaultProductionCalendarSchema)) };
}

export async function loadFederalCalendar(db: PrismaClient, schema: Prisma.Sql, year: number) {
  try {
    return await db.$queryRaw<{ date: string; kind: "holiday" | "day_off" | "working_weekend"; label: string }[]>`
      SELECT to_char(day, 'YYYY-MM-DD') AS date, kind, label
      FROM ${schema}.federal_calendar_exceptions(${year}::integer)
    `;
  } catch (error) {
    const code = error instanceof Prisma.PrismaClientKnownRequestError ? error.meta?.code : undefined;
    if (code === "42883" || code === "42501") return null;
    throw error;
  }
}

const requiredColumns = {
  engineers: ["engineer_key", "full_name", "service", "shift_number"],
  engineer_days: ["engineer_key", "schedule_date", "service", "shift_number", "status", "roster_position", "roster_color"],
  monthly_roster: ["month_start", "roster_position", "engineer_key", "display_name", "service", "shift_number", "roster_color"]
};

const editFunctions = ["set_day_status(date,integer,text,text,text)", "add_shift_engineer(date,text,integer,text)",
  "remove_shift_engineer(date,integer,text)", "generate_calendar_year(integer)", "federal_calendar_exceptions(integer)"];

export async function checkProductionCalendar(db: Pick<PrismaClient, "$queryRaw">, schema: string) {
  const [namespace] = await db.$queryRaw<{ role: string; exists: boolean; usage: boolean | null }[]>`
    SELECT current_user::text AS role, n.oid IS NOT NULL AS exists,
           pg_catalog.has_schema_privilege(n.oid, 'USAGE') AS usage
    FROM (SELECT 1) AS probe LEFT JOIN pg_catalog.pg_namespace n ON n.nspname = ${schema}
  `;
  const issues: string[] = [];
  const editingIssues: string[] = [];
  if (!namespace.exists) return { role: namespace.role, issues: [`Схема «${schema}» не найдена.`], editingIssues };
  if (!namespace.usage) issues.push(`У роли «${namespace.role}» нет права USAGE на схему «${schema}».`);

  const columns = await db.$queryRaw<{ tableName: string; columnName: string | null; readable: boolean | null }[]>`
    SELECT c.relname::text AS "tableName", a.attname::text AS "columnName",
           pg_catalog.has_column_privilege(c.oid, a.attnum, 'SELECT') AS readable
    FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    LEFT JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
    WHERE n.nspname = ${schema} AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
      AND c.relname IN (${Prisma.join(Object.keys(requiredColumns))})
  `;
  for (const [table, required] of Object.entries(requiredColumns)) {
    const found = columns.filter((column) => column.tableName === table);
    if (!found.length) {
      issues.push(`Таблица «${table}» не найдена.`);
      continue;
    }
    const missing = required.filter((name) => !found.some((column) => column.columnName === name));
    // Чтение engineer_days через to_jsonb(d) использует всю строку таблицы.
    const denied = found.filter((column) => column.columnName && (table === "engineer_days" || required.includes(column.columnName)) && !column.readable);
    if (missing.length) issues.push(`В «${table}» отсутствуют столбцы: ${missing.join(", ")}.`);
    if (denied.length) issues.push(`Нет права SELECT на «${table}»: ${denied.map((column) => column.columnName).join(", ")}.`);
  }

  if (!issues.length) {
    const signatures = editFunctions.map((signature) => `${quoteDapsSchema(schema)}.${signature}`);
    const routines = await db.$queryRaw<{ signature: string; exists: boolean; executable: boolean | null }[]>`
      SELECT signature, routine IS NOT NULL AS exists,
             pg_catalog.has_function_privilege(routine::oid, 'EXECUTE') AS executable
      FROM unnest(ARRAY[${Prisma.join(signatures)}]::text[]) AS signatures(signature)
      CROSS JOIN LATERAL (SELECT pg_catalog.to_regprocedure(signature) AS routine) AS lookup
    `;
    for (const routine of routines) {
      if (!routine.exists) editingIssues.push(`Функция ${routine.signature} не найдена.`);
      else if (!routine.executable) editingIssues.push(`Нет права EXECUTE на ${routine.signature}.`);
    }
  }
  return { role: namespace.role, issues, editingIssues };
}
