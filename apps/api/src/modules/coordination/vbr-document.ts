import { createHash } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { PrismaClient } from "@prisma/client";
import { z } from "zod";
import { config } from "../../config.js";
import { encryptCoordinationAct, decryptCoordinationAct } from "../../integrations/yougile/token-crypto.js";
import { previewRateLimit, rateLimitPerUser, sendLetterRateLimit } from "../auth/rate-limit.js";
import { requireWorkspaceAccess } from "../auth/service.js";
import { annotateLog } from "../logs/service.js";
import { loadActRecipient } from "./act-defaults.js";
import { mergeCcRecipients } from "./cc-recipients.js";
import { loadVbr, vbrDocumentPrefix } from "./saved-vbr.js";
import { vbrColumns } from "./letter-xlsx.js";
import { buildVbrWordAct, loadVbrWordSettings, equipmentReturnActToHtml, validateEquipmentReturnDocx, replaceReturnDocumentBody } from "./equipment-return.js";
import { actLetterDraftSchema, actLetterAddressDraftSchema, sendReturnActMailSchema } from "./schema.js";
import { loadLetterTemplate, letterTemplateSettingKey, loadCoordinationCcRecipients, coordinationCcRecipientsSettingKey,
  loadSmtpSettings, sanitizeLetterTemplateBody, sendLetter, embedMailImages, describeSendError } from "./service.js";

const digits = z.string().regex(/^\d{1,64}$/);
const paramsSchema = z.object({ day: z.string().date(), number: digits, site: digits });
const mime = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
type Part = "return-docx" | "return-letter-draft" | "return-letter-addresses";

