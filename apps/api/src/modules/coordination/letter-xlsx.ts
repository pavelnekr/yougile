import ExcelJS from "exceljs";

export const actSummaryColumns = [
  "№",
  "№ запроса",
  "ID УС",
  "ФО",
  "Гарантия / ПГСО",
  "Монтаж",
  "Дата проведения АВР (выезд на УС)",
  "Наименование оборудования",
  "SN демонтированного оборудования",
  "Наименование оборудования, предоставленного для замены",
  "S/N предоставленного для замены",
  "Замена не потребовалась"
];

export type ActWorkbookEntry = {
  siteNumber: string;
  avrNumber: string;
  region: string;
  contractor: string;
  workDate: string;
  equipment: Set<string>;
  workRows: string[][];
  returnEquipment: { name: string; serial: string; receivedDate: string; transferActNumber: string; montage?: string }[];
};

function normalizeHeader(value: string): string {
  return value.trim().replace(/\s+/g, " ").toLowerCase();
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

export async function parseActWorkbook(buffer: Buffer): Promise<ActWorkbookEntry[]> {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(new Uint8Array(buffer).buffer);
  const entries = new Map<string, ActWorkbookEntry>();

  for (const sheet of workbook.worksheets) {
    if (sheet.state !== "visible") continue;
    let headers: Map<string, number> | undefined;
    sheet.eachRow((row) => {
      if (!headers) {
        const columns = new Map<string, number>();
        row.eachCell((cell, column) => {
          columns.set(normalizeHeader(cell.text), column);
        });
        if (columns.has("№") && columns.has("id ус")) headers = columns;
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
    });
  }
  return [...entries.values()];
}
