import type { FastifyInstance } from "fastify";
import type { PrismaClient } from "@prisma/client";
import { requireWorkspaceAccess } from "../auth/service.js";
import { createHash, randomUUID } from "node:crypto";
import { builtInCommentTemplateTypeSchema, commentTemplateSchema, createCommentTemplateSchema, createCommentTemplateSectionSchema } from "./schema.js";

const templates = [
  { type: "filter", sectionId: "filter", label: "Фильтры", description: "Работы с фильтрами" },
  { type: "balancers", sectionId: "balancers", label: "Балансеры", description: "Обновление ПО балансировщиков" },
  { type: "bypasses", sectionId: "bypasses", label: "Байпасы", description: "Работы с байпасами" },
  { type: "ehw", sectionId: "other", label: "EHW", description: "Работы по EHW" }
] as const;

const builtInSections = [
  { id: "filter", label: "Фильтры" },
  { id: "balancers", label: "Балансировщики" },
  { id: "bypasses", label: "Байпасы" },
  { id: "other", label: "Прочее" }
];
const sectionPrefix = "comment-template-section:";
const normalizeSectionLabel = (label: string) => label.normalize("NFKC").trim().replace(/\s+/g, " ").toLocaleLowerCase("ru");

const settingKey = (type: string) => `comment-template:${type}`;
const labelKey = (type: string) => `comment-template-label:${type}`;
const customSettingPrefix = "comment-template:custom:";
const customTypePrefix = "custom-";

function customTemplateFromSetting(setting: { key: string; value: unknown; updatedAt: Date }) {
  const id = setting.key.slice(customSettingPrefix.length);
  if (!/^[0-9a-f-]{36}$/i.test(id) || !setting.value || typeof setting.value !== "object" || Array.isArray(setting.value)) {
    throw new Error("Stored custom comment template is invalid");
  }
  const value = setting.value as Record<string, unknown>;
  if (typeof value.label !== "string" || typeof value.value !== "string") {
    throw new Error("Stored custom comment template is invalid");
  }
  return {
    type: `${customTypePrefix}${id}`,
    workType: "other",
    label: value.label,
    sectionId: typeof value.sectionId === "string" ? value.sectionId : "other",
    description: "Дополнительный шаблон",
    isCustom: true,
    value: value.value,
    updatedAt: setting.updatedAt.toISOString()
  };
}

