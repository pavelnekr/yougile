import type { PrismaClient } from "@prisma/client";
import { decryptCoordinationAct, encryptCoordinationAct } from "../../integrations/yougile/token-crypto.js";

export type LetterFile = { id: string; name: string; size: number; data: string };
export const letterFilesKey = (id: string) => `coordination:acts:letter-files:${id}`;

export async function loadLetterFiles(prisma: PrismaClient, id: string) {
  const row = await prisma.appSetting.findUnique({ where: { key: letterFilesKey(id) } });
  const value = row?.value;
  if (value == null) return { files: [] as LetterFile[], value: null };
  if (typeof value !== "string") throw new Error("Invalid saved letter files");
  return { value, files: JSON.parse(decryptCoordinationAct(value, id, "letter-files")) as LetterFile[] };
}

export async function saveLetterFiles(prisma: PrismaClient, id: string, files: LetterFile[], previous: string | null) {
  const key = letterFilesKey(id);
  const value = encryptCoordinationAct(JSON.stringify(files), id, "letter-files");
  if (previous === null) {
    await prisma.appSetting.create({ data: { key, value } });
    return true;
  }
  if (!files.length) {
    return (await prisma.appSetting.deleteMany({ where: { key, value: { equals: previous } } })).count === 1;
  }
  return (await prisma.appSetting.updateMany({ where: { key, value: { equals: previous } }, data: { value } })).count === 1;
}

export function letterFileList(files: LetterFile[]) {
  return files.map(({ id, name, size }) => ({ id, name, size }));
}

export async function loadLetterFileAttachments(prisma: PrismaClient, id: string) {
  const { files } = await loadLetterFiles(prisma, id);
  return files.map(({ name, data }) => ({ filename: name, content: Buffer.from(data, "base64"), contentType: "application/octet-stream" }));
}
