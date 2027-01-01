import type { PrismaClient } from "@prisma/client";
import { coordinationActId, encryptCoordinationAct, decryptCoordinationAct } from "../../integrations/yougile/token-crypto.js";
import { type ActWorkbookEntry, vbrColumns } from "./letter-xlsx.js";

const prefix = "coordination:vbr:";
const vbrKey = (day: string, number: string) => prefix + day + ":" + coordinationActId(number, day);
export const vbrDocumentPrefix = (day: string, number: string) => "coordination:vbr-doc:" + coordinationActId(number, day) + ":";
const calendar = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Moscow", dateStyle: "short" });
type Summary = { avrNumber: string; siteNumbers: string[]; montages: string[]; rows: string[][] };

function montageValues(rows: string[][], initial: string[] = []) {
  const values = new Map(initial.map(value => [value.toLowerCase(), value]));
  const column = vbrColumns.indexOf("Монтаж");
  for (const row of rows) {
    const value = row[column]?.trim().replace(/\s+/g, " ");
    if (value && !values.has(value.toLowerCase())) values.set(value.toLowerCase(), value);
  }
  return [...values.values()];
}

export async function saveVbr(prisma: PrismaClient, entries: ActWorkbookEntry[]) {
  const day = calendar.format(new Date());
  const summaries = new Map<string, Summary>();
  for (const { avrNumber, siteNumber, vbrRows, workRows } of entries) {
    if (!vbrRows?.length) continue;
    const summary: Summary = summaries.get(avrNumber) ?? { avrNumber, siteNumbers: [], montages: [], rows: [] };
    summary.montages = montageValues(workRows, summary.montages);
    if (!summary.siteNumbers.includes(siteNumber)) summary.siteNumbers.push(siteNumber);
    for (const row of vbrRows) summary.rows.push(row);
    summaries.set(avrNumber, summary);
  }
  if (!summaries.size) return 0;
  await prisma.$transaction([...summaries.keys()].sort().map((number) => {
    const key = vbrKey(day, number);
    const value = encryptCoordinationAct(JSON.stringify(summaries.get(number)), key, "summary");
    return prisma.appSetting.upsert({ where: { key }, create: { key, value }, update: { value } });
  }));
  return summaries.size;
}

export async function listVbr(prisma: PrismaClient) {
  const records = await prisma.appSetting.findMany({ where: { key: { startsWith: prefix } }, orderBy: { key: "desc" } });
  const markers = await prisma.appSetting.findMany({ where: { key: { startsWith: "coordination:vbr-doc:" } }, select: { key: true } });
  const keys = new Set(markers.map(marker => marker.key));
  const groups = new Map<string, (Summary & { status: string })[]>();
  for (const { key, value } of records) {
    const day = key.slice(prefix.length).split(":")[0];
    const entries = groups.get(day) ?? [];
    const summary = JSON.parse(decryptCoordinationAct(String(value), key, "summary")) as Summary;
    summary.siteNumbers ??= [...new Set(summary.rows.map(row => row[vbrColumns.indexOf("ID УС")]).filter(Boolean))];
    summary.montages ??= montageValues(summary.rows);
    const sites = [...new Set(summary.rows.map(row => row[vbrColumns.indexOf("ID УС")]).filter(Boolean))];
    const documentPrefix = vbrDocumentPrefix(day, summary.avrNumber);
    const allSent = sites.length > 0 && sites.every(site => keys.has(documentPrefix + site + ":sent"));
    const edited = sites.some(site => [":sent", ":return-docx", ":return-letter-draft", ":return-letter-addresses"].some(part => keys.has(documentPrefix + site + part)));
    entries.push({ ...summary, status: allSent ? "sent" : edited ? "edited" : "new" });
    groups.set(day, entries);
  }
  return { columns: vbrColumns, groups: [...groups].map(([day, entries]) => ({
    day, entries: entries.sort((a, b) => a.avrNumber.localeCompare(b.avrNumber, "ru", { numeric: true }))
  })) };
}

export async function deleteVbr(prisma: PrismaClient, entries: { day: string; avrNumber: string }[]) {
  const [result] = await prisma.$transaction([
    prisma.appSetting.deleteMany({ where: { key: { in: entries.map(entry => vbrKey(entry.day, entry.avrNumber)) } } }),
    prisma.appSetting.deleteMany({ where: { OR: entries.map(entry => ({ key: { startsWith: vbrDocumentPrefix(entry.day, entry.avrNumber) } })) } })
  ]);
  return result;
}

export async function loadVbr(prisma: PrismaClient, day: string, number: string) {
  const key = vbrKey(day, number);
  const record = await prisma.appSetting.findUnique({ where: { key } });
  return record ? JSON.parse(decryptCoordinationAct(String(record.value), key, "summary")) as Summary : null;
}
