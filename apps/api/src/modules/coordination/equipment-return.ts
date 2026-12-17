import { readFile } from "node:fs/promises";
import { DOMParser, XMLSerializer } from "@xmldom/xmldom";
import type { PrismaClient } from "@prisma/client";
import JSZip from "jszip";
import mammoth from "mammoth";
import sanitizeHtml from "sanitize-html";
import { z } from "zod";
import type { ActWorkbookEntry } from "./letter-xlsx.js";

const templateFile = new URL("../../../assets/equipment-return.docx", import.meta.url);
const settingKey = "coordination:acts:equipment-return";
const defaultNumberFormat = "{{region}}-{{site}}/{{avrNumber}}-В";
const numberFields = ["{{region}}", "{{site}}", "{{avrNumber}}"];
const wordNamespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const representativeLine = /(в лице\s+)_{5,}(,\s*действующего на основании доверенности №\s*)_{5,}(\s+от\s+)_{5,}/iu;
const montagePlaceholders = /\{\{(montageRepresentative|montagePowerNumber|montagePowerDate)\}\}/g;

export const equipmentReturnMailBody = `
<p>Добрый день!</p>
<p>По итогам проведённых АВР направляем акт возврата оборудования.</p>
<p>Уважаемые коллеги, убедительная просьба использовать при ответе опцию «ответить всем»</p>
<p>С уважением,<br>
____________________<br>
Телефон: ____________________<br>
Email: ____________________</p>
<p>_____________________________________<br>
КОНФИДЕНЦИАЛЬНО<br>
Это электронное сообщение и любые документы, приложенные к нему, содержат конфиденциальную информацию. Строго запрещено использование не по назначению, передача третьим лицам и распространение, в том числе на публичных ресурсах, информации, содержащейся в настоящем сообщении. Получатель этого сообщения уведомляется, что в случае нарушения этого требования он наравне с работодателем может быть привлечен к ответственности за разглашение конфиденциальной информации. Если Вы получили это сообщение по ошибке, пожалуйста, сообщите об этом отправителю по электронной почте и удалите это сообщение. Использование, копирование, распространение информации, содержащейся в настоящем сообщении, а также осуществление любых действий на основе этой информации, строго запрещено.</p>`;

function montageKey(value: string): string {
  return value.trim().replace(/\s+/g, " ").toLocaleLowerCase("ru");
}

export function equipmentReturnMontageValues(entry: Pick<ActWorkbookEntry, "returnEquipment">): string[] {
  return [...new Set(entry.returnEquipment.map(({ montage }) => montageKey(montage ?? "")).filter(Boolean))];
}

function addMontagePlaceholders(text: string): string {
  return text
    .replace(representativeLine, "$1{{montageRepresentative}}$2{{montagePowerNumber}}$3{{montagePowerDate}}")
    .replace(/№[^\S\r\n]+(?=\{\{montagePowerNumber\}\})/g, "№");
}

export const equipmentReturnSettingsSchema = z.object({
  numberFormat: z.string().trim().max(120).refine(
    (value) => numberFields.every((field) => value.includes(field)) && !/[{}]/.test(value.replace(/\{\{(?:region|site|avrNumber)\}\}/g, "")),
    "Формат должен содержать переменные {{region}}, {{site}} и {{avrNumber}}."
  ),
  paragraphs: z.array(z.string().trim().min(1).max(4000)).length(5).optional(),
  customerSignatureName: z.string().trim().max(120).default(""),
  montageEntries: z.array(z.object({
    montage: z.string().trim().min(1).max(120),
    representative: z.string().trim().max(300).default(""),
    signatureName: z.string().trim().max(120).default(""),
    powerNumber: z.string().trim().max(120).default(""),
    powerDate: z.string().date("Укажите дату доверенности.").or(z.literal("")).default("")
  })).max(100).refine(
    (entries) => new Set(entries.map(({ montage }) => montageKey(montage))).size === entries.length,
    "Для каждого значения «Монтаж» оставьте одну запись."
  ).default([])
});

