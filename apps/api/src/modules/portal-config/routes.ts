import type { FastifyInstance, FastifyReply } from "fastify";
import { PortalRole, type PrismaClient } from "@prisma/client";
import { requireRole } from "../auth/service.js";
import { getUserYougileClient, UserYougileCredentialError } from "../../integrations/yougile/user-client.js";
import type { YougileClient } from "../../integrations/yougile/client.js";
import { siteSnapshotAdminKey, refreshSiteSnapshots } from "../sites/snapshot.js";
import { annotateLog } from "../logs/service.js";
import { avrColumnsSchema, planColumnSchema } from "./schema.js";
import { decryptDapsDatabaseUrl, decryptNetboxApiToken, encryptDapsDatabaseUrl, encryptNetboxApiToken, encryptMetabaseSecret, encryptPortalColumnId, encryptR7ApiToken } from "../../integrations/yougile/token-crypto.js";
import {
  defaultDapsAggregateSchema,
  defaultDapsSourceSchema,
  dapsDatabaseSettingKey,
  getDapsDatabase,
  resetDapsDatabaseClient
} from "../daps/database.js";
import { checkProductionCalendar, defaultProductionCalendarSchema, loadProductionCalendarSchema, productionCalendarSchema, productionCalendarSettingKey } from "../ltp2/production-database.js";
import { PrismaClient as DapsPrismaClient } from "@prisma/client";
import { config } from "../../config.js";
import { defaultNetboxBypassRoles, netboxSettingKey, normalizeNetboxBypassRoles } from "../daps/netbox.js";
import { z } from "zod";
import { r7TokenSettingKey } from "../r7/service.js";
import {
  avrColumnsSettingKey,
  checkColumnInYougile,
  getPlanColumn,
  loadAvrColumns,
  loadPlanColumn,
  planColumnSettingKey,
  setPlanColumn
} from "./service.js";

const r7TokenSchema = z.object({ token: z.string().trim().min(1).max(4000) }).strict();

/**
 * Конфигурация портала: ID столбцов YouGile. Раздел доступен только роли ADMIN —
 * операторы не видят его ни в меню, ни через API (проверка в requireRole).
 *
 * ID «Фильтрации» и столбцов АВР определяют, как распределяются задачи
 * при обновлении общих списков площадок.
 *
 * ID столбцов проверяются против YouGile и при сохранении, и по запросу статуса:
 * битый ID не должен молча сохраниться и сломать чтение площадок позже.
 */
