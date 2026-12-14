import { useMemo, useRef, useState } from "react";
import { ArrowLeft, Download, FileSpreadsheet, RefreshCw, Search } from "lucide-react";
import { apiFetch } from "./apiClient";

type BlockRow = Record<"siteCode" | "eventTs" | "filterIp" | "localIp" | "localPort" | "remoteIp" | "remotePort" | "objectId" | "behaviour" | "type" | "protocol" | "extractedSNI", string>;
type ProcessResult = { rows: BlockRow[] };
const rowsPerPage = 100;
const excludedSummaryProtocols = new Set([
  "http",
  "https",
  "pa_deveem",
  "pa_adguardvpn_ex",
  "pa_v2ray",
  "pa v2ray 2",
  "pa_telegram",
  "pa_trusttunnel",
  "pa_inconnecting_ex"
]);

const fields: { key: keyof BlockRow; label: string }[] = [
  { key: "siteCode", label: "Код сайта" }, { key: "eventTs", label: "Время события" }, { key: "filterIp", label: "Filter IP" },
  { key: "localIp", label: "Local IP" }, { key: "localPort", label: "Local Port" }, { key: "remoteIp", label: "Remote IP" },
  { key: "remotePort", label: "Remote Port" }, { key: "objectId", label: "Object ID" }, { key: "behaviour", label: "Behaviour" },
  { key: "type", label: "Тип" }, { key: "protocol", label: "Протокол" }, { key: "extractedSNI", label: "SNI" }
];