export async function loadEquipmentReturnSettings(prisma: PrismaClient) {
  const stored = await prisma.appSetting.findUnique({ where: { key: settingKey } });
  const parsed = equipmentReturnSettingsSchema.safeParse(stored?.value);
  const settings = parsed.success ? parsed.data : { numberFormat: defaultNumberFormat, montageEntries: [], customerSignatureName: "" };
  const paragraphs = settings.paragraphs ?? editableParagraphs((await openTemplate()).document).map(wordText);
  return { ...settings, paragraphs: paragraphs.map(addMontagePlaceholders) };
}

export async function saveEquipmentReturnSettings(prisma: PrismaClient, settings: EquipmentReturnSettings) {
  const value = settings.paragraphs ? { ...settings, paragraphs: settings.paragraphs.map(addMontagePlaceholders) } : settings;
  await prisma.appSetting.upsert({
    where: { key: settingKey },
    create: { key: settingKey, value },
    update: { value }
  });
  return value;
}

type EquipmentReturnSettings = z.infer<typeof equipmentReturnSettingsSchema>;

export function readEquipmentReturnTemplate() {
  return readFile(templateFile);
}

function wordElements(node: Document | Element, name: string) {
  return Array.from(node.getElementsByTagNameNS(wordNamespace, name));
}

function wordText(element: Element) {
  return wordElements(element, "t").map((run) => run.textContent).join("").trim();
}

function editableParagraphs(document: Document) {
  const body = wordElements(document, "body")[0];
  const paragraphs = body ? wordElements(body, "p").filter((paragraph) =>
    paragraph.parentNode === body && wordText(paragraph) && !/^АКТ\s+№/u.test(wordText(paragraph))
  ) : [];
  if (paragraphs.length !== 5) throw new Error("Не найдены все редактируемые абзацы акта.");
  return paragraphs;
}

async function openTemplate() {
  const zip = await JSZip.loadAsync(await readEquipmentReturnTemplate());
  const source = zip.file("word/document.xml");
  if (!source) throw new Error("В шаблоне отсутствует документ Word.");
  const document = new DOMParser().parseFromString(await source.async("string"), "application/xml");
  return { zip, document };
}

function writeWordRun(first: Element, value: string) {
  const [line, ...continuation] = value.split(/\r?\n/);
  first.textContent = line;
  first.setAttributeNS("http://www.w3.org/XML/1998/namespace", "xml:space", "preserve");
  const run = first.parentNode;
  const next = first.nextSibling;
  for (const line of continuation) {
    const document = first.ownerDocument;
    const text = document.createElementNS(wordNamespace, "w:t");
    text.setAttributeNS("http://www.w3.org/XML/1998/namespace", "xml:space", "preserve");
    text.textContent = line;
    run?.insertBefore(document.createElementNS(wordNamespace, "w:br"), next);
    run?.insertBefore(text, next);
  }
}

function setWordText(element: Element, value: string) {
  const [first, ...remaining] = wordElements(element, "t");
  if (first) {
    writeWordRun(first, value);
    remaining.forEach((run) => { run.textContent = ""; });
    return;
  }
  const paragraph = wordElements(element, "p")[0];
  if (!paragraph) throw new Error("В ячейке шаблона отсутствует абзац.");
  const document = paragraph.ownerDocument;
  const run = document.createElementNS(wordNamespace, "w:r");
  const text = document.createElementNS(wordNamespace, "w:t");
  text.textContent = value;
  run.appendChild(text);
  paragraph.appendChild(run);
}

function wordProperty(parent: Element, name: string, before?: Node | null): Element {
  const existing = wordElements(parent, name).find((element) => element.parentNode === parent);
  if (existing) return existing;
  const property = parent.ownerDocument.createElementNS(wordNamespace, `w:${name}`);
  parent.insertBefore(property, before ?? null);
  return property;
}

