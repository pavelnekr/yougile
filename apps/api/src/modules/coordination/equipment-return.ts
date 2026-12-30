import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { DOMParser, XMLSerializer } from "@xmldom/xmldom";
import type { PrismaClient } from "@prisma/client";
import JSZip from "jszip";
import mammoth from "mammoth";
import sanitizeHtml from "sanitize-html";
import { fromBufferPromise } from "yauzl";
import { z } from "zod";
import { sanitizeLetterTemplateBody } from "./service.js";
import { vbrColumns, type ActWorkbookEntry } from "./letter-xlsx.js";

const templateFile = new URL("../../../assets/equipment-return.docx", import.meta.url);
const settingKey = "coordination:acts:equipment-return";
const defaultNumberFormat = "{{region}}-{{site}}/{{avrNumber}}-В";
const numberFields = ["{{region}}", "{{site}}", "{{avrNumber}}"];
const wordNamespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const representativeLine = /(в лице\s+)_{5,}(,\s*действующего на основании доверенности №\s*)_{5,}(\s+от\s+)_{5,}/iu;
const montagePlaceholders = /\{\{(montageRepresentative|montagePowerNumber|montagePowerDate)\}\}/g;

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
  paragraphs: z.array(z.string().trim().max(4000)).length(5).optional(),
  formattedParagraphs: z.array(z.string().max(500000)).length(5).optional(),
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

export async function loadEquipmentReturnSettings(prisma: PrismaClient, key = settingKey) {
  const stored = await prisma.appSetting.findUnique({ where: { key } });
  const parsed = equipmentReturnSettingsSchema.safeParse(stored?.value);
  const settings = parsed.success ? parsed.data : { numberFormat: defaultNumberFormat, montageEntries: [], customerSignatureName: "" };
  const paragraphs = settings.paragraphs ?? editableParagraphs((await openTemplate()).document).map(wordText);
  const formattedParagraphs = "formattedParagraphs" in settings ? settings.formattedParagraphs?.map((html) => sanitizeLetterTemplateBody(html, true)) : undefined;
  return { ...settings, formattedParagraphs, paragraphs: paragraphs.map(addMontagePlaceholders) };
}

export async function saveEquipmentReturnSettings(prisma: PrismaClient, settings: EquipmentReturnSettings, key = settingKey) {
  const value = { ...settings };
  if (value.paragraphs) value.paragraphs = value.paragraphs.map(addMontagePlaceholders);
  if (value.formattedParagraphs) value.formattedParagraphs = value.formattedParagraphs.map((html) => sanitizeLetterTemplateBody(html, true));
  await prisma.appSetting.upsert({
    where: { key },
    create: { key, value },
    update: { value }
  });
  return value;
}

type EquipmentReturnSettings = z.infer<typeof equipmentReturnSettingsSchema>;

const vbrTextParts = 10;
export const vbrWordSettingsSchema = equipmentReturnSettingsSchema.extend({
  contractorSignatureName: z.string().trim().max(120).optional(),
  paragraphs: z.array(z.string().trim().min(1).max(4000)).length(vbrTextParts),
  formattedParagraphs: z.array(z.string().max(500000)).length(vbrTextParts).optional()
});

export async function loadVbrWordSettings(prisma: PrismaClient) {
  const stored = await prisma.appSetting.findUnique({ where: { key: "coordination:acts:vbr-word-v2" } });
  const saved = vbrWordSettingsSchema.safeParse(stored?.value);
  if (saved.success) return saved.data;
  const { document } = await openTemplate(true);
  return {
    numberFormat: "{{region}}-{{site}}-{{avrNumber}}-ВбР-п3",
    paragraphs: editableParagraphs(document, vbrTextParts).map(wordText),
    customerSignatureName: "Семин В. В.", contractorSignatureName: "Слабкий А. А.", montageEntries: []
  };
}

