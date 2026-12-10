import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import { ArrowLeft, ArrowRight, ArrowDown, ArrowUp, ChevronLeft, ChevronRight, FileSpreadsheet, Filter, FilterX, LoaderCircle, RefreshCw, Save } from "lucide-react";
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

const pageSize = 500;
const minColumnWidth = 88;
const maxColumnWidth = 1200;
const maxAuditNameLength = 255;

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

const shortColumnLabels = new Map([
  ["день/ночь", "День / ночь"],
  ["время начала/период проведения работ по мск", "Время работ (МСК)"],
  ["результат работ (заполняет pmo)", "Результат работ"],
  ["кластер с (заполняется автоматически)", "Кластер С"]
]);

function normalizeColumnName(name: string) {
  return name.normalize("NFKC").toLocaleLowerCase("ru").replace(/ё/g, "е")
    .replace(/\s*[‐‑–—−-]\s*/g, " - ").replace(/\s+/g, " ").trim();
}

export default function R7WorksPage({ onBack, onOpenAudit, onOpenScenario, canSave }: {
  onBack: () => void;
  onOpenAudit: () => void;
  onOpenScenario: (scenario: "assign" | "remove", importId: string) => void;
  canSave: boolean;
}) {
  const [data, setData] = useState<LoadState>({ state: "loading" });
  const [revision, setRevision] = useState(0);
  const [sheetIndex, setSheetIndex] = useState(0);
  const [page, setPage] = useState(0);
  const [filters, setFilters] = useState(new Map<number, ColumnFilter>());
  const [sort, setSort] = useState<TableSort | null>(null);
  const [openColumn, setOpenColumn] = useState<number | null>(null);
  const [selectedRowNumbers, setSelectedRowNumbers] = useState(() => new Set<number>());
  const [saving, setSaving] = useState(false);
  const [auditName, setAuditName] = useState("");
  const [saveError, setSaveError] = useState("");
  const [saved, setSaved] = useState<{ importId: string; fileName: string; rowCount: number } | null>(null);
  const saveDialogRef = useRef<HTMLDialogElement>(null);
  const [columnWidths, setColumnWidths] = useState(() => new Map<string, number[]>());
  const tableRef = useRef<HTMLTableElement>(null);
  const drag = useRef<{ pointerId: number; startX: number; widths: number[] } | null>(null);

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
  const visibleColumns = useMemo(() => sheet?.columns.flatMap((label, index) => {
    const normalized = normalizeColumnName(label).replace(/\s*\/\s*/g, "/");
    if (hiddenColumns.has(normalized)) return [];
    return [{ label, displayLabel: shortColumnLabels.get(normalized) ?? label, index }];
  }) ?? [], [sheet]);
  const layoutKey = useMemo(() => JSON.stringify([sheet?.name, visibleColumns.map(({ label }) => label)]), [sheet, visibleColumns]);
  const widths = columnWidths.get(layoutKey);
  const visibleRows = useMemo(() => {
    if (!sheet) return [];
    const rows = filterRows(sheet.rows, filters);
    return sortRows(rows, sort, sort ? inferKind(distinctValues(sheet.rows, sort.column)) : "text");
  }, [sheet, filters, sort]);
  const columnValues = useMemo(() => sheet && openColumn !== null
    ? distinctValues(filterRows(sheet.rows, filters, openColumn), openColumn)
    : [], [sheet, filters, openColumn]);
  const pageCount = Math.ceil(visibleRows.length / pageSize);
  const pageRows = useMemo(() => visibleRows.slice(page * pageSize, (page + 1) * pageSize), [visibleRows, page]);
  const selectedOnPage = pageRows.filter((row) => selectedRowNumbers.has(row.number)).length;
  const pageSelected = pageRows.length > 0 && selectedOnPage === pageRows.length;

  const updateSelection = useCallback((rows: WorkRow[], checked: boolean) => {
    setSaveError("");
    setSaved(null);
    setSelectedRowNumbers((previous) => {
      const next = new Set(previous);
      for (const { number } of rows) {
        if (checked) next.add(number);
        else next.delete(number);
      }
      return next;
    });
  }, []);

  const tableBody = useMemo(() => (
    <tbody>
      {pageRows.map((row) => {
        const selected = selectedRowNumbers.has(row.number);
        return (
          <tr key={row.number} className={selected ? "r7-works-row-selected" : undefined}>
            <td className="r7-works-selection-cell">
              <input
                type="checkbox"
                aria-label={`Выбрать строку ${row.number} из XLSX`}
                checked={selected}
                disabled={saving}
                onChange={(event) => updateSelection([row], event.target.checked)}
              />
            </td>
            {visibleColumns.map(({ index }) => <td key={index}>{row.cells[index] ?? ""}</td>)}
          </tr>
        );
      })}
    </tbody>
  ), [pageRows, saving, selectedRowNumbers, updateSelection, visibleColumns]);

  function openSaveDialog() {
    if (!sheet) return;
    const resultColumn = sheet.columns.findIndex((label) =>
      /^результат работ(?:\s*\([^)]*\))?$/.test(normalizeColumnName(label))
    );
    const firstResult = sheet.rows.find((row) =>
      selectedRowNumbers.has(row.number) && row.cells[resultColumn]?.trim()
    );
    const suggestedName = firstResult?.cells[resultColumn]?.replace(/\s+/g, " ").trim() ?? "";
    setAuditName(suggestedName.slice(0, maxAuditNameLength).trimEnd());
    setSaveError("");
    setSaved(null);
    saveDialogRef.current?.showModal();
  }

  async function saveSelection() {
    const fileName = auditName.replace(/\s*\r?\n\s*/g, " ").trim();
    if (!sheet || !canSave || saving || !selectedRowNumbers.size || !fileName) return;
    setSaving(true);
    setSaveError("");
    setSaved(null);
    try {
      const response = await apiFetch("/api/imports/r7", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fileName,
          sheetName: sheet.name,
          columns: sheet.columns,
          rows: sheet.rows.filter(({ number }) => selectedRowNumbers.has(number))
        })
      });
      const result = await response.json() as { importId?: string; fileName?: string; rowCount?: number; error?: string };
      if (!response.ok || !result.importId || !result.fileName || result.rowCount === undefined) {
        throw new Error(result.error ?? "Не удалось сохранить работы в аудит.");
      }
      setSaved({ importId: result.importId, fileName: result.fileName, rowCount: result.rowCount });
      setSelectedRowNumbers(new Set());
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : "Не удалось сохранить работы в аудит.");
    } finally {
      setSaving(false);
    }
  }

  function measureWidths() {
    return Array.from(tableRef.current?.tHead?.rows[0]?.cells ?? [], (cell) => cell.getBoundingClientRect().width);
  }

  function resizeColumn(position: number, startWidths: number[], delta: number) {
    if (startWidths[position] === undefined || (!widths && delta === 0)) return;
    const next = [...startWidths];
    next[position] = Math.max(minColumnWidth, Math.min(maxColumnWidth, Math.round(startWidths[position] + delta)));
    setColumnWidths((previous) => new Map(previous).set(layoutKey, next));
  }

  function beginResize(event: PointerEvent<HTMLSpanElement>) {
    if (event.button !== 0 || drag.current) return;
    const startWidths = widths ?? measureWidths();
    if (!startWidths.length) return;
    event.preventDefault();
    event.currentTarget.focus({ preventScroll: true });
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { pointerId: event.pointerId, startX: event.clientX, widths: startWidths };
  }

  function resetFilters() {
    setFilters(new Map());
    setSort(null);
    setOpenColumn(null);
    setPage(0);
  }

  function reload() {
    resetFilters();
    setSaveError("");
    setSaved(null);
    setSelectedRowNumbers(new Set());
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
              <select value={sheetIndex} disabled={saving} onChange={(event) => {
                setSheetIndex(Number(event.target.value));
                resetFilters();
                setSelectedRowNumbers(new Set());
                setSaveError("");
                setSaved(null);
              }}>
                {sheets.map((item, index) => <option key={item.name} value={index}>{item.name}</option>)}
              </select>
            </label>
          )}
          <button className="outline-button" type="button" disabled={data.state === "loading" || saving} onClick={reload}>
            <RefreshCw size={14} /> {data.state === "error" ? "Повторить" : "Обновить"}
          </button>
          {(filters.size > 0 || sort) && (
            <button className="outline-button" type="button" onClick={resetFilters}><FilterX size={14} /> Сбросить фильтры и сортировку</button>
          )}
          {selectedRowNumbers.size > 0 && (
            <button className="text-button" type="button" disabled={saving} onClick={() => {
              setSelectedRowNumbers(new Set());
              setSaveError("");
            }}>Снять выделение</button>
          )}
          {canSave && selectedRowNumbers.size > 0 && (
            <button className="btn-primary" type="button" aria-haspopup="dialog" disabled={saving} onClick={openSaveDialog}>
              <Save size={15} /> Сохранить работы в Аудит
            </button>
          )}
          {saved && (
            <div className="r7-works-audit-result" role="status">
              <span>«{saved.fileName}» сохранено. Строк: {saved.rowCount}.</span>
              <button className="text-button" type="button" onClick={onOpenAudit}>Открыть аудит <ArrowRight size={14} /></button>
            </div>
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
              <table
                className={widths ? "r7-works-table r7-works-table-sized" : "r7-works-table"}
                ref={tableRef}
                style={widths ? { width: widths.reduce((total, width) => total + width, 0) } : undefined}
              >
                {widths && (
                  <colgroup>
                    {widths.map((width, position) => <col key={position} style={{ width }} />)}
                  </colgroup>
                )}
                <thead><tr>
                  <th className="r7-works-selection-cell" scope="col">
                    <input
                      ref={(input) => {
                        if (input) input.indeterminate = selectedOnPage > 0 && !pageSelected;
                      }}
                      type="checkbox"
                      aria-label="Выбрать все строки на текущей странице"
                      title="Выбрать все строки на текущей странице"
                      checked={pageSelected}
                      disabled={!pageRows.length || saving}
                      onChange={(event) => updateSelection(pageRows, event.target.checked)}
                    />
                  </th>
                  {visibleColumns.map(({ label: column, displayLabel, index }, position) => {
                    const direction = sort?.column === index ? sort.direction : undefined;
                    const SortIcon = direction === "asc" ? ArrowUp : ArrowDown;
                    return (
                      <th key={index} scope="col" aria-sort={direction === "asc" ? "ascending" : direction === "desc" ? "descending" : undefined}>
                        <button
                          className={filters.has(index) ? "r7-filter-trigger r7-filter-trigger-active" : "r7-filter-trigger"}
                          type="button" aria-haspopup="dialog" aria-expanded={openColumn === index}
                          aria-label={`Фильтр столбца «${column}»${filters.has(index) ? ", активен" : ""}`}
                          title={column}
                          onClick={() => setOpenColumn(index)}
                        >
                          <span className="r7-filter-label">{displayLabel}</span>
                          <span className="r7-filter-icons" aria-hidden="true">
                            {direction && <SortIcon size={12} />}
                            <Filter size={14} />
                          </span>
                        </button>
                        <span
                          className="r7-column-resize"
                          role="separator"
                          tabIndex={0}
                          aria-orientation="vertical"
                          aria-label={`Ширина столбца «${column}»`}
                          aria-valuemin={minColumnWidth}
                          aria-valuemax={maxColumnWidth}
                          aria-valuenow={widths ? Math.round(widths[position + 1]) : undefined}
                          title="Перетащите границу, чтобы изменить ширину"
                          onPointerDown={beginResize}
                          onPointerMove={(event) => {
                            const active = drag.current;
                            if (active?.pointerId === event.pointerId) {
                              resizeColumn(position + 1, active.widths, event.clientX - active.startX);
                            }
                          }}
                          onLostPointerCapture={(event) => {
                            if (drag.current?.pointerId === event.pointerId) drag.current = null;
                          }}
                          onKeyDown={(event) => {
                            if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
                            event.preventDefault();
                            resizeColumn(position + 1, widths ?? measureWidths(), event.key === "ArrowLeft" ? -16 : 16);
                          }}
                        />
                      </th>
                    );
                  })}
                </tr></thead>
                {tableBody}
              </table>
            </div>
            {!visibleRows.length && <div className="planning-table-state">Нет работ по выбранным фильтрам.</div>}
            <div className="planning-table-footer r7-works-pagination" aria-live="polite">
              <span>
                {visibleRows.length ? `Строки ${page * pageSize + 1}–${Math.min((page + 1) * pageSize, visibleRows.length)} из ${visibleRows.length}` : "Найдено 0 строк"}
                {filters.size > 0 && ` · Всего на листе: ${sheet.rows.length}`}
                {selectedRowNumbers.size > 0 && ` · Выбрано на листе: ${selectedRowNumbers.size}`}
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
      <dialog ref={saveDialogRef} className="r7-audit-dialog" aria-labelledby="r7-audit-title" onCancel={(event) => {
        if (saving) event.preventDefault();
      }}>
        {saved ? (
          <div className="r7-audit-next">
            <h2 id="r7-audit-title">Выборка сохранена</h2>
            <p>«{saved.fileName}»</p>
            <div className="r7-audit-scenarios">
              <button className="outline-button" type="button" autoFocus onClick={() => onOpenScenario("assign", saved.importId)}>
                Назначить инженеров <ArrowRight size={14} />
              </button>
              <button className="outline-button" type="button" onClick={() => onOpenScenario("remove", saved.importId)}>
                Снять инженеров <ArrowRight size={14} />
              </button>
            </div>
            <div className="modal-actions r7-audit-footer">
              <button className="text-button" type="button" onClick={() => saveDialogRef.current?.close()}>Готово</button>
            </div>
          </div>
        ) : (
          <form onSubmit={(event) => {
            event.preventDefault();
            void saveSelection();
          }}>
            <h2 id="r7-audit-title">Сохранить в аудит</h2>
            <label className="field-label">
              <span>Название выборки</span>
              <textarea
                required
                rows={2}
                maxLength={maxAuditNameLength}
                value={auditName}
                disabled={saving}
                placeholder="Например, Ночные работы · 10 декабря"
                onChange={(event) => { setAuditName(event.target.value); setSaveError(""); }}
                onKeyDown={(event) => {
                  if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
                  event.preventDefault();
                  event.currentTarget.form?.requestSubmit();
                }}
              />
            </label>
            {saveError && <div className="assignment-error" role="alert">{saveError}</div>}
            <div className="modal-actions r7-audit-footer">
              <button className="outline-button" type="button" disabled={saving} onClick={() => saveDialogRef.current?.close()}>Отмена</button>
              <button className="btn-primary" type="submit" disabled={saving || !auditName.trim()}>
                {saving && <LoaderCircle size={13} className="template-spinner" />}
                {saving ? "Сохраняем…" : "Сохранить"}
              </button>
            </div>
          </form>
        )}
      </dialog>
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