function formatEquipmentTable(table: Element) {
  for (const paragraph of wordElements(table, "p")) {
    const properties = wordProperty(paragraph, "pPr", paragraph.firstChild);
    const markProperties = wordElements(properties, "rPr")[0];
    wordProperty(properties, "jc", markProperties).setAttributeNS(wordNamespace, "w:val", "center");
  }
  for (const run of wordElements(table, "r")) {
    const properties = wordProperty(run, "rPr", run.firstChild);
    wordProperty(properties, "sz", wordElements(properties, "szCs")[0]).setAttributeNS(wordNamespace, "w:val", "22");
    wordProperty(properties, "szCs").setAttributeNS(wordNamespace, "w:val", "22");
  }
}

// Изменяем только затронутые w:t, чтобы соседние фрагменты сохраняли свойства w:r.
function replaceWordRange(paragraph: Element, start: number, end: number, replacement: string) {
  const runs = wordElements(paragraph, "t");
  let offset = 0;
  let inserted = false;
  for (const [index, run] of runs.entries()) {
    const text = run.textContent ?? "";
    const begin = offset;
    offset += text.length;
    if (offset < start || (offset === start && index < runs.length - 1) || begin >= end && inserted) continue;
    const localStart = Math.max(0, start - begin);
    const localEnd = Math.max(localStart, end - begin);
    writeWordRun(run, text.slice(0, localStart) + (inserted ? "" : replacement) + text.slice(localEnd));
    inserted = true;
  }
}

function updateEditableParagraph(paragraph: Element, draft: string | undefined, values: Record<string, string>) {
  const rawText = () => wordElements(paragraph, "t").map((run) => run.textContent).join("");
  const blanks = representativeLine.exec(rawText());
  if (blanks) {
    const names = ["montageRepresentative", "montagePowerNumber", "montagePowerDate"];
    [...blanks[0].matchAll(/_{5,}/g)].map((match, index) => ({
      start: (blanks.index ?? 0) + (match.index ?? 0), length: match[0].length, name: names[index]
    })).reverse().forEach(({ start, length, name }) => replaceWordRange(paragraph, start, start + length, `{{${name}}}`));
  }
  const source = rawText();
  const original = source.trim();
  const edited = addMontagePlaceholders(draft ?? original);
  if (edited !== original) {
    let start = 0;
    let sourceEnd = original.length;
    let editedEnd = edited.length;
    while (start < sourceEnd && start < editedEnd && original[start] === edited[start]) start++;
    while (sourceEnd > start && editedEnd > start && original[sourceEnd - 1] === edited[editedEnd - 1]) {
      sourceEnd--;
      editedEnd--;
    }
    const indent = source.length - source.trimStart().length;
    replaceWordRange(paragraph, indent + start, indent + sourceEnd, edited.slice(start, editedEnd));
  }
  for (const token of [...rawText().matchAll(montagePlaceholders)].reverse()) {
    replaceWordRange(paragraph, token.index, token.index + token[0].length, values[token[1]]);
  }
}

