import assert from "node:assert/strict";
import test from "node:test";
import type { PrismaClient } from "@prisma/client";
import { recipientDeliveryFromSmtp } from "../src/modules/coordination/delivery-status.js";
process.env.DATABASE_URL ??= "postgresql://localhost/test";
process.env.REDIS_URL ??= "redis://localhost:6379";
process.env.JWT_SECRET ??= "test-only-secret-for-mail-delivery-tests";
process.env.YOUGILE_API_URL ??= "https://example.test";
process.env.YOUGILE_TOKEN_ENCRYPTION_KEY = "a".repeat(64);
const { parseDeliveryReport } = await import("../src/modules/coordination/dsn-monitor.js");
const { applyDeliveryReport } = await import("../src/modules/coordination/mail-delivery-store.js");
const { encryptCoordinationAct, decryptCoordinationAct } = await import("../src/integrations/yougile/token-crypto.js");

const id = "924a43da-a70f-42d1-8277-bbcfe0efc1b5";

test("SMTP показывает принятие и отклонение по каждому адресу, включая копию", () => {
  assert.deepEqual(recipientDeliveryFromSmtp(["ok@example.test","bad@example.test"], ["copy@example.test"], {
    accepted: ["OK@example.test"],
    rejected: ["bad@example.test"],
    rejectedErrors: [{recipient: "bad@example.test", response: "550 No such recipient"}]
  }), [
    {address: "ok@example.test", state: "smtp_accepted"},
    {address: "bad@example.test", state: "smtp_rejected", reason: "550 No such recipient"},
    {address: "copy@example.test", state: "unknown", reason: "SMTP не вернул статус адресата"}
  ]);
});

function dsn(envelopeId = id) {
  return Buffer.from([
    "From: mailer-daemon@example.test",
    "Content-Type: multipart/report; report-type=delivery-status; boundary=boundary",
    "",
    "--boundary", "Content-Type: text/plain", "", "Служебное уведомление",
    "--boundary", "Content-Type: message/delivery-status", "",
    "Reporting-MTA: dns; mx.example.test",
    "Original-Envelope-Id: " + envelopeId, "",
    "Final-Recipient: rfc822; ok@example.test", "Action: delivered", "Status: 2.0.0", "",
    "Final-Recipient: rfc822; wait@example.test", "Action: delayed", "Status: 4.2.0", "Diagnostic-Code: smtp; 450 Try later", "",
    "Final-Recipient: rfc822; bad@example.test", "Action: failed", "Status: 5.1.1", "Diagnostic-Code: smtp; 550 No such user", "",
    "Final-Recipient: rfc822; relay@example.test", "Action: relayed", "Status: 2.0.0", "",
    "--boundary--", ""
  ].join("\r\n"));
}

test("парсит только реальные DSN-части: доставлено, задержка, отказ", async () => {
  const report = await parseDeliveryReport(dsn());
  assert.equal(report?.id, id);
  assert.deepEqual(report?.statuses, [
    {address: "ok@example.test", state: "delivered", reason: "2.0.0"},
    {address: "wait@example.test", state: "delayed", reason: "4.2.0 · smtp; 450 Try later"},
    {address: "bad@example.test", state: "failed", reason: "5.1.1 · smtp; 550 No such user"}
  ]);
});

test("не принимает обычные письма и DSN с неизвестным форматом идентификатора", async () => {
  assert.equal(await parseDeliveryReport(Buffer.from("Content-Type: text/plain\r\n\r\nOriginal-Envelope-Id: " + id)), null);
  assert.equal(await parseDeliveryReport(dsn("not-a-valid-id")), null);
});

test("отчёт обновляет только известного адресата и не меняет окончательный статус запоздалым уведомлением", async () => {
  const record = { id, kind: "letter", subject: "Test", sentAt: new Date().toISOString(), messageId: null,
    statuses: [
      {address:"ok@example.test",state:"smtp_accepted"},
      {address:"bad@example.test",state:"smtp_rejected"},
      {address:"finished@example.test",state:"delivered"}
    ] };
  let ciphertext = encryptCoordinationAct(JSON.stringify(record), id, "delivery-status");
  const prisma = {appSetting:{
    findFirst: async () => ({key: "coordination:delivery:test:" + id, value: ciphertext}),
    updateMany: async ({data}: {data: {value: string}}) => { ciphertext = data.value; return {count: 1}; }
  }} as unknown as PrismaClient;
  assert.equal(await applyDeliveryReport(prisma,id,[
    {address:"ok@example.test",state:"delivered"},
    {address:"bad@example.test",state:"delivered"},
    {address:"finished@example.test",state:"delayed"},
    {address:"other@example.test",state:"failed"}
  ]),true);
  const actual = JSON.parse(decryptCoordinationAct(ciphertext,id,"delivery-status"));
  assert.deepEqual(actual.statuses.map((item: {state:string}) => item.state),["delivered","smtp_rejected","delivered"]);
  assert.equal(actual.statuses.length, 3);
  assert.equal(await applyDeliveryReport(prisma,id,[{address:"ok@example.test",state:"delayed"}]),false);
});
