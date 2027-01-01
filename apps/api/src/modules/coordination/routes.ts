import { registerVbrDocumentRoutes } from "./vbr-document.js";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { PortalRole, Prisma, type PrismaClient } from "@prisma/client";
import { config } from "../../config.js";
import { YougileTokenEncryptionKeyError } from "../../integrations/yougile/token-crypto.js";
import { operatorContactsViewRateLimit, previewRateLimit, rateLimitPerUser, sendLetterRateLimit } from "../auth/rate-limit.js";
import { requireRole, requireWorkspaceAccess } from "../auth/service.js";
import { annotateLog, recordLog } from "../logs/service.js";
import { actDefaultsSchema, actLetterAddressDraftSchema, actLetterDraftSchema, actLetterVariablesSchema, coordinationCcRecipientsSchema, equipmentReturnSendSchema, letterTemplateSchema, mailRecipientsSchema, previewFieldsSchema, returnMailTemplateSchema, savedActIdSchema, sendActLetterSchema, sendLetterSchema, sendReturnActMailSchema, smtpSettingsSchema } from "./schema.js";
import { loadActDefaults, loadActRecipient, loadReturnMailTemplate, saveActDefaults, saveReturnMailTemplate } from "./act-defaults.js";
import { ccDirectorySettingKey, ccDirectoryFields, ccDirectorySchema, getSuggestedCc, loadCcDirectory, mergeCcRecipients, saveCcDirectory } from "./cc-recipients.js";
import { operatorContactsSettingKey, clearOperatorContacts, extractSiteNumber, getOperatorContactsMetadata, loadOperatorContacts, OperatorContactsLookupError, parseOperatorContactsWorkbook, resolveOperatorRecipients, saveOperatorContacts } from "./operator-contacts.js";
import { actLetterSignerValues, buildLetter, escapeHtml, type LetterTemplate } from "./letter.js";
import { letterFileList, loadLetterFiles, loadLetterFileAttachments, saveLetterFiles, type LetterFile } from "./letter-files.js";
import { actSummaryColumns, parseActWorkbook, readActLetterRows, readActSummaryRows, readDefectiveEquipmentWithoutReplacement, VbrColumnsError, vbrMontageError, type ActWorkbookEntry } from "./letter-xlsx.js";
import { deleteVbr, listVbr, saveVbr } from "./saved-vbr.js";
import { deleteSavedActs, initializeActLetterAddressDefaults, initializeActLetterBodyDefault, listSavedActs, loadActLetterAddressDefaults, loadActLetterAddressDraft, loadActLetterBodyDefault, loadActLetterDraft, loadSavedAct, loadSavedReturnDocument, recordActDelivery, saveActLetterAddressDraft, saveActLetterDraft, saveActs, saveReturnDocument } from "./saved-acts.js";
import { loadVbrWordSettings, buildVbrWordAct, vbrWordSettingsSchema, buildEquipmentReturnAct, equipmentReturnActToHtml, equipmentReturnSettingsSchema, loadEquipmentReturnSettings, previewEquipmentReturnAct, readEquipmentReturnTemplate, replaceReturnDocumentBody, saveEquipmentReturnSettings, validateEquipmentReturnDocx } from "./equipment-return.js";
import {
  buildLetterFromDocx,
  coordinationCcRecipientsSettingKey,
  letterTemplateSettingKey,
  describeSendError,
  embedMailImages,
  isSmtpConfigured,
  loadCoordinationCcRecipients,
  loadLetterTemplate,
  loadSmtpSettings,
  saveMailRecipients,
  saveCoordinationCcRecipients,
  saveLetterTemplate,
  saveSmtpSettings,
  sanitizeLetterTemplateBody,
  sendLetter,
  type MailAttachment,
  type SmtpSettings
} from "./service.js";

// Лимиты multipart для предпросмотра: глобальная регистрация в imports/routes.ts
// рассчитана на один XLSX-файл без полей (parts: 1, fields: 0), а здесь нужно
// DOCX + три поля формы. request.parts() принимает свои лимиты на запрос —
// они перекрывают глобальные, не меняя загрузку XLSX на других страницах.
const previewMultipartLimits = {
  fileSize: config.UPLOAD_MAX_BYTES,
  files: 1,
  fields: 8,
  parts: 10
};

const selectedActNumbersSchema = z.array(z.string().trim().min(1).max(64)).min(1).max(500);
const savedActFieldsSchema = z.object({ actId: savedActIdSchema });

function savedActFailure(app: FastifyInstance, prisma: PrismaClient, reply: FastifyReply, error: unknown, fallback: string) {
  const code = error instanceof Prisma.PrismaClientKnownRequestError ? error.code
    : error instanceof Prisma.PrismaClientInitializationError ? error.errorCode
    : undefined;
  app.log.error({ code, errorType: error instanceof Error ? error.name : undefined }, "Coordination act storage request failed");
  if (error instanceof YougileTokenEncryptionKeyError) {
    return reply.code(503).send({ error: "Для работы с сохранёнными АВР настройте ключ шифрования портала." });
  }
  if (!prisma.coordinationAct) {
    return reply.code(503).send({ error: "API использует устаревший клиент Prisma. Пересоберите и перезапустите API портала." });
  }
  if (code === "P2021" || code === "P2022") {
    return reply.code(503).send({ error: "Хранилище АВР не готово. Администратору нужно применить миграцию базы данных портала." });
  }
  if (code === "P1001" || code === "P1002" || code === "P1017") {
    return reply.code(503).send({ error: "База данных портала недоступна. Повторите попытку после восстановления подключения." });
  }
  return reply.code(500).send({ error: fallback });
}

async function saveDeliveryStatus(app: FastifyInstance, prisma: PrismaClient, id: string, kind: "act" | "letter") {
  try {
    return { act: await recordActDelivery(prisma, id, kind) };
  } catch {
    app.log.error({ actId: id, kind }, "Could not save coordination act delivery status after SMTP accepted the message");
    return { statusWarning: "SMTP принял письмо, но сохранить статус АВР не удалось. Повторная отправка может привести к дублю." };
  }
}

/**
 * Раздел «Согласование/Оповещение»: предпросмотр письма по DOCX-плану
 * и отправка его по SMTP. Файл разбирается на сервере (mammoth), тема и тело
 * правятся оператором в предпросмотре, отправка — только по явному нажатию.
 * Получатели определяются по номеру площадки из зашифрованного справочника
 * операторов; настройки SMTP остаются в AppSetting.
 */
