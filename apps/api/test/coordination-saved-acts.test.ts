import assert from "node:assert/strict";
import test from "node:test";
import multipart from "@fastify/multipart";
import { Prisma, type CoordinationAct, type PrismaClient } from "@prisma/client";
import ExcelJS from "exceljs";
import Fastify from "fastify";
import nodemailer from "nodemailer";

process.env.DATABASE_URL ??= "postgresql://localhost/test";
process.env.REDIS_URL ??= "redis://localhost:6379";
process.env.JWT_SECRET ??= "test-only-secret-for-saved-acts-tests";
process.env.YOUGILE_API_URL ??= "https://example.test";
process.env.YOUGILE_TOKEN_ENCRYPTION_KEY = "ab".repeat(32);

const { registerCoordinationRoutes } = await import("../src/modules/coordination/routes.js");
const { encryptCoordinationAct } = await import("../src/integrations/yougile/token-crypto.js");
const { registerLogHooks } = await import("../src/modules/logs/service.js");
const prefix = "/api/coordination/acts";
const recipient = "recipient@example.test";

async function workbookUpload(avrNumbers: string, equipmentName: string, includeDefective = false, withoutReplacement = false) {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Тест");
  sheet.addRow(["№", "ID УС", "ФО", "Гарантия / ПГСО", "Наименование оборудования",
    "SN демонтированного оборудования", "Наименование оборудования, предоставленного для замены",
    "S/N предоставленного для замены", "Замена не потребовалась"]);
  if (!withoutReplacement) {
    sheet.addRow(["802", "001153", "ЦФО", "ПГСО", equipmentName, "test-serial", "Replacement", "test-replacement-serial"]);
  }
  sheet.addRow(["802", "001153", "ЦФО", "ПГСО", "", "", withoutReplacement ? "Faulty module" : "Return item",
    withoutReplacement ? "0007" : "test-return-serial", "Замена не потребовалась"]);
  sheet.addRow(["843", "000001", "ЦФО", "гарантия", "Excluded equipment"]);
  if (includeDefective) {
    workbook.addWorksheet("Получ-е для АВР неиспр ЗИП").addRows([
      ["№", "ID УС", "Наименование оборудования", "S/N НЕИСПРАВНОГО предоставленного для замены"],
      ["802", "001153", "Faulty module", "0007"]
    ]);
  }
  const boundary = "coordination-test-upload";
  return {
    headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
    payload: Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="avrNumbers"\r\n\r\n${avrNumbers}\r\n` +
        `--${boundary}\r\nContent-Disposition: form-data; name="data"; filename="workbook-fixture.xlsm"\r\n` +
        "Content-Type: application/vnd.ms-excel.sheet.macroEnabled.12\r\n\r\n"),
      Buffer.from(await workbook.xlsx.writeBuffer()),
      Buffer.from(`\r\n--${boundary}--\r\n`)
    ])
  };
}

test("saved AVR snapshots are encrypted, reopen across operators and retain both delivery statuses", async (t) => {
  const rows = new Map<string, CoordinationAct>();
  const logs: unknown[] = [];
  let missingTable = false;
  const initialSignature = "<p>Подпись активного сотрудника</p>";
  type Snapshot = Pick<CoordinationAct, "summaryCiphertext" | "workbookCiphertext">;
  const settings = new Map<string, unknown>([
    ["coordination:acts:defaults", { activeEmployee: 0, employees: [{ name: "Test recipient", email: recipient, signature: initialSignature }, null] }],
    ["coordination:letter-template:acts", { subject: "АВР {{avrNumber}}", body: "<p>{{equipmentList}}</p>" }],
    ["coordination:smtp-settings", { host: "smtp.example.test", from: "sender@example.test" }]
  ]);
  const prisma = {
    $transaction: (operations: Promise<unknown>[]) => Promise.all(operations),
    appSetting: {
      findUnique: async ({ where }: { where: { key: string } }) => settings.has(where.key) ? { value: settings.get(where.key) } : null,
      upsert: async ({ create, update }: { create: { key: string; value: unknown }; update: { value?: unknown } }) => {
        if (!settings.has(create.key)) settings.set(create.key, create.value);
        else if (update.value !== undefined) settings.set(create.key, update.value);
        return { value: settings.get(create.key) };
      },
      create: async ({ data }: { data: { key: string; value: unknown } }) => { settings.set(data.key, data.value); },
      deleteMany: async ({ where }: { where: { key: string | { in: string[] }; value?: { equals: unknown } } }) => ({
        count: typeof where.key === "string"
          ? Number(settings.get(where.key) === where.value?.equals && settings.delete(where.key))
          : where.key.in.filter((key) => settings.delete(key)).length
      })
    },
    portalLog: { create: async ({ data }: { data: unknown }) => { logs.push(data); } },
    coordinationAct: {
      deleteMany: async ({ where }: { where: { id: { in: string[] } } }) => ({
        count: where.id.in.filter((id) => rows.delete(id)).length
      }),
      findMany: async () => [...rows.values()],
      findUnique: async ({ where }: { where: { id: string } }) => rows.get(where.id) ?? null,
      findUniqueOrThrow: async ({ where }: { where: { id: string } }) => {
        const row = rows.get(where.id);
        if (!row) throw new Error("Saved act not found");
        return row;
      },
      upsert: async ({ where, update }: { where: { id: string }; update: Snapshot }) => {
        if (missingTable) throw new Prisma.PrismaClientKnownRequestError("Table missing", { clientVersion: "test", code: "P2021" });
        const current = rows.get(where.id) ?? { id: where.id, createdAt: new Date(), actSentAt: null, letterSentAt: null };
        const row = { ...current, ...update };
        rows.set(row.id, row);
        return row;
      },
      update: async ({ where, data }: { where: { id: string }; data: Partial<CoordinationAct> }) => {
        const row = { ...rows.get(where.id)!, ...data };
        rows.set(row.id, row);
        return row;
      }
    }
  } as unknown as PrismaClient;
  const server = Fastify();
  t.after(() => server.close());
  await server.register(multipart);
  registerLogHooks(server, prisma);
  server.addHook("preHandler", async (request) => {
    const role = request.headers["x-test-role"] === "VIEWER" ? "VIEWER" : "OPERATOR";
    const login = String(request.headers["x-test-operator"] ?? "first");
    request.sessionUser = { id: login, login, role, workspaces: ["COORDINATION"] } as typeof request.sessionUser;
  });
  await registerCoordinationRoutes(server, prisma);

  let rejectSend = true;
  const mails: { to: string; cc?: string; subject: string; html?: string; attachments?: { filename: string; content: Buffer }[] }[] = [];
  t.mock.method(nodemailer, "createTransport", () => ({
    async sendMail(mail: typeof mails[number]) {
      if (rejectSend) throw new Error("Test SMTP rejected the message");
      mails.push(mail);
      return { messageId: "test-message" };
    },
    close() {}
  }));

  const invalid = await server.inject({ method: "POST", url: `${prefix}/saved`, ...await workbookUpload("802,999", "Test equipment") });
  assert.equal(invalid.statusCode, 422, invalid.body);
  assert.equal(rows.size, 0);
  const upload = await workbookUpload("802,802", "Test equipment", true);
  const forbidden = await server.inject({ method: "POST", url: `${prefix}/saved`, ...upload, headers: { ...upload.headers, "x-test-role": "VIEWER" } });
  assert.equal(forbidden.statusCode, 403, forbidden.body);
  const saved = await server.inject({ method: "POST", url: `${prefix}/saved`, ...upload });
  assert.equal(saved.statusCode, 200, saved.body);
  const { id } = saved.json().entries[0];
  assert.deepEqual(saved.json().entries, [{ id, avrNumber: "802", siteNumber: "001153", returnEquipmentCount: 1, replacementStatus: "partial", actSentAt: null, letterSentAt: null }]);
  const row = rows.get(id)!;
  assert.match(row.workbookCiphertext, /^v1:/);
  assert.match(row.summaryCiphertext, /^v1:/);
  assert.doesNotMatch(JSON.stringify(row), /Test equipment|test-serial|001153|workbook-fixture/);
  rows.set(id, {
    ...row,
    summaryCiphertext: encryptCoordinationAct(JSON.stringify({
      avrNumber: "802", siteNumber: "001153", returnEquipmentCount: 1
    }), id, "summary")
  });

  const secondOperator = { "x-test-operator": "second" };
  const list = await server.inject({ url: `${prefix}/saved`, headers: secondOperator });
  assert.deepEqual(list.json(), saved.json());
  const summary = await server.inject({ method: "POST", url: `${prefix}/summary`, payload: { actId: id }, headers: secondOperator });
  assert.equal(summary.statusCode, 200, summary.body);
  assert.match(summary.body, /Test equipment/);
  assert.deepEqual(summary.json().defectiveEquipment, [{ name: "Faulty module", serial: "0007" }]);
  const preview = await server.inject({ method: "POST", url: `${prefix}/preview`, payload: { actId: id }, headers: secondOperator });
  assert.equal(preview.statusCode, 200, preview.body);
  const { subject, body, siteNumber, recipients } = preview.json();
  assert.ok(body.endsWith(initialSignature));
  const send = () => server.inject({ method: "POST", url: `${prefix}/send`, payload: { actId: id, subject, body, siteNumber, recipients }, headers: secondOperator });
  assert.equal((await send()).statusCode, 502);
  assert.equal(rows.get(id)?.letterSentAt, null);
  rejectSend = false;
  const letter = await send();
  assert.equal(letter.statusCode, 200, letter.body);
  assert.ok(letter.json().act.letterSentAt);
  assert.equal(letter.json().act.actSentAt, null);
  const act = await server.inject({ method: "POST", url: `${prefix}/equipment-return-act/send`, payload: { actId: id, recipient } });
  assert.equal(act.statusCode, 200, act.body);
  assert.ok(act.json().act.actSentAt);
  assert.equal(act.json().act.letterSentAt, letter.json().act.letterSentAt);
  assert.equal(mails.length, 2);
  assert.ok(mails[0].html?.endsWith(initialSignature));
  assert.equal(mails[1].to, recipient);
  assert.match(mails[1].attachments?.[0].filename ?? "", /\.docx$/);

  const replacement = await server.inject({ method: "POST", url: `${prefix}/saved`, ...await workbookUpload("802", "Updated equipment") });
  assert.equal(replacement.statusCode, 200, replacement.body);
  assert.deepEqual(replacement.json().entries, [act.json().act]);
  const updated = await server.inject({ method: "POST", url: `${prefix}/summary`, payload: { actId: id } });
  assert.match(updated.body, /Updated equipment/);
  assert.doesNotMatch(updated.body, /Test equipment/);
  assert.deepEqual(updated.json().defectiveEquipment, []);
  assert.doesNotMatch(JSON.stringify(logs), /recipient@example|Test equipment|Updated equipment|001153|workbook-fixture/);

  const documentPath = `${prefix}/equipment-return-act/${id}/document`;
  const editor = await server.inject({ url: documentPath });
  assert.equal(editor.statusCode, 200, editor.body);
  const { html, revision } = editor.json();
  assert.match(html, /Return item/);
  const payload = { html: `<p>Добавленный абзац</p>${html.replace("Return item", "Edited return item")}`, revision };
  const edited = await server.inject({
    method: "PATCH", url: documentPath, payload
  });
  assert.equal(edited.statusCode, 200, edited.body);
  assert.match(edited.json().html, /Edited return item/);
  assert.match(edited.json().html, /Добавленный абзац/);
  const stale = await server.inject({ method: "PATCH", url: documentPath, payload });
  assert.equal(stale.statusCode, 409, stale.body);
  assert.equal(edited.json().act.actSentAt, null);
  assert.equal(edited.json().act.letterSentAt, letter.json().act.letterSentAt);
  const overridden = await server.inject({ method: "POST", url: `${prefix}/equipment-return-act`, payload: { actId: id } });
  assert.equal(overridden.statusCode, 200);

  const boundary = "return-document-test";
  const uploadAct = await server.inject({
    method: "PUT", url: documentPath,
    headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
    payload: Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="document"; filename="act.docx"\r\n\r\n`),
      overridden.rawPayload,
      Buffer.from(`\r\n--${boundary}--\r\n`)
    ])
  });
  assert.equal(uploadAct.statusCode, 200, uploadAct.body);
  assert.match(uploadAct.json().html, /Edited return item/);
  const persistedDocx = settings.get(`coordination:acts:return-docx:${id}`);
  assert.match(String(persistedDocx), /^v1:/);
  const batchPlan = async () => {
    const plan = await server.inject({ method: "POST", url: `${prefix}/send-selected/preview`, payload: { actIds: [id] } });
    assert.equal(plan.statusCode, 200, plan.body);
    return plan.json();
  };
  const batchSend = (revision: string) => server.inject({
    method: "POST", url: `${prefix}/send-selected`, payload: { actIds: [id], revision }
  });
  const batch = await batchSend((await batchPlan()).revision);
  assert.equal(batch.statusCode, 200, batch.body);
  assert.equal(batch.json().sent, 1);
  assert.deepEqual(mails[2]?.attachments?.[0].content, overridden.rawPayload);

  const filesPath = `${prefix}/saved/${id}/letter-files`;
  const attachment = {
    headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
    payload: Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="attachments"; filename="fixture.txt"\r\n\r\nExample attachment\r\n--${boundary}--\r\n`)
  };
  const savedFile = await server.inject({ method: "POST", url: filesPath, ...attachment });
  assert.equal(savedFile.statusCode, 200, savedFile.body);
  const [file] = savedFile.json().files;
  assert.equal(file.name, "fixture.txt");
  assert.doesNotMatch(String(settings.get(`coordination:acts:letter-files:${id}`)), /fixture|Example attachment/);
  const remoteList = await server.inject({ url: filesPath, headers: secondOperator });
  assert.deepEqual(remoteList.json().files, [file]);
  const downloaded = await server.inject({ url: `${filesPath}/${file.id}`, headers: secondOperator });
  assert.equal(downloaded.body, "Example attachment");
  assert.equal((await send()).statusCode, 200);
  assert.equal(mails[3]?.attachments?.[0].content.toString(), "Example attachment");
  const removed = await server.inject({ method: "DELETE", url: `${filesPath}/${file.id}`, headers: secondOperator });
  assert.deepEqual(removed.json().files, []);

  const draftPath = `${prefix}/saved/${id}/letter-draft`;
  const draft = { subject: "Edited subject", body: '<p><strong>Edited text</strong><script>alert(1)</script></p>' };
  const persisted = await server.inject({ method: "PUT", url: draftPath, payload: draft });
  assert.equal(persisted.statusCode, 200, persisted.body);
  assert.equal(persisted.json().act.letterSentAt, null);
  assert.ok(persisted.json().act.actSentAt);
  assert.doesNotMatch(String(settings.get(`coordination:acts:letter-draft:${id}`)), /Edited subject|Edited text/);
  settings.delete("coordination:letter-template:acts");
  const letterCopy = "avr-copy@example.test";
  const savedLetterCc = await server.inject({
    method: "PUT", url: `${prefix}/avr-cc-recipients`, payload: { recipients: [letterCopy, "new-default@example.test"] }
  });
  assert.equal(savedLetterCc.statusCode, 200, savedLetterCc.body);
  const reopened = await server.inject({ method: "POST", url: `${prefix}/preview`, payload: { actId: id }, headers: secondOperator });
  assert.equal(reopened.statusCode, 200, reopened.body);
  assert.equal(reopened.json().subject, draft.subject);
  assert.equal(reopened.json().body, "<p><strong>Edited text</strong></p>");
  assert.equal(reopened.json().bodyDefault, body);
  const sendDraft = await batchSend((await batchPlan()).revision);
  assert.equal(sendDraft.statusCode, 200, sendDraft.body);
  assert.equal(sendDraft.json().sent, 1);
  assert.equal(mails[4]?.subject, draft.subject);
  assert.equal(mails[4]?.html, reopened.json().body);
  const duplicateSave = await server.inject({ method: "PUT", url: draftPath, payload: draft });
  assert.equal(duplicateSave.statusCode, 200, duplicateSave.body);
  assert.ok(duplicateSave.json().act.letterSentAt);

  const addresses = { to: "custom@example.test", cc: "copy@example.test" };
  const addressSave = await server.inject({
    method: "PUT", url: `${prefix}/saved/${id}/letter-addresses`, payload: addresses
  });
  assert.equal(addressSave.statusCode, 204, addressSave.body);
  assert.doesNotMatch(String(settings.get(`coordination:acts:letter-addresses:${id}`)), /custom|copy/);
  const restored = await server.inject({ method: "POST", url: `${prefix}/preview`, payload: { actId: id }, headers: secondOperator });
  assert.deepEqual(restored.json().addressDraft, addresses);
  assert.deepEqual(restored.json().addressDefaults, { to: recipient, cc: "" });
  const commonTemplate = await server.inject({ url: `${prefix}/return-mail-template` });
  assert.match(commonTemplate.json().body, /По итогам проведённых АВР направляем акт возврата оборудования/);
  const signature = "<p>С уважением, сотрудник</p>";
  const savedDefaults = await server.inject({
    method: "PUT", url: `${prefix}/defaults`, payload: {
      employees: [null, null, {
        name: "New recipient", email: "new-default@example.test",
        mailTemplate: commonTemplate.json().body + signature, mailTemplateFormat: "html"
      }],
      activeEmployee: 2
    }
  });
  assert.equal(savedDefaults.statusCode, 200, savedDefaults.body);
  assert.equal(savedDefaults.json().activeEmployee, 2);
  assert.equal(savedDefaults.json().employees[2].signature, signature);
  const newCommonBody = "<p>Направляем акт возврата.</p>";
  const returnSubjectTemplate = "Возврат по АВР {{avrNumber}} / УС {{site}}";
  const expectedReturnSubject = "Возврат по АВР 802 / УС 001153";
  const defaultReturnCc = ["default-copy@example.test", "new-default@example.test"];
  const savedCommonTemplate = await server.inject({
    method: "PUT", url: `${prefix}/return-mail-template`,
    payload: { body: newCommonBody, subject: returnSubjectTemplate, cc: defaultReturnCc }
  });
  assert.deepEqual(savedCommonTemplate.json(), { body: newCommonBody, subject: returnSubjectTemplate, cc: defaultReturnCc });
  const returnTemplatePreview = await server.inject({ url: `${prefix}/return-mail-template` });
  assert.equal(returnTemplatePreview.statusCode, 200, returnTemplatePreview.body);
  assert.deepEqual(returnTemplatePreview.json(), {
    body: newCommonBody, subject: returnSubjectTemplate, signature, cc: defaultReturnCc, recipient: "new-default@example.test"
  });
  const afterDefaultChange = await server.inject({ method: "POST", url: `${prefix}/preview`, payload: { actId: id } });
  assert.equal(afterDefaultChange.statusCode, 200, afterDefaultChange.body);
  assert.deepEqual(afterDefaultChange.json().addressDefaults, { to: recipient, cc: "" });
  const customDelivery = await server.inject({
    method: "POST", url: `${prefix}/send`,
    payload: { actId: id, subject, body, siteNumber, recipients: [addresses.to], cc: [addresses.cc] }
  });
  assert.equal(customDelivery.statusCode, 200, customDelivery.body);
  assert.equal(mails.at(-1)?.to, addresses.to);
  assert.equal(mails.at(-1)?.cc, addresses.cc);

  const queuedDraft = await server.inject({ method: "PUT", url: draftPath, payload: { ...draft, subject: "Next subject" } });
  assert.equal(queuedDraft.statusCode, 200, queuedDraft.body);
  const plan = await batchPlan();
  assert.deepEqual(plan.rows, [{ id, letter: { recipients: [addresses.to], cc: [addresses.cc] } }]);
  const changed = { ...addresses, cc: "updated-copy@example.test" };
  assert.equal((await server.inject({
    method: "PUT", url: `${prefix}/saved/${id}/letter-addresses`, payload: changed
  })).statusCode, 204);
  assert.equal((await batchSend(plan.revision)).statusCode, 409);
  const customBatch = await batchSend((await batchPlan()).revision);
  assert.equal(customBatch.statusCode, 200, customBatch.body);
  assert.equal(customBatch.json().sent, 1);
  assert.equal(mails.at(-1)?.to, changed.to);
  assert.equal(mails.at(-1)?.cc, changed.cc);

  const attachedAgain = await server.inject({ method: "POST", url: filesPath, ...attachment });
  assert.equal(attachedAgain.statusCode, 200, attachedAgain.body);
  const returnMail = await server.inject({
    method: "POST", url: `${prefix}/equipment-return-act/mail`, payload: { actId: id }, headers: secondOperator
  });
  assert.equal(returnMail.statusCode, 200, returnMail.body);
  assert.equal(returnMail.json().subject, expectedReturnSubject);
  assert.ok(returnMail.json().body);
  const editedReturnMail = await server.inject({
    method: "POST", url: `${prefix}/equipment-return-act/send`, headers: secondOperator,
    payload: { actId: id, subject: "Edited return", body: "<p><strong>Edited return message</strong></p>",
      recipients: [changed.to], cc: [changed.cc] }
  });
  assert.equal(editedReturnMail.statusCode, 200, editedReturnMail.body);
  assert.equal(mails.at(-1)?.subject, "Edited return");
  assert.equal(mails.at(-1)?.html, "<p><strong>Edited return message</strong></p>");
  assert.equal(mails.at(-1)?.to, changed.to);
  assert.equal(mails.at(-1)?.cc, changed.cc);
  assert.deepEqual(mails.at(-1)?.attachments?.[0].content, overridden.rawPayload);
  const returnAddresses = { to: "return@example.test", cc: "return-copy@example.test" };
  const returnDraft = { subject: "Saved return subject", body: "<p><strong>Saved return message</strong></p>" };
  const savedReturnAddresses = await server.inject({
    method: "PUT", url: `${prefix}/saved/${id}/return-letter-addresses`, payload: returnAddresses
  });
  assert.equal(savedReturnAddresses.statusCode, 204, savedReturnAddresses.body);
  const savedReturnDraft = await server.inject({
    method: "PUT", url: `${prefix}/saved/${id}/return-letter-draft`, payload: returnDraft
  });
  assert.equal(savedReturnDraft.statusCode, 200, savedReturnDraft.body);
  assert.equal(savedReturnDraft.json().act.actSentAt, null);
  assert.ok(savedReturnDraft.json().act.letterSentAt);
  const reopenedReturn = await server.inject({
    method: "POST", url: `${prefix}/equipment-return-act/mail`, payload: { actId: id }, headers: secondOperator
  });
  assert.equal(reopenedReturn.json().subject, returnDraft.subject);
  assert.equal(reopenedReturn.json().body, returnDraft.body);
  assert.deepEqual(reopenedReturn.json().addressDraft, returnAddresses);
  const returnPlan = await batchPlan();
  assert.deepEqual(returnPlan.rows, [{ id, returnAct: { recipients: [returnAddresses.to], cc: [returnAddresses.cc] } }]);
  const returnBatch = await batchSend(returnPlan.revision);
  assert.equal(returnBatch.statusCode, 200, returnBatch.body);
  assert.equal(returnBatch.json().sent, 1);
  assert.equal(mails.at(-1)?.subject, returnDraft.subject);
  assert.equal(mails.at(-1)?.html, returnDraft.body);
  assert.equal(mails.at(-1)?.to, returnAddresses.to);
  assert.equal(mails.at(-1)?.cc, returnAddresses.cc);
  assert.deepEqual(mails.at(-1)?.attachments?.[0].content, overridden.rawPayload);
  const deleteAct = (headers?: Record<string, string>) => server.inject({
    method: "DELETE", url: `${prefix}/saved`, payload: { actIds: [id, id] }, headers
  });
  assert.equal((await deleteAct({ "x-test-role": "VIEWER" })).statusCode, 403);
  const deleted = await deleteAct(secondOperator);
  assert.equal(deleted.statusCode, 200, deleted.body);
  assert.equal(deleted.json().count, 1);
  assert.ok(!rows.has(id));
  assert.ok([...settings.keys()].every((key) => !key.endsWith(id)));
  assert.ok(settings.has("coordination:acts:defaults"));
  assert.equal((await server.inject({ url: filesPath })).statusCode, 404);
  assert.equal((await deleteAct()).json().count, 0);

  settings.delete("coordination:letter-template:acts");
  const defective = await server.inject({
    method: "POST", url: `${prefix}/saved`, ...await workbookUpload("802", "", true, true)
  });
  assert.equal(defective.statusCode, 200, defective.body);
  assert.equal(defective.json().entries[0].replacementStatus, "none");
  assert.equal(defective.json().entries[0].hasDefectiveEquipmentWithoutReplacement, true);
  const legacy = rows.get(id)!;
  legacy.summaryCiphertext = encryptCoordinationAct(JSON.stringify({
    avrNumber: "802", siteNumber: "001153", returnEquipmentCount: 1, replacementStatus: "none"
  }), id, "summary");
  const listed = await server.inject({ url: `${prefix}/saved` });
  assert.equal(listed.json().entries[0].hasDefectiveEquipmentWithoutReplacement, true);
  const defectivePreview = await server.inject({ method: "POST", url: `${prefix}/preview`, payload: { actId: id } });
  assert.equal(defectivePreview.statusCode, 200, defectivePreview.body);
  assert.deepEqual(defectivePreview.json().ccRecipients, [letterCopy]);
  assert.equal(defectivePreview.json().addressDefaults.cc, letterCopy);
  assert.match(defectivePreview.json().body, /По итогам АВР 802 на УС 001153/);
  assert.match(defectivePreview.json().body, /Faulty module, SN: 0007<br>Оно будет направлено в ДЦОА/);
  assert.ok(defectivePreview.json().body.endsWith(signature));
  const defectivePlan = await batchPlan();
  assert.deepEqual(defectivePlan.rows[0].returnAct, { recipients: ["new-default@example.test"], cc: ["default-copy@example.test"] });
  const returnPreviewWithCc = await server.inject({
    method: "POST", url: `${prefix}/equipment-return-act/mail`, payload: { actId: id }
  });
  assert.equal(returnPreviewWithCc.statusCode, 200, returnPreviewWithCc.body);
  assert.equal(returnPreviewWithCc.json().subject, expectedReturnSubject);
  assert.deepEqual(returnPreviewWithCc.json().ccRecipients, ["default-copy@example.test"]);
  assert.deepEqual(defectivePlan.rows[0].letter, { recipients: ["new-default@example.test"], cc: [letterCopy] });
  const defectiveBatch = await batchSend(defectivePlan.revision);
  assert.equal(defectiveBatch.json().sent, 2, defectiveBatch.body);
  assert.equal(mails.at(-2)?.html, newCommonBody + signature);
  assert.equal(mails.at(-2)?.subject, expectedReturnSubject);
  assert.equal(mails.at(-2)?.to, "new-default@example.test");
  assert.equal(mails.at(-2)?.cc, "default-copy@example.test");
  assert.equal(mails.at(-1)?.html, defectivePreview.json().body.replaceAll("<br>", "<br />"));
  assert.equal(mails.at(-1)?.cc, letterCopy);

  const { coordinationActId } = await import("../src/integrations/yougile/token-crypto.js");
  const { vbrColumns } = await import("../src/modules/coordination/letter-xlsx.js");
  const day = "2026-12-30";
  const vbrKey = "coordination:vbr:" + day + ":" + coordinationActId("679", day);
  const vbrRow = vbrColumns.map(column => column === "ID УС" ? "003123" : column === "Наименование оборудования" ? "VBR test module" : "");
  settings.set(vbrKey, encryptCoordinationAct(JSON.stringify({ avrNumber: "679", siteNumbers: ["003123"], rows: [vbrRow] }), vbrKey, "summary"));
  settings.set("coordination:letter-template:acts:vbr", { subject: "Письмо ВБР", body: "<p>Акт во вложении</p>" });
  const vbrPath = `${prefix}/saved-vbr/${day}/679/003123`;
  const vbrMail = await server.inject({ url: vbrPath + "/mail" });
  assert.equal(vbrMail.json().subject, "Письмо ВБР");
  const vbrDocument = await server.inject({ url: vbrPath + "/document" });
  assert.match(vbrDocument.json().html, /VBR test module/);
  const editVbr = { revision: vbrDocument.json().revision, html: "<p>Изменённый акт ВБР</p>" };
  const vbrEdit = await server.inject({ method: "PATCH", url: vbrPath + "/document", payload: editVbr });
  assert.equal(vbrEdit.statusCode, 200, vbrEdit.body);
  assert.match((await server.inject({ url: vbrPath + "/preview" })).json().html, /Изменённый акт ВБР/);
  assert.equal((await server.inject({ method: "PATCH", url: vbrPath + "/document", payload: editVbr })).statusCode, 409);
  assert.equal((await server.inject({ method: "PATCH", url: vbrPath + "/document", payload: editVbr, headers: { "x-test-role": "VIEWER" } })).statusCode, 403);
  const downloadedVbr = await server.inject({ url: vbrPath + "/docx" });
  const sentVbr = await server.inject({ method: "POST", url: vbrPath + "/send", payload: {
    recipients: [recipient], cc: [], subject: "Письмо ВБР", body: "<p>Акт во вложении</p>"
  } });
  assert.equal(sentVbr.statusCode, 200, sentVbr.body);
  assert.deepEqual(mails.at(-1)?.attachments?.at(-1)?.content, downloadedVbr.rawPayload);

  const secondRow = [...vbrRow];
  secondRow[vbrColumns.indexOf("ID УС")] = "003124";
  settings.set(vbrKey, encryptCoordinationAct(JSON.stringify({ avrNumber: "679", siteNumbers: ["003123", "003124"],
    rows: [vbrRow, secondRow] }), vbrKey, "summary"));
  const groupSelection = { day, acts: ["003123", "003124"].map(site => ({ number: "679", site })) };
  const countBefore = mails.length;
  const groupDraft = await server.inject({ method: "POST", url: prefix + "/saved-vbr/group-mail", payload: groupSelection });
  assert.equal(groupDraft.json().subject, "Письмо ВБР");
  assert.equal(mails.length, countBefore);
  const groupSend = await server.inject({ method: "POST", url: prefix + "/saved-vbr/group-mail/send", payload: {
    ...groupSelection, recipients: [recipient], cc: [], subject: "Выбранные акты", body: "<p>Два акта</p>"
  } });
  assert.equal(groupSend.statusCode, 200, groupSend.body);
  assert.equal(mails.length, countBefore + 1);
  assert.deepEqual(mails.at(-1)?.attachments?.map(file => file.filename), ["Акт ВБР 003123-679.docx", "Акт ВБР 003124-679.docx"]);
  assert.deepEqual(mails.at(-1)?.attachments?.[0].content, downloadedVbr.rawPayload);

  missingTable = true;
  const unavailable = await server.inject({ method: "POST", url: `${prefix}/saved`, ...upload });
  assert.equal(unavailable.statusCode, 503, unavailable.body);
  assert.match(unavailable.json().error, /применить миграцию/);
});
