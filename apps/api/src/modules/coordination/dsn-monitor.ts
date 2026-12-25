import { createHash } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { PrismaClient } from "@prisma/client";
import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import { config } from "../../config.js";
import type { RecipientDelivery } from "./delivery-status.js";
import { applyDeliveryReport } from "./mail-delivery-store.js";

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const maxReportBytes = 2 * 1024 * 1024;
const pollDelay = 60_000;

function fields(block: string): Map<string, string> {
  const values = new Map<string, string>();
  for (const line of block.replace(/\r?\n[ \t]+/g, " ").split(/\r?\n/)) {
    const colon = line.indexOf(":");
    if (colon > 0) values.set(line.slice(0, colon).toLowerCase(), line.slice(colon + 1).trim());
  }
  return values;
}

export async function parseDeliveryReport(source: Buffer): Promise<{ id: string; statuses: RecipientDelivery[] } | null> {
  if (source.length > maxReportBytes) return null;
  const mail = await simpleParser(source, { keepDeliveryStatus: true, skipHtmlToText: true, skipTextToHtml: true });
  const contentType = mail.headers.get("content-type") as {value?: string; params?: Record<string,string>} | undefined;
  if (contentType?.value?.toLowerCase() !== "multipart/report" ||
      contentType.params?.["report-type"]?.toLowerCase() !== "delivery-status") return null;
  const part = mail.attachments.find(attachment => attachment.contentType === "message/delivery-status");
  if (!part) return null;
  const blocks = part.content.toString("utf8").trim().split(/\r?\n\s*\r?\n/);
  const first = fields(blocks[0] ?? "");
  let id = first.get("original-envelope-id")?.trim();
  // Некоторые серверы возвращают только оригинальные заголовки.
  if (!id) {
    const original = mail.attachments.find(attachment => ["text/rfc822-headers", "message/rfc822"].includes(attachment.contentType));
    if (original) id = fields(original.content.toString("utf8").split(/\r?\n\r?\n/, 1)[0] ?? "").get("x-portal-delivery-id");
  }
  if (!id || !uuidPattern.test(id)) return null;
  const statuses: RecipientDelivery[] = [];
  for (const block of blocks.slice(1)) {
    const values = fields(block);
    const address = (values.get("original-recipient") || values.get("final-recipient"))?.replace(/^rfc822\s*;\s*/i, "").trim();
    const action = values.get("action")?.toLowerCase();
    const status = values.get("status") || "";
    if (!address || !address.includes("@") || address.length > 320) continue;
    const state = action === "delivered" && status.startsWith("2.") ? "delivered"
      : action === "delayed" && status.startsWith("4.") ? "delayed"
      : action === "failed" && status.startsWith("5.") ? "failed" : null;
    if (!state) continue;
    const reason = [status, values.get("diagnostic-code")].filter(Boolean).join(" · ").slice(0, 500);
    statuses.push({ address, state, reason });
  }
  return statuses.length ? { id: id.toLowerCase(), statuses } : null;
}

export function deliveryMonitorConfigured(): boolean {
  return Boolean(config.MAIL_DELIVERY_IMAP_HOST && config.MAIL_DELIVERY_IMAP_USER && config.MAIL_DELIVERY_IMAP_PASSWORD);
}

export function startDeliveryMonitor(app: FastifyInstance, prisma: PrismaClient) {
  if (!deliveryMonitorConfigured()) return;
  const mailbox = config.MAIL_DELIVERY_IMAP_MAILBOX;
  const cursorKey = "coordination:dsn-cursor:" + createHash("sha256")
    .update([config.MAIL_DELIVERY_IMAP_HOST, config.MAIL_DELIVERY_IMAP_USER, mailbox].join("\0")).digest("hex");
  let stopped = false;
  let running: Promise<void> | undefined;
  let activeClient: ImapFlow | undefined;
  const poll = async () => {
    const client = new ImapFlow({
      host: config.MAIL_DELIVERY_IMAP_HOST,
      port: config.MAIL_DELIVERY_IMAP_PORT,
      secure: true,
      auth: { user: config.MAIL_DELIVERY_IMAP_USER, pass: config.MAIL_DELIVERY_IMAP_PASSWORD },
      logger: false, connectionTimeout: 15_000, greetingTimeout: 10_000, socketTimeout: 30_000
    });
    activeClient = client;
    client.on("error", () => { /* ошибки обрабатываются ниже, без логирования содержимого писем */ });
    try {
      await client.connect();
      const lock = await client.getMailboxLock(mailbox, { readOnly: true });
      try {
        if (!client.mailbox) return;
        const validity = String(client.mailbox.uidValidity);
        const previous = await prisma.appSetting.findUnique({ where: { key: cursorKey } });
        const cursor = previous?.value as { validity?: string; uid?: number } | undefined;
        let lastUid = cursor?.validity === validity && Number.isSafeInteger(cursor.uid) ? cursor.uid! : 0;
        const results = await client.search({
          since: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000),
          header: { "Content-Type": "multipart/report" }
        }, { uid: true });
        if (!Array.isArray(results)) return;
        for (const uid of results.filter(uid => uid > lastUid).sort((a,b) => a-b).slice(0, 100)) {
          if (stopped) break;
          const metadata = await client.fetchOne(String(uid), { size: true }, { uid: true });
          if (metadata && metadata.size && metadata.size <= maxReportBytes) {
            const message = await client.fetchOne(String(uid), { source: true }, { uid: true });
            if (message && message.source) {
              let report: Awaited<ReturnType<typeof parseDeliveryReport>> = null;
              try { report = await parseDeliveryReport(message.source); }
              catch { app.log.warn("Некорректное служебное уведомление DSN пропущено"); }
              if (report) await applyDeliveryReport(prisma, report.id, report.statuses);
            }
          }
          // Ящик открыт только для чтения. Используем UID, а не флаг Seen.
          lastUid = uid;
          const value = { validity, uid };
          await prisma.appSetting.upsert({ where: { key: cursorKey }, create: { key: cursorKey, value }, update: { value } });
        }
      } finally { lock.release(); }
    } catch {
      app.log.warn("Не удалось проверить служебные уведомления DSN; следующая попытка через минуту");
    } finally {
      try { await client.logout(); } catch { client.close(); }
      activeClient = undefined;
    }
  };
  const tick = () => {
    if (!stopped && !running) running = poll().finally(() => { running = undefined; });
  };
  const timer = setInterval(tick, pollDelay);
  timer.unref();
  const initial = setTimeout(tick, 15_000);
  initial.unref();
  app.addHook("onClose", async () => {
    stopped = true;
    clearInterval(timer);
    clearTimeout(initial);
    activeClient?.close();
    await running;
  });
}
