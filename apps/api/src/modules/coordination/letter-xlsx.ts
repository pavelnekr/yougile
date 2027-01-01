import ExcelJS from "exceljs";

export const actCoverageColumn = "Гарантия / ПГСО";
const classification = "Классификация оборудования";
const transferStatus = "Статус передачи оборуд-я в ДЦОА";
const equipmentTypeColumn = "Тип оборудования";
const primaryActSheet = "2026 г";
const defectiveEquipmentSheet = "получ-е для авр неиспр зип";
const defectiveSerialColumn = "s/n неисправного предоставленного для замены";

const equipmentColumns = [
  "Наименование оборудования",
  "SN демонтированного оборудования",
  "Наименование оборудования, предоставленного для замены",
  "S/N предоставленного для замены"
];

export const actSummaryColumns = [
  "№",
  "№ запроса",
  "ID УС",
  "ФО",
  actCoverageColumn,
  "Монтаж",
  "Дата проведения АВР (выезд на УС)",
  ...equipmentColumns,
  "Замена не потребовалась",
  equipmentTypeColumn
];

export type ActWorkbookEntry = {
  siteNumber: string;
  avrNumber: string;
  region: string;
  contractor: string;
  workDate: string;
  equipment: Set<string>;
  workRows: string[][];
  vbrRows?: string[][];
  returnEquipment: { name: string; serial: string; receivedDate: string; transferActNumber: string; montage?: string }[];
  defectiveEquipment?: { name: string; serial: string }[];
};

function normalizeHeader(value: string): string {
  return value.trim().replace(/\s+/g, " ").toLowerCase();
}

const equipmentIndexes = equipmentColumns.map((column) => actSummaryColumns.indexOf(column));

export function vbrMontageError(entries: Pick<ActWorkbookEntry, "avrNumber" | "workRows">[]): string | undefined {
  if (new Set(entries.map(entry => entry.avrNumber)).size < 2) return;
  const index = actSummaryColumns.indexOf("Монтаж");
  const groups = new Map<string, Set<string>>();
  for (const { avrNumber, workRows } of entries) {
    for (const row of workRows) {
      const montage = normalizeHeader(row[index] ?? "");
      const numbers = groups.get(montage) ?? new Set<string>();
      numbers.add(avrNumber);
      groups.set(montage, numbers);
    }
  }
  if (groups.size === 1 && !groups.has("")) return;
  const details = Array.from(groups, ([name, numbers]) =>
    (name ? "«" + name + "»" : "Не заполнено") + " — АВР № " + [...numbers].join(", ")
  );
  return "ВБР не сохранены. Во всех строках выбранных АВР столбец «Монтаж» должен быть заполнен одинаково. " + details.join(". ");
}
const replacementIndex = actSummaryColumns.indexOf("Замена не потребовалась");
const equipmentTypeIndex = actSummaryColumns.indexOf(equipmentTypeColumn);

function equipmentCells(row: string[]): string[] {
  return equipmentIndexes.map((index) => row[index] ?? "");
}

function replacementNotNeeded(row: string[]): boolean {
  return normalizeHeader(row[replacementIndex] ?? "") === "замена не потребовалась";
}

export function actReplacementStatus(rows: string[][]) {
  const withoutReplacement = rows.filter((row) =>
    normalizeHeader(row[replacementIndex] ?? "").includes("замена не потребовалась")
  ).length;
  if (withoutReplacement === 0) return "full";
  return withoutReplacement === rows.length ? "none" : "partial";
}

export function readDefectiveEquipmentWithoutReplacement(entry: Pick<ActWorkbookEntry, "workRows" | "defectiveEquipment">) {
  const equipment = entry.defectiveEquipment ?? [];
  return equipment.length && actReplacementStatus(entry.workRows) === "none" ? equipment : [];
}

