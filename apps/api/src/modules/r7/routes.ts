import type { PrismaClient } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import { decryptR7ApiToken } from "../../integrations/yougile/token-crypto.js";
import { requireWorkspaceAccess } from "../auth/service.js";
import { loadR7Works, R7DownloadError, r7TokenSettingKey } from "./service.js";

export async function registerR7Routes(app: FastifyInstance, prisma: PrismaClient) {
  app.get("/api/r7/works", { preHandler: requireWorkspaceAccess("WORK_MANAGEMENT") }, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const setting = await prisma.appSetting.findUnique({ where: { key: r7TokenSettingKey } });
    if (typeof setting?.value !== "string" || !setting.value) {
      return reply.code(503).send({ error: "Попросите администратора сохранить токен в разделе «Конфигурация портала → Р7»." });
    }
    try {
      return { sheets: await loadR7Works(decryptR7ApiToken(setting.value)) };
    } catch (error) {
      const status = error instanceof R7DownloadError ? error.status : undefined;
      request.log.warn({ upstreamStatus: status }, "Could not load R7 workbook");
      const message = status === 401 || status === 403
        ? "Р7 отклонил доступ к таблице. Попросите администратора обновить токен и проверить права на файл."
        : "Не удалось загрузить таблицу работ из Р7.";
      return reply.code(502).send({ error: message });
    }
  });
}
