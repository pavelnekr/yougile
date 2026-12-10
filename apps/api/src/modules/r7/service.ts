import ExcelJS from "exceljs";
import { config } from "../../config.js";

export const r7TokenSettingKey = "portal-config:r7-token";
const r7Origin = "https://r7.dcoa.ru";
const worksLinkEndpoint = new URL("/api/2.0/files/file/29/presigneduri", r7Origin);
const worksHeaderRow = 2;

export class R7DownloadError extends Error {
  constructor(public readonly status: number) {
    super("R7 request failed");
  }
}

async function readWorkbook(response: Response) {
  if (!response.body) throw new Error("Empty R7 response");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > config.UPLOAD_MAX_BYTES) {
        await reader.cancel();
        throw new Error("R7 workbook exceeds size limit");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(bytes.buffer);
  return workbook;
}

function getCellText(cell: ExcelJS.Cell): string {
  const value = cell.type === ExcelJS.ValueType.Formula ? cell.result : cell.value;
  if (!(value instanceof Date) || !Number.isFinite(value.getTime())) return cell.text;

  // Excel stores calendar values without a time zone. ExcelJS decodes them in UTC.
  const format = (cell.numFmt ?? "").replace(/"[^"]*"|\\.|\[(?![hms]+\])[^\]]*\]/gi, "").toLowerCase();
  const hasDate = /[dy]|m{3}/.test(format);
  const hasTime = /[hs]|m+:m+/.test(format);
  const iso = value.toISOString();
  const [year, month, day] = iso.slice(0, 10).split("-");
  const date = `${day}.${month}.${year}`;
  const time = iso.slice(11, /s/.test(format) ? 19 : 16);
  if (hasTime) return hasDate ? `${date} ${time}` : time;
  if (!hasDate && iso.slice(11, 19) !== "00:00:00") return `${date} ${iso.slice(11, 19)}`;
  return date;
}

export async function loadR7Works(token: string) {
  const headers = { Authorization: token, Accept: "application/json" };
  const signal = AbortSignal.timeout(30_000);
  const linkResponse = await fetch(worksLinkEndpoint, { headers, signal, redirect: "error" });
  if (!linkResponse.ok) throw new R7DownloadError(linkResponse.status);
  const { response: link } = await linkResponse.json() as { response?: unknown };
  if (typeof link !== "string" || !link.trim()) throw new Error("Missing R7 download link");
  const url = new URL(link, r7Origin);
  if (url.origin !== r7Origin || url.username || url.password) {
    throw new Error("Unexpected R7 download origin");
  }
  const download = await fetch(url, { headers, signal, redirect: "error" });
  if (!download.ok) throw new R7DownloadError(download.status);

  const workbook = await readWorkbook(download);
  return workbook.worksheets.map((sheet) => {
    const rows: { number: number; cells: string[] }[] = [];
    let header: string[] = [];
    let columnCount = 0;
    sheet.eachRow((row) => {
      if (row.number < worksHeaderRow) return;
      const cells: string[] = [];
      row.eachCell((cell, column) => {
        if (cell.type === ExcelJS.ValueType.Merge) return;
        const text = getCellText(cell);
        if (text.trim()) cells[column - 1] = text;
      });
      if (!cells.length) return;
      columnCount = Math.max(columnCount, cells.length);
      if (row.number === worksHeaderRow) {
        header = cells;
      } else {
        rows.push({ number: row.number, cells: Array.from(cells, (cell) => cell ?? "") });
      }
    });
    const columns = Array.from({ length: columnCount }, (_, index) => header[index]?.trim() || `Столбец ${index + 1}`);
    return { name: sheet.name, columns, rows };
  });
}