export async function registerCoordinationRoutes(app: FastifyInstance, prisma: PrismaClient) {
  const adminOnly = requireRole(PortalRole.ADMIN);
  const readAccess = requireWorkspaceAccess("COORDINATION");
  const writeAccess = requireWorkspaceAccess("COORDINATION", true);

  app.put("/api/coordination/recipients", { preHandler: adminOnly }, async (request, reply) => {
    const parsed = mailRecipientsSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "Проверьте список получателей." });
    }
    try {
      await saveMailRecipients(prisma, parsed.data.recipients);
    } catch (error) {
      app.log.error({ err: error }, "Could not save mail recipients");
      return reply.code(500).send({ error: "Не удалось сохранить получателей." });
    }
    app.log.warn(
      { actor: request.sessionUser?.login, count: parsed.data.recipients.length },
      "Mail recipients updated via portal config"
    );
    return { recipients: parsed.data.recipients };
  });

  app.put("/api/coordination/smtp", { preHandler: adminOnly }, async (request, reply) => {
    const parsed = smtpSettingsSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "Проверьте параметры SMTP." });
    }
    let savedPasswordSet = false;
    try {
      // Пустой пароль в форме означает «не менять»: берём текущий (сохранённый
      // или из окружения), чтобы правка хоста не обнулила учётные данные.
      const current = await loadSmtpSettings(prisma);
      const settings: SmtpSettings = {
        host: parsed.data.host,
        port: parsed.data.port,
        user: parsed.data.user,
        from: parsed.data.from,
        password: parsed.data.password.trim() ? parsed.data.password : current.password
      };
      await saveSmtpSettings(prisma, settings);
      savedPasswordSet = settings.password.length > 0;
    } catch (error) {
      if (error instanceof YougileTokenEncryptionKeyError) {
        app.log.error({ actor: request.sessionUser?.login }, "SMTP password encryption key is not configured");
        return reply.code(503).send({
          error: "На сервере не задан ключ шифрования (YOUGILE_TOKEN_ENCRYPTION_KEY) — пароль SMTP нельзя сохранить зашифрованным."
        });
      }
      app.log.error({ err: error }, "Could not save SMTP settings");
      return reply.code(500).send({ error: "Не удалось сохранить параметры SMTP." });
    }
    app.log.warn(
      { actor: request.sessionUser?.login, host: parsed.data.host },
      "SMTP settings updated via portal config"
    );
    return {
      smtp: {
        host: parsed.data.host,
        port: parsed.data.port,
        user: parsed.data.user,
        from: parsed.data.from,
        passwordSet: savedPasswordSet
      }
    };
  });

  for (const scenario of ["approval", "acts"] as const) {
    const isActs = scenario === "acts";
    const fileExtensions = isActs ? [".xlsm", ".xlsx"] : [".docx"];
    const fileFormat = isActs ? "XLSM или XLSX" : "DOCX";
    const prefix = scenario === "acts" ? "/api/coordination/acts" : "/api/coordination";
    const suffix = scenario === "acts" ? ":acts" : "";
    const templateKey = letterTemplateSettingKey + suffix;
    const ccRecipientsKey = coordinationCcRecipientsSettingKey + suffix;
    const ccDirectoryKey = ccDirectorySettingKey + suffix;
    const contactsKey = operatorContactsSettingKey + suffix;
    const templateFallback = isActs ? { subject: "", body: "", variables: { warranty: "", pgso: "" } } : undefined;

    for (const settingsPrefix of isActs ? [prefix, prefix + "/vbr"] : [prefix]) {
      const vbr = settingsPrefix !== prefix;
      const settingsTemplateKey = vbr ? templateKey + ":vbr" : templateKey;
      const settingsCcKey = vbr ? ccRecipientsKey + ":vbr" : ccRecipientsKey;
      app.get(`${settingsPrefix}/config`, { preHandler: readAccess }, async (_request, reply) => {
        try {
          const [settings, template, ccRecipients, actRecipient] = await Promise.all([
            loadSmtpSettings(prisma, (message) => app.log.warn({ module: "coordination" }, message)),
            loadLetterTemplate(prisma, settingsTemplateKey, templateFallback),
            loadCoordinationCcRecipients(prisma, settingsCcKey),
            isActs ? loadActRecipient(prisma) : null
          ]);
          return {
            template,
            ccRecipients,
            ...(isActs ? { actRecipient: actRecipient && { name: actRecipient.name, email: actRecipient.email } } : {}),
            smtpConfigured: isSmtpConfigured(settings),
            // Пароль в ответ не попадает — только флаг, что он задан.
            smtp: {
              host: settings.host,
              port: settings.port,
              user: settings.user,
              from: settings.from,
              passwordSet: settings.password.length > 0
            }
          };
        } catch (error) {
          app.log.error({ err: error }, "Could not read coordination config");
          return reply.code(500).send({ error: "Не удалось загрузить конфигурацию оповещений." });
        }
      });

      app.put(`${settingsPrefix}/template`, { preHandler: readAccess, bodyLimit: 2 * 1024 * 1024 }, async (request, reply) => {
        const schema = isActs
          ? letterTemplateSchema.extend({
            subject: z.string().trim().max(500),
            body: z.string().trim().max(500_000),
            variables: actLetterVariablesSchema.optional()
          }).refine(({ subject, body, variables }) => Boolean(subject && body || !subject && !body && variables),
            "Укажите тему и текст письма.")
          : letterTemplateSchema;
        const parsed = schema.safeParse(request.body);
        if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "Проверьте шаблон письма." });
        try {
          const template = await saveLetterTemplate(prisma, parsed.data, settingsTemplateKey);
          if (!template) return reply.code(400).send({ error: "Шаблон письма не может быть пустым." });
          app.log.warn({ actor: request.sessionUser?.login }, "Coordination letter template updated");
          return { template };
        } catch (error) {
          app.log.error({ err: error }, "Could not save coordination letter template");
          return reply.code(500).send({ error: "Не удалось сохранить шаблон письма." });
        }
      });

      app.put(`${settingsPrefix}/avr-cc-recipients`, { preHandler: readAccess }, async (request, reply) => {
        const parsed = coordinationCcRecipientsSchema.safeParse(request.body);
        if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "Проверьте адреса для копии." });
        try {
          await saveCoordinationCcRecipients(prisma, parsed.data.recipients, settingsCcKey);
          app.log.warn({ actor: request.sessionUser?.login, count: parsed.data.recipients.length }, "Coordination AVR CC recipients updated");
          return { recipients: parsed.data.recipients };
        } catch (error) {
          app.log.error({ err: error }, "Could not save coordination AVR CC recipients");
          return reply.code(500).send({ error: "Не удалось сохранить адреса для копии." });
        }
      });
    }

    app.get(`${prefix}/operator-contacts/cc-directory`, { preHandler: adminOnly }, async (_request, reply) => {
      reply.header("Cache-Control", "no-store");
      try {
        return ccDirectoryFields(await loadCcDirectory(prisma, ccDirectoryKey));
      } catch {
        return reply.code(500).send({ error: "Не удалось загрузить адреса регионов и подрядчиков." });
      }
    });

    app.put(`${prefix}/operator-contacts/cc-directory`, {
      preValidation: async (request) => { annotateLog(request, { details: { configuration: "cc-directory" } }); },
      preHandler: adminOnly
    }, async (request, reply) => {
      const parsed = ccDirectorySchema.safeParse(request.body);
      if (!parsed.success) {
        const field = parsed.error.issues[0]?.path[1];
        return reply.code(400).send({ error: `Проверьте адреса${typeof field === "string" ? ` для «${field}»` : ""}. Можно указать до 15 адресов в каждом поле.` });
      }
      try {
        await saveCcDirectory(prisma, parsed.data, ccDirectoryKey);
        return { ok: true };
      } catch {
        return reply.code(500).send({ error: "Не удалось сохранить адреса регионов и подрядчиков." });
      }
    });

    app.get(`${prefix}/operator-contacts/status`, { preHandler: readAccess }, async (_request, reply) => {
      try {
        return { ...await getOperatorContactsMetadata(prisma, contactsKey), canManage: true };
      } catch (error) {
        app.log.error({ err: error }, "Could not read operator contacts metadata");
        return reply.code(500).send({ error: "Не удалось прочитать состояние справочника." });
      }
    });

    app.delete(`${prefix}/operator-contacts`, { preHandler: readAccess }, async (request, reply) => {
      try {
        const deleted = await clearOperatorContacts(prisma, contactsKey);
        app.log.warn({ actor: request.sessionUser?.login, deleted }, "Operator contacts directory cleared");
        return { deleted, message: deleted ? "Справочник удалён." : "Справочник уже был пуст." };
      } catch (error) {
        app.log.error({ err: error, actor: request.sessionUser?.login }, "Could not clear operator contacts directory");
        return reply.code(500).send({ error: "Не удалось очистить справочник операторов." });
      }
    });

    app.post(`${prefix}/operator-contacts/upload`, { preHandler: readAccess }, async (request, reply) => {
      if (!request.isMultipart()) return reply.code(406).send({ error: "Загрузите XLSX-файл." });
      try {
        let buffer: Buffer | null = null;
        let originalFilename = "";
        let workbookPassword = "";
        for await (const part of request.parts({ limits: { files: 1, fields: 1, parts: 2, fileSize: config.UPLOAD_MAX_BYTES, fieldSize: 255 } })) {
          if (part.type === "file") {
            buffer = await part.toBuffer();
            if (part.file.truncated) return reply.code(413).send({ error: "Файл превышает допустимый размер." });
            originalFilename = part.filename;
          } else if (part.fieldname === "password") {
            workbookPassword = String(part.value ?? "");
          }
        }
        if (!buffer) return reply.code(400).send({ error: "Выберите XLSX-файл справочника." });
        if (!workbookPassword) return reply.code(400).send({ error: "Введите пароль от XLSX-файла." });
        if (workbookPassword.length > 255) return reply.code(400).send({ error: "Пароль файла не должен превышать 255 символов." });
        const filename = originalFilename.split(/[\\/]/).pop() ?? "";
        if (!filename.toLocaleLowerCase("en").endsWith(".xlsx")) return reply.code(400).send({ error: "Поддерживаются файлы .xlsx." });
        const rows = await parseOperatorContactsWorkbook(buffer, workbookPassword);
        const actor = request.sessionUser;
        const result = await saveOperatorContacts(prisma, rows, actor?.login ?? null, contactsKey);
        app.log.warn({ actor: actor?.login, rowCount: result.rowCount }, "Operator contacts directory replaced");
        return { ...result, message: "Справочник загружен и сохранён в зашифрованном виде." };
      } catch (error) {
        if (error && typeof error === "object" && "code" in error && error.code === "FST_REQ_FILE_TOO_LARGE") {
          return reply.code(413).send({ error: "Файл превышает допустимый размер." });
        }
        if (error instanceof Error && (error.message.startsWith("Не удалось расшифровать файл") || error.message.startsWith("Не удалось прочитать расшифрованный XLSX"))) {
          app.log.warn({ actor: request.sessionUser?.login, reason: error.message }, "Operator contacts XLSX could not be parsed");
          return reply.code(400).send({ error: error.message });
        }
        if (error instanceof Error && /колонки|строк с данными|номер площадки|больше \d+ строк|В книге нет листов|защищён паролем/.test(error.message)) {
          app.log.warn({ actor: request.sessionUser?.login, reason: error.message }, "Operator contacts XLSX validation failed");
          return reply.code(400).send({ error: error.message });
        }
        if (error instanceof YougileTokenEncryptionKeyError) {
          app.log.error({ actor: request.sessionUser?.login }, "Operator contacts encryption key is not configured");
          return reply.code(503).send({ error: "На сервере не настроен ключ шифрования справочника." });
        }
        app.log.error({ err: error }, "Could not save operator contacts directory");
        return reply.code(500).send({ error: "Не удалось сохранить справочник операторов." });
      }
    });

    app.post(`${prefix}/operator-contacts/view`, { preHandler: [readAccess, rateLimitPerUser(operatorContactsViewRateLimit)] }, async (request, reply) => {
      try {
        const snapshot = await loadOperatorContacts(prisma, contactsKey);
        if (!snapshot) return reply.code(404).send({ error: "Справочник ещё не загружен." });
        app.log.warn({ actor: request.sessionUser?.login, rowCount: snapshot.rows.length }, "Operator contacts directory viewed");
        return snapshot;
      } catch (error) {
        if (error instanceof YougileTokenEncryptionKeyError) {
          app.log.error({ actor: request.sessionUser?.login }, "Operator contacts encryption key is not configured");
          return reply.code(503).send({ error: "На сервере не настроен ключ шифрования справочника." });
        }
        app.log.error({ err: error }, "Could not decrypt operator contacts directory");
        return reply.code(500).send({ error: "Не удалось расшифровать справочник." });
      }
    });

    const workbookPath = `${prefix}/workbook`;
    const savedActsPath = `${prefix}/saved`;
    const vbrPath = `${prefix}/saved-vbr`;
    const summaryPath = `${prefix}/summary`;
    const equipmentReturnPath = `${prefix}/equipment-return-act`;
    const equipmentReturnPreviewPath = `${equipmentReturnPath}/preview`;
    const equipmentReturnSendPath = `${equipmentReturnPath}/send`;
    const equipmentReturnMailPath = `${equipmentReturnPath}/mail`;
    const equipmentReturnPaths = [equipmentReturnPath, equipmentReturnPreviewPath, equipmentReturnSendPath, equipmentReturnMailPath];
    const docxType = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

    function prepareActLetter(entry: ActWorkbookEntry, template: LetterTemplate, signature: string, actRows = readActLetterRows(entry)) {
      const defective = readDefectiveEquipmentWithoutReplacement(entry);
      if (defective.length) {
        const { avrNumber, siteNumber } = entry;
        const equipment = defective.map(({ name, serial }) => `${escapeHtml(name)}, SN: ${escapeHtml(serial)}`).join("<br>");
        return { letter: {
          subject: `Актирование АВР ${avrNumber}, УС ${siteNumber}`,
          body: `<p>Добрый день!</p><p>По итогам АВР ${escapeHtml(avrNumber)} на УС ${escapeHtml(siteNumber)} выявлена некорректная работа полученного для проведения АВР оборудования:<br>${equipment}<br>Оно будет направлено в ДЦОА</p>` + signature,
          extracted: { avrNumber, site: siteNumber, equipmentCount: defective.length, stepsCount: 0 },
          warnings: []
        } } as const;
      }
      if (!template.subject.trim() || !template.body.trim()) {
        return { status: 409, error: "Сохраните шаблон письма в настройках сценария." } as const;
      }
      if (!actRows.rowCount) {
        return { status: 422, error: "В выбранной сводке нет строк, требующих замены оборудования." } as const;
      }
      const signerValues = actLetterSignerValues(template.variables);
      if (Object.entries(signerValues).some(([key, value]) =>
        !value && [template.subject, template.body].some((text) => text.includes(`{{${key}}}`)))) {
        return { status: 409, error: "Заполните данные выбранного подписанта в переменных шаблона письма актирования." } as const;
      }
      if ([template.subject, template.body].some((value) => value.includes("{{coverage}}"))) {
        if (!actRows.coverage) {
          return { status: 422, error: "Проверьте значения «Гарантия» и «ПГСО» в строках с заменой оборудования." } as const;
        }
        const variables = template.variables;
        if ((actRows.coverage !== "warranty" && !variables?.pgsoContractNumber) ||
            (actRows.coverage !== "pgso" && !variables?.warrantyDate)) {
          return { status: 409, error: "Проверьте номер договора ПГСО и дату гарантии в переменных шаблона письма актирования." } as const;
        }
      }
      const letter = buildLetter({
        site: entry.siteNumber,
        avrNumber: entry.avrNumber,
        equipment: actRows.equipment.map((name, index) => ({ number: String(index + 1), name })),
        steps: []
      }, entry, template, templateFallback, actRows);
      return { letter: { ...letter, body: letter.body + signature } } as const;
    }

    function returnMailTemplate(entry: ActWorkbookEntry, actRecipient: Awaited<ReturnType<typeof loadActRecipient>>,
      template: Awaited<ReturnType<typeof loadReturnMailTemplate>>) {
      const subject = template.subject.replace(/{{(avrNumber|site)}}/g, (_token, key: string) =>
        key === "avrNumber" ? entry.avrNumber : entry.siteNumber);
      return { subject, body: template.body + (actRecipient?.signature ?? "") };
    }

    function sendReturnMail(entry: ActWorkbookEntry, document: Buffer, letter: Parameters<typeof sendLetter>[0], recipients: string[], cc: string[], smtp: SmtpSettings) {
      const inline = "body" in letter ? embedMailImages(letter.body) : null;
      const message = inline ? { subject: letter.subject, body: inline.body } : letter;
      return sendLetter(message, recipients, cc, smtp, [...(inline?.attachments ?? []), {
        filename: `Акт возврата ${entry.siteNumber}-${entry.avrNumber}.docx`,
        content: document,
        contentType: docxType
      }]);
    }
    const preview = async (request: FastifyRequest, reply: FastifyReply) => {
      const path = request.routeOptions.url;
      const usesUpload = !isActs || path === workbookPath || path === savedActsPath || path === vbrPath;
      let buffer: Buffer | null = null;
      let filename = "";
      const fields: Record<string, string> = {};

      if (usesUpload) {
        if (!request.isMultipart()) {
          return reply.code(406).send({ error: "Ожидается загрузка файла в формате multipart/form-data." });
        }
        try {
          for await (const part of request.parts({ limits: previewMultipartLimits })) {
            if (part.type === "file") {
              buffer = await part.toBuffer();
              if (part.file.truncated) return reply.code(413).send({ error: "Файл больше допустимого лимита." });
              filename = part.filename;
            } else {
              fields[part.fieldname] = String(part.value ?? "");
            }
          }
        } catch (error) {
          if (error && typeof error === "object" && "statusCode" in error && error.statusCode === 413) {
            return reply.code(413).send({ error: "Файл больше допустимого лимита." });
          }
          return reply.code(400).send({ error: "Не удалось прочитать загруженную форму. Проверьте файл и повторите." });
        }
        if (!buffer) return reply.code(400).send({ error: `Выберите файл в формате ${fileFormat}.` });
        filename = filename.split(/[\\/]/).pop() ?? "";
        if (!fileExtensions.some((extension) => filename.toLowerCase().endsWith(extension))) {
          return reply.code(400).send({ error: `Допустимый формат файла: ${fileFormat}.` });
        }
        filename = filename.slice(0, 255);
      }

      if (isActs && buffer) {
        let entries: Awaited<ReturnType<typeof parseActWorkbook>>;
        try {
          entries = await parseActWorkbook(buffer, path === vbrPath);
        } catch (error) {
          if (error instanceof VbrColumnsError) return reply.code(422).send({ error: error.message });
          return reply.code(400).send({ error: `Не удалось прочитать файл. Проверьте, что он в формате ${fileFormat} и открывается.` });
        }
        if (!entries.length) return reply.code(422).send({ error: "В книге Excel нет записей с номерами в столбцах «№» и «ID УС»." });
        if (path === workbookPath) {
          return { entries: entries.map(({ siteNumber, avrNumber, returnEquipment }) => ({
            siteNumber, avrNumber, returnEquipmentCount: returnEquipment.length
          })) };
        }

        const numbers = selectedActNumbersSchema.safeParse((fields.avrNumbers ?? "").split(",").map((item) => item.trim()).filter(Boolean));
        if (!numbers.success) return reply.code(400).send({ error: "Укажите от 1 до 500 номеров АВР из книги Excel." });
        const requested = new Set(numbers.data);
        const selected = entries.filter((entry) => requested.has(entry.avrNumber));
        const hasMissing = new Set(selected.map((entry) => entry.avrNumber)).size !== requested.size;
        if (path !== vbrPath && hasMissing) {
          return reply.code(422).send({ error: "В книге Excel найдены не все указанные номера АВР. Проверьте список." });
        }
        try {
          if (path === vbrPath) {
            const montageError = vbrMontageError(selected);
            const blocked = hasMissing || Boolean(montageError);
            const montageIndex = actSummaryColumns.indexOf("Монтаж");
            const report = [...requested].flatMap(avrNumber => {
              const sites = selected.filter(entry => entry.avrNumber === avrNumber);
              if (!sites.length) return [{ avrNumber, siteNumber: "", result: "Номер АВР не найден в книге." }];
              return sites.map(entry => {
                const montages = [...new Set(entry.workRows.map(row => row[montageIndex]?.trim() || "Не указан"))];
                const result = !entry.vbrRows?.length ? "Нет строк для акта ВБР." :
                  blocked ? "Сохранение выборки остановлено." : "Сохранено.";
                return { avrNumber, siteNumber: entry.siteNumber, montages, result };
              });
            });
            if (blocked) return reply.code(422).send({ error: [
              hasMissing && "В книге найдены не все номера АВР.", montageError && "Столбец «Монтаж» должен быть заполнен одинаково во всех строках."
            ].filter(Boolean).join(" "), report });
            const count = await saveVbr(prisma, selected);
            if (!count) return reply.code(422).send({ error: "Нет строк для сохранения ВБР.", report });
            annotateLog(request, { message: "Сохранены ВБР из книги Excel.", details: { count } });
            return { saved: true, ...(selected.some(entry => !entry.vbrRows?.length) && { report }) };
          }
          await saveActs(prisma, selected, filename);
          annotateLog(request, { message: "Сохранены АВР из книги Excel.", details: { count: selected.length } });
          return { entries: await listSavedActs(prisma) };
        } catch (error) {
          return savedActFailure(app, prisma, reply, error, path === vbrPath ? "Не удалось сохранить ВБР." : "Не удалось сохранить АВР. Повторите попытку.");
        }
      }

      const approvalFields = previewFieldsSchema.safeParse({
        region: fields.region,
        contractor: fields.contractor,
        workDate: fields.workDate
      });
      if (!isActs && !approvalFields.success) {
        return reply.code(400).send({ error: approvalFields.error.issues[0]?.message ?? "Проверьте данные формы." });
      }

      try {
        let entry: Awaited<ReturnType<typeof parseActWorkbook>>[number] | undefined;
        let actId: string | undefined;
        if (isActs) {
          const selection = savedActFieldsSchema.safeParse(request.body);
          if (!selection.success) return reply.code(400).send({ error: "Выберите сохранённый АВР." });
          actId = selection.data.actId;
          let saved: Awaited<ReturnType<typeof loadSavedAct>>;
          try {
            saved = await loadSavedAct(prisma, actId);
          } catch (error) {
            return savedActFailure(app, prisma, reply, error, "Не удалось открыть сохранённый АВР.");
          }
          if (!saved) return reply.code(404).send({ error: "Сохранённый АВР не найден." });
          entry = saved.entry;
          filename = saved.fileName;
        }
        if (entry && path === summaryPath) {
          const { siteNumber, avrNumber, region } = entry;
          return {
            siteNumber, avrNumber, region, columns: actSummaryColumns, workRows: readActSummaryRows(entry),
            returnEquipmentCount: entry.returnEquipment.length, defectiveEquipment: entry.defectiveEquipment ?? []
          };
        }
        if (entry && actId && path && equipmentReturnPaths.includes(path)) {
          if (!entry.returnEquipment.length) {
            return reply.code(422).send({ error: "Для выбранного АВР нет строк с отметкой «Замена не потребовалась»." });
          }
          if (path === equipmentReturnMailPath) {
            const [recipient, draft, addressDraft, template] = await Promise.all([
              loadActRecipient(prisma), loadActLetterDraft(prisma, actId, "act"),
              loadActLetterAddressDraft(prisma, actId, "act"), loadReturnMailTemplate(prisma)
            ]);
            const mail = draft ?? returnMailTemplate(entry, recipient, template);
            const recipients = recipient ? [recipient.email] : [];
            return {
              subject: mail.subject, body: mail.body,
              fileName: filename, siteNumber: entry.siteNumber, recipients, ccRecipients: mergeCcRecipients(recipients, template.cc), addressDraft,
              extracted: { avrNumber: entry.avrNumber, site: entry.siteNumber, equipmentCount: entry.returnEquipment.length, stepsCount: 0 }, warnings: []
            };
          }
          const mail = path === equipmentReturnSendPath
            ? z.union([sendReturnActMailSchema, equipmentReturnSendSchema]).safeParse(request.body) : null;
          if (mail && !mail.success) {
            return reply.code(400).send({ error: "Проверьте адресатов, тему и текст письма." });
          }
          let document: Buffer;
          try {
            const savedDocument = await loadSavedReturnDocument(prisma, actId);
            if (savedDocument) {
              if (path === equipmentReturnPreviewPath) return { html: await equipmentReturnActToHtml(savedDocument) };
              document = savedDocument;
            } else {
              if (!entry.region) return reply.code(422).send({ error: "Для номера акта заполните столбец «ФО» в книге Excel." });
              const settings = await loadEquipmentReturnSettings(prisma);
              document = await buildEquipmentReturnAct(entry, settings);
              if (path === equipmentReturnPreviewPath) return { html: await equipmentReturnActToHtml(document) };
            }
          } catch {
            app.log.error({ actId }, "Could not build equipment return act");
            return reply.code(500).send({ error: "Не удалось сформировать акт возврата оборудования." });
          }
          if (!mail) return reply.type(docxType).send(document);

          const details = { actId, recipientCount: 0 };
          try {
            const smtp = await loadSmtpSettings(prisma, (message) => app.log.warn({ module: "coordination" }, message));
            let letter: Parameters<typeof sendLetter>[0];
            let recipients: string[];
            let cc: string[];
            if ("recipient" in mail.data) {
              const recipient = await loadActRecipient(prisma);
              if (!recipient || recipient.email !== mail.data.recipient) {
                return reply.code(409).send({ error: "Получатель изменился. Проверьте новый адрес и повторите отправку." });
              }
              const template = await loadReturnMailTemplate(prisma);
              letter = returnMailTemplate(entry, recipient, template);
              recipients = [recipient.email];
              cc = mergeCcRecipients(recipients, template.cc);
            } else {
              const body = sanitizeLetterTemplateBody(mail.data.body, true).trim();
              if (!body) return reply.code(400).send({ error: "Текст письма пуст." });
              letter = { subject: mail.data.subject, body };
              ({ recipients, cc } = mail.data);
            }
            details.recipientCount = recipients.length;
            const result = await sendReturnMail(entry, document, letter, recipients, cc, smtp);
            const delivery = await saveDeliveryStatus(app, prisma, actId, "act");
            annotateLog(request, { message: "Акт возврата отправлен.", details });
            return { sent: true, recipient: recipients[0], recipients, cc, messageId: result.messageId, ...delivery };
          } catch (error) {
            app.log.error({ actId }, "Could not send equipment return act");
            const message = describeSendError(error);
            annotateLog(request, { message, level: "ERROR", details });
            return reply.code(502).send({ error: message });
          }
        }
        const actRecipient = entry ? await loadActRecipient(prisma) : null;
        const signature = actRecipient?.signature ?? "";
        const loadActAddressFields = async (id: string) => {
          const [addressDraft, savedDefaults, configuredCc] = await Promise.all([
            loadActLetterAddressDraft(prisma, id), loadActLetterAddressDefaults(prisma, id),
            loadCoordinationCcRecipients(prisma, ccRecipientsKey)
          ]);
          const defaultAddress = addressDraft && savedDefaults ? "" : actRecipient?.email ?? "";
          const recipients = defaultAddress ? [defaultAddress] : [];
          const ccRecipients = mergeCcRecipients(recipients, configuredCc);
          const addressDefaults = savedDefaults ?? await initializeActLetterAddressDefaults(prisma, id, {
            to: defaultAddress, cc: ccRecipients.join("; ")
          });
          return { recipients, ccRecipients, addressDraft, addressDefaults };
        };
        if (entry && actId) {
          const draft = await loadActLetterDraft(prisma, actId);
          if (draft) {
            const siteNumber = extractSiteNumber(entry.siteNumber);
            if (!siteNumber) return reply.code(422).send({ error: "Проверьте номер площадки в сохранённом АВР." });
            let bodyDefault = await loadActLetterBodyDefault(prisma, actId);
            if (bodyDefault === null) {
              const template = await loadLetterTemplate(prisma, templateKey, templateFallback);
              const prepared = prepareActLetter(entry, template, signature);
              if (prepared.letter?.body) {
                bodyDefault = await initializeActLetterBodyDefault(prisma, actId, prepared.letter.body);
              }
            }
            return {
              ...draft, bodyDefault, fileName: filename, siteNumber, ...await loadActAddressFields(actId), warnings: [],
              extracted: { avrNumber: entry.avrNumber, site: entry.siteNumber, equipmentCount: readActLetterRows(entry).equipment.length, stepsCount: 0 }
            };
          }
        }
        const template = await loadLetterTemplate(prisma, templateKey, templateFallback);
        if (!entry && (!template.subject.trim() || !template.body.trim())) {
          return reply.code(409).send({ error: "Сохраните шаблон письма в настройках сценария." });
        }
        const letterFields = entry ?? approvalFields.data;
        if (!letterFields) return reply.code(400).send({ error: "Проверьте данные формы." });
        const prepared = entry && prepareActLetter(entry, template, signature);
        if (prepared?.error) return reply.code(prepared.status).send({ error: prepared.error });
        const letter = prepared?.letter ?? await buildLetterFromDocx(buffer!, approvalFields.data!, template, templateFallback);
        const siteNumber = extractSiteNumber(letter.extracted.site);
        if (!siteNumber) {
          app.log.warn({ actor: request.sessionUser?.login, reason: "SITE_NUMBER_MISSING" }, "Could not determine coordination email recipients");
          return reply.code(422).send({ error: "В DOCX не найден корректный номер площадки. Проверьте поле «ID» в заявке." });
        }
        if (actId) {
          const bodyDefault = await loadActLetterBodyDefault(prisma, actId) ??
            await initializeActLetterBodyDefault(prisma, actId, letter.body);
          return { ...letter, bodyDefault, fileName: filename, siteNumber, ...await loadActAddressFields(actId) };
        }
        try {
          const directory = await resolveOperatorRecipients(prisma, siteNumber, contactsKey);
          const configuredCc = await loadCoordinationCcRecipients(prisma, ccRecipientsKey);
          const suggestedCc = await getSuggestedCc(prisma, letterFields, ccDirectoryKey);
          const employee = await loadActRecipient(prisma, "approval");
          const ccRecipients = mergeCcRecipients(directory.recipients, [
            ...configuredCc, ...suggestedCc, ...(employee ? [employee.email] : [])
          ]);
          return {
            ...letter, body: letter.body + (employee?.signature ?? ""), fileName: filename, siteNumber,
            recipients: directory.recipients, ccRecipients, directoryImportedAt: directory.directoryImportedAt
          };
        } catch (error) {
          if (error instanceof OperatorContactsLookupError) {
            app.log.warn({ actor: request.sessionUser?.login, siteNumber, lookupCode: error.code }, "Could not determine coordination email recipients");
            return reply.code(error.statusCode).send({ error: error.message });
          }
          app.log.error({ err: error, siteNumber }, "Could not read operator contacts for preview");
          return reply.code(500).send({ error: "Не удалось прочитать справочник email операторов. Предпросмотр недоступен." });
        }
      } catch (error) {
        if (isActs) {
          app.log.error("Could not load saved coordination act");
          return reply.code(500).send({ error: "Не удалось открыть сохранённый АВР." });
        }
        if (error instanceof OperatorContactsLookupError) {
          app.log.warn({ actor: request.sessionUser?.login, lookupCode: error.code }, "Could not determine coordination email recipients");
          return reply.code(error.statusCode).send({ error: error.message });
        }
        app.log.error({ err: error, fileFormat }, "Could not parse coordination document");
        return reply.code(400).send({ error: `Не удалось прочитать файл. Проверьте, что он в формате ${fileFormat} и открывается.` });
      }
    };
    const previewAccess = { preHandler: [readAccess, rateLimitPerUser(previewRateLimit)] };
    let batchSending = false;
    let deletingActs = false;
    let activeStorageWrites = 0;
    const activeActActions = new Set<string>();
    const guardActStorageWrite = (handler: (request: FastifyRequest, reply: FastifyReply) => Promise<unknown>) => async (request: FastifyRequest, reply: FastifyReply) => {
      if (deletingActs) return reply.code(409).send({ error: "Выполняется удаление АВР. Повторите попытку позже." });
      activeStorageWrites++;
      try {
        return await handler(request, reply);
      } finally {
        activeStorageWrites--;
      }
    };
    app.post(`${prefix}/preview`, previewAccess, isActs ? guardActStorageWrite(preview) : preview);
    app.get(`${prefix}/defaults`, { preHandler: readAccess }, () => loadActDefaults(prisma, scenario));
    app.put(`${prefix}/defaults`, { preHandler: writeAccess, bodyLimit: 3 * 1024 * 1024 }, async (request, reply) => {
      const parsed = actDefaultsSchema.safeParse(request.body);
      if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "Проверьте данные сотрудников." });
      annotateLog(request, { message: isActs ? "Обновлены настройки получателя актов возврата." : "Обновлены настройки сотрудников для согласования АВР." });
      return saveActDefaults(prisma, parsed.data, scenario);
    });
    if (isActs) {
      const saveAddresses = (kind: "act" | "letter") => guardActStorageWrite(async (request, reply) => {
        const params = z.object({ id: savedActIdSchema }).safeParse(request.params);
        const draft = actLetterAddressDraftSchema.safeParse(request.body);
        if (!params.success || !draft.success) return reply.code(400).send({ error: "Проверьте поля «Кому» и «Копия»." });
        const { id } = params.data;
        try {
          if (!await prisma.coordinationAct.findUnique({ where: { id }, select: { id: true } })) {
            return reply.code(404).send({ error: "Сохранённый АВР не найден." });
          }
          await saveActLetterAddressDraft(prisma, id, draft.data, kind);
          return reply.code(204).send();
        } catch (error) {
          return savedActFailure(app, prisma, reply, error, "Не удалось сохранить адресатов письма.");
        }
      });
      const addressWriteAccess = { preHandler: writeAccess, bodyLimit: 32 * 1024 };
      app.put(`${prefix}/saved/:id/letter-addresses`, addressWriteAccess, saveAddresses("letter"));
      app.put(`${prefix}/saved/:id/return-letter-addresses`, addressWriteAccess, saveAddresses("act"));
      app.get(`${prefix}/return-mail-template`, { preHandler: readAccess }, async () => {
        const [template, recipient] = await Promise.all([loadReturnMailTemplate(prisma), loadActRecipient(prisma)]);
        return { ...template, signature: recipient?.signature ?? "", recipient: recipient?.email ?? "" };
      });
      app.put(`${prefix}/return-mail-template`, { preHandler: writeAccess, bodyLimit: 2 * 1024 * 1024 }, async (request, reply) => {
        const parsed = returnMailTemplateSchema.safeParse(request.body);
        if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "Проверьте шаблон письма." });
        const body = sanitizeLetterTemplateBody(parsed.data.body, true).trim();
        if (!body) return reply.code(400).send({ error: "Введите текст письма." });
        const template = { ...parsed.data, body };
        await saveReturnMailTemplate(prisma, template);
        annotateLog(request, { message: "Обновлён шаблон письма для актов возврата." });
        return template;
      });
      app.post(workbookPath, previewAccess, preview);
      app.get(vbrPath, { preHandler: readAccess }, async (_request, reply) => {
        try { return await listVbr(prisma); }
        catch (error) { return savedActFailure(app, prisma, reply, error, "Не удалось загрузить сохранённые ВБР."); }
      });
      app.post(vbrPath, { preHandler: [writeAccess, rateLimitPerUser(previewRateLimit)] }, guardActStorageWrite(preview));
      registerVbrDocumentRoutes(app, prisma, vbrPath);
      app.delete(vbrPath, { preHandler: writeAccess }, async (request, reply) => {
        const parsed = z.object({ entries: z.array(z.object({
          day: z.string().date(), avrNumber: z.string().regex(/^\d{1,64}$/)
        })).min(1) }).safeParse(request.body);
        if (!parsed.success) return reply.code(400).send({ error: "Выберите сохранённые ВБР для удаления." });
        try {
          const { count } = await deleteVbr(prisma, parsed.data.entries);
          annotateLog(request, { message: "Удалены сохранённые ВБР.", details: { count } });
          return { count };
        } catch (error) {
          return savedActFailure(app, prisma, reply, error, "Не удалось удалить сохранённые ВБР.");
        }
      });
      app.get(savedActsPath, { preHandler: readAccess }, async (_request, reply) => {
        try {
          return { entries: await listSavedActs(prisma) };
        } catch (error) {
          return savedActFailure(app, prisma, reply, error, "Не удалось загрузить сохранённые АВР.");
        }
      });
      app.post(savedActsPath, { preHandler: [writeAccess, rateLimitPerUser(previewRateLimit)] }, guardActStorageWrite(preview));
      app.delete(savedActsPath, { preHandler: writeAccess }, async (request, reply) => {
        const parsed = z.object({ actIds: z.array(savedActIdSchema).min(1) }).safeParse(request.body);
        if (!parsed.success) return reply.code(400).send({ error: "Выберите сохранённые АВР для удаления." });
        const ids = [...new Set(parsed.data.actIds)].sort();
        if (deletingActs || batchSending || activeStorageWrites || ids.some((id) => activeActActions.has(id))) {
          return reply.code(409).send({ error: "Выполняется другая операция с АВР. Повторите попытку позже." });
        }
        deletingActs = true;
        for (const id of ids) activeActActions.add(id);
        try {
          const count = await deleteSavedActs(prisma, ids);
          annotateLog(request, { message: "Удалены сохранённые АВР.", details: { count, actIds: ids } });
          return { count };
        } catch (error) {
          return savedActFailure(app, prisma, reply, error, "Не удалось удалить сохранённые АВР.");
        } finally {
          for (const id of ids) activeActActions.delete(id);
          deletingActs = false;
        }
      });
      app.post(summaryPath, previewAccess, preview);
      app.post(equipmentReturnPath, previewAccess, preview);
      app.post(equipmentReturnPreviewPath, previewAccess, preview);
      app.post(equipmentReturnMailPath, previewAccess, preview);
      const letterDraftWriteAccess = {
        preHandler: [writeAccess, rateLimitPerUser(previewRateLimit)],
        bodyLimit: 3 * 1024 * 1024
      };
      const saveDraft = (kind: "act" | "letter") => async (request: FastifyRequest, reply: FastifyReply) => {
        const params = z.object({ id: savedActIdSchema }).safeParse(request.params);
        const draft = actLetterDraftSchema.safeParse(request.body);
        if (!params.success || !draft.success) {
          return reply.code(400).send({ error: draft.error?.issues[0]?.message ?? "Выберите сохранённый АВР." });
        }
        const { id } = params.data;
        const body = sanitizeLetterTemplateBody(draft.data.body, true).trim();
        if (!body) return reply.code(400).send({ error: "Текст письма пуст." });
        if (batchSending || activeActActions.has(id)) {
          return reply.code(409).send({ error: "АВР уже отправляется или обновляется. Повторите попытку позже." });
        }
        activeActActions.add(id);
        try {
          if (!await prisma.coordinationAct.findUnique({ where: { id }, select: { id: true } })) {
            return reply.code(404).send({ error: "Сохранённый АВР не найден." });
          }
          const act = await saveActLetterDraft(prisma, id, { subject: draft.data.subject, body }, kind);
          annotateLog(request, { message: kind === "act" ? "Сохранено письмо с актом возврата." : "Сохранено письмо АВР.", details: { actId: id } });
          return { act };
        } catch (error) {
          return savedActFailure(app, prisma, reply, error, "Не удалось сохранить письмо АВР.");
        } finally {
          activeActActions.delete(id);
        }
      };
      app.put(`${prefix}/saved/:id/letter-draft`, letterDraftWriteAccess, saveDraft("letter"));
      app.put(`${prefix}/saved/:id/return-letter-draft`, letterDraftWriteAccess, saveDraft("act"));
      app.post(equipmentReturnSendPath, { preHandler: [writeAccess, rateLimitPerUser(sendLetterRateLimit)], bodyLimit: 3 * 1024 * 1024 }, async (request, reply) => {
        const selection = savedActFieldsSchema.safeParse(request.body);
        if (!selection.success) return reply.code(400).send({ error: "Выберите сохранённый АВР." });
        const { actId } = selection.data;
        if (batchSending || activeActActions.has(actId)) {
          return reply.code(409).send({ error: "Акт уже отправляется или обновляется. Повторите попытку позже." });
        }
        activeActActions.add(actId);
        try {
          return await preview(request, reply);
        } finally {
          activeActActions.delete(actId);
        }
      });
      const returnDocumentPath = `${equipmentReturnPath}/:id/document`;
      const writeDocumentAccess = { preHandler: [writeAccess, rateLimitPerUser(previewRateLimit)] };
      const documentEditSchema = z.object({
        html: z.string().trim().min(1).max(750_000),
        revision: z.string().regex(/^[a-f0-9]{64}$/)
      });

      const returnDocument = async (request: FastifyRequest, reply: FastifyReply) => {
        const selection = z.object({ id: savedActIdSchema }).safeParse(request.params);
        if (!selection.success) return reply.code(400).send({ error: "Выберите сохранённый АВР." });
        const { id } = selection.data;
        const writing = request.method !== "GET";
        if (writing && (batchSending || activeActActions.has(id))) {
          return reply.code(409).send({ error: "Акт уже отправляется или обновляется. Повторите попытку позже." });
        }
        if (writing) activeActActions.add(id);
        try {
          const saved = await loadSavedAct(prisma, id);
          if (!saved) return reply.code(404).send({ error: "Сохранённый АВР не найден." });
          if (!saved.entry.returnEquipment.length) return reply.code(422).send({ error: "Для выбранного АВР нет акта возврата." });

          let document: Buffer;
          let html: string;
          if (request.method === "PUT") {
            if (!request.isMultipart()) return reply.code(400).send({ error: "Выберите файл DOCX." });
            try {
              const upload = await request.file({ limits: { files: 1, fields: 0, parts: 1, fileSize: config.UPLOAD_MAX_BYTES } });
              if (!upload || !/\.docx$/i.test(upload.filename)) return reply.code(400).send({ error: "Выберите файл DOCX." });
              document = await upload.toBuffer();
              if (upload.file.truncated) return reply.code(413).send({ error: "Файл превышает допустимый размер." });
            } catch (error) {
              if (error instanceof app.multipartErrors.RequestFileTooLargeError) {
                return reply.code(413).send({ error: "Файл превышает допустимый размер." });
              }
              return reply.code(400).send({ error: "Не удалось прочитать загруженный файл." });
            }
            try {
              html = await validateEquipmentReturnDocx(document, 4 * config.UPLOAD_MAX_BYTES);
            } catch {
              return reply.code(400).send({ error: "Не удалось открыть документ. Выберите корректный файл DOCX без макросов." });
            }
          } else {
            const existing = await loadSavedReturnDocument(prisma, id);
            if (!existing && !saved.entry.region) {
              return reply.code(422).send({ error: "Для номера акта заполните столбец «ФО» в книге Excel или загрузите готовый DOCX." });
            }
            const source = existing ?? await buildEquipmentReturnAct(saved.entry, await loadEquipmentReturnSettings(prisma));
            const currentHtml = await equipmentReturnActToHtml(source);
            const revision = createHash("sha256").update(existing ?? currentHtml).digest("hex");
            if (request.method === "GET") return { html: currentHtml, revision };
            const edit = documentEditSchema.safeParse(request.body);
            if (!edit.success) return reply.code(400).send({ error: "Проверьте содержимое и размер акта." });
            if (revision !== edit.data.revision) return reply.code(409).send({ error: "Акт изменился. Откройте редактор заново." });
            const edited = await replaceReturnDocumentBody(source, edit.data.html);
            if (!edited) return reply.code(400).send({ error: "Добавьте содержимое акта перед сохранением." });
            document = edited;
            html = await equipmentReturnActToHtml(document);
          }
          const act = await saveReturnDocument(prisma, id, document);
          annotateLog(request, { message: request.method === "PUT" ? "Загружен DOCX акта возврата." : "Отредактирован акт возврата.", details: { actId: id } });
          return { act, html };
        } catch (error) {
          return savedActFailure(app, prisma, reply, error, "Не удалось обработать документ акта возврата.");
        } finally {
          if (writing) activeActActions.delete(id);
        }
      };
      app.get(returnDocumentPath, writeDocumentAccess, returnDocument);
      app.patch(returnDocumentPath, { ...writeDocumentAccess, bodyLimit: 4 * 1024 * 1024 }, returnDocument);
      app.put(returnDocumentPath, writeDocumentAccess, returnDocument);

      const letterFilesPath = `${prefix}/saved/:id/letter-files`;
      const manageLetterFiles = async (request: FastifyRequest, reply: FastifyReply) => {
        const params = z.object({ id: savedActIdSchema, fileId: z.string().uuid().optional() }).safeParse(request.params);
        if (!params.success) return reply.code(400).send({ error: "Выберите сохранённый АВР и вложение." });
        const { id, fileId } = params.data;
        try {
          if (!await prisma.coordinationAct.findUnique({ where: { id }, select: { id: true } })) {
            return reply.code(404).send({ error: "Сохранённый АВР не найден." });
          }
          const { files, value } = await loadLetterFiles(prisma, id);
          if (request.method === "GET") {
            if (!fileId) return { files: letterFileList(files) };
            const file = files.find((item) => item.id === fileId);
            if (!file) return reply.code(404).send({ error: "Вложение не найдено." });
            const filename = encodeURIComponent(file.name).replace(/[!'()*]/g, (char) => "%" + char.charCodeAt(0).toString(16));
            return reply.type("application/octet-stream").header("Cache-Control", "no-store")
              .header("Content-Disposition", `attachment; filename*=UTF-8''${filename}`)
              .send(Buffer.from(file.data, "base64"));
          }

          let next = files.filter((file) => file.id !== fileId);
          if (request.method === "DELETE" && next.length === files.length) return { files: letterFileList(files) };
          if (request.method === "POST") {
            if (!request.isMultipart()) return reply.code(400).send({ error: "Выберите файлы для загрузки." });
            const incoming: LetterFile[] = [];
            let receivedBytes = 0;
            for await (const part of request.parts({ limits: { files: 20, fields: 0, parts: 21, fileSize: config.UPLOAD_MAX_BYTES } })) {
              if (part.type !== "file" || part.fieldname !== "attachments") return reply.code(400).send({ error: "Проверьте список вложений." });
              const content = await part.toBuffer();
              receivedBytes += content.length;
              if (part.file.truncated || receivedBytes > config.UPLOAD_MAX_BYTES) return reply.code(413).send({ error: "Превышен допустимый размер вложений." });
              const name = part.filename.split(/[\\/]/).pop()?.replace(/[\x00-\x1F\x7F]/g, "").trim();
              if (!name || name.length > 255) return reply.code(400).send({ error: "Проверьте имя вложения." });
              const data = content.toString("base64");
              if (!incoming.some((file) => file.name === name && file.data === data)) {
                incoming.push({ id: randomUUID(), name, size: content.length, data });
              }
            }
            if (!incoming.length) return reply.code(400).send({ error: "Выберите файлы для загрузки." });
            next = [...files, ...incoming.filter((item) => !files.some((file) => file.name === item.name && file.data === item.data))];
            if (next.length > 20 || next.reduce((sum, file) => sum + file.size, 0) > config.UPLOAD_MAX_BYTES) {
              return reply.code(413).send({ error: "Превышен допустимый размер или количество вложений. Можно прикрепить до 20 файлов." });
            }
            if (next.length === files.length) return { files: letterFileList(files) };
          }
          if (!await saveLetterFiles(prisma, id, next, value)) {
            return reply.code(409).send({ error: "Список вложений изменился. Повторите действие." });
          }
          return { files: letterFileList(next) };
        } catch (error) {
          if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
            return reply.code(409).send({ error: "Список вложений изменился. Повторите действие." });
          }
          if (error && typeof error === "object" && "statusCode" in error && error.statusCode === 413) {
            return reply.code(413).send({ error: "Превышен допустимый размер или количество вложений." });
          }
          return savedActFailure(app, prisma, reply, error, "Не удалось обработать вложения АВР.");
        }
      };
      app.get(letterFilesPath, { preHandler: readAccess }, manageLetterFiles);
      app.get(`${letterFilesPath}/:fileId`, { preHandler: readAccess }, manageLetterFiles);
      app.post(letterFilesPath, writeDocumentAccess, guardActStorageWrite(manageLetterFiles));
      app.delete(`${letterFilesPath}/:fileId`, writeDocumentAccess, guardActStorageWrite(manageLetterFiles));

      const batchSelectionSchema = z.object({ actIds: z.array(savedActIdSchema).min(1) });
      const splitAddresses = (value: string) => value.split(/[;,\r\n]+/).map((address) => address.trim()).filter(Boolean);
      async function resolveBatchAddresses(ids: string[], defaultAddress: string | undefined, defaultCc: Record<"act" | "letter", string[]>) {
        const recipients = defaultAddress ? [defaultAddress] : [];
        const resolveAddresses = async (id: string, kind: "act" | "letter") => {
          const draft = await loadActLetterAddressDraft(prisma, id, kind);
          return draft
            ? { recipients: splitAddresses(draft.to), cc: splitAddresses(draft.cc) }
            : { recipients, cc: mergeCcRecipients(recipients, defaultCc[kind]) };
        };
        const rows = [];
        for (const id of new Set(ids)) {
          const saved = await loadSavedAct(prisma, id);
          const returnAct = saved && !saved.actSentAt && saved.entry.returnEquipment.length ? await resolveAddresses(id, "act") : undefined;
          let letter: { recipients: string[]; cc: string[] } | undefined;
          if (saved && !saved.letterSentAt &&
              (readDefectiveEquipmentWithoutReplacement(saved.entry).length ||
                readActLetterRows(saved.entry).rowCount || await loadActLetterDraft(prisma, id))) {
            letter = await resolveAddresses(id, "letter");
          }
          rows.push({ id, returnAct, letter });
        }
        return { rows, revision: createHash("sha256").update(JSON.stringify(rows)).digest("hex") };
      }

      app.post(`${prefix}/send-selected/preview`, { preHandler: writeAccess }, async (request, reply) => {
        const parsed = batchSelectionSchema.safeParse(request.body);
        if (!parsed.success) return reply.code(400).send({ error: "Выберите сохранённые АВР." });
        try {
          const [recipient, template, letterCc] = await Promise.all([
            loadActRecipient(prisma), loadReturnMailTemplate(prisma), loadCoordinationCcRecipients(prisma, ccRecipientsKey)
          ]);
          return await resolveBatchAddresses(parsed.data.actIds, recipient?.email, { act: template.cc, letter: letterCc });
        } catch (error) {
          return savedActFailure(app, prisma, reply, error, "Не удалось загрузить адресатов выбранных АВР.");
        }
      });

      app.post(`${prefix}/send-selected`, { preHandler: [writeAccess, rateLimitPerUser(sendLetterRateLimit)] }, async (request, reply) => {
        const parsed = batchSelectionSchema.extend({
          revision: z.string().regex(/^[a-f0-9]{64}$/)
        }).safeParse(request.body);
        if (!parsed.success) return reply.code(400).send({ error: "Выберите сохранённые АВР и проверьте получателя." });
        if (batchSending || activeActActions.size) {
          return reply.code(409).send({ error: "Уже выполняется отправка писем или обновление акта. Повторите попытку позже." });
        }

        batchSending = true;
        try {
          const [recipient, smtp, template, returnSettings, returnTemplate, letterCc] = await Promise.all([
            loadActRecipient(prisma),
            loadSmtpSettings(prisma, (message) => app.log.warn({ module: "coordination" }, message)),
            loadLetterTemplate(prisma, templateKey, templateFallback),
            loadEquipmentReturnSettings(prisma),
            loadReturnMailTemplate(prisma),
            loadCoordinationCcRecipients(prisma, ccRecipientsKey)
          ]);
          if (!isSmtpConfigured(smtp)) return reply.code(409).send({ error: "Настройте SMTP для отправки писем." });
          const { rows: addressRows, revision } = await resolveBatchAddresses(parsed.data.actIds, recipient?.email, { act: returnTemplate.cc, letter: letterCc });
          if (revision !== parsed.data.revision) {
            return reply.code(409).send({ error: "Адресаты или статусы АВР изменились. Проверьте список и подтвердите отправку заново." });
          }

          const results = [];
          let skipped = 0;
          for (const { id, returnAct, letter: addresses } of addressRows) {
            const result = { id, sent: 0, errors: [] as string[], warnings: [] as string[], act: undefined as Awaited<ReturnType<typeof recordActDelivery>> | undefined };
            results.push(result);
            let saved: Awaited<ReturnType<typeof loadSavedAct>>;
            try {
              saved = await loadSavedAct(prisma, id);
            } catch {
              app.log.error({ actId: id }, "Could not load saved act for batch delivery");
              result.errors.push("Не удалось прочитать сохранённый АВР.");
              continue;
            }
            if (!saved) {
              result.errors.push("Сохранённый АВР не найден.");
              continue;
            }

            const { entry, actSentAt, letterSentAt } = saved;
            const rows = readActLetterRows(entry);
            for (const kind of ["act", "letter"] as const) {
              if (kind === "act" ? actSentAt || !entry.returnEquipment.length : letterSentAt) {
                skipped++;
                continue;
              }
              const label = kind === "act" ? "Акт возврата" : "Письмо АВР";
              try {
                if (kind === "act") {
                  if (!returnAct) {
                    skipped++;
                    continue;
                  }
                  const mail = await loadActLetterDraft(prisma, id, "act") ?? returnMailTemplate(entry, recipient, returnTemplate);
                  const delivery = sendReturnActMailSchema.safeParse({
                    ...mail, ...returnAct
                  });
                  if (!delivery.success) {
                    result.errors.push(`${label} — ${delivery.error.issues[0]?.message ?? "проверьте данные письма."}`);
                    continue;
                  }
                  let document: Buffer;
                  try {
                    const savedDocument = await loadSavedReturnDocument(prisma, id);
                    if (!savedDocument && !entry.region) {
                      result.errors.push(`${label} — заполните столбец «ФО» в книге Excel или загрузите готовый DOCX.`);
                      continue;
                    }
                    document = savedDocument ?? await buildEquipmentReturnAct(entry, returnSettings);
                  } catch {
                    app.log.error({ actId: id }, "Could not build selected equipment return act");
                    result.errors.push("Не удалось сформировать акт возврата оборудования.");
                    continue;
                  }
                  await sendReturnMail(entry, document, mail, delivery.data.recipients, delivery.data.cc, smtp);
                } else {
                  const draft = await loadActLetterDraft(prisma, id);
                  if (!addresses) {
                    skipped++;
                    continue;
                  }
                  const prepared = draft ? { letter: draft, error: undefined } : prepareActLetter(entry, template, recipient?.signature ?? "", rows);
                  if (prepared.error) {
                    result.errors.push(`${label} — ${prepared.error}`);
                    continue;
                  }
                  const letter = sendActLetterSchema.safeParse({
                    ...prepared.letter, actId: id, siteNumber: extractSiteNumber(entry.siteNumber), ...addresses
                  });
                  const body = letter.success ? sanitizeLetterTemplateBody(letter.data.body, true).trim() : "";
                  if (!letter.success || !body) {
                    result.errors.push(`${label} — ${letter.error?.issues[0]?.message ?? "Текст письма пуст."}`);
                    continue;
                  }
                  const inline = embedMailImages(body);
                  const files = await loadLetterFileAttachments(prisma, id);
                  await sendLetter({ subject: letter.data.subject, body: inline.body }, letter.data.recipients, letter.data.cc, smtp, [...files, ...inline.attachments]);
                }
              } catch (error) {
                app.log.error({ actId: id, kind }, "Could not deliver selected coordination mail");
                result.errors.push(`${label} — ${describeSendError(error)}`);
                continue;
              }
              result.sent++;
              const delivery = await saveDeliveryStatus(app, prisma, id, kind);
              if (delivery.act) result.act = delivery.act;
              if (delivery.statusWarning) result.warnings.push(`${label} — ${delivery.statusWarning}`);
            }
          }
          const sent = results.reduce((total, result) => total + result.sent, 0);
          const failed = results.filter((result) => result.errors.length || result.warnings.length).length;
          annotateLog(request, {
            message: "Массовая отправка писем актирования АВР завершена.",
            level: failed ? "WARN" : "INFO",
            details: { actCount: results.length, sent, failed }
          });
          return { results, sent, skipped };
        } finally {
          batchSending = false;
        }
      });
      for (const name of ["equipment-return-template", "vbr-word-template"]) {
        const endpoint = prefix + "/" + name;
        const vbr = name === "vbr-word-template";
        const settingsKey = vbr ? "coordination:acts:vbr-word-v2" : undefined;
        const schema = vbr ? vbrWordSettingsSchema : equipmentReturnSettingsSchema;
        app.get(`${endpoint}`, { preHandler: readAccess }, async () => vbr ? loadVbrWordSettings(prisma) : loadEquipmentReturnSettings(prisma));
        app.post(`${endpoint}/preview`, { ...previewAccess, bodyLimit: 3 * 1024 * 1024 }, async (request, reply) => {
          const parsed = schema.safeParse(request.body);
          if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues[0]?.message });
          return { html: vbr ? await equipmentReturnActToHtml(await buildVbrWordAct(parsed.data)) : await previewEquipmentReturnAct(parsed.data) };
        });
        app.put(`${endpoint}`, { preHandler: writeAccess, bodyLimit: 3 * 1024 * 1024 }, async (request, reply) => {
          const parsed = schema.safeParse(request.body);
          if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues[0]?.message });
          return saveEquipmentReturnSettings(prisma, parsed.data, settingsKey);
        });
        app.get(`${endpoint}/docx`, { preHandler: readAccess }, async (_request, reply) =>
          reply.type(docxType).header("Content-Disposition", `attachment; filename="${name}.docx"`)
            .send(await readEquipmentReturnTemplate(vbr)));
      }
    }

    app.post(`${prefix}/send`, { preHandler: [writeAccess, rateLimitPerUser(sendLetterRateLimit)], bodyLimit: 3 * 1024 * 1024 }, async (request, reply) => {
      let payload: unknown = request.body;
      const attachments: MailAttachment[] = [];
      if (isActs && request.isMultipart()) {
        payload = undefined;
        let totalBytes = 0;
        try {
          for await (const part of request.parts({ limits: { files: 20, fields: 1, parts: 21, fileSize: config.UPLOAD_MAX_BYTES, fieldSize: 3 * 1024 * 1024 } })) {
            if (part.type === "field") {
              if (part.fieldname !== "letter" || part.valueTruncated) return reply.code(400).send({ error: "Проверьте данные письма." });
              payload = JSON.parse(String(part.value));
              continue;
            }
            const content = await part.toBuffer();
            totalBytes += content.length;
            if (part.file.truncated || totalBytes > config.UPLOAD_MAX_BYTES) {
              return reply.code(413).send({ error: "Превышен допустимый размер вложений." });
            }
            const filename = part.filename.split(/[\\/]/).pop()?.replace(/[\x00-\x1F\x7F]/g, "").trim();
            if (part.fieldname !== "attachments" || !filename) return reply.code(400).send({ error: "Не удалось определить имя вложения." });
            attachments.push({ filename, content, contentType: "application/octet-stream" });
          }
        } catch (error) {
          if (error && typeof error === "object" && "statusCode" in error && error.statusCode === 413) {
            return reply.code(413).send({ error: "Превышен допустимый размер или количество вложений. Можно прикрепить до 20 файлов." });
          }
          return reply.code(400).send({ error: "Не удалось прочитать письмо и вложения." });
        }
      }
      const parsed = (isActs ? sendActLetterSchema : sendLetterSchema).safeParse(payload);
      if (!parsed.success) {
        return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "Проверьте тему и текст письма." });
      }

      const safeBody = sanitizeLetterTemplateBody(parsed.data.body, true).trim();
      if (!safeBody) return reply.code(400).send({ error: "Текст письма пуст." });
      const inline = embedMailImages(safeBody);

      let recipients: string[];
      let cc: string[];
      let actId: string | undefined;
      if ("directoryImportedAt" in parsed.data) {
        let directory: Awaited<ReturnType<typeof resolveOperatorRecipients>>;
        try {
          directory = await resolveOperatorRecipients(prisma, parsed.data.siteNumber, contactsKey);
        } catch (error) {
          if (error instanceof OperatorContactsLookupError) {
            app.log.warn({ actor: request.sessionUser?.login, siteNumber: parsed.data.siteNumber, lookupCode: error.code }, "Could not determine coordination email recipients before sending");
            return reply.code(error.statusCode).send({ error: error.message });
          }
          app.log.error({ err: error, siteNumber: parsed.data.siteNumber }, "Could not read operator contacts before sending");
          return reply.code(500).send({ error: "Не удалось прочитать справочник email операторов. Письмо не отправлено." });
        }
        if (directory.directoryImportedAt !== parsed.data.directoryImportedAt) {
          return reply.code(409).send({ error: "Справочник адресатов обновился после предпросмотра. Пересоберите письмо и проверьте адресатов." });
        }
        recipients = parsed.data.recipients;
        cc = mergeCcRecipients(recipients, parsed.data.cc);
      } else {
        actId = parsed.data.actId;
        let saved: Awaited<ReturnType<typeof loadSavedAct>>;
        try {
          saved = await loadSavedAct(prisma, actId);
        } catch (error) {
          return savedActFailure(app, prisma, reply, error, "Не удалось прочитать сохранённый АВР.");
        }
        if (!saved || extractSiteNumber(saved.entry.siteNumber) !== parsed.data.siteNumber) {
          return reply.code(409).send({ error: "Сохранённый АВР не найден для этой площадки. Откройте предпросмотр заново." });
        }
        recipients = parsed.data.recipients;
        cc = parsed.data.cc;
      }
      const smtpSettings = await loadSmtpSettings(prisma, (message) => app.log.warn({ module: "coordination" }, message));
      const actor = request.sessionUser;
      const logBase = {
        actorId: actor?.id ?? null,
        actorLogin: actor?.login ?? null,
        actorRole: actor?.role ?? null,
        ip: request.ip,
        method: request.method,
        path: request.url,
        request: { subject: parsed.data.subject, siteNumber: parsed.data.siteNumber, recipientCount: recipients.length, ccCount: cc.length }
      };

      if (actId && (batchSending || activeActActions.has(actId))) {
        return reply.code(409).send({ error: "АВР уже отправляется или обновляется. Повторите попытку позже." });
      }
      if (actId) activeActActions.add(actId);
      try {
        if (actId && !request.isMultipart()) attachments.push(...await loadLetterFileAttachments(prisma, actId));
        const result = await sendLetter({ subject: parsed.data.subject, body: inline.body }, recipients, cc, smtpSettings, [...attachments, ...inline.attachments]);
        if (actId) {
          const delivery = await saveDeliveryStatus(app, prisma, actId, "letter");
          annotateLog(request, { message: "Письмо АВР отправлено.", details: { actId, recipientCount: recipients.length } });
          return { sent: true, recipients, cc, messageId: result.messageId, ...delivery };
        }
        void recordLog(prisma, {
          ...logBase,
          action: `POST ${prefix}/send`,
          message: `Письмо «${parsed.data.subject}» отправлено адресатам площадки ${parsed.data.siteNumber} (${recipients.length}, копия: ${cc.length}).`,
          status: 200
        });
        return { sent: true, recipients, cc, messageId: result.messageId };
      } catch (error) {
        const message = describeSendError(error);
        if (actId) {
          app.log.error({ actId }, "Could not send coordination act letter");
          annotateLog(request, { message, level: "ERROR", details: { actId } });
          return reply.code(502).send({ error: message });
        }
        app.log.error({ err: error }, "Could not send coordination letter");
        void recordLog(prisma, {
          ...logBase,
          level: "ERROR",
          action: `POST ${prefix}/send`,
          message: `Не удалось отправить письмо «${parsed.data.subject}»: ${message}`,
          status: 502,
          error: error instanceof Error ? error.message : String(error)
        });
        return reply.code(502).send({ error: message });
      } finally {
        if (actId) activeActActions.delete(actId);
      }
    });
  }
}
