import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";
import { config } from "../../config.js";

const nonceBytes = 12;
const authTagBytes = 16;

export class YougileTokenEncryptionKeyError extends Error {
  constructor() {
    super("YOUGILE_TOKEN_ENCRYPTION_KEY must be a 32-byte hexadecimal key");
    this.name = "YougileTokenEncryptionKeyError";
  }
}

function getEncryptionKey() {
  if (!/^[a-fA-F0-9]{64}$/.test(config.YOUGILE_TOKEN_ENCRYPTION_KEY)) {
    throw new YougileTokenEncryptionKeyError();
  }
  return Buffer.from(config.YOUGILE_TOKEN_ENCRYPTION_KEY, "hex");
}

// Общее AES-256-GCM-ядро: шифрует строку и возвращает самодостаточную запись
// "v1:nonce:authTag:ciphertext". AAD привязывает шифротекст к назначению —
// запись, зашифрованную для одной цели, нельзя подставить в другую.
function encryptWithAad(plain: string, aad: string) {
  const nonce = randomBytes(nonceBytes);
  const cipher = createCipheriv("aes-256-gcm", getEncryptionKey(), nonce);
  cipher.setAAD(Buffer.from(aad, "utf8"));
  const ciphertext = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `v1:${nonce.toString("hex")}:${authTag.toString("hex")}:${ciphertext.toString("hex")}`;
}

function decryptWithAad(value: string, aad: string, label: string) {
  const [version, nonceHex, authTagHex, ciphertextHex, extra] = value.split(":");
  if (
    version !== "v1" ||
    !nonceHex || !authTagHex || !ciphertextHex || extra !== undefined ||
    nonceHex.length !== nonceBytes * 2 ||
    authTagHex.length !== authTagBytes * 2 ||
    !/^[a-fA-F0-9]+$/.test(ciphertextHex)
  ) {
    throw new Error(`Stored ${label} has an invalid encrypted format`);
  }

  const decipher = createDecipheriv("aes-256-gcm", getEncryptionKey(), Buffer.from(nonceHex, "hex"));
  decipher.setAAD(Buffer.from(aad, "utf8"));
  decipher.setAuthTag(Buffer.from(authTagHex, "hex"));
  return Buffer.concat([
    decipher.update(Buffer.from(ciphertextHex, "hex")),
    decipher.final()
  ]).toString("utf8");
}

export function encryptYougileToken(token: string, userId: string) {
  return encryptWithAad(token, `yougile-token:${userId}`);
}

export function decryptYougileToken(value: string, userId: string) {
  return decryptWithAad(value, `yougile-token:${userId}`, "YouGile token");
}

// AAD фиксированный: пароль SMTP — глобальная настройка портала, без привязки
// к конкретному пользователю (в отличие от токенов YouGile).
const smtpPasswordAad = "smtp-password:v1";

export function encryptSmtpPassword(password: string) {
  return encryptWithAad(password, smtpPasswordAad);
}

export function decryptSmtpPassword(value: string) {
  return decryptWithAad(value, smtpPasswordAad, "SMTP password");
}

export function encryptDapsDatabaseUrl(value: string) {
  return encryptWithAad(value, "daps-database-url:v1");
}

export function decryptDapsDatabaseUrl(value: string) {
  return decryptWithAad(value, "daps-database-url:v1", "DAPS database URL");
}

export function encryptNetboxApiToken(token: string) {
  return encryptWithAad(token, "netbox-api-token:v1");
}

export function decryptNetboxApiToken(value: string) {
  return decryptWithAad(value, "netbox-api-token:v1", "NetBox API token");
}

const r7ApiTokenAad = "r7-api-token:v1";

export function encryptR7ApiToken(token: string) {
  return encryptWithAad(token, r7ApiTokenAad);
}

export function decryptR7ApiToken(value: string) {
  return decryptWithAad(value, r7ApiTokenAad, "R7 API token");
}

export function encryptMetabaseSecret(value: string) {
  return encryptWithAad(value, "metabase-embed-secret:v1");
}

export function decryptMetabaseSecret(value: string) {
  return decryptWithAad(value, "metabase-embed-secret:v1", "Metabase embed secret");
}

export function encryptOperatorContacts(value: string) {
  return encryptWithAad(value, "coordination-operator-contacts:v1");
}

export function decryptOperatorContacts(value: string) {
  return decryptWithAad(value, "coordination-operator-contacts:v1", "operator contacts");
}

export function encryptCoordinationCc(value: string) {
  return encryptWithAad(value, "coordination-cc-directory:v1");
}

export function decryptCoordinationCc(value: string) {
  return decryptWithAad(value, "coordination-cc-directory:v1", "coordination CC directory");
}

export function coordinationActId(avrNumber: string, siteNumber: string) {
  return createHmac("sha256", getEncryptionKey())
    .update("coordination-act-id:v1:")
    .update(JSON.stringify([avrNumber, siteNumber]))
    .digest("hex");
}

type CoordinationActPart = "summary" | "workbook" | "return-docx" | "letter-files" | "letter-draft" | "letter-addresses" | "return-letter-draft" | "return-letter-addresses" | "letter-address-defaults" | "letter-body-default" | "delivery-status";

export function encryptCoordinationAct(value: string, id: string, part: CoordinationActPart) {
  return encryptWithAad(value, `coordination-act:${id}:${part}:v1`);
}

export function decryptCoordinationAct(value: string, id: string, part: CoordinationActPart) {
  return decryptWithAad(value, `coordination-act:${id}:${part}:v1`, "coordination act");
}

export type PortalColumnScope = "plan" | "avr";

export function encryptPortalColumnId(id: string, scope: PortalColumnScope) {
  return encryptWithAad(id, `portal-column-id:${scope}:v1`);
}

export function decryptPortalColumnId(value: string, scope: PortalColumnScope) {
  return decryptWithAad(value, `portal-column-id:${scope}:v1`, `${scope} YouGile column ID`);
}
