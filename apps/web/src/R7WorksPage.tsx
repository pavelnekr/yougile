import { useEffect, useState } from "react";
import { ArrowLeft, ChevronLeft, ChevronRight, FileSpreadsheet, LoaderCircle, RefreshCw } from "lucide-react";
import { apiFetch } from "./apiClient";

type Sheet = {
  name: string;
  columns: string[];
  rows: { number: number; cells: string[] }[];
};

type LoadState =
  | { state: "loading" }
  | { state: "error"; message: string }
  | { state: "ready"; sheets: Sheet[] };

const pageSize = 100;

export default function R7WorksPage({ onBack }: { onBack: () => void }) {
  const [data, setData] = useState<LoadState>({ state: "loading" });
  const [revision, setRevision] = useState(0);
  const [sheetIndex, setSheetIndex] = useState(0);
  const [page, setPage] = useState(0);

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
  const pageCount = Math.ceil((sheet?.rows.length ?? 0) / pageSize);

  function reload() {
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
                setPage(0);
              }}>
                {sheets.map((item, index) => <option key={item.name} value={index}>{item.name}</option>)}
              </select>
            </label>
          )}
          <button className="outline-button" type="button" disabled={data.state === "loading"} onClick={reload}>
            <RefreshCw size={14} /> {data.state === "error" ? "Повторить" : "Обновить"}
          </button>
        </div>
        {data.state === "loading" && (
          <div className="planning-table-state" role="status"><LoaderCircle className="template-spinner" size={16} /> Загружаем таблицу из Р7…</div>
        )}
        {data.state === "error" && <div className="sites-message sites-message-error r7-works-status" role="alert">{data.message}</div>}
        {data.state === "ready" && (!sheet || sheet.rows.length === 0) && (
          <div className="planning-table-state">Нет строк с работами.</div>
        )}
        {sheet && sheet.rows.length > 0 && (
          <>
            <div className="planning-table-scroll" role="region" aria-label="Работы на выбранном листе" tabIndex={0}>
              <table className="r7-works-table">
                <thead><tr>{sheet.columns.map((column, index) => <th key={index} scope="col">{column}</th>)}</tr></thead>
                <tbody>
                  {sheet.rows.slice(page * pageSize, (page + 1) * pageSize).map((row) => (
                    <tr key={row.number}>
                      {sheet.columns.map((_, index) => <td key={index}>{row.cells[index] ?? ""}</td>)}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="planning-table-footer r7-works-pagination">
              <span>Строки {page * pageSize + 1}–{Math.min((page + 1) * pageSize, sheet.rows.length)} из {sheet.rows.length}</span>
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
    </section>
  );
}
