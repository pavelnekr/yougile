import { PortalRole, Prisma, type PrismaClient } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireRole, requireWorkspaceAccess } from "../auth/service.js";
import { annotateLog } from "../logs/service.js";
import { countVacationDays, defaultVacationAllowance, vacationUsage } from "./allowance.js";

const calendarDate = z.string().date().refine((value) => value >= "1900-01-01", "Укажите дату начиная с 1900 года.");
const vacationSchema = z.object({ startDate: calendarDate, endDate: calendarDate }).strict()
  .refine(({ startDate, endDate }) => startDate <= endDate, "Дата окончания должна быть не раньше даты начала.");
const yearSchema = z.coerce.number().int().min(1900).max(9999);
const querySchema = z.object({ year: yearSchema });
const allowanceQuery = z.object({ employeeId: z.string().min(1).max(100), year: yearSchema });
const allowanceUpdate = allowanceQuery.extend({ days: z.number().int().min(0).max(366).nullable() }).strict();

function dateOnly(value: string) {
  return new Date(`${value}T00:00:00.000Z`);
}

function samePeriod(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
}

export async function registerLtp2Routes(app: FastifyInstance, prisma: PrismaClient) {
  const readAccess = requireWorkspaceAccess("LTP2");
  const writeAccess = requireWorkspaceAccess("LTP2", true);
  const adminOnly = requireRole(PortalRole.ADMIN);
  const teamAccess = [readAccess, requireRole(PortalRole.ADMIN, PortalRole.MANAGER)];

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
        ltp2Vacations: {
          where: { startDate: { lte: yearEnd }, endDate: { gte: yearStart } },
          orderBy: [{ startDate: "asc" }, { id: "asc" }],
          select: { id: true, startDate: true, endDate: true }
        }
      }
    });
    const allowance = await prisma.ltp2VacationAllowance.findUnique({
      where: { employeeId_year: { employeeId: userId, year } },
      select: { days: true }
    });
    const plannedDays = countVacationDays(team.find(({ id }) => id === userId)?.ltp2Vacations ?? [], yearStart, yearEnd);
    const allowanceDays = allowance?.days ?? defaultVacationAllowance;
    return {
      balance: {
        allowanceDays,
        plannedDays,
        remainingDays: Math.max(0, allowanceDays - plannedDays),
        excessDays: Math.max(0, plannedDays - allowanceDays)
      },
      employees: team.map(({ id, displayName }) => ({ id, name: displayName })),
      vacations: team.flatMap(({ id, ltp2Vacations }) =>
        ltp2Vacations.map(({ id: vacationId, startDate, endDate }) => ({
          id: vacationId,
          employeeId: id,
          startDate: startDate.toISOString().slice(0, 10),
          endDate: endDate.toISOString().slice(0, 10)
        }))
      )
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
    try {
      const result = await prisma.ltp2Vacation.updateMany({
        where: { id: request.params.id, employeeId: request.sessionUser!.id },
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
