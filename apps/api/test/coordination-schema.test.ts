import assert from "node:assert/strict";
import test from "node:test";
import { mailRecipientsSchema, previewFieldsSchema, sendActLetterSchema, sendLetterSchema } from "../src/modules/coordination/schema.js";

test("письмо актирования принимает отдельные списки получателей и копии", () => {
  const letter = { actId: "a".repeat(64), siteNumber: "004217", subject: "АВР", body: "<p>Текст</p>", recipients: ["active@example.ru"] };
  assert.equal(sendActLetterSchema.safeParse(letter).success, true);
  assert.equal(sendActLetterSchema.safeParse({ ...letter, actId: undefined }).success, false);
  assert.equal(sendActLetterSchema.safeParse({ ...letter, recipients: [] }).success, false);
  assert.equal(sendActLetterSchema.safeParse({ ...letter, recipients: [...letter.recipients, "other@example.ru"] }).success, true);
  assert.equal(sendActLetterSchema.safeParse({ ...letter, cc: ["other@example.ru"] }).success, true);
  assert.equal(sendActLetterSchema.safeParse({ ...letter, cc: ["ACTIVE@example.ru"] }).success, false);
  assert.equal(sendActLetterSchema.safeParse({ ...letter, cc: ["bad-address"] }).success, false);
});

test("валидирует поля предпросмотра письма и отклоняет неизвестного подрядчика", () => {
  assert.equal(previewFieldsSchema.safeParse({
    region: "Москва", contractor: "ООО «Юстас»", workDate: "2026-10-25"
  }).success, true);
  assert.equal(previewFieldsSchema.safeParse({
    region: "Москва", contractor: "Другой подрядчик", workDate: "2026-10-25"
  }).success, false);
});

test("отклоняет повторяющиеся адреса получателей без учёта регистра", () => {
  assert.equal(mailRecipientsSchema.safeParse({ recipients: ["ops@example.com", "OPS@example.com"] }).success, false);
  assert.equal(mailRecipientsSchema.safeParse({ recipients: ["ops@example.com"] }).success, true);
});

test("ограничивает пустые и чрезмерно длинные письма", () => {
  const validPayload = {
    siteNumber: "00123",
    directoryImportedAt: "2026-10-25T10:00:00.000Z",
    recipients: ["ops@example.com"],
    cc: ["copy@example.com"],
    subject: "Тема",
    body: "Текст"
  };
  assert.equal(sendLetterSchema.safeParse(validPayload).success, true);
  assert.equal(sendLetterSchema.safeParse({ ...validPayload, recipients: [] }).success, false);
  assert.equal(sendLetterSchema.safeParse({ ...validPayload, recipients: ["bad-address"] }).success, false);
  assert.equal(sendLetterSchema.safeParse({ ...validPayload, cc: ["bad-address"] }).success, false);
  assert.equal(sendLetterSchema.safeParse({ ...validPayload, cc: ["OPS@example.com"] }).success, false);
  assert.equal(sendLetterSchema.safeParse({ ...validPayload, siteNumber: "123A" }).success, false);
  assert.equal(sendLetterSchema.safeParse({ ...validPayload, directoryImportedAt: "invalid" }).success, false);
  assert.equal(sendLetterSchema.safeParse({ ...validPayload, subject: "" }).success, false);
  assert.equal(sendLetterSchema.safeParse({ ...validPayload, body: "x".repeat(750_001) }).success, false);
});