export function registerVbrDocumentRoutes(app: FastifyInstance, prisma: PrismaClient, base: string) {
  const read = requireWorkspaceAccess("COORDINATION");
  const write = requireWorkspaceAccess("COORDINATION", true);
  const editAccess = { preHandler: [write, rateLimitPerUser(previewRateLimit)], bodyLimit: 4 * 1024 * 1024 };
  const path = base + "/:day/:number/:site";
  const active = new Set<string>();
  const selectionSchema = z.object({ day: z.string().date(), acts: z.array(z.object({ number: digits, site: digits })).min(1) });
  app.post(base + "/group-mail", editAccess, async (request, reply) => {
    const selection = selectionSchema.safeParse(request.body);
    if (!selection.success) return reply.code(400).send({ error: "Выберите акты за одну дату." });
    const [template, recipient, cc] = await Promise.all([
      loadLetterTemplate(prisma, letterTemplateSettingKey + ":acts:vbr", { subject: "", body: "" }),
      loadActRecipient(prisma), loadCoordinationCcRecipients(prisma, coordinationCcRecipientsSettingKey + ":acts:vbr")
    ]);
    const recipients = recipient ? [recipient.email] : [];
    return { subject: template.subject, body: template.body + (recipient?.signature ?? ""), recipients, cc: mergeCcRecipients(recipients, cc) };
  });
  app.post(base + "/group-mail/send", { ...editAccess, preHandler: [write, rateLimitPerUser(sendLetterRateLimit)] }, async (request, reply) => {
    const selection = selectionSchema.safeParse(request.body);
    const mail = sendReturnActMailSchema.safeParse(request.body);
    if (!selection.success || !mail.success) return reply.code(400).send({ error: mail.error?.issues[0]?.message ?? "Проверьте выбранные акты." });
    const { day, acts } = selection.data;
    const ids = acts.map(({ number, site }) => vbrDocumentPrefix(day, number) + site);
    if (new Set(ids).size !== ids.length) return reply.code(400).send({ error: "В списке вложений есть повторяющиеся акты." });
    if (ids.some(id => active.has(id))) return reply.code(409).send({ error: "Один из выбранных актов уже обновляется или отправляется." });
    const html = sanitizeLetterTemplateBody(mail.data.body, true).trim();
    if (!html) return reply.code(400).send({ error: "Введите текст письма." });
    ids.forEach(id => active.add(id));
    try {
      const settings = await loadVbrWordSettings(prisma);
      const inline = embedMailImages(html);
      const attachments = [...inline.attachments];
      for (const [index, { number, site }] of acts.entries()) {
        const id = ids[index];
        const record = await loadVbr(prisma, day, number);
        const rows = record?.rows.filter(row => row[vbrColumns.indexOf("ID УС")] === site);
        if (!rows?.length) return reply.code(409).send({ error: `Акт АВР №${number} для площадки ${site} больше недоступен. Обновите выбор.` });
        const saved = await prisma.appSetting.findUnique({ where: { key: id + ":return-docx" } });
        const content = saved ? Buffer.from(decryptCoordinationAct(String(saved.value), id, "return-docx"), "base64")
          : await buildVbrWordAct(settings, { avrNumber: number, site, rows });
        attachments.push({ filename: `Акт ВБР ${site}-${number}.docx`, content, contentType: mime });
      }
      try {
        await sendLetter({ subject: mail.data.subject, body: inline.body }, mail.data.recipients, mail.data.cc, await loadSmtpSettings(prisma), attachments);
      } catch (error) { return reply.code(502).send({ error: describeSendError(error) }); }
      annotateLog(request, { message: "Отправлено письмо с актами ВБР.", details: { day, count: acts.length } });
      const value = new Date().toISOString();
      try {
        await prisma.$transaction(ids.map(id => {
          const key = id + ":sent";
          return prisma.appSetting.upsert({ where: { key }, create: { key, value }, update: { value } });
        }));
      } catch { return { sent: true, warning: "Письмо отправлено, но обновить статусы актов не удалось." }; }
      return { sent: true };
    } finally { ids.forEach(id => active.delete(id)); }
  });
  function handler(action: "docx" | "preview" | "document" | "mail" | "draft" | "addresses" | "send") {
    return async (request: FastifyRequest, reply: FastifyReply) => {
      const params = paramsSchema.safeParse(request.params);
      if (!params.success) return reply.code(400).send({ error: "Проверьте дату, площадку и номер АВР." });
      const { day, number, site } = params.data;
      const id = vbrDocumentPrefix(day, number) + site;
      const writing = request.method !== "GET";
      if (writing && active.has(id)) return reply.code(409).send({ error: "Акт уже обновляется. Повторите попытку позже." });
      if (writing) active.add(id);
      try {
        const record = await loadVbr(prisma, day, number);
        const rows = record?.rows.filter(row => row[vbrColumns.indexOf("ID УС")] === site);
        if (!rows?.length) return reply.code(404).send({ error: "Для этой площадки нет сохранённых строк ВБР." });
        const act = { id: [day, number, site].join("/"), avrNumber: number, siteNumber: site, returnEquipmentCount: rows.length, actSentAt: null, letterSentAt: null };
        async function get(part: Part) {
          const item = await prisma.appSetting.findUnique({ where: { key: id + ":" + part } });
          return item ? decryptCoordinationAct(String(item.value), id, part) : null;
        }
        async function put(part: Part, content: string) {
          const key = id + ":" + part;
          const value = encryptCoordinationAct(content, id, part);
          await prisma.$transaction([
            prisma.appSetting.upsert({ where: { key }, create: { key, value }, update: { value } }),
            prisma.appSetting.deleteMany({ where: { key: id + ":sent" } })
          ]);
        }
        reply.header("Cache-Control", "no-store");
        if (action === "addresses") {
          const data = actLetterAddressDraftSchema.safeParse(request.body);
          if (!data.success) return reply.code(400).send({ error: "Проверьте адреса письма." });
          await put("return-letter-addresses", JSON.stringify(data.data));
          return { ok: true };
        }
        if (action === "draft") {
          const data = actLetterDraftSchema.safeParse(request.body);
          if (!data.success) return reply.code(400).send({ error: "Проверьте тему и текст письма." });
          const body = sanitizeLetterTemplateBody(data.data.body, true).trim();
          if (!body) return reply.code(400).send({ error: "Введите текст письма." });
          await put("return-letter-draft", JSON.stringify({ subject: data.data.subject, body }));
          return { act };
        }
        if (action === "mail") {
          const [draft, addresses, template, recipient, cc] = await Promise.all([get("return-letter-draft"), get("return-letter-addresses"),
            loadLetterTemplate(prisma, letterTemplateSettingKey + ":acts:vbr", { subject: "", body: "" }),
            loadActRecipient(prisma), loadCoordinationCcRecipients(prisma, coordinationCcRecipientsSettingKey + ":acts:vbr")]);
          const recipients = recipient ? [recipient.email] : [];
          return { ...(draft ? JSON.parse(draft) : { subject: template.subject, body: template.body + (recipient?.signature ?? "") }),
            siteNumber: site, fileName: "Акт ВБР", recipients, ccRecipients: mergeCcRecipients(recipients, cc),
            addressDraft: addresses ? JSON.parse(addresses) : null, warnings: [],
            extracted: { avrNumber: number, site, equipmentCount: rows.length, stepsCount: 0 } };
        }
        if (action === "document" && request.method === "PUT") {
          if (!request.isMultipart()) return reply.code(400).send({ error: "Выберите файл DOCX." });
          const upload = await request.file({ limits: { files: 1, parts: 1, fileSize: config.UPLOAD_MAX_BYTES } });
          if (!upload || !/\.docx$/i.test(upload.filename)) return reply.code(400).send({ error: "Выберите файл DOCX." });
          const document = await upload.toBuffer();
          if (upload.file.truncated) return reply.code(413).send({ error: "Файл превышает допустимый размер." });
          let html: string;
          try { html = await validateEquipmentReturnDocx(document, 4 * config.UPLOAD_MAX_BYTES); }
          catch { return reply.code(400).send({ error: "Выберите корректный DOCX без макросов." }); }
          await put("return-docx", document.toString("base64"));
          return { act, html };
        }
        const saved = await get("return-docx");
        const document = saved ? Buffer.from(saved, "base64") : await buildVbrWordAct(await loadVbrWordSettings(prisma), { avrNumber: number, site, rows });
        if (action === "docx") return reply.type(mime).header("Content-Disposition", `attachment; filename="VBR-${site}-${number}.docx"`).send(document);
        if (action === "send") {
          const data = sendReturnActMailSchema.safeParse(request.body);
          if (!data.success) return reply.code(400).send({ error: data.error.issues[0]?.message });
          const { subject, recipients, cc } = data.data;
          const html = sanitizeLetterTemplateBody(data.data.body, true).trim();
          if (!html) return reply.code(400).send({ error: "Введите текст письма." });
          const inline = embedMailImages(html);
          try {
            await sendLetter({ subject, body: inline.body }, recipients, cc, await loadSmtpSettings(prisma), [...inline.attachments,
              { filename: `Акт ВБР ${site}-${number}.docx`, content: document, contentType: mime }]);
          } catch (error) { return reply.code(502).send({ error: describeSendError(error) }); }
          annotateLog(request, { message: "Отправлен акт ВБР.", details: { number, site, day } });
          const key = id + ":sent";
          const value = new Date().toISOString();
          try { await prisma.appSetting.upsert({ where: { key }, create: { key, value }, update: { value } }); }
          catch { return { sent: true, recipients, cc, statusWarning: "SMTP принял письмо, но сохранить статус ВБР не удалось." }; }
          return { sent: true, recipients, cc };
        }
        const html = await equipmentReturnActToHtml(document);
        if (action === "preview") return { html };
        const revision = createHash("sha256").update(saved ? document : html).digest("hex");
        if (request.method === "GET") return { html, revision };
        const edit = z.object({ html: z.string().trim().min(1).max(750000), revision: z.string() }).safeParse(request.body);
        if (!edit.success) return reply.code(400).send({ error: "Проверьте содержимое и размер акта." });
        if (edit.data.revision !== revision) return reply.code(409).send({ error: "Акт изменился. Откройте редактор заново." });
        const edited = await replaceReturnDocumentBody(document, edit.data.html);
        if (!edited) return reply.code(400).send({ error: "Добавьте содержимое акта." });
        const editedHtml = await equipmentReturnActToHtml(edited);
        await put("return-docx", edited.toString("base64"));
        return { act, html: editedHtml };
      } finally { if (writing) active.delete(id); }
    };
  }
  for (const step of ["docx", "preview", "mail"] as const) app.get(path + "/" + step, { preHandler: read }, handler(step));
  app.get(path + "/document", editAccess, handler("document"));
  app.put(path + "/document", editAccess, handler("document"));
  app.patch(path + "/document", editAccess, handler("document"));
  app.put(path + "/draft", editAccess, handler("draft"));
  app.put(path + "/addresses", editAccess, handler("addresses"));
  app.post(path + "/send", { ...editAccess, preHandler: [write, rateLimitPerUser(sendLetterRateLimit)] }, handler("send"));
}
