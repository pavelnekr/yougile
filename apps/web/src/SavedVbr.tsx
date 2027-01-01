import { useEffect, useState } from "react";
import { CalendarDays, Eye, FileText, Mail, RotateCcw, Trash2 } from "lucide-react";
import { VbrGroupMail, type VbrMailSelection } from "./VbrGroupMail";
import ConfirmDialog from "./ConfirmDialog";
import { apiFetch } from "./apiClient";

const statusLabels = { new: "Новый", edited: "Отредактирован", sent: "АКТ отправлен" } as const;

type VbrSummary = {
  columns: string[];
  groups: { day: string; entries: { avrNumber: string; siteNumbers: string[]; montages: string[]; status: keyof typeof statusLabels; rows: string[][] }[] }[];
};

const vbrRowId = (day: string, number: string) => `vbr-${day}-${number}`;

export function SavedVbr({ url, canDelete, onOpen, filtersOpen }: { filtersOpen: boolean; url: string; canDelete: boolean; onOpen: (day: string, number: string, site: string) => void }) {
  const [data, setData] = useState<VbrSummary>();
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const [query, setQuery] = useState("");
  const [montage, setMontage] = useState("");
  const [status, setStatus] = useState("all");
  const [openSummary, setOpenSummary] = useState("");
  const [selected, setSelected] = useState(() => new Set<string>());
  const [confirmation, setConfirmation] = useState<{ day: string; avrNumber: string }[] | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [mail, setMail] = useState<VbrMailSelection | null>(null);
  const [mailNotice, setMailNotice] = useState("");
  const [deleteError, setDeleteError] = useState("");
  async function removeSelected() {
    if (!confirmation || deleting) return;
    setDeleting(true);
    setConfirmation(null);
    setDeleteError("");
    try {
      const response = await apiFetch(url, { method: "DELETE", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ entries: confirmation }) });
      if (!response.ok) throw new Error((await response.json()).error || "Не удалось удалить ВБР.");
      const removed = new Set(confirmation.map(entry => vbrRowId(entry.day, entry.avrNumber)));
      setData(current => current && ({ ...current, groups: current.groups.map(group => ({ ...group,
        entries: group.entries.filter(entry => !removed.has(vbrRowId(group.day, entry.avrNumber)))
      })).filter(group => group.entries.length) }));
      selectRows([...removed], false);
    } catch (reason) {
      setDeleteError(reason instanceof Error ? reason.message : "Не удалось удалить ВБР.");
    } finally { setDeleting(false); }
  }
  function selectRows(ids: string[], checked: boolean) {
    setSelected(current => {
      const next = new Set(current);
      for (const id of ids) {
        if (checked) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  }
  useEffect(() => {
    const controller = new AbortController();
    setError("");
    async function load() {
      try {
        const response = await apiFetch(url, { signal: controller.signal });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || "Не удалось загрузить ВБР.");
        if (!controller.signal.aborted) setData(result);
      } catch (reason) {
        if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "Не удалось загрузить ВБР.");
      }
    }
    void load();
    return () => controller.abort();
  }, [url, retry]);
  if (error) return <div className="assignment-error" role="alert">{error}
    <button className="text-button" onClick={() => setRetry(retry + 1)}>Повторить</button></div>;
  if (!data) return <p role="status">Загружаем сохранённые ВБР…</p>;
  if (!data.groups.length) return <p className="coordination-act-no-results">Сохранённых ВБР пока нет.</p>;
  const number = query.trim().replace(/^№\s*/, "");
  const options = new Map<string, string>();
  for (const group of data.groups) for (const entry of group.entries) {
    for (const value of entry.montages) options.set(value.toLowerCase(), value);
  }
  const groups = data.groups.map(({ day, entries }) => ({
    day, entries: entries.filter(({ avrNumber, siteNumbers, status: entryStatus, montages }) =>
      (avrNumber.includes(number) || siteNumbers.some(site => site.includes(number))) &&
      (!montage || (montage === "-" ? !montages.length : montages.some(value => "v:" + value.toLowerCase() === montage))) &&
      (status === "all" || status === entryStatus))
  })).filter(({ entries }) => entries.length > 0);
  return <>
    {filtersOpen && <div className="coordination-act-filters">
      <div className="coordination-act-filter-controls">
        <label className="field-label coordination-number-filter"><span>Номер АВР/Площадка</span>
          <input type="search" inputMode="numeric" value={query} onChange={(event) => setQuery(event.target.value)} />
        </label>
        <label className="field-label"><span>Статус</span>
          <select value={status} onChange={(event) => setStatus(event.target.value)}>
            <option value="all">Все статусы</option>
            {Object.entries(statusLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}

          </select>
        </label>
        <label className="field-label"><span>Монтаж</span>
          <select value={montage} onChange={event => setMontage(event.target.value)}>
            <option value="">Все значения</option>
            {[...options].sort((a, b) => a[0].localeCompare(b[0], "ru")).map(([key, label]) =>
              <option key={key} value={"v:" + key}>{label}</option>)}
            <option value="-">Монтаж не указан</option>
          </select>
        </label>
        <button type="button" className="icon-button coordination-address-reset" disabled={!query && !montage && status === "all"}
          aria-label="Сбросить фильтры" title="Сбросить фильтры" onClick={() => { setQuery(""); setStatus("all"); setMontage(""); }}>
          <RotateCcw size={14} aria-hidden="true" />
        </button>
      </div>
    </div>}
    {mail && <VbrGroupMail url={url} selection={mail} onClose={() => setMail(null)} onSent={notice => {
      setMail(null); setMailNotice(notice); setRetry(value => value + 1);
    }} />}
    {mailNotice && <p role="status">{mailNotice}</p>}
    {deleteError && <p className="assignment-error" role="alert">{deleteError}</p>}
    {confirmation && <ConfirmDialog title="Удалить выбранные ВБР?" confirmLabel="Удалить"
      onCancel={() => setConfirmation(null)} onConfirm={() => void removeSelected()}>
      <p>Выбрано ВБР: <strong>{confirmation.length}</strong></p>
      <ul>{confirmation.map(({ day, avrNumber }) => <li key={vbrRowId(day, avrNumber)}>
        АВР №{avrNumber} за {day.split("-").reverse().join(".")}
      </li>)}</ul>
    </ConfirmDialog>}
    {!groups.length && <p className="coordination-act-no-results" role="status">По выбранным фильтрам ВБР не найдены.</p>}
    {groups.map(({ day, entries }) => {
      const dayIds = entries.map(({ avrNumber }) => vbrRowId(day, avrNumber));
      const selectedCount = dayIds.filter(id => selected.has(id)).length;
      const selectedActs = data.groups.find(group => group.day === day)!.entries
        .filter(entry => selected.has(vbrRowId(day, entry.avrNumber)))
        .flatMap(entry => [...new Set(entry.rows.map(row => row[data.columns.indexOf("ID УС")]).filter(Boolean))]
          .map(site => ({ number: entry.avrNumber, site })));
      const dateLabel = day.split("-").reverse().join(".");
      return <section className="vbr-day" key={day}>
      <h3><label className="coordination-act-selection">
        <input type="checkbox" aria-label={`Выбрать все показанные ВБР за ${dateLabel}`}
          checked={selectedCount === dayIds.length}
          ref={input => { if (input) input.indeterminate = selectedCount > 0 && selectedCount < dayIds.length; }}
          onChange={event => selectRows(dayIds, event.target.checked)} />
      </label><CalendarDays size={15} aria-hidden="true" /><time dateTime={day}>{dateLabel}</time>
        {canDelete && (selectedCount > 0 || selectedActs.length > 0) && <span className="coordination-act-batch-actions">
          {selectedActs.length > 0 && <button type="button" className="outline-button" disabled={deleting}
            onClick={() => { setMailNotice(""); setMail({ day, acts: selectedActs }); }}>
            <Mail size={15} aria-hidden="true" /> Письмо с актами ВБР
          </button>}
          <button type="button" className="outline-button coordination-act-delete-button" disabled={deleting || !selectedCount}
            aria-label={`Удалить выбранные ВБР за ${dateLabel}`}
            onClick={() => setConfirmation(entries.filter(entry => selected.has(vbrRowId(day, entry.avrNumber)))
              .map(({ avrNumber }) => ({ day, avrNumber })))}>
            <Trash2 size={15} aria-hidden="true" /> Удалить ВБР
          </button>
        </span>}
      </h3>
      <ul className="coordination-act-list">{entries.map(({ avrNumber, siteNumbers, montages, status: entryStatus, rows }) => {
        const id = vbrRowId(day, avrNumber);
        const expanded = openSummary === id;
        const sites = [...new Set(rows.map(row => row[data.columns.indexOf("ID УС")]).filter(Boolean))];
        return <li className="coordination-act-item" key={avrNumber} data-selected={selected.has(id)}>
          <div className="coordination-act-row">
            <div className="coordination-act-row-start" data-selectable="true">
              <label className="coordination-act-selection">
                <input type="checkbox" checked={selected.has(id)} aria-label={`Выбрать АВР №${avrNumber} за ${day}`}
                  onChange={event => selectRows([id], event.target.checked)} />
              </label>
              <div className="coordination-act-list-label">
                <span className="coordination-act-reference">АВР <span className="coordination-act-number">№{avrNumber}</span></span>
                <span className="coordination-act-site">Площадка ID {siteNumbers.join(", ") || "—"}</span>
              </div>
              <div className="coordination-act-status-actions">
                <span className="coordination-act-status" data-sent={entryStatus === "sent"}>
                  {statusLabels[entryStatus]}
                </span>
                <button type="button" className="text-button coordination-act-summary-button" disabled={!rows.length}
                  aria-expanded={expanded} aria-controls={expanded ? id : undefined} onClick={() => setOpenSummary(expanded ? "" : id)}>
                  <Eye size={14} aria-hidden="true" /> Сводка
                </button>
                <span className="coordination-act-status">{montages.join(", ") || "Монтаж не указан"}</span>
              </div>
            </div>
            <div className="coordination-act-row-actions">
              {sites.map(site => <button type="button" key={site} className="outline-button coordination-act-return-button"
                onClick={() => onOpen(day, avrNumber, site)}>
                <FileText size={15} aria-hidden="true" /> Акт ВБР{sites.length > 1 && ` · ${site}`}
              </button>)}
              {!sites.length && <button type="button" className="outline-button coordination-act-return-button" disabled>
                <FileText size={15} aria-hidden="true" /> Акт ВБР
              </button>}
            </div>
          </div>
          {expanded && <div id={id} className="operator-contacts-table-wrap coordination-summary-table-wrap" tabIndex={0} role="region" aria-label={`Сводка ВБР по АВР №${avrNumber}`}>
            <table className="operator-contacts-table coordination-summary-table">
              <thead><tr>{data.columns.map((name) => <th key={name}>{name}</th>)}</tr></thead>
              <tbody>{rows.map((row, i) => <tr key={i}>{row.map((cell, j) => <td key={j}>{cell}</td>)}</tr>)}</tbody>
            </table>
          </div>}
        </li>;
      })}</ul>
    </section>;
    })}</>;
}
