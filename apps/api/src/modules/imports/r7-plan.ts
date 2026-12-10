import { z } from "zod";
import { maxSitesPerOperation } from "../assignments/service.js";
import { findColumn, type ParsedPlan } from "./xlsx.js";

export const r7SelectionSchema = z.object({
  fileName: z.string().trim().min(1, "Введите название выборки.").max(255, "Название не должно превышать 255 символов."),
  sheetName: z.string().trim().min(1).max(255),
  columns: z.array(z.string().max(32_767)).min(1).max(16_384),
  rows: z.array(z.object({
    number: z.number().int().min(3).max(1_048_576),
    cells: z.array(z.string().max(32_767)).max(16_384)
  })).min(1).max(maxSitesPerOperation, `Можно сохранить до ${maxSitesPerOperation} строк за раз.`)
    .refine((rows) => new Set(rows.map((row) => row.number)).size === rows.length, "В выборке есть повторяющиеся строки.")
}).refine(({ columns, rows }) => rows.every((row) => row.cells.length <= columns.length), "Данные строк не соответствуют столбцам листа.");

export function parseR7Selection({ sheetName, columns, rows }: z.infer<typeof r7SelectionSchema>): ParsedPlan | null {
  const site = findColumn(columns, ["УС", "id_site", "site_id", "номер площадки", "код площадки"]);
  if (site < 0) return null;
  const engineer = findColumn(columns, ["Исполнитель", "user", "engineer", "инженер", "ответственный"]);
  const address = findColumn(columns, ["Оператор, адрес", "address", "адрес", "площадка"]);
  const date = findColumn(columns, ["Дата", "data"]);
  const time = findColumn(columns, ["Время начала/период проведения работ по МСК", "time", "время"]);
  const day = findColumn(columns, ["День/ночь", "day"]);
  const cluster = findColumn(columns, ["Кластер С (заполняется автоматически)", "klaster", "кластер"]);

  return {
    sheetName,
    rows: rows.map(({ number, cells }) => {
      const value = (index: number) => cells[index]?.trim() ?? "";
      return {
        rowNumber: number,
        siteId: value(site) || null,
        address: value(address) || null,
        engineerName: value(engineer) || null,
        rawData: {
          ...Object.fromEntries(columns.map((column, index) => [column, cells[index] ?? ""])),
          data: value(date),
          time: value(time),
          day: value(day),
          klaster: value(cluster)
        }
      };
    }).sort((a, b) => a.rowNumber - b.rowNumber)
  };
}
