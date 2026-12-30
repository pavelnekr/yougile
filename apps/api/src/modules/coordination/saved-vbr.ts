import type { PrismaClient } from "@prisma/client";
import { coordinationActId, encryptCoordinationAct, decryptCoordinationAct } from "../../integrations/yougile/token-crypto.js";
import { type ActWorkbookEntry, vbrColumns } from "./letter-xlsx.js";

const prefix = "coordination:vbr:";
const vbrKey = (day: string, number: string) => prefix + day + ":" + coordinationActId(number, day);
export const vbrDocumentPrefix = (day: string, number: string) => "coordination:vbr-doc:" + coordinationActId(number, day) + ":";
const calendar = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Moscow", dateStyle: "short" });
type Summary = { avrNumber: string; siteNumbers: string[]; rows: string[][] };

export async function saveVbr(prisma: PrismaClient, entries: ActWorkbookEntry[]) {
  const day = calendar.format(new Date());
  const summaries = new Map<string, Summary>();
  for (const { avrNumber, siteNumber, vbrRows } of entries) {
    const summary: Summary = summaries.get(avrNumber) ?? { avrNumber, siteNumbers: [], rows: [] };
    if (!summary.siteNumbers.includes(siteNumber)) summary.siteNumbers.push(siteNumber);
    for (const row of vbrRows ?? []) summary.rows.push(row);
    summaries.set(avrNumber, summary);
  }
  await prisma.$transaction([...summaries.keys()].sort().map((number) => {
    const key = vbrKey(day, number);
    const value = encryptCoordinationAct(JSON.stringify(summaries.get(number)), key, "summary");
    return prisma.appSetting.upsert({ where: { key }, create: { key, value }, update: { value } });
  }));
}

export async function listVbr(prisma: PrismaClient) {
  const records = await prisma.appSetting.findMany({ where: { key: { startsWith: prefix } }, orderBy: { key: "desc" } });
  const markers = await prisma.appSetting.findMany({ where: { key: { startsWith: "coordination:vbr-doc:", endsWith: ":sent" } }, select: { key: true } });
  const sent = new Set(markers.map(marker => marker.key));
  const groups = new Map<string, (Summary & { sentSites: string[] })[]>();
  for (const { key, value } of records) {
    const day = key.slice(prefix.length).split(":")[0];
    const entries = groups.get(day) ?? [];
    const summary = JSON.parse(decryptCoordinationAct(String(value), key, "summary")) as Summary;
    summary.siteNumbers ??= [...new Set(summary.rows.map(row => row[vbrColumns.indexOf("ID УС")]).filter(Boolean))];
    entries.push({ ...summary, sentSites: summary.siteNumbers.filter(site => sent.has(vbrDocumentPrefix(day, summary.avrNumber) + site + ":sent")) });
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
