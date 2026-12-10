import { useEffect, useMemo, useState } from "react";
import { ArrowLeft, ArrowDown, ArrowUp, ChevronLeft, ChevronRight, FileSpreadsheet, Filter, FilterX, LoaderCircle, RefreshCw } from "lucide-react";
import { apiFetch } from "./apiClient";
import { R7ColumnFilter } from "./R7ColumnFilter";
import { distinctValues, filterRows, inferKind, sortRows, type ColumnFilter, type TableSort, type WorkRow } from "./r7TableFilters";

type Sheet = {
  name: string;
  columns: string[];
  rows: WorkRow[];
};

type LoadState =
  | { state: "loading" }
  | { state: "error"; message: string }
  | { state: "ready"; sheets: Sheet[] };

const pageSize = 100;

const hiddenColumns = new Set([
  "пм",
  "результат работ",
  "статус актуализирован (заполняет pmo)",
  "статус пнр",
  "значение для условного форматирования",
  "площадка в списке обновления на по тспу 2.0",
  "объем работ по заявке смр",
  "номер этапа (0 - если нужна поддержка рдп)"
]);

function normalizeColumnName(name: string) {
  return name.normalize("NFKC").toLocaleLowerCase("ru").replace(/ё/g, "е")
    .replace(/\s*[‐‑–—−-]\s*/g, " - ").replace(/\s+/g, " ").trim();
}

