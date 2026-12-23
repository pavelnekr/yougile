import { Prisma, type PrismaClient } from "@prisma/client";
import { coordinationActId, decryptCoordinationAct, encryptCoordinationAct } from "../../integrations/yougile/token-crypto.js";
import type { ActWorkbookEntry } from "./letter-xlsx.js";

const listFields = { id: true, summaryCiphertext: true, actSentAt: true, letterSentAt: true } as const;
type ActSummary = { avrNumber: string; siteNumber: string; returnEquipmentCount: number };
type SavedWorkbook = { fileName: string; entry: Omit<ActWorkbookEntry, "equipment"> & { equipment: string[] } };

function actListItem(row: { id: string; summaryCiphertext: string; actSentAt: Date | null; letterSentAt: Date | null }) {
  const summary = JSON.parse(decryptCoordinationAct(row.summaryCiphertext, row.id, "summary")) as ActSummary;
  return { ...summary, id: row.id, actSentAt: row.actSentAt, letterSentAt: row.letterSentAt };
}

export async function listSavedActs(prisma: PrismaClient) {
  const rows = await prisma.coordinationAct.findMany({ select: listFields, orderBy: [{ createdAt: "desc" }, { id: "asc" }] });
  return rows.map(actListItem);
}

export async function saveActs(prisma: PrismaClient, entries: ActWorkbookEntry[], fileName: string) {
  const records = new Map(entries.map((entry) => {
    const { avrNumber, siteNumber, returnEquipment, equipment } = entry;
    const id = coordinationActId(avrNumber, siteNumber);
    const summary: ActSummary = { avrNumber, siteNumber, returnEquipmentCount: returnEquipment.length };
    const workbook: SavedWorkbook = { fileName, entry: { ...entry, equipment: [...equipment] } };
    return [id, {
      summaryCiphertext: encryptCoordinationAct(JSON.stringify(summary), id, "summary"),
      workbookCiphertext: encryptCoordinationAct(JSON.stringify(workbook), id, "workbook")
    }] as const;
  }));
  // Стабильный порядок обновлений для двух одновременно сохраняемых списков.
  const sorted = [...records].sort(([left], [right]) => left.localeCompare(right));
  await prisma.$transaction(sorted.map(([id, encrypted]) => prisma.coordinationAct.upsert({
    where: { id }, create: { id, ...encrypted }, update: encrypted, select: { id: true }
  })));
}

export async function loadSavedAct(prisma: PrismaClient, id: string) {
  const row = await prisma.coordinationAct.findUnique({ where: { id }, select: { workbookCiphertext: true, actSentAt: true, letterSentAt: true } });
  if (!row) return null;
  const { entry, fileName } = JSON.parse(decryptCoordinationAct(row.workbookCiphertext, id, "workbook")) as SavedWorkbook;
  return { fileName, actSentAt: row.actSentAt, letterSentAt: row.letterSentAt, entry: { ...entry, equipment: new Set(entry.equipment) } };
}

export async function recordActDelivery(prisma: PrismaClient, id: string, kind: "act" | "letter") {
  const sentAt = new Date();
  const data = kind === "act" ? { actSentAt: sentAt } : { letterSentAt: sentAt };
  return actListItem(await prisma.coordinationAct.update({ where: { id }, data, select: listFields }));
}

const returnDocumentKey = (id: string) => `coordination:acts:return-docx:${id}`;

export async function loadSavedReturnDocument(prisma: PrismaClient, id: string) {
  const setting = await prisma.appSetting.findUnique({ where: { key: returnDocumentKey(id) } });
  if (!setting) return null;
  if (typeof setting.value !== "string") throw new Error("Некорректная запись акта возврата.");
  return Buffer.from(decryptCoordinationAct(setting.value, id, "return-docx"), "base64");
}

