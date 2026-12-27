import { Prisma, type PrismaClient } from "@prisma/client";
import { coordinationActId, decryptCoordinationAct, encryptCoordinationAct } from "../../integrations/yougile/token-crypto.js";
import { actReplacementStatus, readDefectiveEquipmentWithoutReplacement, type ActWorkbookEntry } from "./letter-xlsx.js";
import { letterFilesKey } from "./letter-files.js";

const listFields = { id: true, summaryCiphertext: true, actSentAt: true, letterSentAt: true } as const;
type ActSummary = {
  avrNumber: string; siteNumber: string; returnEquipmentCount: number;
  replacementStatus?: ReturnType<typeof actReplacementStatus>;
  hasDefectiveEquipmentWithoutReplacement?: boolean;
};
type SavedWorkbook = { fileName: string; entry: Omit<ActWorkbookEntry, "equipment"> & { equipment: string[] } };

function actListItem(row: { id: string; summaryCiphertext: string; actSentAt: Date | null; letterSentAt: Date | null }) {
  const summary = JSON.parse(decryptCoordinationAct(row.summaryCiphertext, row.id, "summary")) as ActSummary;
  return { ...summary, id: row.id, actSentAt: row.actSentAt, letterSentAt: row.letterSentAt };
}

async function addLegacyReplacementStatuses(prisma: PrismaClient, items: ReturnType<typeof actListItem>[]) {
  const legacy = items.filter((item) => !item.replacementStatus ||
    (item.replacementStatus === "none" && item.hasDefectiveEquipmentWithoutReplacement === undefined));
  if (!legacy.length) return items;
  const rows = await prisma.coordinationAct.findMany({
    where: { id: { in: legacy.map(({ id }) => id) } },
    select: { id: true, workbookCiphertext: true }
  });
  const summaryById = new Map(rows.map(({ id, workbookCiphertext }) => {
    const { entry } = JSON.parse(decryptCoordinationAct(workbookCiphertext, id, "workbook")) as SavedWorkbook;
    const replacementStatus = actReplacementStatus(entry.workRows);
    return [id, {
      replacementStatus,
      ...(replacementStatus === "none" && {
        hasDefectiveEquipmentWithoutReplacement: readDefectiveEquipmentWithoutReplacement(entry).length > 0
      })
    }] as const;
  }));
  return items.map((item) => ({ ...item, ...summaryById.get(item.id) }));
}

async function actListItemWithStatus(prisma: PrismaClient, row: Parameters<typeof actListItem>[0]) {
  const [item] = await addLegacyReplacementStatuses(prisma, [actListItem(row)]);
  return item;
}

export async function listSavedActs(prisma: PrismaClient) {
  const rows = await prisma.coordinationAct.findMany({ select: listFields, orderBy: [{ createdAt: "desc" }, { id: "asc" }] });
  return addLegacyReplacementStatuses(prisma, rows.map(actListItem));
}