export default function R7WorksPage({ onBack }: { onBack: () => void }) {
  const [data, setData] = useState<LoadState>({ state: "loading" });
  const [revision, setRevision] = useState(0);
  const [sheetIndex, setSheetIndex] = useState(0);
  const [page, setPage] = useState(0);
  const [filters, setFilters] = useState(new Map<number, ColumnFilter>());
  const [sort, setSort] = useState<TableSort | null>(null);
  const [openColumn, setOpenColumn] = useState<number | null>(null);

  useEffect(() => {
    const controller = new AbortController();

    async function load() {
      try {
        const response = await apiFetch("/api/r7/works", { signal: controller.signal });
        const { sheets, error } = await response.json() as { sheets?: Sheet[]; error?: string };
        if (!response.ok || !sheets) {
          throw new Error(error || "Не удалось загрузить таблицу работ.");
        }
        if (controller.signal.aborted) return;
        setSheetIndex((index) => index < sheets.length ? index : 0);
        setPage(0);
        setData({ state: "ready", sheets });
      } catch (error) {
        if (!controller.signal.aborted) {
          setData({ state: "error", message: error instanceof Error ? error.message : "Не удалось загрузить таблицу работ." });
        }
      }
    }

    void load();
    return () => controller.abort();
  }, [revision]);

  const sheets = data.state === "ready" ? data.sheets : [];
  const sheet = sheets[sheetIndex];
  const visibleColumns = useMemo(() => sheet?.columns
    .map((label, index) => ({ label, index }))
    .filter(({ label }) => !hiddenColumns.has(normalizeColumnName(label))) ?? [], [sheet]);
  const visibleRows = useMemo(() => {
    if (!sheet) return [];
    const rows = filterRows(sheet.rows, filters);
    return sortRows(rows, sort, sort ? inferKind(distinctValues(sheet.rows, sort.column)) : "text");
  }, [sheet, filters, sort]);
  const columnValues = useMemo(() => sheet && openColumn !== null
    ? distinctValues(filterRows(sheet.rows, filters, openColumn), openColumn)
    : [], [sheet, filters, openColumn]);
  const pageCount = Math.ceil(visibleRows.length / pageSize);

  function resetFilters() {
    setFilters(new Map());
    setSort(null);
    setOpenColumn(null);
    setPage(0);
  }

  function reload() {
    resetFilters();
    setData({ state: "loading" });
    setRevision((current) => current + 1);
  }

  return (
    <section className="section-view r7-works-page">
      <div className="section-hero">
        <span className="section-hero-icon"><FileSpreadsheet size={22} /></span>
        <div><h1>Таблица работ (Р7)</h1><p>Данные из рабочей книги Р7-Офис</p></div>
        <button className="text-button" type="button" onClick={onBack}><ArrowLeft size={15} /> Назад</button>
      </div>

      <div className="panel planning-table-panel" aria-busy={data.state === "loading"}>
        <div className="r7-works-toolbar">
          {sheets.length > 0 && (
            <label className="field-label">
              <span>Лист</span>
              <select value={sheetIndex} onChange={(event) => {
                setSheetIndex(Number(event.target.value));
                resetFilters();
              }}>
                {sheets.map((item, index) => <option key={item.name} value={index}>{item.name}</option>)}
              </select>
            </label>
          )}
          <button className="outline-button" type="button" disabled={data.state === "loading"} onClick={reload}>
            <RefreshCw size={14} /> {data.state === "error" ? "Повторить" : "Обновить"}
          </button>
          {(filters.size > 0 || sort) && (
            <button className="outline-button" type="button" onClick={resetFilters}><FilterX size={14} /> Сбросить фильтры и сортировку</button>
          )}
        </div>
        {data.state === "loading" && (
          <div className="planning-table-state" role="status"><LoaderCircle className="template-spinner" size={16} /> Загружаем таблицу из Р7…</div>
        )}
        {data.state === "error" && <div className="sites-message sites-message-error r7-works-status" role="alert">{data.message}</div>}
        {data.state === "ready" && (!sheet || sheet.rows.length === 0) && (
          <div className="planning-table-state">Нет строк с работами.</div>
        )}
        {sheet && sheet.rows.length > 0 && visibleColumns.length === 0 && (
          <div className="planning-table-state">На листе нет столбцов для отображения.</div>
        )}
        {sheet && sheet.rows.length > 0 && visibleColumns.length > 0 && (
          <>
            <div className="planning-table-scroll" role="region" aria-label="Работы на выбранном листе" tabIndex={0}>
              <table className="r7-works-table">
                <thead><tr>{visibleColumns.map(({ label: column, index }) => {
                  const direction = sort?.column === index ? sort.direction : undefined;
                  const SortIcon = direction === "asc" ? ArrowUp : ArrowDown;
                  return (
                    <th key={index} scope="col" aria-sort={direction === "asc" ? "ascending" : direction === "desc" ? "descending" : undefined}>
                      <button
                        className={filters.has(index) ? "r7-filter-trigger r7-filter-trigger-active" : "r7-filter-trigger"}
                        type="button" aria-haspopup="dialog" aria-expanded={openColumn === index}
                        aria-label={`Фильтр столбца «${column}»${filters.has(index) ? ", активен" : ""}`}
                        onClick={() => setOpenColumn(index)}
                      >
                        <span>{column}</span>
                        {direction && <SortIcon size={13} aria-hidden="true" />}
                        <Filter size={14} aria-hidden="true" />
                      </button>
                    </th>
                  );
                })}</tr></thead>
                <tbody>
                  {visibleRows.slice(page * pageSize, (page + 1) * pageSize).map((row) => (
                    <tr key={row.number}>
                      {visibleColumns.map(({ index }) => <td key={index}>{row.cells[index] ?? ""}</td>)}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {!visibleRows.length && <div className="planning-table-state">Нет работ по выбранным фильтрам.</div>}
            <div className="planning-table-footer r7-works-pagination" aria-live="polite">
              <span>
                {visibleRows.length ? `Строки ${page * pageSize + 1}–${Math.min((page + 1) * pageSize, visibleRows.length)} из ${visibleRows.length}` : "Найдено 0 строк"}
                {filters.size > 0 && ` · Всего на листе: ${sheet.rows.length}`}
              </span>
              {pageCount > 1 && (
                <div>
                  <button type="button" aria-label="Предыдущая страница" disabled={page === 0} onClick={() => setPage((current) => current - 1)}><ChevronLeft size={15} /></button>
                  <span>{page + 1} / {pageCount}</span>
                  <button type="button" aria-label="Следующая страница" disabled={page + 1 >= pageCount} onClick={() => setPage((current) => current + 1)}><ChevronRight size={15} /></button>
                </div>
              )}
            </div>
          </>
        )}
      </div>
      {sheet && openColumn !== null && (
        <R7ColumnFilter
          key={openColumn}
          title={sheet.columns[openColumn]}
          values={columnValues}
          inferredKind={inferKind(columnValues)}
          current={filters.get(openColumn)}
          onApply={(filter) => {
            setFilters((previous) => {
              const next = new Map(previous);
              if (filter) next.set(openColumn, filter);
              else next.delete(openColumn);
              return next;
            });
            setPage(0);
            setOpenColumn(null);
          }}
          onSort={(direction) => {
            setSort({ column: openColumn, direction });
            setPage(0);
            setOpenColumn(null);
          }}
          onClose={() => setOpenColumn(null)}
        />
      )}
    </section>
  );
}
