import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { ArrowLeft, CalendarDays, Check, Download, Pencil, Trash2, WandSparkles } from "lucide-react";
import { apiFetch } from "./apiClient";
import ConfirmDialog from "./ConfirmDialog";
import { calendarDateDetails, compareServices, federalCalendarLabels, monthNames, statuses, type CalendarSchedule, type DayStatus, type RosterEntry } from "./productionCalendar";
import { pathFromSection } from "./router";
import { PORTAL_VERSION } from "./version";

type ScheduleDay = CalendarSchedule["days"][number];
type SelectedDay = { entry: RosterEntry; date: string; expectedStatus: DayStatus | null };
type GridCell = { row: number; column: number };
type DragSelection = { start: GridCell; end: GridCell };
type StatusPicker = {
  days: SelectedDay[];
  trigger: HTMLButtonElement;
};
type ShiftDraft = { monthStart: string; service: string; shift: number | null; name: string };
const dateLabel = new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "long", timeZone: "UTC" });

export default function ProductionCalendarPage({ canEdit, initialMonth, onBack, onOpenDay, onOpenWorks }: {
  canEdit: boolean; initialMonth: string | null; onBack: () => void; onOpenDay: (date: string) => void;
  onOpenWorks: (date: string, position: number) => void;
}) {
  const currentYear = new Date().getFullYear();
  const initial = /^(19\d{2}|[2-9]\d{3})-(0[1-9]|1[0-2])$/.exec(initialMonth ?? "");
  const [year, setYear] = useState(() => initial ? Number(initial[1]) : currentYear);
  const [availableYears, setAvailableYears] = useState<number[]>([]);
  const [schedule, setSchedule] = useState<CalendarSchedule>();
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const [loadedRevision, setLoadedRevision] = useState(-1);
  const [month, setMonth] = useState(() => initial ? Number(initial[2]) - 1 : new Date().getMonth());
  const [engineerId, setEngineerId] = useState("");
  const [service, setService] = useState("");
  const [shift, setShift] = useState("");
  const [editing, setEditing] = useState(false);
  const [picker, setPicker] = useState<StatusPicker | null>(null);
  const [drag, setDrag] = useState<DragSelection | null>(null);
  const activeDrag = useRef<(DragSelection & { pointerId: number }) | null>(null);
  const [shiftDraft, setShiftDraft] = useState<ShiftDraft | null>(null);
  const [pendingRemoval, setPendingRemoval] = useState<RosterEntry | null>(null);
  const [addError, setAddError] = useState("");
  const [saving, setSaving] = useState(false);
  const [editError, setEditError] = useState("");
  const [notice, setNotice] = useState("");
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState("");
  const stickyHeader = useRef<HTMLDivElement>(null);
  const pickerRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (!picker) return;
    const panel = pickerRef.current;
    const anchor = picker.trigger.getBoundingClientRect();
    if (!panel) return;
    const { width, height } = panel.getBoundingClientRect();
    const scale = width / panel.offsetWidth || 1;
    const margin = 8;
    panel.style.left = `${Math.max(margin, Math.min(anchor.left, window.innerWidth - width - margin)) / scale}px`;
    const below = anchor.bottom + 5;
    const top = below + height <= window.innerHeight - margin ? below : Math.max(margin, anchor.top - height - 5);
    panel.style.top = `${top / scale}px`;
    (panel.querySelector<HTMLButtonElement>('[aria-pressed="true"]') ?? panel.querySelector("button"))?.focus({ preventScroll: true });
    const close = () => setPicker(null);
    const onPointer = (event: PointerEvent) => {
      if (event.target instanceof Node && !panel.contains(event.target) && !picker.trigger.contains(event.target)) close();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        close();
        picker.trigger.focus({ preventScroll: true });
      }
    };
    const onScroll = (event: Event) => {
      if (!(event.target instanceof Node && panel.contains(event.target))) close();
    };
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", close);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", close);
    };
  }, [picker]);

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await apiFetch(`/api/ltp2/production-calendar?year=${year}`, { signal: controller.signal });
        const body = await response.json() as CalendarSchedule & { availableYears?: number[]; error?: string };
        if (!response.ok) throw new Error(body.error || "Не удалось загрузить график.");
        if (!Array.isArray(body.roster) || !Array.isArray(body.days)) throw new Error("Месячные списки инженеров недоступны.");
        if (!controller.signal.aborted) {
          setSchedule(body);
          setAvailableYears(body.availableYears ?? []);
          setLoadedRevision(revision);
        }
      } catch (reason) {
        if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "Не удалось загрузить график.");
      }
    })();
    return () => controller.abort();
  }, [year, revision]);

  const latestYear = Math.max(currentYear, ...availableYears);
  const filtersDisabled = !schedule || Boolean(error);
  const exportDisabled = saving || exporting || filtersDisabled || loadedRevision !== revision;
  const canGenerateYear = canEdit && editing && !error && loadedRevision === revision &&
    schedule?.roster.length === 0 && schedule.days.length === 0;
  const yearOptions = [...new Set([year, currentYear - 1, currentYear, currentYear + 1, Math.min(latestYear + 1, 9999), ...availableYears])]
    .sort((a, b) => a - b);

  function changeYear(next: number) {
    setSchedule(undefined);
    setError("");
    setEditError("");
    setExportError("");
    setNotice("");
    setEngineerId("");
    setService("");
    setShift("");
    setShiftDraft(null);
    setPicker(null);
    activeDrag.current = null;
    setDrag(null);
    setMonth(next === currentYear ? new Date().getMonth() : 0);
    setYear(next);
  }

  const monthStart = new Date(Date.UTC(year, month, 1)).toISOString().slice(0, 10);
  const monthKey = monthStart.slice(0, 7);
  const monthRoster = useMemo(() => (schedule?.roster ?? []).filter((entry) => entry.monthStart === monthStart)
    .sort((a, b) => compareServices(a.service, b.service) ||
      (a.shift ?? 0) - (b.shift ?? 0) || a.position - b.position), [schedule, monthStart]);
  const services = useMemo(() => [...new Set((schedule?.roster ?? []).map((entry) => entry.service))].sort(compareServices), [schedule]);
  const monthEngineers = useMemo(() => [...new Map(monthRoster.map(({ id, name }) => [id, { id, name }])).values()], [monthRoster]);
  const exceptions = useMemo(() => new Map(schedule?.calendarDays?.map((day) => [day.date, day])), [schedule?.calendarDays]);
  const dates = Array.from({ length: new Date(Date.UTC(year, month + 1, 0)).getUTCDate() }, (_, index) => {
    const date = new Date(Date.UTC(year, month, index + 1));
    return { date, ...calendarDateDetails(date, exceptions) };
  });
  const rows = useMemo(() => {
    const monthDays = new Map<string, ScheduleDay[]>();
    for (const day of schedule?.days ?? []) {
      if (!day.date.startsWith(monthKey)) continue;
      const entries = monthDays.get(day.engineerId) ?? [];
      entries.push(day);
      monthDays.set(day.engineerId, entries);
    }
    return monthRoster
      .filter((entry) => (!engineerId || entry.id === engineerId) && (!service || entry.service === service) &&
        (!shift || (entry.shift === null ? "none" : String(entry.shift)) === shift))
      .map((entry) => {
        const days = (monthDays.get(entry.id) ?? []).filter((day) => day.service === entry.service && day.shift === entry.shift);
        return { entry, days: new Map(days.map((day) => [day.date, day.status])) };
      });
  }, [schedule, monthKey, monthRoster, engineerId, service, shift]);

  const pickedCells = useMemo(() => new Set(picker?.days.map(({ entry, date }) => `${entry.position}:${date}`)), [picker]);

  function dayLink({ date, key, label }: typeof dates[number], sticky = false) {
    const description = [dateLabel.format(date), label].filter(Boolean).join(" · ");
    return <a className="production-calendar-day-link" href={`${pathFromSection("График на день")}?date=${key}`}
      title={label} aria-label={`График на ${description}`} tabIndex={sticky ? -1 : undefined}
      onClick={(event) => {
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        if (!saving) onOpenDay(key);
      }}>{date.getUTCDate()}</a>;
  }

  async function saveDays(days: SelectedDay[], status: DayStatus | null) {
    if (!canEdit || saving || days.every(({ expectedStatus }) => expectedStatus === status)) return;
    setSaving(true);
    setEditError("");
    setNotice("");
    try {
      const response = await apiFetch("/api/ltp2/production-calendar/period", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          cells: days.map(({ entry, date, expectedStatus }) => ({ position: entry.position, engineerId: entry.id, date, expectedStatus })),
          status
        })
      });
      if (!response.ok) {
        if (response.status === 409) setRevision((value) => value + 1);
        const body = await response.json().catch(() => null) as { error?: string } | null;
        throw new Error(body?.error ?? "Не удалось сохранить отметку.");
      }
      setSchedule((current) => {
        if (!current) return current;
        const datesToUpdate = new Set(days.map(({ entry, date }) => `${entry.id}:${date}`));
        const updated = current.days.filter((day) => !datesToUpdate.has(`${day.engineerId}:${day.date}`));
        if (status !== null) for (const { entry, date } of days) {
          updated.push({ engineerId: entry.id, date, service: entry.service, shift: entry.shift, status });
        }
        return { ...current, days: updated };
      });
    } catch (reason) {
      setEditError(reason instanceof Error ? reason.message : "Не удалось сохранить отметку.");
    } finally {
      setSaving(false);
    }
  }

  function cellAtPoint(x: number, y: number) {
    const cell = document.elementFromPoint(x, y)?.closest<HTMLTableCellElement>(".production-calendar-day");
    const trigger = cell?.querySelector<HTMLButtonElement>(".production-calendar-cell-edit");
    if (!cell || !trigger) return null;
    return { row: Number(trigger.dataset.calendarRow), column: Number(trigger.dataset.calendarColumn), trigger };
  }

  function openStatusPicker({ start, end }: DragSelection, trigger: HTMLButtonElement) {
    const firstColumn = Math.min(start.column, end.column);
    const lastColumn = Math.max(start.column, end.column);
    const selected = rows.slice(Math.min(start.row, end.row), Math.max(start.row, end.row) + 1);
    const days = selected.flatMap(({ entry, days: marks }) => dates.slice(firstColumn, lastColumn + 1).map(({ key }) => ({
      entry, date: key, expectedStatus: marks.get(key) ?? null
    })));
    setPicker({ days, trigger });
  }

  async function addEngineer() {
    if (!canEdit || !editing || saving || !shiftDraft || shiftDraft.name.trim().length < 3) return;
    setSaving(true);
    setAddError("");
    setNotice("");
    try {
      const response = await apiFetch("/api/ltp2/production-calendar/roster", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...shiftDraft, name: shiftDraft.name.trim() })
      });
      if (!response.ok) {
        const body = await response.json().catch(() => null) as { error?: string } | null;
        throw new Error(body?.error ?? "Не удалось добавить инженера.");
      }
      setShiftDraft(null);
      setEngineerId("");
      setRevision((value) => value + 1);
      setNotice(`${shiftDraft.name.trim()} добавлен в график${shiftDraft.shift === null ? " дневной смены 5/2" : ` смены ${shiftDraft.shift}`}.`);
    } catch (reason) {
      setAddError(reason instanceof Error ? reason.message : "Не удалось добавить инженера.");
    } finally {
      setSaving(false);
    }
  }

  async function removeEngineer(entry: RosterEntry) {
    if (!canEdit || !editing || saving) return;
    setPendingRemoval(null);
    setSaving(true);
    setEditError("");
    setNotice("");
    try {
      const response = await apiFetch("/api/ltp2/production-calendar/roster", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ monthStart: entry.monthStart, position: entry.position, engineerId: entry.id })
      });
      if (!response.ok) {
        if (response.status === 404) setRevision((value) => value + 1);
        const body = await response.json().catch(() => null) as { error?: string } | null;
        throw new Error(body?.error ?? "Не удалось удалить инженера из графика.");
      }
      setEngineerId((selected) => selected === entry.id ? "" : selected);
      setRevision((value) => value + 1);
      setNotice(`${entry.name} — строка удалена из графика за выбранный месяц.`);
    } catch (reason) {
      setEditError(reason instanceof Error ? reason.message : "Не удалось удалить инженера из графика.");
    } finally {
      setSaving(false);
    }
  }

  async function generateYear() {
    if (!canGenerateYear || saving) return;
    setSaving(true);
    setShiftDraft(null);
    setPicker(null);
    setEditError("");
    setNotice(`Формируем график на ${year} год…`);
    try {
      const response = await apiFetch("/api/ltp2/production-calendar/generate-year", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ year })
      });
      const result = await response.json() as { daysAdded: number; monthsAdded: number; error?: string };
      if (!response.ok) throw new Error(result.error ?? "Не удалось сформировать график.");
      setRevision((value) => value + 1);
      setNotice(result.daysAdded || result.monthsAdded
        ? `График на ${year} год сформирован. Добавлено рабочих отметок: ${result.daysAdded}. Заполнено месяцев составом смен: ${result.monthsAdded}.`
        : `График на ${year} год уже заполнен по этим правилам.`);
    } catch (reason) {
      setNotice("");
      setEditError(reason instanceof Error ? reason.message : "Не удалось сформировать график.");
    } finally {
      setSaving(false);
    }
  }

  async function downloadSchedule() {
    if (!schedule || exportDisabled) return;
    setExporting(true);
    setExportError("");
    try {
      const { buildProductionCalendarWorkbook } = await import("./productionCalendarExport");
      const bytes = await buildProductionCalendarWorkbook(year, schedule).xlsx.writeBuffer();
      const file = new Blob([new Uint8Array(bytes)], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
      const url = URL.createObjectURL(file);
      try {
        const link = document.createElement("a");
        link.href = url;
        link.download = `Производственный календарь — ${year}.xlsx`;
        link.click();
      } finally {
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
    } catch {
      setExportError("Не удалось скачать график. Попробуйте ещё раз.");
    } finally {
      setExporting(false);
    }
  }

  return (
    <section className="section-view production-calendar">
      <header className="section-hero">
        <span className="section-hero-icon" aria-hidden="true"><CalendarDays size={22} /></span>
        <div><h1>Производственный календарь</h1><p>График поддержки на {year} год</p></div>
        <button className="text-button" type="button" onClick={onBack}><ArrowLeft size={15} /> Назад</button>
      </header>
      <div className="panel production-calendar-panel">
        <div className="production-calendar-filters">
          <label className="field-label production-calendar-year"><span>Год</span>
            <select value={year} disabled={saving || exporting} onChange={(event) => changeYear(Number(event.target.value))}>
              {yearOptions.map((option) => <option key={option} value={option}>{option}</option>)}
            </select>
          </label>
          <label className="field-label"><span>Месяц</span>
            <select value={month} disabled={filtersDisabled} onChange={(event) => {
              const nextMonth = Number(event.target.value);
              const nextKey = new Date(Date.UTC(year, nextMonth, 1)).toISOString().slice(0, 7);
              if (engineerId && !schedule?.roster.some((entry) => entry.id === engineerId && entry.monthStart.startsWith(nextKey))) {
                setEngineerId("");
              }
              setMonth(nextMonth);
            }}>
              {monthNames.map((name, index) => <option key={name} value={index}>{name}</option>)}
            </select>
          </label>
          <label className="field-label production-calendar-engineer"><span>Инженер</span>
            <select value={engineerId} disabled={filtersDisabled} onChange={(event) => setEngineerId(event.target.value)}>
              <option value="">Все инженеры</option>
              {monthEngineers.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
            </select>
          </label>
          <label className="field-label"><span>Служба</span>
            <select value={service} disabled={filtersDisabled} onChange={(event) => setService(event.target.value)}>
              <option value="">Все службы</option>
              {services.map((name) => <option key={name}>{name}</option>)}
            </select>
          </label>
          <label className="field-label"><span>Смена</span>
            <select value={shift} disabled={filtersDisabled} onChange={(event) => setShift(event.target.value)}>
              <option value="">Все смены</option>
              {[1, 2, 3, 4].map((number) => <option key={number} value={number}>Смена {number}</option>)}
              <option value="none">Без номера смены</option>
            </select>
          </label>
          {(engineerId || service || shift) && <button className="text-button" type="button" onClick={() => { setEngineerId(""); setService(""); setShift(""); }}>Сбросить</button>}
          <button className="outline-button" type="button" disabled={exportDisabled} onClick={() => void downloadSchedule()}>
            <Download size={15} aria-hidden="true" /> {exporting ? "Готовим XLSX…" : `Скачать XLSX за ${year} год`}
          </button>
          {canEdit && <button className="outline-button" type="button" aria-pressed={editing} disabled={saving || filtersDisabled} onClick={() => { setShiftDraft(null); setPicker(null); setEditing(!editing); }}>
            <Pencil size={15} /> {editing ? "Завершить редактирование" : "Редактировать график"}
          </button>}
          {canGenerateYear && <button className="outline-button" type="button" disabled={saving} onClick={() => void generateYear()}>
            <WandSparkles size={15} /> Сформировать график на {year} год
          </button>}
        </div>
        {error ? (
          <div className="production-calendar-message" role="alert">
            <span>{error}</span>
            <button className="outline-button" type="button" onClick={() => { setError(""); setRevision((value) => value + 1); }}>Повторить</button>
          </div>
        ) : !schedule ? <p className="production-calendar-message" role="status">Загружаем график…</p> : (
          <>
          {notice && <p className="production-calendar-message" role="status">{notice}</p>}
          {exportError && <p className="production-calendar-message assignment-error" role="alert">{exportError}</p>}
          {editError && <p className="production-calendar-message assignment-error" role="alert">{editError}</p>}
          <ul className="production-calendar-legend" aria-label="Обозначения">
            {Object.entries(statuses).map(([status, { mark, label }]) => (
              <li key={status}><span className="production-calendar-mark" data-status={status}>{mark}</span>{label}</li>
            ))}
            {exceptions.size > 0 && Object.entries(federalCalendarLabels).map(([kind, label]) => (
              <li key={kind}><span className="production-calendar-date-swatch" data-day-kind={kind} aria-hidden="true" />{label}</li>
            ))}
          </ul>
          {exceptions.size === 0 && <p className="production-calendar-message">Данные о федеральных праздниках и переносах за {year} год недоступны.</p>}
          <div className="production-calendar-grid" style={{ "--calendar-days": dates.length } as CSSProperties}>
            <div className="production-calendar-sticky" aria-hidden="true">
              <div className="production-calendar-sticky-track" ref={stickyHeader}>
                <div className="production-calendar-sticky-row">
                  <span>Инженер</span>
                  {dates.map((day) => <span key={day.key} data-day-kind={day.kind}>{dayLink(day, true)}</span>)}
                </div>
              </div>
            </div>
            <div className={editing ? "production-calendar-scroll is-editing" : "production-calendar-scroll"} role="region" aria-label="График инженеров" tabIndex={0}
              onScroll={(event) => { if (stickyHeader.current) stickyHeader.current.scrollLeft = event.currentTarget.scrollLeft; }}>
              <table aria-label={`График инженеров, ${monthNames[month]} ${year}`}>
                <thead><tr><th scope="col">Инженер</th>{dates.map((day) => (
                  <th key={day.key} scope="col" data-day-kind={day.kind}>{dayLink(day)}</th>
                ))}</tr></thead>
                <tbody>{rows.map(({ entry, days }, index) => {
                  const previous = rows[index - 1]?.entry;
                  const startsService = previous?.service !== entry.service;
                  const startsShift = entry.shift !== null && (startsService || previous?.shift !== entry.shift);
                  const startsDayShift = startsService && entry.service === "Дневная смена 5/2" && entry.shift === null;
                  const addingHere = shiftDraft?.monthStart === entry.monthStart &&
                    shiftDraft.service === entry.service && shiftDraft.shift === entry.shift;
                  const dutyLevel = entry.service.match(/\((L[12])\)$/)?.[1];
                  const serviceTitle = dutyLevel ? `Дежурная смена ${dutyLevel}` : entry.service;
                  const addButton = canEdit && editing && (
                    <button type="button" className="icon-button" disabled={saving} aria-expanded={addingHere}
                      aria-label={`Добавить инженера, ${serviceTitle}${entry.shift === null ? "" : `, смена ${entry.shift}`}`}
                      onClick={() => {
                        setAddError("");
                        setShiftDraft(addingHere ? null : { monthStart: entry.monthStart, service: entry.service, shift: entry.shift, name: "" });
                      }}>+</button>
                  );
                  return (
                  <Fragment key={entry.position}>
                  {startsService && (
                    <tr className="production-calendar-service-heading">
                      <td colSpan={dates.length + 1}>
                        <div className="production-calendar-shift-controls"><strong>{serviceTitle}</strong>{startsDayShift && addButton}</div>
                      </td>
                    </tr>
                  )}
                  {startsShift && entry.shift !== null && (
                    <tr className="production-calendar-shift-heading">
                      <td colSpan={dates.length + 1}>
                        <div className="production-calendar-shift-controls">
                          <strong>Смена {entry.shift}</strong>
                          {addButton}
                        </div>
                      </td>
                    </tr>
                  )}
                  {(startsShift || startsDayShift) && addingHere && shiftDraft && (
                    <tr className="production-calendar-roster-editor">
                      <td colSpan={dates.length + 1}>
                        <form onSubmit={(event) => { event.preventDefault(); void addEngineer(); }}>
                          <div className="production-calendar-roster-fields">
                            <label className="field-label">
                              <span>Фамилия и имя</span>
                              <input autoFocus required minLength={3} maxLength={120} disabled={saving} value={shiftDraft.name}
                                onChange={(event) => setShiftDraft({ ...shiftDraft, name: event.target.value })} />
                            </label>
                            <button className="btn-primary" type="submit" disabled={saving || shiftDraft.name.trim().length < 3}>
                              {saving ? "Добавляем…" : "Добавить"}
                            </button>
                            <button className="text-button" type="button" disabled={saving} onClick={() => setShiftDraft(null)}>Отмена</button>
                          </div>
                          {addError && <p className="assignment-error" role="alert">{addError}</p>}
                        </form>
                      </td>
                    </tr>
                  )}
                  <tr>
                    <th scope="row" style={entry.color ? { "--calendar-roster-color": entry.color } as CSSProperties : undefined}>
                      <div className="production-calendar-roster-person">
                        <strong>{entry.name}</strong>
                        {canEdit && editing && (
                          <button type="button" className="icon-button production-calendar-remove-engineer"
                            aria-label={`Удалить из графика: ${entry.name}`} title="Удалить из графика"
                            disabled={saving || loadedRevision !== revision} onClick={() => setPendingRemoval(entry)}>
                            <Trash2 size={14} aria-hidden="true" />
                          </button>
                        )}
                      </div>
                    </th>
                    {dates.map(({ date, key, kind, label }, column) => {
                      const status = days.get(key);
                      const description = status ? statuses[status].label : "Нет отметки";
                      const selected = pickedCells.has(`${entry.position}:${key}`) || (drag &&
                        index >= Math.min(drag.start.row, drag.end.row) && index <= Math.max(drag.start.row, drag.end.row) &&
                        column >= Math.min(drag.start.column, drag.end.column) && column <= Math.max(drag.start.column, drag.end.column));
                      return <td key={key} className={`production-calendar-day${selected ? " is-period-selected" : ""}`}
                        data-day-kind={kind} title={[dateLabel.format(date), label, description].filter(Boolean).join(" · ")} aria-label={description}>
                        {canEdit && editing ? (
                          <button className="production-calendar-cell-edit" type="button" disabled={saving}
                            data-calendar-row={index} data-calendar-column={column}
                            aria-label={`${entry.name}, ${dateLabel.format(date)}, ${description}`}
                            aria-expanded={picker?.trigger.dataset.calendarRow === String(index) &&
                              picker.trigger.dataset.calendarColumn === String(column)}
                            onPointerDown={(event) => {
                              if (event.pointerType !== "mouse" || event.button !== 0) return;
                              event.preventDefault();
                              setPicker(null);
                              const start = { row: index, column };
                              activeDrag.current = { start, end: start, pointerId: event.pointerId };
                              setDrag({ start, end: start });
                              event.currentTarget.setPointerCapture(event.pointerId);
                            }}
                            onPointerMove={(event) => {
                              const current = activeDrag.current;
                              if (!current || current.pointerId !== event.pointerId) return;
                              const end = cellAtPoint(event.clientX, event.clientY);
                              if (!end || (current.end.row === end.row && current.end.column === end.column)) return;
                              current.end = end;
                              setDrag({ start: current.start, end });
                            }}
                            onPointerUp={(event) => {
                              const current = activeDrag.current;
                              if (!current || current.pointerId !== event.pointerId) return;
                              activeDrag.current = null;
                              setDrag(null);
                              const hit = cellAtPoint(event.clientX, event.clientY);
                              openStatusPicker({ start: current.start, end: hit ?? current.end }, hit?.trigger ?? event.currentTarget);
                            }}
                            onLostPointerCapture={() => { activeDrag.current = null; setDrag(null); }}
                            onClick={(event) => {
                              if (event.detail !== 0 && (!(event.nativeEvent instanceof PointerEvent) || event.nativeEvent.pointerType === "mouse")) return;
                              const cell = { row: index, column };
                              openStatusPicker({ start: cell, end: cell }, event.currentTarget);
                            }}>
                            {status ? <span className="production-calendar-mark" data-status={status} aria-hidden="true">{statuses[status].mark}</span> : <span aria-hidden="true">+</span>}
                          </button>
                        ) : status && (
                          <a className="production-calendar-mark production-calendar-work-link" data-status={status}
                            href={`${pathFromSection("Работы за день")}?${new URLSearchParams({ date: key, position: String(entry.position) })}`}
                            aria-label={`Работы за ${dateLabel.format(date)} · ${entry.name} · ${description}`}
                            onClick={(event) => {
                              if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                              event.preventDefault();
                              onOpenWorks(key, entry.position);
                            }}>{statuses[status].mark}</a>
                        )}
                      </td>;
                    })}
                  </tr>
                  </Fragment>
                  );
                })}</tbody>
              </table>
            </div>
          </div>
          {!rows.length && <p className="production-calendar-message">{schedule.roster.length
            ? "По выбранным фильтрам инженеры не найдены."
            : `График на ${year} год пока пуст.`}</p>}
          </>
        )}
      </div>
      {pendingRemoval && (
        <ConfirmDialog title="Удалить инженера из графика?" confirmLabel="Удалить"
          onConfirm={() => void removeEngineer(pendingRemoval)} onCancel={() => setPendingRemoval(null)}>
          <p><strong>{pendingRemoval.name}</strong> — {monthNames[month]} {year} года.</p>
          <p>Удалятся строка и её дневные отметки за этот месяц. Записи за другие месяцы сохранятся.</p>
        </ConfirmDialog>
      )}
      {picker && createPortal(
        <div className="production-calendar-status-picker" ref={pickerRef} role="group" aria-label="Отметка дня"
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget) && event.relatedTarget !== picker.trigger) setPicker(null);
          }}>
          <div className="production-calendar-picker-heading">
            <strong>{picker.days.every(({ entry }) => entry.position === picker.days[0].entry.position)
              ? picker.days[0].entry.name : `Выбрано ячеек: ${picker.days.length}`}</strong>
            <span>{dateLabel.format(new Date(picker.days[0].date))}
              {picker.days.length > 1 && ` – ${dateLabel.format(new Date(picker.days[picker.days.length - 1].date))}`}
            </span>
          </div>
          {([...Object.keys(statuses), null] as (DayStatus | null)[]).map((status) => (
            <button key={status ?? "empty"} type="button" aria-pressed={picker.days.every(({ expectedStatus }) => expectedStatus === status)}
              onClick={() => {
                setPicker(null);
                picker.trigger.focus({ preventScroll: true });
                void saveDays(picker.days, status);
              }}>
              <span className="production-calendar-mark" data-status={status ?? "empty"} aria-hidden="true">{status ? statuses[status].mark : "–"}</span>
              <span>{status ? statuses[status].label : "Без отметки"}</span>
              {picker.days.every(({ expectedStatus }) => expectedStatus === status) && <Check size={14} aria-hidden="true" />}
            </button>
          ))}
        </div>,
        document.body
      )}
      <footer className="page-footer"><span>YouGile Operations Portal <span className="footer-version">{PORTAL_VERSION}</span></span></footer>
    </section>
  );
}