export async function buildVbrWordAct(settings: EquipmentReturnSettings & { contractorSignatureName?: string },
  record?: { avrNumber: string; site: string; rows: string[][] }) {
  const { zip, document } = await openTemplate(true);
  const title = wordElements(document, "p").find(p => /^АКТ\s+№/u.test(wordText(p)));
  if (!title) throw new Error("В шаблоне ВБР отсутствует заголовок.");
  const cell = (row: string[], column: string) => row[vbrColumns.indexOf(column)] ?? "";
  const region = record ? record.rows.map(row => cell(row, "ФО")).find(Boolean) || "___" : "ПФО";
  const number = settings.numberFormat.replaceAll("{{region}}", region).replaceAll("{{site}}", record?.site ?? "5894").replaceAll("{{avrNumber}}", record?.avrNumber ?? "832");
  setWordText(title, "АКТ № " + number);
  const montageNames = new Set(record?.rows.map(row => montageKey(cell(row, "Монтаж"))));
  const montage = record ? settings.montageEntries.find(item => montageNames.size === 1 && montageNames.has(montageKey(item.montage))) : settings.montageEntries[0];
  const values = {
    montageRepresentative: montage?.representative || "Слабкого Андрея Антоновича",
    montagePowerNumber: montage?.powerNumber || "xxxxxxxxxxxxxxxx",
    montagePowerDate: montage?.powerDate?.split("-").reverse().join(".") || "04.05.2026"
  };
  const assets = await richDocumentAssets(zip);
  editableParagraphs(document, vbrTextParts).forEach((p, i) => {
    const html = settings.formattedParagraphs?.[i];
    if (html) renderFormattedParagraph(p, html, values, assets);
    else updateEditableParagraph(p, settings.paragraphs?.[i], values);
  });
  if (record) {
    const table = wordElements(document, "tbl").find(t => wordText(t).includes("Инв. №"));
    const sample = table && wordElements(table, "tr")[1];
    if (!sample) throw new Error("В шаблоне ВБР отсутствует таблица оборудования.");
    record.rows.forEach((row, index) => {
      const copy = sample.cloneNode(true) as Element;
      const serial = cell(row, "SN демонтированного оборудования");
      const equipment = [cell(row, "Наименование оборудования"), serial && "SN: " + serial].filter(Boolean).join("\n");
      const date = cell(row, "Дата проведения АВР (выезд на УС)");
      const cells = wordElements(copy, "tc");
      const classification = cell(row, "Классификация оборудования").trim().replace(/\s+/g, " ").toLowerCase();
      const dismantling = classification === "прочее"
        ? "Демонтированное при АВР по запросу № " + cell(row, "№") +
          (date ? " от " + date.trim().replace(/\s*г\.?$/iu, "") + "г." : "")
        : "";
      const transferNumber = [region, record.site, record.avrNumber, "ПбР"].join("-");
      const transferDate = date.trim().replace(/\s*г\.?$/iu, "") || "__.__.____";
      const reason = cell(row, "Причина замены");
      const note = [dismantling, `Акт приема-передачи оборудования на узле связи № ${transferNumber} от ${transferDate} г.;`,
        reason ? `причина замены: ${reason}` : "причина замены:"].filter(Boolean).join("\n");
      const condition = classification === "основное оборудование" ? "Неисправно" : "";
      [String(index + 1), equipment, "", "1", condition, note].forEach((text, i) => setWordText(cells[i], text));
      sample.parentNode?.insertBefore(copy, sample);
    });
    sample.parentNode?.removeChild(sample);
    const siteField = (column: string) => record.rows.map(row => cell(row, column).trim()).find(Boolean);
    const operator = siteField("Оператор");
    const city = siteField("Город");
    const address = [`ID ${record.site}`, operator && `оператор связи ${operator}`,
      city && (/^(?:г\.|город\s)/iu.test(city) ? city : "г. " + city), siteField("Адрес")].filter(Boolean).join(", ");
    for (const p of wordElements(document, "p")) {
      const text = wordElements(p, "t").map(t => t.textContent).join("");
      const sampleAddress = /ID 5894, оператор связи ПАО «ВымпелКом», г\. Самара, Московское шоссе, д\. 2Б/.exec(text);
      if (sampleAddress) replaceWordRange(p, sampleAddress.index, sampleAddress.index + sampleAddress[0].length, address.replace(/\.$/, ""));
      else if (text.includes("ID 5894")) replaceWordRange(p, text.indexOf("ID 5894"), text.indexOf("ID 5894") + 7, address);
    }
  }
  for (const [original, replacement] of [["Слабкий А. А.", settings.contractorSignatureName || montage?.signatureName], ["Семин В. В.", settings.customerSignatureName]]) {
    if (!original || !replacement || replacement === original) continue;
    const paragraph = wordElements(document, "p").find(p => wordText(p).includes(original));
    if (paragraph) {
      const start = wordElements(paragraph, "t").map(t => t.textContent).join("").indexOf(original);
      replaceWordRange(paragraph, start, start + original.length, replacement);
    }
  }
  assets.save();
  zip.file("word/document.xml", new XMLSerializer().serializeToString(document));
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}

