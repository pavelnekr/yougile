import type { PrismaClient } from "@prisma/client";
import mammoth from "mammoth";
import nodemailer from "nodemailer";
import { recipientDeliveryFromSmtp, type RecipientDelivery } from "./delivery-status.js";
import sanitizeHtml from "sanitize-html";
import { config } from "../../config.js";
import { decryptSmtpPassword, encryptSmtpPassword } from "../../integrations/yougile/token-crypto.js";
import { buildLetter, defaultLetterTemplate, parseLetterSource, type BuiltLetter, type LetterTemplate } from "./letter.js";
import { actLetterVariablesSchema, type PreviewFields, type SendLetter } from "./schema.js";

// Ключ настройки со списком получателей. Живёт в AppSetting, как и столбцы
// «Конфигурации портала»: правка не требует миграции и применяется сразу.
export const mailRecipientsSettingKey = "coordination:mail-recipients";
export const coordinationCcRecipientsSettingKey = "coordination:avr-cc-recipients";
export const letterTemplateSettingKey = "coordination:letter-template";
const inlineImagePattern = /^data:image\/(png|jpeg|gif);base64,([A-Za-z0-9+/]+={0,2})$/;

const richTextColor = /^(?:#[0-9a-f]{3}|#[0-9a-f]{6}|rgb\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*\)|[a-z]{1,20})$/i;
const richTextIndent = /^\d{1,3}(?:\.\d+)?(?:pt|px|em)$/i;

export function sanitizeLetterTemplateBody(body: string, allowImages = false): string {
  return sanitizeHtml(body, {
    allowedTags: [...sanitizeHtml.defaults.allowedTags, "font", ...(allowImages ? ["img"] : [])],
    nonTextTags: ["script", "style", "textarea", "option", "iframe", "object", "embed", "svg", "math", "template", "noscript"],
    allowedAttributes: {
      "*": ["style"],
      a: ["href"],
      img: ["src", "alt", "width", "height"],
      font: ["face", "size", "color", "style"],
      table: ["border", "cellpadding", "cellspacing"],
      td: ["align", "colspan", "rowspan"],
      th: ["align", "colspan", "rowspan"]
    },
    allowedSchemes: ["http", "https", "mailto"],
    allowedSchemesByTag: { img: ["https", "data"] },
    allowProtocolRelative: false,
    // Template variables may expand to HTML, so substitution is limited to text.
    transformTags: {
      "*": (tagName, attribs) => ({
        tagName,
        attribs: Object.fromEntries(Object.entries(attribs).filter(([name, value]) =>
          !value.includes("{{") &&
          (tagName !== "img" || (name !== "width" && name !== "height") || /^[1-9]\d{0,3}$/.test(value)) &&
          (tagName !== "img" || name !== "src" || /^https:\/\//i.test(value) ||
            (inlineImagePattern.test(value) && value.length <= 350000))
        ))
      })
    },
    allowedStyles: {
      "*": {
        color: [richTextColor],
        "background-color": [richTextColor],
        "margin-left": [richTextIndent],
        "padding-left": [richTextIndent],
        "font-family": [/^[\w "'-]+(?:,\s*[\w "'-]+)*$/],
        "font-size": [/^\d+(?:\.\d+)?(?:pt|px|em|rem|%)$/i],
        "font-weight": [/^(?:normal|bold|[1-9]00)$/i],
        "font-style": [/^(?:normal|italic|oblique)$/i],
        "text-decoration": [/^(?:underline|line-through)(?: (?:underline|line-through))?$/i],
        "text-align": [/^(?:left|center|right|justify)$/i]
      },
      table: { width: [/^\d{1,4}(?:px|%)$/], border: [/^1px solid #[a-f\d]{3,6}$/i], "border-collapse": [/^collapse$/] },
      td: { width: [/^\d{1,4}(?:px|%)$/], border: [/^1px solid #[a-f\d]{3,6}$/i] },
      th: { width: [/^\d{1,4}(?:px|%)$/], border: [/^1px solid #[a-f\d]{3,6}$/i] }
    }
  });
}

export async function loadCoordinationCcRecipients(prisma: PrismaClient, key = coordinationCcRecipientsSettingKey): Promise<string[]> {
  try {
    const setting = await prisma.appSetting.findUnique({ where: { key } });
    const value = setting?.value;
    if (!Array.isArray(value)) return [];
    return [...new Set(value.filter((item): item is string => typeof item === "string" && item.trim().length > 0).map((item) => item.trim()))].slice(0, 20);
  } catch {
    return [];
  }
}

export async function saveCoordinationCcRecipients(prisma: PrismaClient, recipients: string[], key = coordinationCcRecipientsSettingKey): Promise<void> {
  await prisma.appSetting.upsert({
    where: { key },
    create: { key, value: recipients },
    update: { value: recipients }
  });
}

export async function loadLetterTemplate(prisma: PrismaClient, key = letterTemplateSettingKey, fallback = defaultLetterTemplate): Promise<LetterTemplate> {
  try {
    const setting = await prisma.appSetting.findUnique({ where: { key } });
    const value = setting?.value as Partial<LetterTemplate> | null;
    const variables = fallback.variables ? actLetterVariablesSchema.safeParse(value?.variables) : undefined;
    return {
      ...(fallback.variables && { variables: variables?.success ? variables.data : fallback.variables }),
      subject: typeof value?.subject === "string" && value.subject !== "{{subject}}" ? value.subject : fallback.subject,
      body: typeof value?.body === "string" && value.body !== "{{body}}"
        ? sanitizeLetterTemplateBody(value.body, true) || fallback.body
        : fallback.body
    };
  } catch {
    return { ...fallback };
  }
}

export async function saveLetterTemplate(prisma: PrismaClient, template: LetterTemplate, key = letterTemplateSettingKey): Promise<LetterTemplate | null> {
  const body = sanitizeLetterTemplateBody(template.body, true).trim();
  if (!body && (template.subject || template.body || !template.variables)) return null;
  const sanitized = { ...template, body };
  await prisma.appSetting.upsert({
    where: { key },
    create: { key, value: sanitized },
    update: { value: sanitized }
  });
  return sanitized;
}

const defaultMailRecipients: string[] = [];

function normalizeRecipients(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const recipients = value.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
  if (recipients.length === 0 || recipients.length > 20) return null;
  return [...new Set(recipients.map((item) => item.trim()))];
}

/**
 * Читает список получателей из БД. Повреждённая или отсутствующая запись
 * не роняет сервис — возвращаются получатели по умолчанию из воркфлоу.
 */
export async function loadMailRecipients(prisma: PrismaClient): Promise<string[]> {
  try {
    const setting = await prisma.appSetting.findUnique({ where: { key: mailRecipientsSettingKey } });
    const stored = normalizeRecipients(setting?.value);
    return stored ?? [...defaultMailRecipients];
  } catch {
    return [...defaultMailRecipients];
  }
}

export async function saveMailRecipients(prisma: PrismaClient, recipients: string[]): Promise<void> {
  await prisma.appSetting.upsert({
    where: { key: mailRecipientsSettingKey },
    create: { key: mailRecipientsSettingKey, value: recipients },
    update: { value: recipients }
  });
}

// Параметры SMTP тоже живут в AppSetting (см. smtpSettingsSettingKey) и
// редактируются в «Конфигурации портала» → «Оповещения», а не в файлах
// окружения. Пароль никуда не возвращается через API, а в БД хранится
// зашифрованным AES-256-GCM тем же ключом, что и токены YouGile.
export type SmtpSettings = {
  host: string;
  port: number;
  user: string;
  password: string;
  from: string;
};

// Как пароль лежит в AppSetting: зашифрованным (новые сохранения) или открытым
// (легаси-записи, сохранённые до появления шифрования). Открытый пароль
// перешифровывается при следующем сохранении.
export type StoredSmtpPassword =
  | { kind: "encrypted"; value: string }
  | { kind: "plain"; value: string };

export type StoredSmtpSettings = {
  host: string;
  port: number;
  user: string;
  from: string;
  password: StoredSmtpPassword | null;
};

// Ключ настройки параметров SMTP.
export const smtpSettingsSettingKey = "coordination:smtp-settings";

// Значение по умолчанию — переменные окружения SMTP_*: пока администратор ничего
// не сохранил в «Конфигурации портала», портал работает ровно как раньше.
export const defaultSmtpSettings: SmtpSettings = {
  host: config.SMTP_HOST,
  port: config.SMTP_PORT,
  user: config.SMTP_USER,
  password: config.SMTP_PASSWORD,
  from: config.SMTP_FROM
};

function normalizePort(value: unknown): number {
  const port = typeof value === "number" ? value : Number(value);
  return Number.isInteger(port) && port > 0 && port <= 65535 ? port : 465;
}

// Повреждённая запись не роняет сервис: параметры остаются на значении по умолчанию.
function readStoredSmtpSettings(value: unknown): StoredSmtpSettings | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const candidate = value as Record<string, unknown>;
  if (typeof candidate.host !== "string") return null;

  let password: StoredSmtpPassword | null = null;
  const rawPassword = candidate.password;
  if (typeof rawPassword === "string" && rawPassword.length > 0) {
    // Легаси: до появления шифрования пароль сохранялся открытой строкой.
    password = { kind: "plain", value: rawPassword };
  } else if (rawPassword && typeof rawPassword === "object" && !Array.isArray(rawPassword)) {
    const stored = rawPassword as Record<string, unknown>;
    if (stored.kind === "encrypted" && typeof stored.value === "string" && stored.value.length > 0) {
      password = { kind: "encrypted", value: stored.value };
    }
  }

  return {
    host: candidate.host.trim(),
    port: normalizePort(candidate.port),
    user: typeof candidate.user === "string" ? candidate.user.trim() : "",
    from: typeof candidate.from === "string" ? candidate.from.trim() : "",
    password
  };
}

function decodeStoredPassword(stored: StoredSmtpPassword | null, log?: (message: string) => void): string {
  if (!stored) return "";
  if (stored.kind === "plain") return stored.value;
  try {
    return decryptSmtpPassword(stored.value);
  } catch (error) {
    log?.(`Could not decrypt stored SMTP password: ${error instanceof Error ? error.message : String(error)}`);
    return "";
  }
}

export async function loadSmtpSettings(prisma: PrismaClient, log?: (message: string) => void): Promise<SmtpSettings> {
  try {
    const setting = await prisma.appSetting.findUnique({ where: { key: smtpSettingsSettingKey } });
    const stored = readStoredSmtpSettings(setting?.value);
    if (!stored) return defaultSmtpSettings;
    return {
      host: stored.host,
      port: stored.port,
      user: stored.user,
      from: stored.from,
      password: decodeStoredPassword(stored.password, log)
    };
  } catch {
    return defaultSmtpSettings;
  }
}

// Пароль шифруется перед записью. Если ключ шифрования (YOUGILE_TOKEN_ENCRYPTION_KEY)
// не задан, бросается YougileTokenEncryptionKeyError — маршрут отдаёт понятную
// ошибку, чтобы секрет не ушёл в БД открытым текстом.
export async function saveSmtpSettings(prisma: PrismaClient, settings: SmtpSettings): Promise<void> {
  const stored: StoredSmtpSettings = {
    host: settings.host,
    port: settings.port,
    user: settings.user,
    from: settings.from,
    password: settings.password
      ? { kind: "encrypted", value: encryptSmtpPassword(settings.password) }
      : null
  };
  await prisma.appSetting.upsert({
    where: { key: smtpSettingsSettingKey },
    create: { key: smtpSettingsSettingKey, value: stored },
    update: { value: stored }
  });
}

export function isSmtpConfigured(settings: SmtpSettings): boolean {
  return settings.host.length > 0;
}

/**
 * Разбирает DOCX и собирает письмо. Mammoth превращает документ в HTML —
 * дальше работают те же регулярные выражения, что и в n8n.
 */
export async function buildLetterFromDocx(buffer: Buffer, fields: PreviewFields, template: LetterTemplate = defaultLetterTemplate, fallback = defaultLetterTemplate): Promise<BuiltLetter> {
  const converted = await mammoth.convertToHtml({ buffer });
  const source = parseLetterSource(converted.value);
  return buildLetter(source, fields, template, fallback);
}

export type SendResult = {
  messageId: string | null;
  recipientCount: number;
  deliveryStatuses: RecipientDelivery[];
};

export type MailAttachment = { filename: string; content: Buffer; contentType: string; cid?: string };

export function embedMailImages(html: string) {
  const attachments: MailAttachment[] = [];
  const body = html.replace(/(<img\b[^>]*\bsrc=")(data:image\/[^"]+)(")/g, (tag, start: string, source: string, end: string) => {
    const image = inlineImagePattern.exec(source);
    if (!image) return tag;
    const [, format, payload] = image;
    const cid = `act-image-${attachments.length + 1}@portal`;
    attachments.push({ filename: `image-${attachments.length + 1}.${format}`, content: Buffer.from(payload, "base64"), contentType: `image/${format}`, cid });
    return `${start}cid:${cid}${end}`;
  });
  return { body, attachments };
}

/**
 * Отправляет письмо по SMTP. Настройки передаются из AppSetting (или значений по
 * умолчанию из окружения). Ошибки транспорта оборачиваются в понятный русский
 * текст для оператора, детали уходят в лог сервера.
 */
export async function sendLetter(
  letter: Pick<SendLetter, "subject"> & ({ body: string } | { text: string }),
  recipients: string[],
  cc: string[],
  settings: SmtpSettings,
  attachments: MailAttachment[] = [],
  trackingId?: string
): Promise<SendResult> {
  if (!isSmtpConfigured(settings)) {
    throw new Error("SMTP не настроен: укажите SMTP_HOST в настройках портала.");
  }
  if (recipients.length === 0) {
    throw new Error("Нет получателей: укажите хотя бы один адрес в поле «Кому».");
  }

  const transport = nodemailer.createTransport({
    host: settings.host,
    port: settings.port,
    secure: settings.port === 465,
    ...(settings.user
      ? { auth: { user: settings.user, pass: settings.password } }
      : {}),
    connectionTimeout: 15_000,
    greetingTimeout: 10_000,
    socketTimeout: 30_000
  });

  try {
    const info = await transport.sendMail({
      from: settings.from || settings.user,
      to: recipients.join(", "),
      ...(cc.length > 0 ? { cc: cc.join(", ") } : {}),
      subject: letter.subject,
      ...(trackingId && config.MAIL_DELIVERY_IMAP_HOST && config.MAIL_DELIVERY_IMAP_USER && config.MAIL_DELIVERY_IMAP_PASSWORD ? {
        headers: { "X-Portal-Delivery-ID": trackingId },
        dsn: { id: trackingId, return: "headers" as const, notify: ["success", "failure", "delay"] as const },
        ...(config.MAIL_DELIVERY_RETURN_PATH ? {
          envelope: { from: config.MAIL_DELIVERY_RETURN_PATH, to: [...recipients, ...cc] }
        } : {})
      } : {}),
      ...("text" in letter ? { text: letter.text } : { html: letter.body }),
      ...(attachments.length ? { attachments } : {})
    });
    return {
      messageId: info.messageId ?? null,
      recipientCount: recipients.length,
      deliveryStatuses: recipientDeliveryFromSmtp(recipients, cc, info)
    };
  } finally {
    transport.close();
  }
}

/** Ошибка SMTP для оператора: технические детали остаются в логе сервера. */
export function describeSendError(error: unknown): string {
  if (error instanceof Error && (error.message.startsWith("SMTP не настроен") || error.message.startsWith("SMTP не подтвердил"))) return error.message;
  if (error instanceof Error && error.message.startsWith("Нет получателей")) return error.message;
  const responseCode = error && typeof error === "object" && "responseCode" in error ? error.responseCode : undefined;
  if (typeof responseCode === "number" && responseCode >= 400 && responseCode < 600) {
    return `SMTP вернул ошибку ${responseCode}. Подробности в журнале доставки.`;
  }
  return "Не удалось отправить письмо по SMTP. Проверьте настройки почты и журнал доставки перед повторной отправкой.";
}
