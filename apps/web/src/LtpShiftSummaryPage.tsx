import { useEffect, useState, type FormEvent } from "react";
import { Activity, ArrowLeft, CalendarRange, ChevronLeft, ChevronRight, Download, ListFilter, RadioTower, ShieldCheck, Table2 } from "lucide-react";
import { apiFetch } from "./apiClient.js";
import LtpShiftMetricDetails, { shiftMetricSources, type ShiftMetricSelection } from "./LtpShiftMetricDetails.js";

const columns = [
  ["date", "Дата смены"],
  ["shift_num", "Смена"],
  ["fio", "Старший"],
  ["tap_all", "ТАП: всего"],
  ["tap_influence", "ТАП: влияние"],
  ["tap_control", "ТАП: контроль"],
  ["szr_all", "СЗР: событий"],
  ["szr_compl", "СЗР: отработано"],
  ["szr_not_compl", "СЗР: не отработано"],
  ["asbi_all", "АСБИ: всего"],
  ["asbi_p1", "АСБИ: P1"],
  ["asbi_p2", "АСБИ: P2"],
  ["asbi_drop_traffic_all", "АСБИ: всего (снижение трафика)"],
  ["asbi_drop_traffic_compl", "АСБИ: отработано (снижение трафика)"],
  ["asbi_not_compl_p1_p2", "АСБИ: Незакрытые P1 и P2"],
  ["naumen_long_tt", "Naumen: длительные ТТ"],
  ["events", "Опер. События"],
  ["politics", "Политики"],
  ["bz", "БЗ"],
  ["errors", "Вопросы / ошибки"]
] as const;

type Summary = {
  rows: Record<(typeof columns)[number][0], string | null>[];
  hasNextPage: boolean;
};

const defaultFilters = { from: "", to: "", shift: "", supervisor: "", order: "newest" };
const views = [
  { title: "Обзор", icon: Activity, indexes: [3, 6, 9, 15, 16, 19] },
  { title: "ТАП", icon: RadioTower, indexes: [3, 4, 5] },
  { title: "СЗР", icon: ShieldCheck, indexes: [6, 7, 8] },
  { title: "АСБИ", icon: Activity, indexes: [9, 10, 11, 12, 13, 14] },
  { title: "Оперативная работа", icon: CalendarRange, indexes: [15, 16, 17, 18, 19] },
  { title: "Все столбцы", icon: Table2, indexes: columns.slice(3).map((_, index) => index + 3) }
] as const;

function formatDate(value: string | null) {
  return value ? value.split("-").reverse().join(".") : "—";
}

function displayCell(row: Summary["rows"][number], key: (typeof columns)[number][0]) {
  return key === "date" ? formatDate(row.date) : row[key] || "—";
}

