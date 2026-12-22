import { PortalRole, Prisma, PrismaClient } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireRole, requireWorkspaceAccess } from "../auth/service.js";
import { annotateLog } from "../logs/service.js";
import { countVacationDays, defaultVacationAllowance, vacationUsage } from "./allowance.js";
import { config } from "../../config.js";
import { normalizeEngineerName } from "../../lib/engineer-name.js";
import { getProductionCalendar, loadFederalCalendar } from "./production-database.js";

const calendarDate = z.string().date().refine((value) => value >= "1900-01-01", "Укажите дату начиная с 1900 года.");
const vacationSchema = z.object({ startDate: calendarDate, endDate: calendarDate }).strict()
  .refine(({ startDate, endDate }) => startDate <= endDate, "Дата окончания должна быть не раньше даты начала.");
const yearSchema = z.coerce.number().int().min(1900).max(9999);
const querySchema = z.object({ year: yearSchema });
const productionYear = z.number().int().min(1900).max(9999);
const allowanceQuery = z.object({ employeeId: z.string().min(1).max(100), year: yearSchema });
const allowanceUpdate = allowanceQuery.extend({ days: z.number().int().min(0).max(366).nullable() }).strict();
const productionDayStatus = z.enum(["work", "vacation", "sick_leave", "business_trip", "training_or_onboarding"]);
const productionDayUpdate = z.object({
  date: calendarDate,
  position: z.number().int().positive().max(10000),
  engineerId: z.string().min(1).max(250),
  expectedStatus: productionDayStatus.nullable(),
  status: productionDayStatus.nullable()
}).strict();
const productionPeriodUpdate = z.object({
  status: productionDayStatus.nullable(),
  cells: z.array(productionDayUpdate.omit({ status: true })).min(1).max(5000)
}).strict().refine(({ cells }) =>
  new Set(cells.map(({ date, engineerId }) => JSON.stringify([date, engineerId]))).size === cells.length &&
  cells.every(({ date }) => date.startsWith(cells[0].date.slice(0, 7))));

class ProductionPeriodConflict extends Error {
  constructor(readonly date: string, readonly outcome: string) {
    super("Production calendar period update rejected");
  }
}
const productionRosterAdd = z.object({
  monthStart: calendarDate.refine((date) => date.endsWith("-01")),
  service: z.string().min(1).max(120),
  shift: z.number().int().min(1).max(4).nullable(),
  name: z.string().trim().min(3).max(120)
}).strict();
const productionRosterRemove = productionRosterAdd.pick({ monthStart: true }).extend({
  position: z.number().int().positive().max(2147483647),
  engineerId: z.string().min(1).max(250)
});

function dateOnly(value: string) {
  return new Date(`${value}T00:00:00.000Z`);
}

function samePeriod(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
}

function calendarBalance(allowanceDays: number, plannedDays: number) {
  return {
    allowanceDays,
    plannedDays,
    remainingDays: Math.max(0, allowanceDays - plannedDays),
    excessDays: Math.max(0, plannedDays - allowanceDays)
  };
}