function deduplicateEquipmentRows(rows: string[][], summary = false): string[][] {
  const entries = rows.map((row) => ({ row, cells: equipmentCells(row) }));
  const replaced = new Set(entries
    .filter(({ row, cells: [, serial, replacement, replacementSerial] }) =>
      !replacementNotNeeded(row) && serial && (replacement || replacementSerial))
    .map(({ cells: [name, serial] }) => JSON.stringify([normalizeHeader(name), normalizeHeader(serial)])));
  const seen = new Set<string>();

  return entries.filter(({ row, cells }) => {
    if (replacementNotNeeded(row)) return true;
    const [name, serial, replacement, replacementSerial] = cells;
    if (serial && !replacement && !replacementSerial &&
        replaced.has(JSON.stringify([normalizeHeader(name), normalizeHeader(serial)]))) return false;

    // Rows without serial numbers may describe separate units of the same model.
    if (!serial && !replacementSerial) return true;
    const key = JSON.stringify((summary ? row : cells).map(normalizeHeader));
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).map(({ row }) => row);
}

export function readActSummaryRows(entry: Pick<ActWorkbookEntry, "workRows">): string[][] {
  return deduplicateEquipmentRows(entry.workRows, true);
}

export function readActLetterRows(entry: Pick<ActWorkbookEntry, "workRows" | "defectiveEquipment" | "workDate">) {
  const coverageIndex = actSummaryColumns.indexOf(actCoverageColumn);
  const equipmentIndex = actSummaryColumns.indexOf("Наименование оборудования");
  const rows = entry.workRows.filter((row) => !replacementNotNeeded(row));
  const types = new Set(rows.map((row) => normalizeHeader(row[coverageIndex] ?? "")));
  const hasWarranty = types.has("гарантия");
  const hasPgso = types.has("пгсо");
  const valid = types.size > 0 && [...types].every((type) => type === "гарантия" || type === "пгсо");
  return {
    rowCount: rows.length,
    hasPowerSupplyReplacement: rows.some((row) =>
      /^(?:бп|блок(?:и)? питания(?: \(бп\))?)$/.test(normalizeHeader(row[equipmentTypeIndex] ?? ""))),
    coverage: valid ? (hasWarranty && hasPgso ? "mixed" as const : hasWarranty ? "warranty" as const : "pgso" as const) : undefined,
    equipment: [...new Set(rows.map((row) => row[equipmentIndex]).filter(Boolean))],
    equipmentRows: deduplicateEquipmentRows(rows).map(equipmentCells).filter((cells) => cells.some(Boolean)),
    defectiveEquipment: entry.defectiveEquipment ?? [],
    workDate: formatActDate(entry.workDate)
  };
}

function cellValue(cell: ExcelJS.Cell) {
  const value = cell.value;
  return value && typeof value === "object" && "result" in value ? value.result : value;
}

function cellText(cell: ExcelJS.Cell): string {
  const content = cellValue(cell);
  if (typeof content === "number" && Number.isInteger(content) && content >= 0 && /^0+$/.test(cell.numFmt ?? "")) {
    return String(content).padStart(cell.numFmt.length, "0");
  }
  return cell.text.trim();
}

function cellDate(cell: ExcelJS.Cell | undefined): string {
  if (!cell) return "";
  const value = cellValue(cell);
  if (value instanceof Date && Number.isFinite(value.getTime())) return value.toISOString().slice(0, 10);
  return cellText(cell);
}

function formatActDate(value: string): string {
  const iso = value.replace(/^(\d{1,2})\.(\d{1,2})\.(\d{4})(?:\s*г\.?)?$/i,
    (_match, day: string, month: string, year: string) => `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return "";
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== iso) return "";
  return iso.replace(/^(\d{4})-(\d{2})-(\d{2})$/, "$3.$2.$1");
}

function readHeaders(row: ExcelJS.Row) {
  const columns = new Map<string, number>();
  row.eachCell((cell, column) => columns.set(normalizeHeader(cell.text), column));
  return columns;
}

function addDefectiveEquipment(sheet: ExcelJS.Worksheet, entries: Map<string, ActWorkbookEntry>) {
  const byNumber = new Map<string, ActWorkbookEntry | null>();
  for (const entry of entries.values()) {
    byNumber.set(entry.avrNumber, byNumber.has(entry.avrNumber) ? null : entry);
  }
  let headers: { avr: number; name: number; serial: number; site?: number } | undefined;
  sheet.eachRow((row) => {
    if (!headers) {
      const columns = readHeaders(row);
      const avr = columns.get("№ авр") ?? columns.get("№");
      const name = columns.get("наименование оборудования");
      const serial = columns.get(defectiveSerialColumn);
      if (avr && name && serial) headers = { avr, name, serial, site: columns.get("id ус") };
      return;
    }

    const avr = cellText(row.getCell(headers.avr));
    const site = headers.site ? cellText(row.getCell(headers.site)) : "";
    const entry = site ? entries.get(JSON.stringify([site, avr])) : byNumber.get(avr);
    if (!entry) return;
    const name = cellText(row.getCell(headers.name));
    const serial = cellText(row.getCell(headers.serial));
    if (!name || !serial) return;
    (entry.defectiveEquipment ??= []).push({ name, serial });
  });
}

export async function parseActWorkbook(buffer: Buffer, forVbr = false): Promise<ActWorkbookEntry[]> {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(new Uint8Array(buffer).buffer);
  const entries = new Map<string, ActWorkbookEntry>();

  const defectiveSheet = workbook.worksheets.find((sheet) => normalizeHeader(sheet.name) === defectiveEquipmentSheet);
  const mainSheet = workbook.worksheets.find((sheet) => normalizeHeader(sheet.name) === primaryActSheet);
  const mainCandidates = mainSheet ? [mainSheet] : workbook.worksheets.filter((sheet) => sheet !== defectiveSheet && sheet.state === "visible");
  for (const sheet of mainCandidates) {
    let headers: Map<string, number> | undefined;
    sheet.eachRow((row) => {
      if (!headers) {
        const columns = readHeaders(row);
        if (columns.has("№") && columns.has("id ус")) {
          if (forVbr && [classification, transferStatus].some((name) => !columns.has(normalizeHeader(name)))) {
            throw new VbrColumnsError();
          }
          headers = columns;
        }
        return;
      }

      const readCell = (name: string) => {
        const column = headers?.get(name);
        return column === undefined ? undefined : row.getCell(column);
      };
      const read = (name: string) => {
        const cell = readCell(name);
        return cell ? cellText(cell) : "";
      };

      const siteNumber = read("id ус");
      const avrNumber = read("№");
      if (!/^\d{1,64}$/.test(siteNumber) || !/^\d{1,64}$/.test(avrNumber)) return;
      const key = JSON.stringify([siteNumber, avrNumber]);
      let entry = entries.get(key);
      if (!entry) {
        entry = { siteNumber, avrNumber, region: "", contractor: "", workDate: "", equipment: new Set(), workRows: [], returnEquipment: [] };
        entries.set(key, entry);
      }
      entry.region ||= read("фо");
      entry.contractor ||= read("подрядная организация") || read("подрядчик");
      const workDate = cellDate(readCell("дата проведения авр (выезд на ус)"));
      entry.workDate ||= workDate;
      const equipment = read("наименование оборудования");
      if (equipment) entry.equipment.add(equipment);
      if (normalizeHeader(read("замена не потребовалась")) === "замена не потребовалась") {
        entry.returnEquipment.push({
          name: read("наименование оборудования, предоставленного для замены"),
          serial: read("s/n предоставленного для замены"),
          receivedDate: cellDate(readCell("дата получения зип (по факту)")),
          transferActNumber: read("№ акта приема-передачи оборудования"),
          montage: read("монтаж")
        });
      }
      entry.workRows.push(actSummaryColumns.map((column) => {
        const header = normalizeHeader(column);
        return header === "дата проведения авр (выезд на ус)"
          ? workDate.replace(/^(\d{4})-(\d{2})-(\d{2})$/, "$3.$2.$1")
          : read(header);
      }));
      if (forVbr) {
        const kind = read(normalizeHeader(classification));
        const status = read(normalizeHeader(transferStatus));
        if (["прочее", "основное оборудование"].includes(normalizeHeader(kind)) &&
            normalizeHeader(status) === "передача не требуется") {
          const actDate = cellDate(readCell("дата акта приема-передачи оборудования") ?? readCell("дата акта приёма-передачи оборудования"));
          (entry.vbrRows ??= []).push([...entry.workRows[entry.workRows.length - 1], kind, status,
            formatActDate(actDate), read("причина замены"), read("оператор"), read("город"), read("адрес")]);
        }
      }
    });
    if (headers) break;
  }
  if (defectiveSheet && entries.size) addDefectiveEquipment(defectiveSheet, entries);
  return [...entries.values()];
}

export const vbrColumns = [...actSummaryColumns, classification, transferStatus, "Дата акта приема-передачи оборудования", "Причина замены", "Оператор", "Город", "Адрес"];
export class VbrColumnsError extends Error {
  constructor() { super(`Для ВБР нужны столбцы «${classification}» и «${transferStatus}».`); }
}
