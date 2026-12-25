import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { decryptCoordinationAct, encryptCoordinationAct } from "../../integrations/yougile/token-crypto.js";
import { recipientDeliveryFromSmtp, type RecipientDelivery } from "./delivery-status.js";
import { sendLetter, type MailAttachment, type SmtpSettings, type SendResult } from "./service.js";

const prefix = "coordination:delivery:";
export type MailKind = "approval" | "act" | "letter";
export type DeliveryRecord = {
  id: string;
  kind: MailKind;
  actId?: string;
  subject: string;
  sentAt: string;
  messageId: string | null;
  statuses: RecipientDelivery[];
};

function readRecord(value: unknown, id: string): DeliveryRecord {
  if (typeof value !== "string") throw new Error("Invalid delivery record");
  return JSON.parse(decryptCoordinationAct(value, id, "delivery-status")) as DeliveryRecord;
}

function encode(record: DeliveryRecord) {
  return encryptCoordinationAct(JSON.stringify(record), record.id, "delivery-status");
}

async function saveRecord(prisma: PrismaClient, actorId: string, record: DeliveryRecord) {
  const key = prefix + actorId + ":" + record.id;
  for (let attempt = 0; attempt < 3; attempt++) {
    const existing = await prisma.appSetting.findUnique({ where: { key } });
    if (!existing) {
      await prisma.appSetting.create({ data: { key, value: encode(record) } });
      return;
    }
    const previous = readRecord(existing.value, record.id);
    // DSN может прийти раньше, чем завершится SMTP-запрос. Не теряем его статус.
    const statuses = record.statuses.map(status => {
      const earlier = previous.statuses.find(item => item.address.toLowerCase() === status.address.toLowerCase());
      return earlier && ["delivered", "delayed", "failed"].includes(earlier.state) && status.state !== "smtp_rejected" ? earlier : status;
    });
    const changed = await prisma.appSetting.updateMany({ where: { key, value: { equals: existing.value as string } }, data: { value: encode({ ...record, statuses }) } });
    if (changed.count) return;
  }
  throw new Error("Concurrent delivery update");
}

export async function listMailDeliveries(prisma: PrismaClient, actorId: string, admin: boolean) {
  const rows = await prisma.appSetting.findMany({
    where: { key: { startsWith: admin ? prefix : prefix + actorId + ":" } },
    orderBy: { updatedAt: "desc" },
    take: 50
  });
  return rows.map(row => readRecord(row.value, row.key.slice(row.key.lastIndexOf(":") + 1)))
    .sort((a, b) => b.sentAt.localeCompare(a.sentAt));
}

export type TrackedSendResult = SendResult & {
  trackingId: string;
  deliveryWarning?: string;
};

export async function sendTrackedLetter(
  prisma: PrismaClient, actorId: string, kind: MailKind, actId: string | undefined,
  letter: Parameters<typeof sendLetter>[0], recipients: string[], cc: string[],
  settings: SmtpSettings, attachments: MailAttachment[] = []
): Promise<TrackedSendResult> {
  const id = randomUUID();
  const base = { id, kind, actId, subject: letter.subject, sentAt: new Date().toISOString() };
  let result: SendResult;
  try {
    await saveRecord(prisma, actorId, { ...base, messageId: null, statuses: [...recipients, ...cc].map(address => ({ address, state: "unknown", reason: "Ожидается ответ SMTP" })) });
  } catch { /* если хранение временно недоступно, сохраняем прежнюю возможность отправки */ }
  try {
    result = await sendLetter(letter, recipients, cc, settings, attachments, id);
  } catch (error) {
    const smtpError = (error && typeof error === "object" ? error : {}) as { rejected?: string[]; rejectedErrors?: Array<{recipient?: string; response?: string; message?: string}>; responseCode?: number; command?: string };
    const statuses = recipientDeliveryFromSmtp(recipients, cc, smtpError).map(status =>
      status.state !== "unknown" ? status : {
        ...status,
        state: smtpError.responseCode && smtpError.responseCode >= 400 && smtpError.responseCode < 600 ? "smtp_rejected" as const : "unknown" as const,
        reason: smtpError.responseCode ? `SMTP ${smtpError.responseCode}: сервер не принял отправку` : "Подтверждение SMTP не получено; проверьте перед повторной отправкой"
      });
    // Не маскируем исходную ошибку почты, если база недоступна.
    try { await saveRecord(prisma, actorId, { ...base, messageId: null, statuses }); } catch { /* исходная ошибка важнее */ }
    throw error;
  }

  let deliveryWarning: string | undefined;
  try {
    await saveRecord(prisma, actorId, { ...base, messageId: result.messageId, statuses: result.deliveryStatuses });
  } catch {
    deliveryWarning = "Ответ SMTP получен, но журнал доставки не сохранён.";
  }
  const accepted = result.deliveryStatuses.filter(status => status.state === "smtp_accepted").length;
  if (!accepted) throw new Error("SMTP не подтвердил приём ни одного адресата. Проверьте журнал доставки перед повторной отправкой.");
  if (accepted !== result.deliveryStatuses.length) {
    const warning = `SMTP принял ${accepted} из ${result.deliveryStatuses.length} адресатов. Проверьте отклонённые адреса в журнале; не повторяйте отправку всем.`;
    deliveryWarning = [deliveryWarning, warning].filter(Boolean).join(" ");
  }
  return { ...result, trackingId: id, deliveryWarning };
}

export async function applyDeliveryReport(prisma: PrismaClient, id: string, updates: RecipientDelivery[]) {
  // Только известный идентификатор исходной отправки, и только её адресаты.
  for (let attempt = 0; attempt < 3; attempt++) {
    const row = await prisma.appSetting.findFirst({
      where: { key: { startsWith: prefix, endsWith: ":" + id } }
    });
    if (!row) return false;
    const record = readRecord(row.value, id);
    let changed = false;
    for (const update of updates) {
      const recipient = record.statuses.find(status => status.address.toLowerCase() === update.address.toLowerCase());
      if (!recipient || !["smtp_accepted", "unknown", "delayed"].includes(recipient.state)) continue;
      if (!["delivered", "delayed", "failed"].includes(update.state)) continue;
      if (recipient.state === update.state && recipient.reason === update.reason) continue;
      recipient.state = update.state;
      recipient.reason = update.reason;
      changed = true;
    }
    if (!changed) return false;
    const result = await prisma.appSetting.updateMany({ where: { key: row.key, value: { equals: row.value as string } }, data: { value: encode(record) } });
    if (result.count) return true;
  }
  throw new Error("Concurrent delivery report update");
}