export async function saveReturnDocument(prisma: PrismaClient, id: string, document: Buffer) {
  const key = returnDocumentKey(id);
  const value = encryptCoordinationAct(document.toString("base64"), id, "return-docx");
  const [row] = await prisma.$transaction([
    prisma.coordinationAct.update({ where: { id }, data: { actSentAt: null }, select: listFields }),
    prisma.appSetting.upsert({ where: { key }, create: { key, value }, update: { value } })
  ]);
  return actListItem(row);
}

const letterDraftKey = (id: string) => `coordination:acts:letter-draft:${id}`;
const letterAddressesKey = (id: string) => `coordination:acts:letter-addresses:${id}`;
const letterAddressDefaultsKey = (id: string) => `coordination:acts:letter-address-defaults:${id}`;
type ActLetterDraft = { subject: string; body: string };
type ActLetterAddressDraft = { to: string; cc: string };

export async function loadActLetterAddressDraft(prisma: PrismaClient, id: string): Promise<ActLetterAddressDraft | null> {
  const setting = await prisma.appSetting.findUnique({ where: { key: letterAddressesKey(id) } });
  if (!setting) return null;
  if (typeof setting.value !== "string") throw new Error("Invalid saved act letter addresses");
  return JSON.parse(decryptCoordinationAct(setting.value, id, "letter-addresses")) as ActLetterAddressDraft;
}

export async function saveActLetterAddressDraft(prisma: PrismaClient, id: string, draft: ActLetterAddressDraft) {
  const key = letterAddressesKey(id);
  const value = encryptCoordinationAct(JSON.stringify(draft), id, "letter-addresses");
  await prisma.appSetting.upsert({ where: { key }, create: { key, value }, update: { value } });
}

function decodeActLetterAddressDefaults(value: Prisma.JsonValue, id: string): ActLetterAddressDraft {
  if (typeof value !== "string") throw new Error("Invalid saved act letter address defaults");
  return JSON.parse(decryptCoordinationAct(value, id, "letter-address-defaults")) as ActLetterAddressDraft;
}

export async function loadActLetterAddressDefaults(prisma: PrismaClient, id: string) {
  const setting = await prisma.appSetting.findUnique({ where: { key: letterAddressDefaultsKey(id) } });
  return setting ? decodeActLetterAddressDefaults(setting.value, id) : null;
}

export async function initializeActLetterAddressDefaults(prisma: PrismaClient, id: string, defaults: ActLetterAddressDraft) {
  const key = letterAddressDefaultsKey(id);
  const value = encryptCoordinationAct(JSON.stringify(defaults), id, "letter-address-defaults");
  try {
    const setting = await prisma.appSetting.upsert({ where: { key }, create: { key, value }, update: {} });
    return decodeActLetterAddressDefaults(setting.value, id);
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      const saved = await loadActLetterAddressDefaults(prisma, id);
      if (saved) return saved;
    }
    throw error;
  }
}

export async function loadActLetterDraft(prisma: PrismaClient, id: string): Promise<ActLetterDraft | null> {
  const setting = await prisma.appSetting.findUnique({ where: { key: letterDraftKey(id) } });
  if (!setting) return null;
  if (typeof setting.value !== "string") throw new Error("Invalid saved act letter");
  return JSON.parse(decryptCoordinationAct(setting.value, id, "letter-draft")) as ActLetterDraft;
}

export async function saveActLetterDraft(prisma: PrismaClient, id: string, draft: ActLetterDraft) {
  const previous = await loadActLetterDraft(prisma, id);
  if (previous?.subject === draft.subject && previous.body === draft.body) {
    const row = await prisma.coordinationAct.findUniqueOrThrow({ where: { id }, select: listFields });
    return actListItem(row);
  }
  const key = letterDraftKey(id);
  const value = encryptCoordinationAct(JSON.stringify(draft), id, "letter-draft");
  const [row] = await prisma.$transaction([
    prisma.coordinationAct.update({ where: { id }, data: { letterSentAt: null }, select: listFields }),
    prisma.appSetting.upsert({ where: { key }, create: { key, value }, update: { value } })
  ]);
  return actListItem(row);
}