export async function registerPortalConfigRoutes(app: FastifyInstance, prisma: PrismaClient) {
  const adminOnly = requireRole(PortalRole.ADMIN);
  app.get("/api/portal-config/r7", { preHandler: adminOnly }, async () => {
    const setting = await prisma.appSetting.findUnique({
      where: { key: r7TokenSettingKey },
      select: { value: true }
    });
    return { tokenConfigured: typeof setting?.value === "string" && setting.value.length > 0 };
  });

  app.put("/api/portal-config/r7", { preHandler: adminOnly }, async (request, reply) => {
    annotateLog(request, { details: { configuration: "r7" } });
    const parsed = r7TokenSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "Введите API-токен Р7 длиной до 4000 символов." });
    }

    try {
      const value = encryptR7ApiToken(parsed.data.token);
      await prisma.appSetting.upsert({
        where: { key: r7TokenSettingKey },
        create: { key: r7TokenSettingKey, value },
        update: { value }
      });
    } catch {
      request.log.error("Could not save R7 API token");
      return reply.code(500).send({ error: "Не удалось сохранить API-токен Р7." });
    }

    return { tokenConfigured: true };
  });

  const postgresSchema = z.string().trim().min(1).max(63).regex(/^[A-Za-z_][A-Za-z0-9_]*$/, "Имя схемы: латинские буквы, цифры и _; первый символ — буква или _.");

  app.get("/api/portal-config/ltp", { preHandler: adminOnly }, async () => {
    const setting = await prisma.appSetting.findUnique({ where: { key: "portal-config:ltp-metabase" } });
    const value = setting?.value && typeof setting.value === "object" && !Array.isArray(setting.value)
      ? setting.value as Record<string, unknown> : {};
    return {
      tokenConfigured: (typeof value.encryptedToken === "string" && value.encryptedToken.length > 0) || Boolean(config.METABASE_SECRET_KEY),
      instanceUrl: typeof value.instanceUrl === "string" ? value.instanceUrl : config.METABASE_INSTANCE_URL,
      dashboardId: typeof value.dashboardId === "number" && Number.isInteger(value.dashboardId) && value.dashboardId > 0
        ? value.dashboardId : config.METABASE_DASHBOARD_ID
    };
  });

  app.put("/api/portal-config/ltp", { preHandler: adminOnly }, async (request, reply) => {
    const parsed = z.object({
      instanceUrl: z.string().trim().url().max(1000),
      dashboardId: z.number().int().positive().max(1_000_000),
      token: z.string().trim().max(2000).optional()
    }).safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "Проверьте настройки Metabase." });
    const instanceUrl = new URL(parsed.data.instanceUrl);
    if ((instanceUrl.protocol !== "http:" && instanceUrl.protocol !== "https:") || instanceUrl.username || instanceUrl.password) {
      return reply.code(400).send({ error: "Укажите HTTP(S)-адрес Metabase без логина и пароля." });
    }
    const currentSetting = await prisma.appSetting.findUnique({ where: { key: "portal-config:ltp-metabase" } });
    const currentValue = currentSetting?.value && typeof currentSetting.value === "object" && !Array.isArray(currentSetting.value)
      ? currentSetting.value as Record<string, unknown> : {};
    const currentEncryptedToken = typeof currentValue.encryptedToken === "string" ? currentValue.encryptedToken : "";
    if (!parsed.data.token && !currentEncryptedToken && !config.METABASE_SECRET_KEY) {
      return reply.code(400).send({ error: "Укажите секретный ключ Metabase." });
    }
    try {
      const encryptedToken = parsed.data.token ? encryptMetabaseSecret(parsed.data.token) : currentEncryptedToken;
      await prisma.appSetting.upsert({
        where: { key: "portal-config:ltp-metabase" },
        create: { key: "portal-config:ltp-metabase", value: { instanceUrl: instanceUrl.origin, dashboardId: parsed.data.dashboardId, encryptedToken: encryptedToken || null } },
        update: { value: { instanceUrl: instanceUrl.origin, dashboardId: parsed.data.dashboardId, encryptedToken: encryptedToken || null } }
      });
      app.log.info({ actor: request.sessionUser?.login, dashboardId: parsed.data.dashboardId }, "Metabase embed settings updated");
      return { configured: true };
    } catch (error) {
      app.log.error({ err: error, actor: request.sessionUser?.login }, "Could not save Metabase embed secret");
      return reply.code(500).send({ error: "Не удалось сохранить ключ Metabase. Проверьте ключ шифрования портала." });
    }
  });

  app.get("/api/portal-config/netbox", { preHandler: adminOnly }, async () => {
    const setting = await prisma.appSetting.findUnique({ where: { key: netboxSettingKey } });
    const value = setting?.value && typeof setting.value === "object" && !Array.isArray(setting.value)
      ? setting.value as Record<string, unknown> : {};
    const hasSavedToken = typeof value.encryptedToken === "string" && value.encryptedToken.length > 0;
    return {
      url: typeof value.url === "string" ? value.url : config.NETBOX_API_URL,
      tokenType: value.tokenType === "Token" ? "Token" : value.tokenType === "Bearer" ? "Bearer" : config.NETBOX_API_TOKEN_TYPE,
      tokenConfigured: hasSavedToken || Boolean(config.NETBOX_API_TOKEN),
      bypassRoles: normalizeNetboxBypassRoles(value.bypassRoles)
    };
  });

  app.put("/api/portal-config/netbox", { preHandler: adminOnly }, async (request, reply) => {
    const parsed = z.object({
      url: z.string().trim().url().max(1000),
      token: z.string().trim().max(2000).optional(),
      tokenType: z.enum(["Bearer", "Token"]),
      bypassRoles: z.array(z.string().trim().min(1).max(200)).min(1).max(100).optional()
    }).safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "Проверьте настройки NetBox." });
    const apiUrl = new URL(parsed.data.url);
    if ((apiUrl.protocol !== "http:" && apiUrl.protocol !== "https:") || apiUrl.username || apiUrl.password) {
      return reply.code(400).send({ error: "Для NetBox укажите HTTP(S) URL без логина и пароля." });
    }
    const currentSetting = await prisma.appSetting.findUnique({ where: { key: netboxSettingKey } });
    const currentValue = currentSetting?.value && typeof currentSetting.value === "object" && !Array.isArray(currentSetting.value)
      ? currentSetting.value as Record<string, unknown> : {};
    const bypassRoles = normalizeNetboxBypassRoles(parsed.data.bypassRoles ?? currentValue.bypassRoles ?? defaultNetboxBypassRoles);
    const currentEncryptedToken = typeof currentValue.encryptedToken === "string" ? currentValue.encryptedToken : "";
    const token = parsed.data.token || (currentEncryptedToken ? decryptNetboxApiToken(currentEncryptedToken) : config.NETBOX_API_TOKEN);
    if (!token) return reply.code(400).send({ error: "Укажите API-токен NetBox." });

    const checkUrl = new URL("/api/dcim/sites/?limit=1", apiUrl);
    try {
      const check = await fetch(checkUrl, {
        headers: { Authorization: `${parsed.data.tokenType} ${token}`, Accept: "application/json" },
        signal: AbortSignal.timeout(10_000)
      });
      if (!check.ok) {
        request.log.warn({ statusCode: check.status, actor: request.sessionUser?.login }, "NetBox configuration check failed");
        return reply.code(400).send({ error: "NetBox отклонил запрос. Проверьте адрес, тип токена и права чтения площадок." });
      }
    } catch {
      return reply.code(400).send({ error: "Не удалось подключиться к NetBox. Проверьте адрес и доступность API-сервера." });
    }

    try {
      const encryptedToken = parsed.data.token ? encryptNetboxApiToken(token) : currentEncryptedToken;
      await prisma.appSetting.upsert({
        where: { key: netboxSettingKey },
        create: { key: netboxSettingKey, value: { url: apiUrl.origin, tokenType: parsed.data.tokenType, encryptedToken: parsed.data.token ? encryptedToken : null, bypassRoles } },
        update: { value: { url: apiUrl.origin, tokenType: parsed.data.tokenType, encryptedToken: encryptedToken || null, bypassRoles } }
      });
      return { configured: true, tokenConfigured: true };
    } catch (error) {
      app.log.error({ err: error, actor: request.sessionUser?.login }, "Could not save NetBox settings");
      return reply.code(500).send({ error: "Не удалось сохранить настройки NetBox." });
    }
  });

  app.get("/api/portal-config/production-calendar", { preHandler: adminOnly }, async () => {
    const schema = await loadProductionCalendarSchema(prisma);
    return { schema: schema ?? defaultProductionCalendarSchema, configured: schema !== null };
  });

  app.put("/api/portal-config/production-calendar", { preHandler: adminOnly }, async (request, reply) => {
    annotateLog(request, { details: { configuration: "production-calendar" } });
    const parsed = z.object({ schema: productionCalendarSchema }).strict().safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues[0]?.message });
    const { schema } = parsed.data;
    let result: Awaited<ReturnType<typeof checkProductionCalendar>>;
    try {
      result = await checkProductionCalendar(await getDapsDatabase(prisma), schema);
    } catch {
      request.log.warn("Production calendar configuration check failed");
      return reply.code(503).send({ error: "Не удалось проверить PostgreSQL. Проверьте подключение к базе в этой вкладке." });
    }
    if (result.issues.length) return reply.code(422).send(result);
    await prisma.appSetting.upsert({
      where: { key: productionCalendarSettingKey },
      create: { key: productionCalendarSettingKey, value: schema },
      update: { value: schema }
    });
    return { schema, configured: true, ...result };
  });

  app.get("/api/portal-config/daps-database", { preHandler: adminOnly }, async () => {
    const setting = await prisma.appSetting.findUnique({ where: { key: dapsDatabaseSettingKey } });
    const value = setting?.value && typeof setting.value === "object" && !Array.isArray(setting.value)
      ? setting.value as Record<string, unknown> : {};
    return {
      configured: typeof value.encryptedUrl === "string" && value.encryptedUrl.length > 0,
      sourceSchema: typeof value.sourceSchema === "string" ? value.sourceSchema : defaultDapsSourceSchema,
      aggregateSchema: typeof value.aggregateSchema === "string" ? value.aggregateSchema : defaultDapsAggregateSchema
    };
  });

  app.put("/api/portal-config/daps-database", { preHandler: adminOnly }, async (request, reply) => {
    const parsed = z.object({
      url: z.string().trim().max(2000).optional(),
      sourceSchema: postgresSchema.default(defaultDapsSourceSchema),
      aggregateSchema: postgresSchema.default(defaultDapsAggregateSchema)
    }).safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "Проверьте параметры PostgreSQL для DAPS." });
    const currentSetting = await prisma.appSetting.findUnique({ where: { key: dapsDatabaseSettingKey } });
    const currentValue = currentSetting?.value && typeof currentSetting.value === "object" && !Array.isArray(currentSetting.value)
      ? currentSetting.value as Record<string, unknown> : {};
    const currentEncryptedUrl = typeof currentValue.encryptedUrl === "string" ? currentValue.encryptedUrl : "";
    if (!parsed.data.url && !currentEncryptedUrl) {
      return reply.code(400).send({ error: "Укажите строку подключения PostgreSQL для DAPS." });
    }
    const connectionUrl = parsed.data.url || decryptDapsDatabaseUrl(currentEncryptedUrl);
    let url: URL;
    try { url = new URL(connectionUrl); } catch { return reply.code(400).send({ error: "Проверьте строку подключения PostgreSQL." }); }
    if (url.protocol !== "postgres:" && url.protocol !== "postgresql:") {
      return reply.code(400).send({ error: "Поддерживаются только подключения PostgreSQL." });
    }
    const check = new DapsPrismaClient({ datasources: { db: { url: connectionUrl } } });
    try {
      await check.$queryRaw`SELECT 1`;
      const sourceTable = `"${parsed.data.sourceSchema}"."all_k"`;
      const aggregateTable = `"${parsed.data.aggregateSchema}"."Aggregate_for_KPI"`;
      const tables = await check.$queryRaw<Array<{ source: string | null; aggregate: string | null }>>`
        SELECT to_regclass(${sourceTable})::text AS source,
               to_regclass(${aggregateTable})::text AS aggregate
      `;
      if (!tables[0]?.source || !tables[0]?.aggregate) {
        const missing = [
          !tables[0]?.source ? `${parsed.data.sourceSchema}.all_k` : null,
          !tables[0]?.aggregate ? `${parsed.data.aggregateSchema}.Aggregate_for_KPI` : null
        ].filter(Boolean).join(" и ");
        return reply.code(400).send({ error: `Подключение работает, но не найдена таблица ${missing}. Проверьте имена схем и таблиц для отчёта KPI.` });
      }
    } catch (error) {
      app.log.warn({ actor: request.sessionUser?.login }, "DAPS PostgreSQL connection check failed");
      return reply.code(400).send({ error: "Не удалось подключиться к PostgreSQL. Проверьте адрес, базу, логин, пароль и доступ API-сервера." });
    } finally {
      await check.$disconnect();
    }
    try {
      const encryptedUrl = parsed.data.url ? encryptDapsDatabaseUrl(connectionUrl) : currentEncryptedUrl;
      await prisma.appSetting.upsert({
        where: { key: dapsDatabaseSettingKey },
        create: { key: dapsDatabaseSettingKey, value: { encryptedUrl, sourceSchema: parsed.data.sourceSchema, aggregateSchema: parsed.data.aggregateSchema } },
        update: { value: { encryptedUrl, sourceSchema: parsed.data.sourceSchema, aggregateSchema: parsed.data.aggregateSchema } }
      });
      await resetDapsDatabaseClient();
      return { configured: true };
    } catch (error) {
      app.log.error({ err: error, actor: request.sessionUser?.login }, "Could not save DAPS PostgreSQL settings");
      return reply.code(500).send({ error: "Не удалось сохранить настройки DAPS PostgreSQL." });
    }
  });

  // Значение по умолчанию читается из БД один раз при старте, дальше держится в
  // памяти (см. service.ts), чтобы не ходить в базу на каждый запрос площадок.
  await loadPlanColumn(prisma);

  // YouGile-клиент запрашивающего пользователя. Если токен не настроен или
  // повреждён, отвечаем подходящим кодом и сигнализируем «дальше не идём» null.
  async function buildYougileClient(
    reply: FastifyReply,
    userId: string | undefined
  ): Promise<YougileClient | null> {
    try {
      return await getUserYougileClient(prisma, userId);
    } catch (error) {
      if (error instanceof UserYougileCredentialError) {
        await reply.code(error.statusCode).send({ error: error.message });
        return null;
      }
      throw error;
    }
  }

  app.get("/api/portal-config/columns", { preHandler: adminOnly }, async (_request, reply) => {
    try {
      const avr = await loadAvrColumns(prisma);
      return { plan: getPlanColumn(), avr };
    } catch (error) {
      app.log.error({ err: error }, "Could not read portal column settings");
      return reply.code(500).send({ error: "Не удалось загрузить конфигурацию столбцов." });
    }
  });

  // Статус колонки YouGile по ID: существует ли она и доступна ли токену. Служит
  // бейджу «Подключён / ошибка» рядом с полем ID в разделе конфигурации.
  app.get("/api/portal-config/column-status", { preHandler: adminOnly }, async (request, reply) => {
    const rawId = (request.query as { id?: unknown }).id;
    const parsed = planColumnSchema.shape.id.safeParse(typeof rawId === "string" ? rawId.trim() : "");
    if (!parsed.success) {
      return reply.code(400).send({ error: "ID столбца должен быть в формате UUID." });
    }
    const client = await buildYougileClient(reply, request.sessionUser?.id);
    if (!client) return;
    const result = await checkColumnInYougile(client, parsed.data);
    if (result.status === "error") {
      app.log.warn({ reason: result.reason }, "Column status check failed");
    }
    const message =
      result.status === "ok" ? "Столбец подключён"
        : result.status === "not_found" ? "Не найден в YouGile"
          : result.reason;
    return { id: parsed.data, status: result.status, message };
  });

  app.put("/api/portal-config/plan-column", { preHandler: adminOnly }, async (request, reply) => {
    annotateLog(request, { details: { configuration: "plan-column" } });
    const parsed = planColumnSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "Проверьте данные столбца." });
    }
    // Сохранённый неверный ID молча ломал бы список «Площадки» при каждом чтении,
    // поэтому перед записью проверяем, что столбец существует в YouGile.
    const client = await buildYougileClient(reply, request.sessionUser?.id);
    if (!client) return;
    const checked = await checkColumnInYougile(client, parsed.data.id);
    if (checked.status !== "ok") {
      app.log.warn(
        {
          actor: request.sessionUser?.login,
          status: checked.status,
          ...(checked.status === "error" ? { reason: checked.reason } : {})
        },
        "Plan column rejected: not available in YouGile"
      );
      return reply.code(400).send({
        error: checked.status === "not_found"
          ? `Столбец «${parsed.data.name}» не найден в YouGile. Проверьте ID.`
          : `Не удалось проверить столбец «${parsed.data.name}» в YouGile: ${checked.reason}.`
      });
    }
    try {
      const encryptedPlanColumn = { ...parsed.data, id: encryptPortalColumnId(parsed.data.id, "plan") };
      await prisma.$transaction([
        prisma.appSetting.upsert({
          where: { key: planColumnSettingKey },
          create: { key: planColumnSettingKey, value: encryptedPlanColumn },
          update: { value: encryptedPlanColumn }
        }),
        prisma.appSetting.upsert({
          where: { key: siteSnapshotAdminKey },
          create: { key: siteSnapshotAdminKey, value: request.sessionUser?.id ?? "" },
          update: { value: request.sessionUser?.id ?? "" }
        })
      ]);
    } catch (error) {
      app.log.error({ err: error }, "Could not save plan column setting");
      return reply.code(500).send({ error: "Не удалось сохранить столбец «Фильтрация»." });
    }
    setPlanColumn(parsed.data);
    void refreshSiteSnapshots(prisma).catch((error: unknown) => {
      app.log.error({ err: error }, "Could not refresh shared site snapshots after plan configuration update");
    });
    app.log.warn(
      { actor: request.sessionUser?.login },
      "Plan column updated via portal config"
    );
    return { plan: parsed.data };
  });

  app.put("/api/portal-config/avr-columns", { preHandler: adminOnly }, async (request, reply) => {
    annotateLog(request, { details: { configuration: "avr-columns" } });
    const parsed = avrColumnsSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "Проверьте данные столбцов." });
    }
    // Один битый ID после сохранения рушил бы всю таблицу «Площадки АВР» при
    // чтении, поэтому каждый столбец проверяется против YouGile до записи.
    const client = await buildYougileClient(reply, request.sessionUser?.id);
    if (!client) return;
    const failures: string[] = [];
    for (const column of parsed.data.items) {
      const checked = await checkColumnInYougile(client, column.id);
      if (checked.status !== "ok") {
        const reason = checked.status === "not_found"
          ? "не найден в YouGile"
          : `не удалось проверить в YouGile: ${checked.reason}`;
        failures.push(`Столбец «${column.name}» (ID ${column.id}) ${reason}.`);
        app.log.warn(
          {
            actor: request.sessionUser?.login,
            columnName: column.name,
            status: checked.status,
            ...(checked.status === "error" ? { reason: checked.reason } : {})
          },
          "AVR column rejected when saving: not available in YouGile"
        );
      }
    }
    if (failures.length > 0) {
      return reply.code(400).send({ error: `Не сохраняем: ${failures.join(" ")}` });
    }
    try {
      const encryptedColumns = parsed.data.items.map((column) => ({
        ...column,
        id: encryptPortalColumnId(column.id, "avr")
      }));
      await prisma.$transaction([
        prisma.appSetting.upsert({
          where: { key: avrColumnsSettingKey },
          create: { key: avrColumnsSettingKey, value: encryptedColumns },
          update: { value: encryptedColumns }
        }),
        prisma.appSetting.upsert({
          where: { key: siteSnapshotAdminKey },
          create: { key: siteSnapshotAdminKey, value: request.sessionUser?.id ?? "" },
          update: { value: request.sessionUser?.id ?? "" }
        })
      ]);
    } catch (error) {
      app.log.error({ err: error }, "Could not save AVR columns setting");
      return reply.code(500).send({ error: "Не удалось сохранить столбцы АВР." });
    }
    void refreshSiteSnapshots(prisma).catch((error: unknown) => {
      app.log.error({ err: error }, "Could not refresh shared site snapshots after AVR configuration update");
    });
    app.log.warn(
      { actor: request.sessionUser?.login, count: parsed.data.items.length },
      "AVR columns updated via portal config"
    );
    return { avr: parsed.data.items };
  });
}