export function readEquipmentReturnTemplate(vbr = false) {
  return readFile(vbr ? new URL("../../../assets/vbr-act.docx", import.meta.url) : templateFile);
}

function wordElements(node: Document | Element, name: string) {
  return Array.from(node.getElementsByTagNameNS(wordNamespace, name));
}

function wordText(element: Element) {
  return wordElements(element, "t").map((run) => run.textContent).join("").trim();
}

function editableParagraphs(document: Document, expectedCount = 5) {
  const body = wordElements(document, "body")[0];
  const paragraphs = body ? wordElements(body, "p").filter((paragraph) =>
    paragraph.parentNode === body && wordText(paragraph) && !/^АКТ\s+№/u.test(wordText(paragraph))
  ) : [];
  if (paragraphs.length !== expectedCount) throw new Error("Не найдены все редактируемые абзацы акта.");
  return paragraphs;
}

async function openTemplate(vbr = false) {
  const zip = await JSZip.loadAsync(await readEquipmentReturnTemplate(vbr));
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
  run.appendChild(text);
  paragraph.appendChild(run);
  writeWordRun(text, value);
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

const relationshipNs = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const packageRelationshipNs = "http://schemas.openxmlformats.org/package/2006/relationships";

async function richDocumentAssets(zip: JSZip) {
  const parse = async (path: string) => new DOMParser().parseFromString(await zip.file(path)!.async("string"), "application/xml");
  const path = "word/_rels/document.xml.rels";
  const relationships = await parse(path);
  const contentTypes = await parse("[Content_Types].xml");
  const numberingPath = "word/numbering.xml";
  const existingNumbering = zip.file(numberingPath);
  const numbering = existingNumbering ? await parse(numberingPath)
    : new DOMParser().parseFromString(`<w:numbering xmlns:w="${wordNamespace}"/>`, "application/xml");
  const lastId = (element: string, attribute: string) => Math.max(0,
    ...wordElements(numbering, element).map((item) => Number(item.getAttributeNS(wordNamespace, attribute))));
  let abstractId = lastId("abstractNum", "abstractNumId");
  let numberId = lastId("num", "numId");
  let numberingDirty = false;
  const existingRelationships = Array.from(relationships.documentElement.childNodes)
    .filter((node): node is Element => node.nodeType === 1);
  const relationshipIds = new Set(existingRelationships.map((element) => element.getAttribute("Id") ?? ""));
  let count = Math.max(0, ...[...relationshipIds].map((id) => Number(/^rIdActRich(\d+)$/.exec(id)?.[1] ?? 0)));
  let drawingId = count;
  const savedAssets = new Map<string, { id: number; key: string; embedded: boolean }>();
  for (const relationship of existingRelationships) {
    const key = relationship.getAttribute("Id") ?? "";
    const id = Number(/^rIdActRich(\d+)$/.exec(key)?.[1]);
    if (!id) continue;
    const target = relationship.getAttribute("Target") ?? "";
    const type = relationship.getAttribute("Type")?.split("/").at(-1);
    const extension = /^media\/act-rich-\d+\.(png|jpeg|gif)$/.exec(target)?.[1];
    const media = extension && zip.file("word/" + target);
    if (type === "image" && media) {
      savedAssets.set(`image:data:image/${extension};base64,${await media.async("base64")}`, { id, key, embedded: true });
    } else if (type === "hyperlink") {
      savedAssets.set(`hyperlink:${target}`, { id, key, embedded: false });
    }
  }
  let dirty = false;

  return {
    add(type: "image" | "hyperlink", target: string) {
      const cacheKey = `${type}:${target}`;
      const saved = savedAssets.get(cacheKey);
      if (saved) return type === "image" ? { ...saved, id: ++drawingId } : saved;
      const id = ++count;
      const relationship = relationships.createElementNS(packageRelationshipNs, "Relationship");
      const key = "rIdActRich" + id;
      relationship.setAttribute("Id", key);
      relationship.setAttribute("Type", relationshipNs + "/" + type);
      const data = type === "image" && /^data:image\/(png|jpeg|gif);base64,(.+)$/.exec(target);
      if (data) {
        const extension = data[1];
        const media = "media/act-rich-" + id + "." + extension;
        zip.file("word/" + media, Buffer.from(data[2], "base64"));
        relationship.setAttribute("Target", media);
        const override = contentTypes.createElementNS(contentTypes.documentElement.namespaceURI, "Override");
        override.setAttribute("PartName", "/word/" + media);
        override.setAttribute("ContentType", "image/" + extension);
        contentTypes.documentElement.appendChild(override);
      } else {
        relationship.setAttribute("Target", target);
        relationship.setAttribute("TargetMode", "External");
      }
      relationships.documentElement.appendChild(relationship);
      dirty = true;
      const asset = { id, key, embedded: Boolean(data) };
      savedAssets.set(cacheKey, asset);
      return type === "image" ? { ...asset, id: ++drawingId } : asset;
    },
    list(ordered: boolean, depth: number) {
      numberingDirty = true;
      const make = (name: string) => numbering.createElementNS(wordNamespace, "w:" + name);
      const set = (element: Element, name: string, value: string | number) =>
        element.setAttributeNS(wordNamespace, "w:" + name, String(value));
      const abstract = make("abstractNum");
      set(abstract, "abstractNumId", ++abstractId);
      numbering.documentElement.insertBefore(abstract, wordElements(numbering, "num")[0] ?? null);
      const level = abstract.appendChild(make("lvl"));
      set(level, "ilvl", 0);
      for (const [name, value] of [["start", "1"], ["numFmt", ordered ? "decimal" : "bullet"], ["lvlText", ordered ? "%1." : "•"], ["lvlJc", "left"]]) {
        set(level.appendChild(make(name)), "val", value);
      }
      const indent = level.appendChild(make("pPr")).appendChild(make("ind"));
      set(indent, "left", 360 * (Math.min(depth, 8) + 1));
      set(indent, "hanging", 240);
      const num = numbering.documentElement.appendChild(make("num"));
      set(num, "numId", ++numberId);
      set(num.appendChild(make("abstractNumId")), "val", abstractId);
      return String(numberId);
    },
    save() {
      const serializer = new XMLSerializer();
      if (numberingDirty) {
        zip.file(numberingPath, serializer.serializeToString(numbering));
        if (!existingNumbering) {
          let id = "rIdActNumbering";
          while (relationshipIds.has(id)) id += "_";
          const relationship = relationships.createElementNS(packageRelationshipNs, "Relationship");
          relationship.setAttribute("Id", id);
          relationship.setAttribute("Type", relationshipNs + "/numbering");
          relationship.setAttribute("Target", "numbering.xml");
          relationships.documentElement.appendChild(relationship);
          const override = contentTypes.createElementNS(contentTypes.documentElement.namespaceURI, "Override");
          override.setAttribute("PartName", "/" + numberingPath);
          override.setAttribute("ContentType", "application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml");
          contentTypes.documentElement.appendChild(override);
          dirty = true;
        }
      }
      if (!dirty) return;
      zip.file(path, serializer.serializeToString(relationships));
      zip.file("[Content_Types].xml", serializer.serializeToString(contentTypes));
    }
  };
}

function escapeXml(value: string) {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function renderFormattedParagraph(original: Element, html: string, values: Record<string, string>, assets: Awaited<ReturnType<typeof richDocumentAssets>>) {
  const safe = sanitizeLetterTemplateBody(html, true);
  const source = new DOMParser().parseFromString(
    '<body>' + safe.replace(montagePlaceholders, (token, name: string) => values[name] === undefined ? token : escapeXml(values[name])).replace(/&nbsp;/g, "&#160;") + '</body>',
    "application/xml"
  );
  const document = original.ownerDocument;
  const make = (name: string) => document.createElementNS(wordNamespace, "w:" + name);
  const set = (element: Element, name: string, value: string) => element.setAttributeNS(wordNamespace, "w:" + name, value);
  const children = (element: Node) => Array.from(element.childNodes);
  const colorHex = (value = "") => {
    if (/^#[\da-f]{6}$/i.test(value)) return value.slice(1);
    if (/^#[\da-f]{3}$/i.test(value)) return value.slice(1).replace(/./g, "$&$&");
    const rgb = /^rgb\(\s*(\d+),\s*(\d+),\s*(\d+)\s*\)$/i.exec(value);
    return rgb?.slice(1).map((part) => Math.min(255, Number(part)).toString(16).padStart(2, "0")).join("");
  };
  const css = (element: Element) => new Map((element.getAttribute("style") ?? "").split(";").map((item) => {
    const [property, value] = item.split(":");
    return [property.trim(), value?.trim()] as const;
  }));
  const createParagraph = (parent: Element, sourceElement?: Element) => {
    const paragraph = original.cloneNode(false) as Element;
    const originalProperties = wordElements(original, "pPr")[0];
    if (originalProperties) paragraph.appendChild(originalProperties.cloneNode(true));
    if (parent === original.parentNode) parent.insertBefore(paragraph, original);
    else parent.appendChild(paragraph);
    if (sourceElement) {
      const styles = css(sourceElement);
      const align = styles.get("text-align");
      const indent = styles.get("margin-left") || styles.get("padding-left");
      if (align) set(wordProperty(wordProperty(paragraph, "pPr", paragraph.firstChild), "jc"), "val", align === "justify" ? "both" : align);
      if (indent || sourceElement.tagName === "blockquote") {
        const value = parseFloat(indent ?? "24") * (indent?.endsWith("px") ? 15 : indent?.endsWith("em") ? 220 : 20);
        set(wordProperty(wordProperty(paragraph, "pPr", paragraph.firstChild), "ind"), "left", String(Math.round(value)));
      }
    }
    return paragraph;
  };
  const addText = (parent: Element, text: string, style: Record<string, string>) => {
    if (!text) return;
    const run = make("r");
    parent.appendChild(run);
    if (Object.keys(style).length) {
      const properties = wordProperty(run, "rPr");
      for (const [name, value] of Object.entries(style)) {
        const item = wordProperty(properties, name);
        if (name === "rFonts") {
          set(item, "ascii", value);
          set(item, "hAnsi", value);
        } else if (name === "shd") {
          set(item, "val", "clear");
          set(item, "fill", value);
        } else set(item, "val", value);
      }
    }
    const element = make("t");
    run.appendChild(element);
    writeWordRun(element, text);
  };
  const inline = (node: Node, parent: Element, inherited: Record<string, string>) => {
    if (node.nodeType === 3) return addText(parent, node.textContent ?? "", inherited);
    if (node.nodeType !== 1) return;
    const element = node as Element;
    const tag = element.tagName;
    if (tag === "br") return addText(parent, "\n", inherited);
    const style = { ...inherited };
    const styles = css(element);
    const weight = styles.get("font-weight");
    if (/^h[1-6]$/.test(tag)) {
      style.b = "1";
      style.sz = String([36, 30, 26, 24, 22, 22][Number(tag[1]) - 1]);
    }
    if (tag === "b" || tag === "strong" || weight === "bold" || Number(weight) >= 600) style.b = "1";
    if (tag === "i" || tag === "em" || /^(italic|oblique)$/.test(styles.get("font-style") ?? "")) style.i = "1";
    const decoration = styles.get("text-decoration") ?? "";
    if (tag === "u" || decoration.includes("underline")) style.u = "single";
    if (["s", "strike", "del"].includes(tag) || decoration.includes("line-through")) style.strike = "1";
    if (tag === "sub" || tag === "sup") style.vertAlign = tag === "sub" ? "subscript" : "superscript";
    const family = styles.get("font-family") || element.getAttribute("face");
    if (family) style.rFonts = family.split(",")[0].replace(/["']/g, "");
    const size = /^(\d+(?:\.\d+)?)(pt|px|em|rem|%)$/.exec(styles.get("font-size") ?? "");
    if (size) {
      const unit = { pt: 2, px: 1.5, em: 22, rem: 22, "%": 0.22 }[size[2]] ?? 2;
      style.sz = String(Math.min(3276, Math.max(1, Math.round(Number(size[1]) * unit))));
    }
    const ink = colorHex(styles.get("color") || element.getAttribute("color") || "");
    const highlight = colorHex(styles.get("background-color"));
    if (ink) style.color = ink;
    if (highlight) style.shd = highlight;
    let container = parent;
    const href = element.getAttribute("href") ?? "";
    if (tag === "a" && /^(https?:\/\/|mailto:)/i.test(href)) {
      container = make("hyperlink");
      container.setAttributeNS(relationshipNs, "r:id", assets.add("hyperlink", href).key);
      parent.appendChild(container);
      style.u = "single";
      style.color ??= "0563C1";
    }
    const image = element.getAttribute("src") ?? "";
    if (tag === "img" && image) {
      const { id, key, embedded } = assets.add("image", image);
      const width = Math.min(600, Number(element.getAttribute("width")) || 320) * 9525;
      const requestedWidth = Number(element.getAttribute("width")) || 320;
      const requestedHeight = Number(element.getAttribute("height")) || requestedWidth * 0.75;
      const height = Math.min(850 * 9525, Math.round(width * requestedHeight / requestedWidth));
      const alt = escapeXml(element.getAttribute("alt") || "Изображение");
      const drawing = new DOMParser().parseFromString(
        '<w:r xmlns:w="' + wordNamespace + '" xmlns:r="' + relationshipNs +
        '" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"' +
        ' xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">' +
        '<w:drawing><wp:inline><wp:extent cx="' + width + '" cy="' + height + '"/>' +
        '<wp:docPr id="' + (1000 + id) + '" name="' + alt + '" descr="' + alt + '"/>' +
        '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic>' +
        '<pic:nvPicPr><pic:cNvPr id="' + id + '" name="' + alt + '"/><pic:cNvPicPr/></pic:nvPicPr>' +
        '<pic:blipFill><a:blip r:' + (embedded ? "embed" : "link") + '="' + key + '"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>' +
        '<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="' + width + '" cy="' + height + '"/></a:xfrm>' +
        '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>',
        "application/xml"
      );
      parent.appendChild(document.importNode(drawing.documentElement, true));
    }
    for (const child of children(node)) inline(child, container, style);
  };

  const blockTags = /^(p|div|h[1-6]|blockquote|ul|ol|table|hr)$/;
  const blocks = (nodes: Node[], parent: Element, listDepth = 0) => {
    let paragraph: Element | undefined;
    for (const node of nodes) {
      const element = node.nodeType === 1 ? node as Element : undefined;
      const tag = element?.tagName ?? "";
      if (!element || !blockTags.test(tag)) {
        if (node.nodeType === 3 && !node.textContent?.trim() && !paragraph) continue;
        paragraph ??= createParagraph(parent);
        inline(node, paragraph, {});
        continue;
      }
      paragraph = undefined;
      if ((tag === "div" || tag === "blockquote") && children(element).some((child) => child.nodeType === 1 && blockTags.test((child as Element).tagName))) {
        blocks(children(element), parent);
      } else if (tag === "table") {
        const table = make("tbl");
        if (parent === original.parentNode) parent.insertBefore(table, original);
        else parent.appendChild(table);
        const borders = wordProperty(wordProperty(table, "tblPr"), "tblBorders");
        for (const side of ["top", "left", "bottom", "right", "insideH", "insideV"]) {
          set(wordProperty(borders, side), "val", "single");
        }
        for (const htmlRow of Array.from(element.getElementsByTagName("tr"))) {
          const row = table.appendChild(make("tr"));
          for (const htmlCell of children(htmlRow).filter((cell) => /^(td|th)$/.test(cell.nodeName))) {
            const cell = row.appendChild(make("tc"));
            const span = Number((htmlCell as Element).getAttribute("colspan"));
            if (span > 1 && span <= 99) set(wordProperty(wordProperty(cell, "tcPr"), "gridSpan"), "val", String(span));
            blocks(children(htmlCell), cell);
            if (cell.lastChild?.nodeName !== "w:p") createParagraph(cell);
          }
        }
      } else if (tag === "ul" || tag === "ol") {
        const numberId = assets.list(tag === "ol", listDepth);
        for (const item of children(element).filter((child) => child.nodeName === "li")) {
          const listParagraph = createParagraph(parent);
          const numbering = wordProperty(wordProperty(listParagraph, "pPr", listParagraph.firstChild), "numPr");
          set(wordProperty(numbering, "ilvl"), "val", "0");
          set(wordProperty(numbering, "numId"), "val", numberId);
          const contents = children(item);
          for (const child of contents.filter((part) => !/^(ul|ol)$/.test(part.nodeName))) inline(child, listParagraph, {});
          blocks(contents.filter((part) => /^(ul|ol)$/.test(part.nodeName)), parent, listDepth + 1);
        }
      } else {
        const next = createParagraph(parent, element);
        if (tag === "hr") {
          const border = wordProperty(wordProperty(wordProperty(next, "pPr", next.firstChild), "pBdr"), "bottom");
          set(border, "val", "single");
        } else inline(element, next, {});
      }
    }
  };
  const parent = original.parentNode as Element;
  blocks(children(source.documentElement), parent);
  parent.removeChild(original);
}

type EquipmentReturnEntry = Pick<ActWorkbookEntry, "region" | "siteNumber" | "avrNumber" | "returnEquipment">;
type EquipmentReturnBody = Pick<EquipmentReturnSettings, "numberFormat" | "paragraphs" | "formattedParagraphs"> & Partial<Pick<EquipmentReturnSettings, "montageEntries" | "customerSignatureName">>;

export async function buildEquipmentReturnAct(
  entry: EquipmentReturnEntry,
  { numberFormat, paragraphs, formattedParagraphs, montageEntries = [], customerSignatureName = "" }: EquipmentReturnBody,
  previewSections?: Map<string, string>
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
  const assets = await richDocumentAssets(zip);
  editableParagraphs(document).forEach((paragraph, index) => {
    const formatted = formattedParagraphs?.[index];
    if (formatted && previewSections) {
      const marker = "ActSection" + randomUUID();
      previewSections.set(marker, sanitizeLetterTemplateBody(formatted, true)
        .replace(montagePlaceholders, (_, name: string) => escapeXml(representativeValues[name])));
      setWordText(paragraph, marker);
    } else if (formatted) renderFormattedParagraph(paragraph, formatted, representativeValues, assets);
    else updateEditableParagraph(paragraph, paragraphs?.[index], representativeValues);
  });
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
    const equipment = [item.name, item.serial && `SN ${item.serial}`].filter(Boolean).join("\n");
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
  assets.save();
  zip.file("word/document.xml", new XMLSerializer().serializeToString(document));
  return zip.generateAsync({ type: "nodebuffer" });
}

export async function equipmentReturnActToHtml(buffer: Buffer) {
  const { value } = await mammoth.convertToHtml({ buffer }, { ignoreEmptyParagraphs: false });
  const zip = await JSZip.loadAsync(buffer);
  const xml = await zip.file("word/document.xml")?.async("string");
  if (!xml) return sanitizeHtml(value);
  const document = new DOMParser().parseFromString(xml, "application/xml");
  const styled = new Map<string, { content: string; align: string }>();
  const escape = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  for (const paragraph of wordElements(document, "p")) {
    const runs = wordElements(paragraph, "r");
    const justification = wordElements(paragraph, "jc")[0]?.getAttributeNS(wordNamespace, "val");
    const align = justification === "both" ? "justify" : /^(left|center|right)$/.test(justification ?? "") ? justification! : "";
    if (!runs.some((run) => wordElements(run, "rFonts").length || wordElements(run, "u").length ||
      wordElements(run, "color").some((color) => color.getAttributeNS(wordNamespace, "val") !== "000000") ||
      ["sz", "shd"].some((property) => wordElements(run, property).length)) && !align) continue;
    if (["hyperlink", "drawing", "object"].some((tag) => wordElements(paragraph, tag).length)) continue;
    const content = runs.map((run) => {
      const property = (name: string, attribute = "val") => wordElements(run, name)[0]?.getAttributeNS(wordNamespace, attribute);
      const size = Number(property("sz"));
      const family = property("rFonts", "ascii");
      const color = property("color");
      const highlight = property("shd", "fill");
      const decoration = [property("u") && "underline", wordElements(run, "strike").length && "line-through"].filter(Boolean).join(" ");
      const style = [size > 0 && `font-size:${size / 2}pt`, family && `font-family:${family}`,
        color && `color:#${color}`, wordElements(run, "b").length && "font-weight:bold",
        wordElements(run, "i").length && "font-style:italic", decoration && `text-decoration:${decoration}`,
        highlight && `background-color:#${highlight}`].filter(Boolean).join(";");
      const text = Array.from(run.childNodes).map((node) => node.nodeName === "w:br" ? "<br>" :
        node.nodeName === "w:t" ? escape(node.textContent ?? "") : "").join("");
      const formatted = style ? `<span style="${escape(style)}">${text}</span>` : text;
      const vertical = property("vertAlign");
      return vertical === "superscript" ? `<sup>${formatted}</sup>` : vertical === "subscript" ? `<sub>${formatted}</sub>` : formatted;
    }).join("");
    styled.set(wordText(paragraph), { content, align });
  }
  const preview = value.replace(/<(p|li)>([^]*?)<\/\1>/g, (whole, tag: string, html: string) => {
    const parsed = new DOMParser().parseFromString(`<body>${sanitizeHtml(html, { allowedTags: [] }).replace(/&nbsp;/g, "&#160;")}</body>`, "application/xml");
    const replacement = styled.get(parsed.documentElement.textContent?.trim() ?? "");
    return replacement === undefined ? whole : `<${tag}${replacement.align ? ` style="text-align:${replacement.align}"` : ""}>${replacement.content}</${tag}>`;
  });
  return sanitizeLetterTemplateBody(preview, true);
}

export async function validateEquipmentReturnDocx(buffer: Buffer, maxBytes: number) {
  const archive = await fromBufferPromise(buffer, { autoClose: false });
  const names = new Set<string>();
  let expandedBytes = 0;
  try {
    if (archive.entryCount > 1000) throw new Error("Слишком много элементов в DOCX.");
    for await (const entry of archive.eachEntry()) {
      if (names.has(entry.fileName)) throw new Error("Повторяющийся элемент в DOCX.");
      names.add(entry.fileName);
      if (/\/$/.test(entry.fileName)) continue;
      if (expandedBytes + entry.uncompressedSize > maxBytes) throw new Error("Слишком большой DOCX после распаковки.");
      const stream = await archive.openReadStreamPromise(entry);
      for await (const chunk of stream as AsyncIterable<Buffer>) {
        expandedBytes += chunk.length;
        if (expandedBytes > maxBytes) throw new Error("Слишком большой DOCX после распаковки.");
      }
    }
  } finally {
    archive.close();
  }
  if (!names.has("word/document.xml") || !names.has("[Content_Types].xml") || !names.has("_rels/.rels")) {
    throw new Error("Не найдены основные части документа Word.");
  }
  const zip = await JSZip.loadAsync(buffer);
  const manifest = await zip.file("[Content_Types].xml")!.async("string");
  if (!manifest.includes("application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml") ||
      /macroEnabled|vbaProject/i.test(manifest)) {
    throw new Error("Требуется DOCX без макросов.");
  }
  const html = await equipmentReturnActToHtml(buffer);
  if (!html.trim()) throw new Error("Документ Word пуст.");
  return html;
}

export async function replaceReturnDocumentBody(buffer: Buffer, html: string) {
  const safe = sanitizeLetterTemplateBody(html, true);
  if (!safe.trim()) return null;
  const zip = await JSZip.loadAsync(buffer);
  const source = zip.file("word/document.xml");
  if (!source) throw new Error("В файле отсутствует документ Word.");
  const document = new DOMParser().parseFromString(await source.async("string"), "application/xml");
  const body = wordElements(document, "body")[0];
  if (!body) throw new Error("В файле отсутствует текст документа Word.");
  const section = wordElements(body, "sectPr").find((element) => element.parentNode === body);
  for (const child of Array.from(body.childNodes)) {
    if (child !== section) body.removeChild(child);
  }
  const anchor = document.createElementNS(wordNamespace, "w:p");
  body.insertBefore(anchor, section ?? null);
  const assets = await richDocumentAssets(zip);
  renderFormattedParagraph(anchor, safe, {}, assets);
  if (!wordElements(body, "p").length) return null;
  assets.save();
  zip.file("word/document.xml", new XMLSerializer().serializeToString(document));
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}

export async function previewEquipmentReturnEntry(entry: EquipmentReturnEntry, settings: EquipmentReturnBody) {
  const sections = new Map<string, string>();
  const document = await buildEquipmentReturnAct(entry, settings, sections);
  let html = await equipmentReturnActToHtml(document);
  for (const [marker, formatted] of sections) {
    html = html.replace(/<(p|li|h[1-6])\b[^>]*>((?:(?!<\/?(?:p|li|h[1-6])\b)[\s\S])*)<\/\1>/g,
      (whole, tag: string, content: string) => {
        if (!content.includes(marker)) return whole;
        return tag === "li" ? "<li>" + formatted + "</li>" : formatted;
      });
  }
  return sanitizeLetterTemplateBody(html, true);
}

export async function previewEquipmentReturnAct(settings: EquipmentReturnSettings) {
  const montage = settings.montageEntries[0]?.montage;
  return previewEquipmentReturnEntry({
    region: "УФО",
    siteNumber: "4034",
    avrNumber: "856",
    returnEquipment: [
      { name: "Коммутатор", serial: "TEST-001", receivedDate: "2026-11-30", transferActNumber: "4034-856-1", montage },
      { name: "Модуль питания", serial: "TEST-002", receivedDate: "2026-12-01", transferActNumber: "4034-856-2", montage }
    ]
  }, settings);
}
