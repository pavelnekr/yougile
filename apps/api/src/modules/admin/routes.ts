import type { FastifyInstance } from "fastify";
import { PortalRole, Prisma, type PrismaClient } from "@prisma/client";
import { hashPassword, requireRole } from "../auth/service.js";
import { YougileApiError, YougileClient } from "../../integrations/yougile/client.js";
import { encryptYougileToken, YougileTokenEncryptionKeyError } from "../../integrations/yougile/token-crypto.js";
import { getAssignmentUsers } from "../users/service.js";
import { getPlanColumn } from "../portal-config/service.js";
import { adminUsersQuerySchema, createUserSchema, passwordResetSchema, updateUserSchema, yougileTokenSchema } from "./schema.js";
import { listUsersWithStats, resolveStatsPeriod } from "./service.js";

function publicAccount(user: { id: string; login: string; displayName: string; role: string; active: boolean }) {
  return {
    id: user.id,
    login: user.login,
    displayName: user.displayName,
    role: user.role,
    active: user.active
  };
}

/**
 * Управление учётными записями. Раздел доступен только роли ADMIN.
 * Глобальный хук server.ts уже проверил сессию, здесь проверяется роль.
 */
export async function registerAdminRoutes(app: FastifyInstance, prisma: PrismaClient) {
  const adminOnly = requireRole(PortalRole.ADMIN);

  app.get("/api/admin/users", { preHandler: adminOnly }, async (request, reply) => {
    const parsed = adminUsersQuerySchema.safeParse(request.query ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "Некорректный период статистики." });

    const result = await listUsersWithStats(prisma, resolveStatsPeriod(parsed.data.days));
    return { days: parsed.data.days, ...result };
  });

  app.post("/api/admin/users", { preHandler: adminOnly }, async (request, reply) => {
    const parsed = createUserSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "Проверьте данные учётной записи." });
    }

    const { login, displayName, password, role, workspaces } = parsed.data;
    const existing = await prisma.portalUser.findUnique({ where: { login } });
    if (existing) {
      return reply.code(409).send({ error: "Пользователь с таким логином уже существует." });
    }

    try {
      const user = await prisma.portalUser.create({
        data: {
          login,
          passwordHash: await hashPassword(password),
          displayName: displayName ?? login,
          role: role ?? PortalRole.OPERATOR,
          workspaceAccess: { create: workspaces.map((workspace) => ({ workspace })) }
        }
      });

      app.log.info(
        { actor: request.sessionUser?.login, login: user.login, role: user.role },
        "Portal account created by admin"
      );
      return reply.code(201).send({ user: publicAccount(user) });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        return reply.code(409).send({ error: "Пользователь с таким логином уже существует." });
      }
      throw error;
    }
  });

  app.patch<{ Params: { id: string } }>("/api/admin/users/:id", { preHandler: adminOnly }, async (request, reply) => {
    const parsed = updateUserSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "Нет изменений." });
    }

    const target = await prisma.portalUser.findUnique({ where: { id: request.params.id } });
    if (!target) return reply.code(404).send({ error: "Учётная запись не найдена." });

    const actorId = request.sessionUser?.id;
    const { displayName, role, active, workspaces, managerId } = parsed.data;

    // Администратор не может закрыть себе доступ и не может снять с себя права.
    if (target.id === actorId) {
      if (active === false) {
        return reply.code(400).send({ error: "Нельзя заблокировать собственную учётную запись." });
      }
      if (role && role !== target.role) {
        return reply.code(400).send({ error: "Роль собственной учётной записи менять нельзя." });
      }
    }

    const losesAdminRights = target.role === PortalRole.ADMIN && target.active
      && ((role !== undefined && role !== PortalRole.ADMIN) || active === false);

    if (losesAdminRights) {
      const otherAdmins = await prisma.portalUser.count({
        where: { role: PortalRole.ADMIN, active: true, id: { not: target.id } }
      });
      if (otherAdmins === 0) {
        return reply.code(400).send({ error: "В портале должен остаться хотя бы один активный администратор." });
      }
    }

    const updated = await prisma.$transaction(async (transaction) => {
      if (managerId !== undefined) {
        // Сериализуем изменения цепочек руководителей, чтобы параллельные
        // назначения не могли одновременно замкнуть одну цепочку.
        await transaction.$queryRaw`SELECT pg_advisory_xact_lock(847201564)::text`;
        if (managerId !== null) {
          const manager = await transaction.portalUser.findUnique({ where: { id: managerId }, select: { active: true } });
          if (!manager?.active) return { error: "Выберите активную учётную запись руководителя." } as const;
          const [chain] = await transaction.$queryRaw<{ cycle: boolean }[]>`
            WITH RECURSIVE managers AS (
              SELECT "id", "managerId" FROM "PortalUser" WHERE "id" = ${managerId}
              UNION
              SELECT u."id", u."managerId" FROM "PortalUser" u
              JOIN managers m ON u."id" = m."managerId"
            )
            SELECT EXISTS (SELECT 1 FROM managers WHERE "id" = ${target.id}) AS cycle
          `;
          if (chain?.cycle) return { error: "Этот выбор создаёт цикл в цепочке руководителей." } as const;
        }
      }
      const user = await transaction.portalUser.update({
        where: { id: target.id },
        data: { displayName, role, active, managerId }
      });
      if (workspaces !== undefined) {
        await transaction.portalUserWorkspace.deleteMany({ where: { userId: user.id } });
        if (workspaces.length) {
          await transaction.portalUserWorkspace.createMany({ data: workspaces.map((workspace) => ({ userId: user.id, workspace })) });
        }
      }
      // Блокировка сразу завершает сессии, иначе пользователь продолжит работать
      // до истечения cookie.
      const sessions = active === false
        ? await transaction.portalSession.deleteMany({ where: { userId: user.id } })
        : { count: 0 };
      return { user, revokedSessions: sessions.count };
    });
    if ("error" in updated) return reply.code(400).send({ error: updated.error });

    app.log.warn(
      {
        actor: request.sessionUser?.login,
        target: updated.user.login,
        changes: { displayName, role, active, workspaces, managerId },
        revokedSessions: updated.revokedSessions
      },
      "Portal account updated by admin"
    );

    return {
      user: { ...publicAccount(updated.user), managerId: updated.user.managerId, ...(workspaces !== undefined ? { workspaces } : {}) },
      revokedSessions: updated.revokedSessions
    };
  });

  app.delete<{ Params: { id: string } }>("/api/admin/users/:id", { preHandler: adminOnly }, async (request, reply) => {
    const target = await prisma.portalUser.findUnique({ where: { id: request.params.id } });
    if (!target) return reply.code(404).send({ error: "Учётная запись не найдена." });
    if (target.id === request.sessionUser?.id) {
      return reply.code(400).send({ error: "Нельзя удалить собственную учётную запись." });
    }
    if (target.role === PortalRole.ADMIN && target.active) {
      const otherAdmins = await prisma.portalUser.count({
        where: { role: PortalRole.ADMIN, active: true, id: { not: target.id } }
      });
      if (otherAdmins === 0) {
        return reply.code(400).send({ error: "Нельзя удалить последнего активного администратора." });
      }
    }

    await prisma.portalUser.delete({ where: { id: target.id } });
    app.log.warn(
      { actor: request.sessionUser?.login, target: target.login },
      "Portal account deleted by admin"
    );
    return { deleted: true };
  });

  app.post<{ Params: { id: string } }>("/api/admin/users/:id/password", { preHandler: adminOnly }, async (request, reply) => {
    const parsed = passwordResetSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "Пароль должен быть не короче 8 символов." });
    }

    const target = await prisma.portalUser.findUnique({ where: { id: request.params.id } });
    if (!target) return reply.code(404).send({ error: "Учётная запись не найдена." });

    const isSelf = target.id === request.sessionUser?.id;
    const passwordHash = await hashPassword(parsed.data.password);

    const revokedSessions = await prisma.$transaction(async (transaction) => {
      await transaction.portalUser.update({ where: { id: target.id }, data: { passwordHash } });
      // Свою сессию не рвём, иначе администратор вылетит из формы в момент смены пароля.
      if (isSelf) return 0;
      const sessions = await transaction.portalSession.deleteMany({ where: { userId: target.id } });
      return sessions.count;
    });

    // Пароль в лог не пишем: только факт смены и кому.
    app.log.warn(
      { actor: request.sessionUser?.login, target: target.login, self: isSelf, revokedSessions },
      "Portal account password changed by admin"
    );

    return { ok: true, revokedSessions };
  });

  app.put<{ Params: { id: string } }>("/api/admin/users/:id/yougile-token", { preHandler: adminOnly }, async (request, reply) => {
    const parsed = yougileTokenSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "Проверьте токен YouGile." });
    }

    const target = await prisma.portalUser.findUnique({
      where: { id: request.params.id },
      select: { id: true, login: true }
    });
    if (!target) return reply.code(404).send({ error: "Учётная запись не найдена." });

    try {
      const encryptedToken = encryptYougileToken(parsed.data.token, target.id);
      const yougile = new YougileClient(parsed.data.token);
      const planColumnId = getPlanColumn().id;
      await Promise.all([
        getAssignmentUsers(yougile),
        yougile.request(`task-list?columnId=${encodeURIComponent(planColumnId)}&limit=1&offset=0`)
      ]);
      await prisma.portalUser.update({
        where: { id: target.id },
        data: { yougileTokenEncrypted: encryptedToken }
      });
    } catch (error) {
      if (error instanceof YougileApiError && (error.statusCode === 401 || error.statusCode === 403)) {
        return reply.code(400).send({ error: "Токен отклонён или ему не хватает прав для чтения сотрудников и плана в YouGile." });
      }
      if (error instanceof YougileTokenEncryptionKeyError) {
        app.log.error({ actor: request.sessionUser?.login }, "YouGile token encryption key is not configured");
        return reply.code(503).send({ error: "На сервере не настроен ключ шифрования токенов YouGile." });
      }
      app.log.error({ err: error, actor: request.sessionUser?.login }, "Could not validate or save YouGile token");
      return reply.code(502).send({ error: "Не удалось проверить токен в YouGile. Токен не сохранён." });
    }

    app.log.warn(
      { actor: request.sessionUser?.login, target: target.login },
      "YouGile token updated by admin"
    );
    return { ok: true };
  });

  app.delete<{ Params: { id: string } }>("/api/admin/users/:id/yougile-token", { preHandler: adminOnly }, async (request, reply) => {
    const target = await prisma.portalUser.findUnique({
      where: { id: request.params.id },
      select: { id: true, login: true }
    });
    if (!target) return reply.code(404).send({ error: "Учётная запись не найдена." });

    await prisma.portalUser.update({
      where: { id: target.id },
      data: { yougileTokenEncrypted: null }
    });
    app.log.warn(
      { actor: request.sessionUser?.login, target: target.login },
      "YouGile token removed by admin"
    );
    return { ok: true };
  });
}