export default function LtpBlocksLogPage({ onBack, canEdit }: { onBack: () => void; canEdit: boolean }) {
  const [query, setQuery] = useState("");
  const [selectedSni, setSelectedSni] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [result, setResult] = useState<ProcessResult | null>(null);
  const [protocol, setProtocol] = useState<string | null>(null);
  const [page, setPage] = useState(0);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<"process" | "export" | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const sniByName = useMemo(() => {
    const names = new Map<string, string>();
    for (const { extractedSNI } of result?.rows ?? []) {
      if (extractedSNI) names.set(extractedSNI.toLowerCase(), extractedSNI);
    }
    return names;
  }, [result]);
  const search = query.trim().toLowerCase();
  const matchingNames = useMemo(() => search.length < 3 ? [] :
    [...sniByName.keys()].filter((name) => name.includes(search)).sort(), [search, sniByName]);
  const filteredRows = useMemo(() => {
    const rows = result?.rows ?? [];
    if (search.length < 3) return rows;
    return rows.filter((row) => {
      const name = row.extractedSNI.toLowerCase();
      return selectedSni ? name === selectedSni : name.includes(search);
    });
  }, [result, search, selectedSni]);
  const summary = useMemo(() => {
    const counts = new Map<string, number>();
    for (const row of filteredRows) {
      const name = row.protocol.trim() || "Unknown";
      if (excludedSummaryProtocols.has(name.toLowerCase())) continue;
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    return [...counts];
  }, [filteredRows]);
  const summaryTotal = summary.reduce((total, [, count]) => total + count, 0);
  const visibleRows = useMemo(() => protocol === null ? filteredRows :
    filteredRows.filter((row) => (row.protocol.trim() || "Unknown") === protocol), [filteredRows, protocol]);
  const pageCount = Math.ceil(visibleRows.length / rowsPerPage);
  const pageRows = visibleRows.slice(page * rowsPerPage, (page + 1) * rowsPerPage);
  const resourceLabel = sniByName.get(selectedSni) ?? query.trim();
  const exportName = (search.length >= 3 ? resourceLabel : "Весь_отчёт").slice(0, 120).replace(/[^\p{L}\p{N}_.-]+/gu, "_");

  const selectProtocol = (name: string | null) => {
    setProtocol(name);
    setPage(0);
  };

  const processFile = async () => {
    if (!file || busy) return;
    setBusy("process"); setError(""); setResult(null); selectProtocol(null);
    try {
      const form = new FormData(); form.append("report_file", file);
      const response = await apiFetch("/api/ltp/blocks-log/process", { method: "POST", body: form });
      const data = await response.json() as ProcessResult & { error?: string };
      if (!response.ok) throw new Error(data.error ?? "Не удалось обработать файл.");
      setResult(data);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Не удалось обработать файл."); }
    finally { setBusy(null); }
  };

  const exportExcel = async () => {
    if (!result || busy) return;
    setBusy("export"); setError("");
    try {
      const response = await apiFetch("/api/ltp/blocks-log/export", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ resource: exportName, rows: visibleRows }) });
      if (!response.ok) { const data = await response.json() as { error?: string }; throw new Error(data.error ?? "Не удалось подготовить Excel."); }
      const blob = await response.blob(); const url = URL.createObjectURL(blob); const link = document.createElement("a");
      link.href = url; link.download = `Журнал_блокировок_1ЛТП_${exportName}.xlsx`; link.click(); URL.revokeObjectURL(url);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Не удалось подготовить Excel."); }
    finally { setBusy(null); }
  };

  return <section className="section-view ltp-blocks-page">
    <div className="eyebrow"><span className="eyebrow-line" /> 1ЛТП</div>
    <div className="section-hero"><span className="section-hero-icon"><FileSpreadsheet size={22} /></span><div><h1>Журнал блокировок 1ЛТП</h1><p>Загрузите CSV-отчёт или ZIP-архив с одним CSV.</p></div><button type="button" className="text-button" onClick={onBack}><ArrowLeft size={15} /> Назад</button></div>
    <section className="panel ltp-blocks-form">
      <div className="field-label">Файл отчёта
        <div className="ltp-file-picker">
          <input ref={fileInput} type="file" accept=".csv,.zip,text/csv,application/zip,application/x-zip-compressed" disabled={busy !== null} onChange={(event) => {
            setFile(event.target.files?.[0] ?? null);
            setQuery(""); setSelectedSni(""); setResult(null); setError(""); selectProtocol(null);
          }} />
          <button type="button" className="outline-button" disabled={busy !== null} onClick={() => fileInput.current?.click()}>Выберите файл</button>
          <span className="ltp-file-name">{file?.name ?? "Файл не выбран"}</span>
        </div>
      </div>
      <label className="field-label">Ресурс
        <input value={query} disabled={!result} placeholder={result ? "Введите от трёх символов SNI" : "Сначала обработайте отчёт"} onChange={(event) => {
          setQuery(event.target.value); setSelectedSni(""); selectProtocol(null);
        }} />
      </label>
      <button type="button" className="btn-primary" disabled={!canEdit || !file || busy !== null} onClick={() => void processFile()}><Search size={15} />{busy === "process" ? "Обрабатываем…" : "Запустить обработку"}</button>
      {result && matchingNames.length > 0 && <label className="field-label">Совпадения SNI ({matchingNames.length.toLocaleString("ru-RU")})
        <select value={selectedSni} onChange={(event) => { setSelectedSni(event.target.value); selectProtocol(null); }}>
          <option value="">Все совпадения</option>
          {matchingNames.map((name) => <option key={name} value={name}>{sniByName.get(name)}</option>)}
        </select>
      </label>}
      {!canEdit && <span className="ltp-blocks-hint">Для загрузки отчёта нужны права оператора.</span>}
    </section>
    {error && <div className="assignment-error" role="alert">{error}</div>}
    {result && <>
      <section className="section-heading ltp-blocks-results-heading"><div><h2>Аналитика журнала блокировок</h2><p>{search.length < 3 ? "Весь отчёт" : `Ресурс: ${resourceLabel}`} · строк в сводке: {summaryTotal.toLocaleString("ru-RU")}</p></div><button type="button" className="outline-button" disabled={busy !== null || visibleRows.length === 0} onClick={() => void exportExcel()}><Download size={15} />{busy === "export" ? "Готовим файл…" : "Выгрузить в Excel"}</button></section>
      <div className="panel ltp-blocks-summary"><div className="panel-heading"><div><h2>Сводная статистика по протоколам</h2><p>Нажмите «Фильтровать», чтобы показать строки выбранного протокола.</p></div><button type="button" className="text-button" onClick={() => selectProtocol(null)}><RefreshCw size={14} /> Показать все</button></div>
        <div className="ltp-blocks-summary-list">{summary.map(([name, count]) => <div className={`ltp-blocks-summary-row ${name.toLowerCase().includes("white") ? "is-white" : count > 50 ? "is-high" : ""}`} key={name}><strong>{name}</strong><span>{count.toLocaleString("ru-RU")}</span><button type="button" className="text-button" onClick={() => selectProtocol(name)}>{protocol === name ? "Выбрано" : "Фильтровать"}</button></div>)}{summary.length === 0 && <p className="table-empty">Нет строк для сводки.</p>}</div>
      </div>
      <div className="ltp-blocks-table-wrap"><table className="data-table"><thead><tr>{fields.map((field) => <th key={field.key}>{field.label}</th>)}</tr></thead><tbody>{pageRows.map((row, index) => <tr key={`${row.objectId}-${index}`}>{fields.map(({ key }) => <td key={key}>{row[key] || "—"}</td>)}</tr>)}{visibleRows.length === 0 && <tr><td className="table-empty" colSpan={fields.length}>Нет строк для отображения.</td></tr>}</tbody></table></div>
      {pageCount > 1 && <div className="sites-pagination">
        <span>Страница {page + 1} из {pageCount}</span>
        <div>
          <button type="button" disabled={page === 0} onClick={() => setPage(page - 1)}>Предыдущая</button>
          <button type="button" disabled={page + 1 >= pageCount} onClick={() => setPage(page + 1)}>Следующая</button>
        </div>
      </div>}
    </>}
  </section>;
}