export default function LtpShiftSummaryPage({ onBack }: { onBack: () => void }) {
  const [draft, setDraft] = useState(defaultFilters);
  const [request, setRequest] = useState({ filters: defaultFilters, page: 1 });
  const [summary, setSummary] = useState<Summary | null>(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [selectedMetric, setSelectedMetric] = useState<ShiftMetricSelection | null>(null);
  const [view, setView] = useState<(typeof views)[number]>(views[0]);
  const { filters, page } = request;
  const filtered = Boolean(filters.from || filters.to || filters.shift || filters.supervisor);
  const visibleColumns = [...columns.slice(0, 3), ...view.indexes.map((index) => columns[index])];
  const rows = summary?.rows ?? [];
  const firstDate = rows[filters.order === "oldest" ? 0 : rows.length - 1]?.date;
  const lastDate = rows[filters.order === "oldest" ? rows.length - 1 : 0]?.date;

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const params = new URLSearchParams({ page: String(request.page) });
        for (const [key, value] of Object.entries(request.filters)) {
          if (value) params.set(key, value);
        }
        const response = await apiFetch(`/api/ltp/shift-summary?${params}`, { signal: controller.signal });
        const body = await response.json();
        if (!response.ok) throw new Error(body?.error);
        if (!controller.signal.aborted) setSummary(body);
      } catch {
        if (!controller.signal.aborted) setError("Не удалось загрузить сводный отчет по смене.");
      }
    }
    void load();
    return () => controller.abort();
  }, [request]);

  function loadPage(next: number, nextFilters = filters) {
    setSummary(null);
    setError("");
    setRequest({ filters: nextFilters, page: next });
  }

  function applyFilters(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    loadPage(1, { ...draft, supervisor: draft.supervisor.trim() });
  }

  function resetFilters() {
    setDraft(defaultFilters);
    loadPage(1, defaultFilters);
  }

  async function saveReport() {
    if (saving || !rows.length) return;
    setSaving(true);
    setSaveError("");
    try {
      const { default: ExcelJS } = await import("exceljs");
      const workbook = new ExcelJS.Workbook();
      const worksheet = workbook.addWorksheet(view.title, { views: [{ state: "frozen", ySplit: 1 }] });
      worksheet.columns = visibleColumns.map(([key, title]) => ({
        header: title,
        width: Math.min(44, Math.max(14, title.length + 3, ...rows.map((row) => displayCell(row, key).length + 2)))
      }));
      worksheet.addRows(rows.map((row) => visibleColumns.map(([key]) => displayCell(row, key))));
      worksheet.columns.forEach((column) => { column.alignment = { vertical: "top", wrapText: true }; });
      const header = worksheet.getRow(1);
      header.height = 32;
      header.font = { bold: true, color: { argb: "FFFFFFFF" } };
      header.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF173E3D" } };

      const bytes = await workbook.xlsx.writeBuffer();
      const file = new Blob([new Uint8Array(bytes)], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
      const url = URL.createObjectURL(file);
      try {
        const link = document.createElement("a");
        link.href = url;
        link.download = `Сводный отчёт 1ЛТП — ${view.title} — стр. ${page}.xlsx`;
        link.click();
      } finally {
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
    } catch {
      setSaveError("Не удалось сохранить отчёт. Попробуйте ещё раз.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="section-view ltp-summary-page">
      <div className="eyebrow"><span className="eyebrow-line" /> 1ЛТП</div>
      <div className="section-hero">
        <span className="section-hero-icon" aria-hidden="true"><Activity size={22} /></span>
        <div><h1>Сводный отчет по смене</h1></div>
        <button type="button" className="text-button" onClick={onBack}><ArrowLeft size={15} aria-hidden="true" /> Назад</button>
      </div>
      <div className="ltp-summary-layout">
        <form className="ltp-summary-filters" onSubmit={applyFilters} aria-labelledby="ltp-summary-filter-title">
          <h2 id="ltp-summary-filter-title"><ListFilter size={17} aria-hidden="true" /> Фильтры</h2>
          <div className="ltp-summary-filter-fields">
            <label>Дата с
              <input type="date" value={draft.from} max={draft.to || undefined} onChange={(event) => setDraft({ ...draft, from: event.target.value })} />
            </label>
            <label>Дата по
              <input type="date" value={draft.to} min={draft.from || undefined} onChange={(event) => setDraft({ ...draft, to: event.target.value })} />
            </label>
            <label>Номер смены
              <select value={draft.shift} onChange={(event) => setDraft({ ...draft, shift: event.target.value })}>
                <option value="">Все смены</option>
                {[1, 2, 3, 4].map((number) => <option key={number} value={number}>Смена {number}</option>)}
              </select>
            </label>
            <label>Старший смены
              <input type="search" placeholder="Поиск по ФИО" value={draft.supervisor} maxLength={200} onChange={(event) => setDraft({ ...draft, supervisor: event.target.value })} />
            </label>
            <label>Сортировка
              <select value={draft.order} onChange={(event) => setDraft({ ...draft, order: event.target.value })}>
                <option value="newest">Сначала новые</option>
                <option value="oldest">Сначала старые</option>
              </select>
            </label>
          </div>
          <div className="ltp-summary-filter-actions">
            <button type="submit" className="ltp-summary-apply">Применить</button>
            <button type="button" className="text-button" onClick={resetFilters}>Сбросить</button>
          </div>
        </form>
        <section className="ltp-shift-summary-table-panel" aria-labelledby="ltp-summary-table-title">
          <div className="ltp-summary-views" role="group" aria-label="Набор показателей">
            {views.map((item) => (
              <button key={item.title} type="button" aria-pressed={view === item} onClick={() => setView(item)}>
                <item.icon size={15} aria-hidden="true" /> {item.title}
              </button>
            ))}
          </div>
          <div className="ltp-summary-table-heading">
            <h2 id="ltp-summary-table-title">{view.title === "Обзор" ? "Показатели смен" : view.title}</h2>
            {rows.length > 0 && (
              <span><CalendarRange size={15} aria-hidden="true" /> {formatDate(firstDate ?? null)}
                {rows.length > 1 && ` — ${formatDate(lastDate ?? null)}`}
              </span>
            )}
            <button type="button" className="outline-button" disabled={!rows.length || saving} onClick={() => void saveReport()}>
              <Download size={15} aria-hidden="true" /> {saving ? "Сохраняем…" : "Сохранить отчет"}
            </button>
          </div>
          {saveError && <p className="ltp-summary-state" role="alert">{saveError}</p>}
          {rows.length > 0 && <div key={`${page}:${view.title}`} className="ltp-summary-scroll" role="region" aria-labelledby="ltp-summary-table-title" tabIndex={0}>
            <table className={view.title === "Все столбцы" ? "ltp-shift-summary-table is-full" : "ltp-shift-summary-table"}>
              <thead>
                <tr>{visibleColumns.map(([key, title]) => <th key={key} scope="col">{title}</th>)}</tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.date}>
                    <th scope="row">{displayCell(row, "date")}</th>
                    {visibleColumns.slice(1).map(([key, title]) => {
                      const value = displayCell(row, key);
                      const source = shiftMetricSources[key];
                      const date = row.date;
                      const dateLabel = formatDate(date);
                      return <td key={key} data-zero={value === "0" || undefined}>
                        {source && date && /^[1-9]\d*$/.test(value.trim()) ? (
                          <button
                            type="button"
                            className="ltp-summary-metric"
                            aria-haspopup="dialog"
                            aria-label={`${title}, ${dateLabel}, ${value}. Показать записи смены`}
                            onClick={() => setSelectedMetric({ date, dateLabel, shift: row.shift_num, title, value, source })}
                          >{value}</button>
                        ) : value}
                      </td>;
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>}
          {error ? (
            <div className="ltp-summary-state" role="alert">
              <span>{error}</span>
              <button type="button" className="text-button" onClick={() => loadPage(page)}>Повторить</button>
            </div>
          ) : !summary?.rows.length && (
            <div className="ltp-summary-state" role="status">
              {summary ? (filtered ? "По выбранным фильтрам смены не найдены." : "На этой странице нет сохранённых отчётов.") : "Загрузка отчётов…"}
            </div>
          )}
          {(page > 1 || summary?.hasNextPage) && (
            <nav className="ltp-summary-pagination" aria-label="Страницы отчёта">
              <button type="button" className="text-button" disabled={page === 1} onClick={() => loadPage(page - 1)}><ChevronLeft size={15} /> Предыдущая</button>
              <span>Страница {page}</span>
              <button type="button" className="text-button" disabled={!summary?.hasNextPage} onClick={() => loadPage(page + 1)}>Следующая <ChevronRight size={15} /></button>
            </nav>
          )}
        </section>
      </div>
      {selectedMetric && <LtpShiftMetricDetails selection={selectedMetric} onClose={() => setSelectedMetric(null)} />}
    </section>
  );
}