export async function registerLtp2Routes(app: FastifyInstance, prisma: PrismaClient) {
  const readAccess = requireWorkspaceAccess("LTP2");
  const writeAccess = requireWorkspaceAccess("LTP2", true);
  const adminOnly = requireRole(PortalRole.ADMIN);
  const teamAccess = [readAccess, requireRole(PortalRole.ADMIN, PortalRole.MANAGER)];
  const legacyCalendarDb = config.PRODUCTION_CALENDAR_DATABASE_URL
    ? new PrismaClient({ datasources: { db: { url: config.PRODUCTION_CALENDAR_DATABASE_URL } } })
    : null;
  app.addHook("onClose", async () => { await legacyCalendarDb?.$disconnect(); });

  app.get("/api/ltp2/production-calendar", { preHandler: readAccess }, async (request, reply) => {
    const parsed = z.object({ year: yearSchema.default(new Date().getFullYear()) }).safeParse(request.query);
    if (!parsed.success) return reply.code(400).send({ error: "Укажите корректный год календаря." });
    const { year } = parsed.data;
    const firstDay = `${year}-01-01`;
    const lastDay = `${year}-12-31`;
    reply.header("Cache-Control", "no-store");
    try {
      const { db: calendarDb, schema } = await getProductionCalendar(prisma, legacyCalendarDb);
      if (!calendarDb) return reply.code(503).send({ error: "Подключение к базе производственного календаря не настроено." });
      const [engineers, days, roster, availableYears, calendarDays] = await Promise.all([
        calendarDb.$queryRaw`SELECT engineer_key AS id, full_name AS name, service, shift_number AS shift
          FROM ${schema}.engineers ORDER BY full_name, engineer_key`,
        calendarDb.$queryRaw`SELECT engineer_key AS "engineerId", schedule_date::text AS date, service, shift_number AS shift, status,
          (to_jsonb(d)->>'roster_position')::integer AS "rosterPosition", to_jsonb(d)->>'roster_color' AS "rosterColor"
          FROM ${schema}.engineer_days d
          WHERE schedule_date BETWEEN ${firstDay}::date AND ${lastDay}::date
          ORDER BY schedule_date`,
        calendarDb.$queryRaw`SELECT month_start::text AS "monthStart", roster_position AS "position",
          engineer_key AS id, display_name AS name, service, shift_number AS shift, roster_color AS color
          FROM ${schema}.monthly_roster
          WHERE month_start BETWEEN ${firstDay}::date AND ${lastDay}::date
          ORDER BY month_start, roster_position`,
        calendarDb.$queryRaw<{ year: number }[]>`SELECT DISTINCT EXTRACT(YEAR FROM month_start)::integer AS year
          FROM ${schema}.monthly_roster ORDER BY year`,
        loadFederalCalendar(calendarDb, schema, year)
      ]);
      return { engineers, days, roster, calendarDays, availableYears: availableYears.map((entry) => entry.year) };
    } catch {
      request.log.error("Production calendar database query failed");
      return reply.code(503).send({ error: "Не удалось загрузить производственный календарь." });
    }
  });

  app.get("/api/ltp2/production-calendar/day", { preHandler: readAccess }, async (request, reply) => {
    const parsed = z.object({ date: calendarDate, position: z.coerce.number().int().positive().max(2147483647).optional() }).safeParse(request.query);
    if (!parsed.success) return reply.code(400).send({ error: "Укажите корректную дату графика." });
    const { date, position = null } = parsed.data;
    reply.header("Cache-Control", "no-store");
    try {
      const { db, schema } = await getProductionCalendar(prisma, legacyCalendarDb);
      if (!db) return reply.code(503).send({ error: "Подключение к базе производственного календаря не настроено." });
      const rows = await db.$queryRaw`
        SELECT r.roster_position AS position, r.engineer_key AS id, r.display_name AS name,
               r.service, r.shift_number AS shift, d.status
        FROM ${schema}.monthly_roster r
        LEFT JOIN ${schema}.engineer_days d ON d.engineer_key = r.engineer_key
          AND d.schedule_date = ${date}::date AND d.service = r.service
          AND d.shift_number IS NOT DISTINCT FROM r.shift_number
        WHERE r.month_start = ${`${date.slice(0, 7)}-01`}::date
          AND (${position}::integer IS NULL OR r.roster_position = ${position}::integer)
        ORDER BY r.roster_position
      `;
      return { rows };
    } catch {
      request.log.error("Production calendar day query failed");
      return reply.code(503).send({ error: "Не удалось загрузить график на день." });
    }
  });

  const productionEditAccess = [writeAccess, requireRole(PortalRole.ADMIN, PortalRole.MANAGER)];
  app.post("/api/ltp2/production-calendar/generate-year", { preHandler: productionEditAccess }, async (request, reply) => {
    const parsed = z.object({ year: productionYear }).strict().safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "Укажите корректный год календаря." });
    const { year } = parsed.data;
    try {
      const { db, schema } = await getProductionCalendar(prisma, legacyCalendarDb);
      if (!db) return reply.code(503).send({ error: "Подключение к базе производственного календаря не настроено." });
      if (await loadFederalCalendar(db, schema, year) === null) {
        return reply.code(503).send({ error: "В базе календаря установите обновлённый production-calendar-edit.sql с федеральным календарём." });
      }
      const [result] = await db.$queryRaw<{ outcome: string; monthsAdded: number; daysAdded: number; problem: string | null }[]>`
        SELECT outcome, months_added AS "monthsAdded", days_added AS "daysAdded", problem
        FROM ${schema}.generate_calendar_year(${year}::integer)
      `;
      if (result?.outcome === "missing_roster") {
        return reply.code(422).send({ error: "Заполните состав смен хотя бы за последний месяц перед выбранным годом или за все месяцы выбранного года." });
      }
      if (result?.outcome === "missing_anchor") {
        return reply.code(422).send({ error: `В графике до ${year} года не найдены рабочие дни для продолжения дежурства: ${result.problem}.` });
      }
      if (result?.outcome === "unsupported_service") {
        return reply.code(422).send({ error: `Для службы «${result.problem}» не задано правило автоматического формирования графика.` });
      }
      if (result?.outcome === "missing_official_calendar") {
        return reply.code(422).send({ error: `За ${year} год в портале нет данных о федеральных праздниках и переносах. Сформировать график 5/2 можно после обновления календаря.` });
      }
      if (result?.outcome !== "saved") return reply.code(422).send({ error: "Не удалось сформировать график на выбранный год." });
      annotateLog(request, { details: { section: "production-calendar", year, monthsAdded: result.monthsAdded, daysAdded: result.daysAdded } });
      return { monthsAdded: result.monthsAdded, daysAdded: result.daysAdded };
    } catch (reason) {
      const code = reason instanceof Prisma.PrismaClientKnownRequestError ? reason.meta?.code : undefined;
      if (code === "42883" || code === "42501") {
        return reply.code(503).send({ error: "В базе календаря установите обновлённый production-calendar-edit.sql и выдайте роли подключения EXECUTE на generate_calendar_year(integer)." });
      }
      request.log.error("Production calendar year generation failed");
      return reply.code(503).send({ error: "Не удалось сформировать график на выбранный год." });
    }
  });

  app.put("/api/ltp2/production-calendar/period", { preHandler: productionEditAccess }, async (request, reply) => {
    const parsed = productionPeriodUpdate.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "Выберите дни одного месяца и укажите отметку." });
    const { cells, status } = parsed.data;
    try {
      const { db: calendarDb, schema } = await getProductionCalendar(prisma, legacyCalendarDb);
      if (!calendarDb) return reply.code(503).send({ error: "Подключение к базе производственного календаря не настроено." });
      await calendarDb.$transaction(async (tx) => {
        const results = await tx.$queryRaw<{ date: string; outcome: string }[]>`
          SELECT c.date, ${schema}.set_day_status(
            c.date::date, c.position, c."engineerId", c."expectedStatus", ${status}::text
          ) AS outcome
          FROM jsonb_to_recordset(${JSON.stringify(cells)}::jsonb)
            AS c(date text, position integer, "engineerId" text, "expectedStatus" text)
          ORDER BY c.position, c.date
        `;
        const rejected = results.find(({ outcome }) => outcome !== "saved");
        if (rejected) throw new ProductionPeriodConflict(rejected.date, rejected.outcome);
      }, { timeout: 15000 });
      annotateLog(request, { details: { section: "production-calendar", status, cellCount: cells.length } });
      return reply.code(204).send();
    } catch (error) {
      if (error instanceof ProductionPeriodConflict) {
        if (error.outcome === "missing") return reply.code(404).send({ error: "Строка инженера не найдена в графике на этот месяц." });
        if (error.outcome === "conflict") return reply.code(409).send({ error: `Отметка за ${error.date} уже изменилась или относится к другой смене. Выберите период заново.` });
        return reply.code(400).send({ error: "Не удалось применить отметку к выбранному периоду." });
      }
      request.log.error("Production calendar period update failed");
      return reply.code(503).send({ error: "Не удалось сохранить отметки за выбранный период." });
    }
  });

  app.post("/api/ltp2/production-calendar/roster", { preHandler: productionEditAccess }, async (request, reply) => {
    const parsed = productionRosterAdd.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "Укажите имя инженера, месяц и смену." });
    const { monthStart, service, shift, name } = parsed.data;
    try {
      const { db: calendarDb, schema } = await getProductionCalendar(prisma, legacyCalendarDb);
      if (!calendarDb) return reply.code(503).send({ error: "Подключение к базе производственного календаря не настроено." });
      const [result] = await calendarDb.$queryRaw<{ outcome: string }[]>`
        SELECT ${schema}.add_shift_engineer(${monthStart}::date, ${service}::text, ${shift}::integer, ${name}::text) AS outcome
      `;
      if (result?.outcome === "duplicate") return reply.code(409).send({ error: "Этот инженер уже есть в графике за выбранный месяц." });
      if (result?.outcome === "missing") return reply.code(404).send({ error: "Смена не найдена в выбранном месяце." });
      if (result?.outcome !== "saved") return reply.code(400).send({ error: "Проверьте имя инженера и параметры смены." });
      annotateLog(request, { details: { section: "production-calendar", monthStart, service, shift, name } });
      return reply.code(201).send({ name });
    } catch {
      request.log.error("Production calendar roster insert failed");
      return reply.code(503).send({ error: "Не удалось добавить инженера." });
    }
  });

  app.delete("/api/ltp2/production-calendar/roster", { preHandler: productionEditAccess }, async (request, reply) => {
    annotateLog(request, { details: { section: "production-calendar" } });
    const parsed = productionRosterRemove.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "Выберите инженера в графике за нужный месяц." });
    const { monthStart, position, engineerId } = parsed.data;
    try {
      const { db, schema } = await getProductionCalendar(prisma, legacyCalendarDb);
      if (!db) return reply.code(503).send({ error: "Подключение к базе производственного календаря не настроено." });
      const [result] = await db.$queryRaw<{ outcome: string }[]>`
        SELECT ${schema}.remove_shift_engineer(${monthStart}::date, ${position}::integer, ${engineerId}::text) AS outcome
      `;
      if (result?.outcome !== "removed") return reply.code(404).send({ error: "Строка инженера изменилась или была удалена. График будет обновлён." });
      annotateLog(request, { message: "Инженер удалён из месячного графика", details: { section: "production-calendar", monthStart, position } });
      return reply.code(204).send();
    } catch (reason) {
      const code = reason instanceof Prisma.PrismaClientKnownRequestError ? reason.meta?.code : undefined;
      if (code === "42883" || code === "42501") {
        return reply.code(503).send({ error: "Установите обновлённый production-calendar-edit.sql и выдайте роли подключения EXECUTE на remove_shift_engineer(date,integer,text)." });
      }
      request.log.error("Production calendar roster removal failed");
      return reply.code(503).send({ error: "Не удалось удалить инженера из графика." });
    }
  });

  app.put("/api/ltp2/production-calendar/day", { preHandler: productionEditAccess }, async (request, reply) => {
    const parsed = productionDayUpdate.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "Проверьте дату и отметку графика." });
    const { date, position, engineerId, expectedStatus, status } = parsed.data;
    try {
      const { db: calendarDb, schema } = await getProductionCalendar(prisma, legacyCalendarDb);
      if (!calendarDb) return reply.code(503).send({ error: "Подключение к базе производственного календаря не настроено." });
      const [result] = await calendarDb.$queryRaw<{ outcome: string }[]>`
        SELECT ${schema}.set_day_status(
          ${date}::date, ${position}::integer, ${engineerId}::text, ${expectedStatus}::text, ${status}::text
        ) AS outcome
      `;
      if (result?.outcome === "missing") return reply.code(404).send({ error: "Строка инженера не найдена в графике на этот месяц." });
      if (result?.outcome === "conflict") return reply.code(409).send({ error: "Отметка уже изменилась или относится к другой смене. Обновите график." });
      if (result?.outcome !== "saved") return reply.code(400).send({ error: "Не удалось применить отметку к выбранному дню." });
      annotateLog(request, { details: { section: "production-calendar", date, engineerId, expectedStatus, status } });
      return reply.code(204).send();
    } catch {
      request.log.error("Production calendar day update failed");
      return reply.code(503).send({ error: "Не удалось сохранить отметку в производственном календаре." });
    }
  });

  app.get("/api/ltp2/vacations/me", async (request, reply) => {
    const employeeId = request.sessionUser?.id;
    if (!employeeId) return reply.code(401).send({ error: "Требуется вход в портал." });
    const parsed = querySchema.safeParse(request.query);
    if (!parsed.success) return reply.code(400).send({ error: "Укажите корректный год календаря." });
    const { year } = parsed.data;
    reply.header("Cache-Control", "no-store");
    const vacations = await prisma.ltp2Vacation.findMany({
      where: { employeeId, startDate: { lte: dateOnly(`${year}-12-31`) }, endDate: { gte: dateOnly(`${year}-01-01`) } },
      orderBy: [{ startDate: "asc" }, { id: "asc" }],
      select: { id: true, startDate: true, endDate: true }
    });
    return { vacations: vacations.map(({ id, startDate, endDate }) => ({
      id, startDate: startDate.toISOString().slice(0, 10), endDate: endDate.toISOString().slice(0, 10)
    })) };
  });

  app.get("/api/ltp2/vacations", { preHandler: readAccess }, async (request, reply) => {
    const parsed = querySchema.safeParse(request.query);
    if (!parsed.success) return reply.code(400).send({ error: "Укажите корректный год календаря." });
    const userId = request.sessionUser!.id;
    const { year } = parsed.data;
    const yearStart = dateOnly(`${year}-01-01`);
    const yearEnd = dateOnly(`${year}-12-31`);
    reply.header("Cache-Control", "no-store");
    const team = await prisma.portalUser.findMany({
      where: { OR: [{ id: userId }, { managerId: userId, active: true }] },
      orderBy: [{ displayName: "asc" }, { id: "asc" }],
      select: {
        id: true,
        displayName: true,
        ltp2VacationAllowances: { where: { year }, select: { days: true } },
        ltp2Vacations: {
          where: { startDate: { lte: yearEnd }, endDate: { gte: yearStart } },
          orderBy: [{ startDate: "asc" }, { id: "asc" }],
          select: { id: true, startDate: true, endDate: true }
        }
      }
    });
    const employees: { id: string; name: string; balance: {
      allowanceDays: number | null; plannedDays: number; remainingDays: number | null; excessDays: number;
    } }[] = team.map(({ id, displayName, ltp2VacationAllowances, ltp2Vacations }) => ({
      id,
      name: displayName,
      balance: calendarBalance(
        ltp2VacationAllowances[0]?.days ?? defaultVacationAllowance,
        countVacationDays(ltp2Vacations, yearStart, yearEnd)
      )
    }));
    const vacations = team.flatMap(({ id, ltp2Vacations }) =>
        ltp2Vacations.map(({ id: vacationId, startDate, endDate }) => ({
          id: vacationId,
          employeeId: id,
          startDate: startDate.toISOString().slice(0, 10),
          endDate: endDate.toISOString().slice(0, 10),
          imported: false
        }))
    );
    let sourceWarning: string | undefined;
    if (year === 2026) {
      try {
        const { db: calendarDb, schema } = await getProductionCalendar(prisma, legacyCalendarDb);
        if (!calendarDb) throw new Error("Calendar database not configured");
        const engineers = await calendarDb.$queryRaw<{ key: string; name: string; days: string[] }[]>`
          SELECT e.engineer_key AS key, e.full_name AS name,
            COALESCE(array_agg(d.schedule_date::text ORDER BY d.schedule_date)
              FILTER (WHERE d.schedule_date IS NOT NULL), ARRAY[]::text[]) AS days
          FROM ${schema}.engineers e
          LEFT JOIN ${schema}.engineer_days d ON d.engineer_key = e.engineer_key
            AND d.status = 'vacation' AND d.schedule_date BETWEEN ${yearStart}::date AND ${yearEnd}::date
          GROUP BY e.engineer_key, e.full_name ORDER BY e.full_name, e.engineer_key
        `;
        const namesInSource = new Map<string, number>();
        for (const engineer of engineers) {
          const name = normalizeEngineerName(engineer.name);
          namesInSource.set(name, (namesInSource.get(name) ?? 0) + 1);
        }
        for (const engineer of engineers) {
          const name = normalizeEngineerName(engineer.name);
          const matches = namesInSource.get(name) === 1
            ? employees.filter((employee) => normalizeEngineerName(employee.name) === name)
            : [];
          const employee = matches.length === 1 ? matches[0] : undefined;
          const id = employee?.id ?? `production:${engineer.key}`;
          const existing = vacations.filter((period) => period.employeeId === id);
          let period: (typeof vacations)[number] | undefined;
          for (const day of engineer.days) {
            if (existing.some(({ startDate, endDate }) => startDate <= day && day <= endDate)) continue;
            if (period && dateOnly(day).getTime() - dateOnly(period.endDate).getTime() === 86_400_000) {
              period.endDate = day;
            } else {
              period = { id: `production:${engineer.key}:${day}`, employeeId: id, startDate: day, endDate: day, imported: true };
              vacations.push(period);
            }
          }
          if (employee) {
            const allPeriods = vacations.filter((entry) => entry.employeeId === id)
              .map(({ startDate, endDate }) => ({ startDate: dateOnly(startDate), endDate: dateOnly(endDate) }));
            employee.balance = calendarBalance(employee.balance.allowanceDays ?? defaultVacationAllowance, countVacationDays(allPeriods, yearStart, yearEnd));
          } else {
            employees.push({ id, name: engineer.name, balance: { ...calendarBalance(0, engineer.days.length), allowanceDays: null, remainingDays: null, excessDays: 0 } });
          }
        }
      } catch {
        request.log.warn("Production calendar vacations could not be loaded");
        sourceWarning = "Отпуска из производственного графика сейчас недоступны.";
      }
    }
    return {
      balance: employees.find(({ id }) => id === userId)?.balance ?? calendarBalance(defaultVacationAllowance, 0),
      employees: employees.sort((a, b) => a.name.localeCompare(b.name, "ru")),
      vacations,
      sourceWarning
    };
  });

  app.get("/api/ltp2/team-vacations", { preHandler: teamAccess }, async (request, reply) => {
    const parsed = querySchema.safeParse(request.query);
    if (!parsed.success) return reply.code(400).send({ error: "Укажите корректный год." });
    const { year } = parsed.data;
    const user = request.sessionUser!;
    const yearStart = dateOnly(`${year}-01-01`);
    const yearEnd = dateOnly(`${year}-12-31`);
    const now = new Date();
    const employees = await prisma.portalUser.findMany({
      where: user.role === PortalRole.ADMIN ? {} : { managerId: user.id },
      orderBy: [{ displayName: "asc" }, { id: "asc" }],
      select: {
        id: true,
        displayName: true,
        login: true,
        ltp2VacationAllowances: { where: { year }, select: { days: true } },
        ltp2Vacations: {
          where: { startDate: { lte: yearEnd }, endDate: { gte: yearStart } },
          select: { startDate: true, endDate: true }
        }
      }
    });
    reply.header("Cache-Control", "no-store");
    return { employees: employees.map(({ id, displayName, login, ltp2VacationAllowances, ltp2Vacations }) => ({
      id, displayName, login,
      allowanceDays: ltp2VacationAllowances[0]?.days ?? defaultVacationAllowance,
      ...vacationUsage(ltp2Vacations, yearStart, yearEnd, now)
    })) };
  });

  app.put("/api/ltp2/team-vacations/allowance", { preHandler: teamAccess }, async (request, reply) => {
    const parsed = allowanceUpdate.extend({ days: z.number().int().min(0).max(366) }).safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "Укажите сотрудника, год и число календарных дней от 0 до 366." });
    const { employeeId, year, days } = parsed.data;
    const user = request.sessionUser!;
    const scope = user.role === PortalRole.ADMIN ? Prisma.empty : Prisma.sql`AND "managerId" = ${user.id}`;
    const updated = await prisma.$transaction(async (tx) => {
      const [employee] = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM "PortalUser" WHERE id = ${employeeId} ${scope} FOR UPDATE
      `;
      if (!employee) return null;
      return tx.ltp2VacationAllowance.upsert({
        where: { employeeId_year: { employeeId, year } },
        create: { employeeId, year, days },
        update: { days },
        select: { days: true }
      });
    });
    if (!updated) return reply.code(404).send({ error: "Сотрудник не найден." });
    return updated;
  });

  app.get("/api/admin/ltp2/vacation-allowances", { preHandler: adminOnly }, async (request, reply) => {
    const parsed = allowanceQuery.safeParse(request.query);
    if (!parsed.success) return reply.code(400).send({ error: "Выберите сотрудника и год." });
    reply.header("Cache-Control", "no-store");
    const allowance = await prisma.ltp2VacationAllowance.findUnique({
      where: { employeeId_year: parsed.data },
      select: { days: true }
    });
    return { days: allowance?.days ?? null };
  });

  app.put("/api/admin/ltp2/vacation-allowances", { preHandler: adminOnly }, async (request, reply) => {
    const parsed = allowanceUpdate.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "Укажите сотрудника, год и число календарных дней от 0 до 366." });
    const { employeeId, year, days } = parsed.data;
    if (days === null) {
      await prisma.ltp2VacationAllowance.deleteMany({ where: { employeeId, year } });
    } else {
      try {
        await prisma.ltp2VacationAllowance.upsert({
          where: { employeeId_year: { employeeId, year } },
          create: { employeeId, year, days },
          update: { days }
        });
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2003") {
          return reply.code(404).send({ error: "Сотрудник не найден." });
        }
        throw error;
      }
    }
    return { days };
  });

  app.post("/api/ltp2/vacations", { preHandler: writeAccess }, async (request, reply) => {
    annotateLog(request, { details: { section: "ltp2-vacations" } });
    const parsed = vacationSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "Проверьте даты отпуска." });
    try {
      const { id } = await prisma.ltp2Vacation.create({
        data: { employeeId: request.sessionUser!.id, startDate: dateOnly(parsed.data.startDate), endDate: dateOnly(parsed.data.endDate) },
        select: { id: true }
      });
      return reply.code(201).send({ id });
    } catch (error) {
      if (samePeriod(error)) return reply.code(409).send({ error: "Отпуск на эти даты уже есть в календаре." });
      throw error;
    }
  });

  app.put<{ Params: { id: string } }>("/api/ltp2/vacations/:id", { preHandler: writeAccess }, async (request, reply) => {
    annotateLog(request, { details: { section: "ltp2-vacations" } });
    const parsed = vacationSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "Проверьте даты отпуска." });
    const user = request.sessionUser!;
    const editableEmployees: Prisma.Ltp2VacationWhereInput[] = [{ employeeId: user.id }];
    if (user.role === PortalRole.MANAGER) {
      editableEmployees.push({ employee: { managerId: user.id, active: true } });
    }
    try {
      const result = await prisma.ltp2Vacation.updateMany({
        where: { id: request.params.id, OR: editableEmployees },
        data: { startDate: dateOnly(parsed.data.startDate), endDate: dateOnly(parsed.data.endDate) }
      });
      if (!result.count) return reply.code(404).send({ error: "Отпуск не найден." });
      return reply.code(204).send();
    } catch (error) {
      if (samePeriod(error)) return reply.code(409).send({ error: "Отпуск на эти даты уже есть в календаре." });
      throw error;
    }
  });

  app.delete<{ Params: { id: string } }>("/api/ltp2/vacations/:id", { preHandler: writeAccess }, async (request, reply) => {
    const result = await prisma.ltp2Vacation.deleteMany({
      where: { id: request.params.id, employeeId: request.sessionUser!.id }
    });
    if (!result.count) return reply.code(404).send({ error: "Отпуск не найден." });
    return reply.code(204).send();
  });
}