export async function buildEquipmentReturnAct(
  entry: Pick<ActWorkbookEntry, "region" | "siteNumber" | "avrNumber" | "returnEquipment">,
  { numberFormat, paragraphs, montageEntries = [], customerSignatureName = "" }: Pick<EquipmentReturnSettings, "numberFormat" | "paragraphs"> & Partial<Pick<EquipmentReturnSettings, "montageEntries" | "customerSignatureName">>
) {
  const values: Record<string, string> = { region: entry.region, site: entry.siteNumber, avrNumber: entry.avrNumber };
  const number = numberFormat.replace(/\{\{(region|site|avrNumber)\}\}/g, (_, name: string) => values[name]);
  const { zip, document } = await openTemplate();
  const title = wordElements(document, "p").find((paragraph) =>
    /^АКТ\s+№/u.test(wordText(paragraph))
  );
  const table = wordElements(document, "tbl").find((element) => element.textContent?.includes("Наименование оборудования, предоставленного для замены"));
  const sampleRow = table && wordElements(table, "tr")[1];
  if (!title || !table || !sampleRow || wordElements(sampleRow, "tc").length !== 5) {
    throw new Error("В шаблоне отсутствует заголовок акта или строка таблицы оборудования.");
  }
  setWordText(title, `АКТ № ${number}`);
  const montage = equipmentReturnMontageValues(entry);
  const authorization = montage.length === 1 && entry.returnEquipment.every((item) => montageKey(item.montage ?? "") === montage[0])
    ? montageEntries.find((item) => montageKey(item.montage) === montage[0]) : undefined;
  const representativeValues: Record<string, string> = {
    montageRepresentative: authorization?.representative || "___________________________________________________________",
    montagePowerNumber: authorization?.powerNumber || " _____",
    montagePowerDate: authorization?.powerDate
      ? authorization.powerDate.split("-").reverse().join(".")
      : "_______________"
  };
  editableParagraphs(document).forEach((paragraph, index) => updateEditableParagraph(paragraph, paragraphs?.[index], representativeValues));
  if (authorization?.signatureName || customerSignatureName) {
    const signatureTable = wordElements(document, "tbl").find((item) => item.textContent?.includes("Оборудование передал:"));
    const signatureRow = signatureTable && wordElements(signatureTable, "tr")[1];
    const cells = signatureRow ? wordElements(signatureRow, "tc") : [];
    [authorization?.signatureName, customerSignatureName].forEach((name, index) => {
      if (!name) return;
      const cell = cells[index];
      const paragraph = cell && wordElements(cell, "p").find((item) => /\/\s*_{5,}/.test(wordText(item)));
      const text = paragraph && wordElements(paragraph, "t").map((run) => run.textContent).join("");
      const placeholder = text && /\/\s*_{5,}(?=\s*\/)/.exec(text);
      if (!paragraph || !placeholder) throw new Error("В шаблоне отсутствует поле ФИО в подписи.");
      replaceWordRange(paragraph, placeholder.index + 1, placeholder.index + placeholder[0].length, ` ${name}`);
    });
  }
  for (const [index, item] of entry.returnEquipment.entries()) {
    const row = sampleRow.cloneNode(true) as Element;
    const cells = wordElements(row, "tc");
    const equipment = [item.name, item.serial && `SN ${item.serial}`].filter(Boolean).join(", ");
    const receivedDate = item.receivedDate
      .replace(/\s*г\.?$/iu, "")
      .replace(/^(\d{4})-(\d{2})-(\d{2})$/, "$3.$2.$1");
    const transferActNumber = item.transferActNumber.replace(/^№\s*/, "");
    const actReference = transferActNumber ? `по акту приема-передачи №${transferActNumber}` : "";
    const formattedDate = receivedDate ? `${receivedDate}г` : "";
    const transferDetails = [actReference, formattedDate].filter(Boolean).join(" от ");
    const note = `выдавалось для замены оборудования на УС ID ${entry.siteNumber}`
      + (transferDetails ? `, ${transferDetails}.` : ".");
    [String(index + 1), equipment, "1"].forEach((value, column) => setWordText(cells[column], value));
    setWordText(cells[4], note);
    sampleRow.parentNode?.insertBefore(row, sampleRow);
  }
  sampleRow.parentNode?.removeChild(sampleRow);
  formatEquipmentTable(table);
  zip.file("word/document.xml", new XMLSerializer().serializeToString(document));
  return zip.generateAsync({ type: "nodebuffer" });
}

export async function equipmentReturnActToHtml(buffer: Buffer) {
  const { value } = await mammoth.convertToHtml({ buffer });
  return sanitizeHtml(value);
}

export async function previewEquipmentReturnAct(settings: EquipmentReturnSettings) {
  const montage = settings.montageEntries[0]?.montage;
  const buffer = await buildEquipmentReturnAct({
    region: "УФО",
    siteNumber: "4034",
    avrNumber: "856",
    returnEquipment: [
      { name: "Коммутатор", serial: "TEST-001", receivedDate: "2026-11-30", transferActNumber: "4034-856-1", montage },
      { name: "Модуль питания", serial: "TEST-002", receivedDate: "2026-12-01", transferActNumber: "4034-856-2", montage }
    ]
  }, settings);
  return equipmentReturnActToHtml(buffer);
}