export async function registerSettingsRoutes(app: FastifyInstance, prisma: PrismaClient) {
  const readAccess = requireWorkspaceAccess("WORK_MANAGEMENT");
  const writeAccess = requireWorkspaceAccess("WORK_MANAGEMENT", true);
  const sectionExists = async (id: string) => builtInSections.some((section) => section.id === id)
    || Boolean(await prisma.appSetting.findUnique({ where: { key: sectionPrefix + id } }));

  app.get("/api/settings/comment-templates", { preHandler: readAccess }, async (_request, reply) => {
    try {
      const [saved, customSaved] = await Promise.all([
        prisma.appSetting.findMany({
          where: { key: { in: templates.flatMap(({ type }) => [settingKey(type), labelKey(type)]) } }
        }),
        prisma.appSetting.findMany({
          where: { key: { startsWith: customSettingPrefix } },
          orderBy: { updatedAt: "asc" }
        })
      ]);
      const sectionSettings = await prisma.appSetting.findMany({
        where: { key: { startsWith: sectionPrefix } },
        orderBy: { updatedAt: "asc" }
      });
      const values = new Map(saved.map((setting) => [setting.key, setting]));
      const items = templates.map((template) => {
        const setting = values.get(settingKey(template.type));
        const label = values.get(labelKey(template.type))?.value;
        if (setting && typeof setting.value !== "string") {
          throw new Error(`Stored comment template "${template.type}" is not a string`);
        }
        return {
          ...template,
          label: typeof label === "string" ? label : template.label,
          workType: template.type,
          isCustom: false,
          value: setting?.value ?? "",
          updatedAt: setting?.updatedAt.toISOString() ?? null
        };
      });
      const sections = [
        ...builtInSections,
        ...sectionSettings.flatMap(({ key, value }) => typeof value === "string"
          ? [{ id: key.slice(sectionPrefix.length), label: value }]
          : [])
      ];
      return { templates: [...items, ...customSaved.map(customTemplateFromSetting)], sections };
    } catch (error) {
      app.log.error({ err: error }, "Could not load comment templates");
      return reply.code(500).send({ error: "Не удалось загрузить шаблоны комментариев." });
    }
  });

  app.post("/api/settings/comment-template-sections", { preHandler: writeAccess }, async (request, reply) => {
    const input = createCommentTemplateSectionSchema.safeParse(request.body);
    if (!input.success) return reply.code(400).send({ error: input.error.issues[0].message });
    const label = input.data.label;
    const normalized = normalizeSectionLabel(label);
    const id = createHash("sha256").update(normalized).digest("hex");
    const duplicate = { error: "Раздел с таким названием уже существует." };
    if (builtInSections.some((section) => normalizeSectionLabel(section.label) === normalized)) {
      return reply.code(409).send(duplicate);
    }
    try {
      const result = await prisma.appSetting.createMany({
        data: [{ key: sectionPrefix + id, value: label }],
        skipDuplicates: true
      });
      if (!result.count) return reply.code(409).send(duplicate);
      return reply.code(201).send({ section: { id, label } });
    } catch (error) {
      app.log.error({ err: error }, "Could not create comment template section");
      return reply.code(500).send({ error: "Не удалось создать раздел." });
    }
  });

  app.post("/api/settings/comment-templates", { preHandler: writeAccess }, async (request, reply) => {
    const input = createCommentTemplateSchema.safeParse(request.body);
    if (!input.success) {
      return reply.code(400).send({ error: input.error.issues[0]?.message ?? "Некорректные данные шаблона." });
    }
    try {
      const { sectionId } = input.data;
      if (!await sectionExists(sectionId)) {
        return reply.code(400).send({ error: "Раздел не найден." });
      }
      const id = randomUUID();
      const setting = await prisma.appSetting.create({
        data: {
          key: `${customSettingPrefix}${id}`,
          value: { label: input.data.label, value: input.data.value, sectionId }
        }
      });
      return reply.code(201).send({ template: customTemplateFromSetting(setting) });
    } catch (error) {
      app.log.error({ err: error }, "Could not create custom comment template");
      return reply.code(500).send({ error: "Не удалось создать шаблон комментария." });
    }
  });

  app.put<{ Params: { type: string } }>("/api/settings/comment-templates/:type", { preHandler: writeAccess }, async (request, reply) => {
    const input = commentTemplateSchema.safeParse(request.body);
    if (!input.success) return reply.code(400).send({ error: input.error.issues[0].message });

    const type = builtInCommentTemplateTypeSchema.safeParse(request.params.type);
    const customId = request.params.type.startsWith(customTypePrefix)
      ? request.params.type.slice(customTypePrefix.length)
      : null;
    if (!type.success && (!customId || !/^[0-9a-f-]{36}$/i.test(customId))) {
      return reply.code(404).send({ error: "Шаблон комментария не найден." });
    }

    try {
      if (!type.success && customId) {
        const key = `${customSettingPrefix}${customId}`;
        const existing = await prisma.appSetting.findUnique({ where: { key } });
        if (!existing) return reply.code(404).send({ error: "Шаблон комментария не найден." });
        const current = customTemplateFromSetting(existing);
        const sectionId = input.data.sectionId ?? current.sectionId;
        if (input.data.sectionId && !await sectionExists(sectionId)) {
          return reply.code(400).send({ error: "Раздел не найден." });
        }
        const setting = await prisma.appSetting.update({
          where: { key },
          data: { value: { label: input.data.label ?? current.label, value: input.data.value, sectionId } }
        });
        return { template: customTemplateFromSetting(setting) };
      }

      if (type.success) {
        const template = templates.find((item) => item.type === type.data)!;
        const key = settingKey(template.type);
        const nameKey = labelKey(template.type);
        const { label, value } = input.data;
        const [setting, nameSetting] = await prisma.$transaction([
          prisma.appSetting.upsert({
            where: { key },
            create: { key, value },
            update: { value }
          }),
          label === undefined
            ? prisma.appSetting.findUnique({ where: { key: nameKey } })
            : prisma.appSetting.upsert({
              where: { key: nameKey },
              create: { key: nameKey, value: label },
              update: { value: label }
            })
        ]);
        return {
          template: {
            ...template,
            label: typeof nameSetting?.value === "string" ? nameSetting.value : template.label,
            workType: template.type,
            isCustom: false,
            value: setting.value,
            updatedAt: setting.updatedAt.toISOString()
          }
        };
      }
      return reply.code(404).send({ error: "Шаблон комментария не найден." });
    } catch (error) {
      app.log.error({ err: error, templateType: request.params.type }, "Could not save comment template");
      return reply.code(500).send({ error: "Не удалось сохранить шаблон комментария." });
    }
  });

  app.delete<{ Params: { type: string } }>("/api/settings/comment-templates/:type", { preHandler: writeAccess }, async (request, reply) => {
    const customId = request.params.type.startsWith(customTypePrefix)
      ? request.params.type.slice(customTypePrefix.length)
      : null;
    if (!customId || !/^[0-9a-f-]{36}$/i.test(customId)) {
      return reply.code(404).send({ error: "Дополнительный шаблон не найден." });
    }
    try {
      const result = await prisma.appSetting.deleteMany({ where: { key: `${customSettingPrefix}${customId}` } });
      if (!result.count) return reply.code(404).send({ error: "Дополнительный шаблон не найден." });
      return reply.code(204).send();
    } catch (error) {
      app.log.error({ err: error, templateType: request.params.type }, "Could not delete custom comment template");
      return reply.code(500).send({ error: "Не удалось удалить дополнительный шаблон." });
    }
  });
}