export async function saveActs(prisma: PrismaClient, entries: ActWorkbookEntry[], fileName: string) {
  const records = new Map(entries.map((entry) => {
    const { avrNumber, siteNumber, returnEquipment, equipment } = entry;
    const id = coordinationActId(avrNumber, siteNumber);
    const replacementStatus = actReplacementStatus(entry.workRows);
    const summary: ActSummary = {
      avrNumber, siteNumber, returnEquipmentCount: returnEquipment.length, replacementStatus,
      ...(replacementStatus === "none" && {
        hasDefectiveEquipmentWithoutReplacement: readDefectiveEquipmentWithoutReplacement(entry).length > 0
      })
    };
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
  return actListItemWithStatus(prisma, await prisma.coordinationAct.update({ where: { id }, data, select: listFields }));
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
  return actListItemWithStatus(prisma, row);
}

type ActMailKind = "act" | "letter";
const letterDraftPart = (kind: ActMailKind) => kind === "act" ? "return-letter-draft" : "letter-draft";
const letterAddressesPart = (kind: ActMailKind) => kind === "act" ? "return-letter-addresses" : "letter-addresses";
const letterSettingKey = (id: string, part: string) => `coordination:acts:${part}:${id}`;
const letterAddressDefaultsKey = (id: string) => `coordination:acts:letter-address-defaults:${id}`;
const letterBodyDefaultKey = (id: string) => `coordination:acts:letter-body-default:${id}`;
type ActLetterDraft = { subject: string; body: string };
type ActLetterAddressDraft = { to: string; cc: string };

export async function deleteSavedActs(prisma: PrismaClient, ids: string[]) {
  const keys = ids.flatMap((id) => [
    returnDocumentKey(id), ...(["act", "letter"] as const).flatMap((kind) => [
      letterSettingKey(id, letterDraftPart(kind)), letterSettingKey(id, letterAddressesPart(kind))
    ]),
    letterAddressDefaultsKey(id), letterBodyDefaultKey(id), letterFilesKey(id)
  ]);
  const [removed] = await prisma.$transaction([
    prisma.coordinationAct.deleteMany({ where: { id: { in: ids } } }),
    prisma.appSetting.deleteMany({ where: { key: { in: keys } } })
  ]);
  return removed.count;
}

export async function loadActLetterAddressDraft(prisma: PrismaClient, id: string, kind: ActMailKind = "letter"): Promise<ActLetterAddressDraft | null> {
  const part = letterAddressesPart(kind);
  const setting = await prisma.appSetting.findUnique({ where: { key: letterSettingKey(id, part) } });
  if (!setting) return null;
  if (typeof setting.value !== "string") throw new Error("Invalid saved act letter addresses");
  return JSON.parse(decryptCoordinationAct(setting.value, id, part)) as ActLetterAddressDraft;
}

export async function saveActLetterAddressDraft(prisma: PrismaClient, id: string, draft: ActLetterAddressDraft, kind: ActMailKind = "letter") {
  const part = letterAddressesPart(kind);
  const key = letterSettingKey(id, part);
  const value = encryptCoordinationAct(JSON.stringify(draft), id, part);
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

export async function loadActLetterDraft(prisma: PrismaClient, id: string, kind: ActMailKind = "letter"): Promise<ActLetterDraft | null> {
  const part = letterDraftPart(kind);
  const setting = await prisma.appSetting.findUnique({ where: { key: letterSettingKey(id, part) } });
  if (!setting) return null;
  if (typeof setting.value !== "string") throw new Error("Invalid saved act letter");
  return JSON.parse(decryptCoordinationAct(setting.value, id, part)) as ActLetterDraft;
}

export async function loadActLetterBodyDefault(prisma: PrismaClient, id: string): Promise<string | null> {
  const setting = await prisma.appSetting.findUnique({ where: { key: letterBodyDefaultKey(id) } });
  if (!setting) return null;
  if (typeof setting.value !== "string") throw new Error("Invalid saved original act letter");
  return decryptCoordinationAct(setting.value, id, "letter-body-default");
}

export async function initializeActLetterBodyDefault(prisma: PrismaClient, id: string, body: string): Promise<string> {
  const key = letterBodyDefaultKey(id);
  const value = encryptCoordinationAct(body, id, "letter-body-default");
  try {
    const setting = await prisma.appSetting.upsert({ where: { key }, create: { key, value }, update: {} });
    if (typeof setting.value !== "string") throw new Error("Invalid saved original act letter");
    return decryptCoordinationAct(setting.value, id, "letter-body-default");
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      const saved = await loadActLetterBodyDefault(prisma, id);
      if (saved !== null) return saved;
    }
    throw error;
  }
}

export async function saveActLetterDraft(prisma: PrismaClient, id: string, draft: ActLetterDraft, kind: ActMailKind = "letter") {
  const previous = await loadActLetterDraft(prisma, id, kind);
  if (previous?.subject === draft.subject && previous.body === draft.body) {
    const row = await prisma.coordinationAct.findUniqueOrThrow({ where: { id }, select: listFields });
    return actListItemWithStatus(prisma, row);
  }
  const part = letterDraftPart(kind);
  const key = letterSettingKey(id, part);
  const value = encryptCoordinationAct(JSON.stringify(draft), id, part);
  const data = kind === "act" ? { actSentAt: null } : { letterSentAt: null };
  const [row] = await prisma.$transaction([
    prisma.coordinationAct.update({ where: { id }, data, select: listFields }),
    prisma.appSetting.upsert({ where: { key }, create: { key, value }, update: { value } })
  ]);
  return actListItemWithStatus(prisma, row);
}
