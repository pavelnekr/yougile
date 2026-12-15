import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { ArrowLeft, CalendarDays, Check, Pencil } from "lucide-react";
import { apiFetch } from "./apiClient";
import { PORTAL_VERSION } from "./version";

const year = 2026;
const statuses = {
  work: { label: "Работа", mark: "Р" },
  vacation: { label: "Отпуск", mark: "От" },
  sick_leave: { label: "Больничный", mark: "Б" },
  business_trip: { label: "Командировка", mark: "К" },
  training_or_onboarding: { label: "Обучение или оформление", mark: "О" }
};
type Assignment = { service: string; shift: number | null };
type RosterEntry = Assignment & { id: string; name: string; monthStart: string; position: number; color: string | null };
type ScheduleDay = Assignment & {
  engineerId: string;
  date: string;
  status: keyof typeof statuses;
};
type Schedule = { roster: RosterEntry[]; days: ScheduleDay[] };
type DayStatus = ScheduleDay["status"];
type StatusPicker = {
  entry: RosterEntry;
  date: string;
  status: DayStatus | null;
  trigger: HTMLButtonElement;
};
const monthNames = Array.from({ length: 12 }, (_, index) =>
  new Intl.DateTimeFormat("ru-RU", { month: "long", timeZone: "UTC" }).format(new Date(Date.UTC(year, index, 1)))
);
const dateLabel = new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "long", timeZone: "UTC" });
const scheduleCollator = new Intl.Collator("ru-RU", { numeric: true });
const serviceOrder = ["Дежурная служба 1/3 (L1)", "Дежурная смена 1/3 (L2)", "Дневная смена 5/2"];

function compareServices(a: string, b: string) {
  const indexA = serviceOrder.indexOf(a);
  const indexB = serviceOrder.indexOf(b);
  return (indexA < 0 ? serviceOrder.length : indexA) -
    (indexB < 0 ? serviceOrder.length : indexB) || scheduleCollator.compare(a, b);
}

function isWeekend(date: Date) {
  const weekday = date.getUTCDay();
  return weekday === 0 || weekday === 6;
}

export default function ProductionCalendarPage({ canEdit, onBack }: { canEdit: boolean; onBack: () => void }) {
  const [schedule, setSchedule] = useState<Schedule>();
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const [month, setMonth] = useState(new Date().getFullYear() === year ? new Date().getMonth() : 0);
  const [engineerId, setEngineerId] = useState("");
  const [service, setService] = useState("");
  const [shift, setShift] = useState("");
  const [editing, setEditing] = useState(false);
  const [picker, setPicker] = useState<StatusPicker | null>(null);
  const [saving, setSaving] = useState(false);
  const [editError, setEditError] = useState("");
  const [notice, setNotice] = useState("");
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
    panel.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus({ preventScroll: true });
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
        const response = await apiFetch("/api/ltp2/production-calendar", { signal: controller.signal });
        const body = await response.json() as Schedule & { error?: string };
        if (!response.ok) throw new Error(body.error || "Не удалось загрузить график.");
        if (!Array.isArray(body.roster) || !Array.isArray(body.days)) throw new Error("Месячные списки инженеров недоступны.");
        if (!controller.signal.aborted) setSchedule(body);
      } catch (reason) {
        if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "Не удалось загрузить график.");
      }
    })();
    return () => controller.abort();
  }, [revision]);

  const monthStart = new Date(Date.UTC(year, month, 1)).toISOString().slice(0, 10);
  const monthKey = monthStart.slice(0, 7);
  const monthRoster = useMemo(() => (schedule?.roster ?? []).filter((entry) => entry.monthStart === monthStart), [schedule, monthStart]);
  const services = useMemo(() => [...new Set((schedule?.roster ?? []).map((entry) => entry.service))].sort(compareServices), [schedule]);
  const monthEngineers = useMemo(() => [...new Map(monthRoster.map(({ id, name }) => [id, { id, name }])).values()], [monthRoster]);
  const dates = Array.from({ length: new Date(Date.UTC(year, month + 1, 0)).getUTCDate() }, (_, index) =>
    new Date(Date.UTC(year, month, index + 1))
  );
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

  async function saveDay(entry: RosterEntry, date: string, initial: DayStatus | null, status: DayStatus | null) {
    if (!canEdit || saving || status === initial) return;
    setSaving(true);
    setEditError("");
    setNotice("");
    try {
      const response = await apiFetch("/api/ltp2/production-calendar/day", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ date, position: entry.position, engineerId: entry.id, expectedStatus: initial, status })
      });
      if (!response.ok) {
        if (response.status === 409) setRevision((value) => value + 1);
        const body = await response.json().catch(() => null) as { error?: string } | null;
        throw new Error(body?.error ?? "Не удалось сохранить отметку.");
      }
      setSchedule((current) => {
        if (!current) return current;
        const days = current.days.filter((day) => day.engineerId !== entry.id || day.date !== date);
        if (status !== null) days.push({ engineerId: entry.id, date, service: entry.service, shift: entry.shift, status });
        return { ...current, days };
      });
      setNotice(`${entry.name}, ${dateLabel.format(new Date(date))} — ${status ? statuses[status].label.toLowerCase() : "отметка снята"}.`);
    } catch (reason) {
      setEditError(reason instanceof Error ? reason.message : "Не удалось сохранить отметку.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="section-view production-calendar">
      <header className="section-hero">
        <span className="section-hero-icon" aria-hidden="true"><CalendarDays size={22} /></span>
        <div><h1>Производственный календарь</h1><p>График поддержки на {year} год</p></div>
        <button className="text-button" type="button" onClick={onBack}><ArrowLeft size={15} /> Назад</button>
      </header>
      {error ? (
        <div className="panel production-calendar-message" role="alert">
          <span>{error}</span>
          <button className="outline-button" type="button" onClick={() => { setError(""); setRevision((value) => value + 1); }}>Повторить</button>
        </div>
      ) : !schedule ? <p role="status">Загружаем график…</p> : (
        <div className="panel production-calendar-panel">
          <div className="production-calendar-filters">
            <label className="field-label"><span>Месяц</span>
              <select value={month} onChange={(event) => {
                const nextMonth = Number(event.target.value);
                const nextKey = new Date(Date.UTC(year, nextMonth, 1)).toISOString().slice(0, 7);
                if (engineerId && !schedule.roster.some((entry) => entry.id === engineerId && entry.monthStart.startsWith(nextKey))) {
                  setEngineerId("");
                }
                setMonth(nextMonth);
              }}>
                {monthNames.map((name, index) => <option key={name} value={index}>{name}</option>)}
              </select>
            </label>
            <label className="field-label"><span>Инженер</span>
              <select value={engineerId} onChange={(event) => setEngineerId(event.target.value)}>
                <option value="">Все инженеры</option>
                {monthEngineers.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
              </select>
            </label>
            <label className="field-label"><span>Служба</span>
              <select value={service} onChange={(event) => setService(event.target.value)}>
                <option value="">Все службы</option>
                {services.map((name) => <option key={name}>{name}</option>)}
              </select>
            </label>
            <label className="field-label"><span>Смена</span>
              <select value={shift} onChange={(event) => setShift(event.target.value)}>
                <option value="">Все смены</option>
                {[1, 2, 3, 4].map((number) => <option key={number} value={number}>Смена {number}</option>)}
                <option value="none">Без номера смены</option>
              </select>
            </label>
            {(engineerId || service || shift) && <button className="text-button" type="button" onClick={() => { setEngineerId(""); setService(""); setShift(""); }}>Сбросить</button>}
            {canEdit && <button className="outline-button" type="button" aria-pressed={editing} disabled={saving} onClick={() => setEditing(!editing)}>
              <Pencil size={15} /> {editing ? "Завершить редактирование" : "Редактировать график"}
            </button>}
          </div>
          {notice && <p className="production-calendar-message" role="status">{notice}</p>}
          {editError && <p className="production-calendar-message assignment-error" role="alert">{editError}</p>}
          <ul className="production-calendar-legend" aria-label="Обозначения">
            {Object.entries(statuses).map(([status, { mark, label }]) => (
              <li key={status}><span className="production-calendar-mark" data-status={status}>{mark}</span>{label}</li>
            ))}
          </ul>
          {rows.length ? (
            <div className="production-calendar-grid" style={{ "--calendar-days": dates.length } as CSSProperties}>
            <div className="production-calendar-sticky" aria-hidden="true">
              <div className="production-calendar-sticky-track" ref={stickyHeader}>
                <div className="production-calendar-sticky-row">
                  <span>Инженер</span>
                  {dates.map((date) => <span key={date.toISOString()} className={isWeekend(date) ? "is-weekend" : undefined}>{date.getUTCDate()}</span>)}
                </div>
              </div>
            </div>
            <div className="production-calendar-scroll" role="region" aria-label="График инженеров" tabIndex={0}
              onScroll={(event) => { if (stickyHeader.current) stickyHeader.current.scrollLeft = event.currentTarget.scrollLeft; }}>
              <table aria-label={`График инженеров, ${monthNames[month]} ${year}`}>
                <thead><tr><th scope="col">Инженер</th>{dates.map((date) => (
                  <th key={date.toISOString()} scope="col" className={isWeekend(date) ? "is-weekend" : undefined} title={dateLabel.format(date)}>{date.getUTCDate()}</th>
                ))}</tr></thead>
                <tbody>{rows.map(({ entry, days }, index) => {
                  const previous = rows[index - 1]?.entry;
                  const startsService = previous?.service !== entry.service;
                  const startsShift = entry.shift !== null && (startsService || previous?.shift !== entry.shift);
                  const dutyLevel = entry.service.match(/\((L[12])\)$/)?.[1];
                  const serviceTitle = dutyLevel ? `Дежурная смена ${dutyLevel}` : entry.service;
                  return (
                  <Fragment key={entry.position}>
                  {startsService && (
                    <tr className="production-calendar-service-heading">
                      <td colSpan={dates.length + 1}><strong>{serviceTitle}</strong></td>
                    </tr>
                  )}
                  {startsShift && (
                    <tr className="production-calendar-shift-heading">
                      <td colSpan={dates.length + 1}><strong>Смена {entry.shift}</strong></td>
                    </tr>
                  )}
                  <tr>
                    <th scope="row" style={entry.color ? { backgroundColor: entry.color } : undefined}>
                      <strong>{entry.name}</strong>
                    </th>
                    {dates.map((date) => {
                      const key = date.toISOString().slice(0, 10);
                      const status = days.get(key);
                      const description = status ? statuses[status].label : "Нет отметки";
                      return <td key={key} className={isWeekend(date) ? "production-calendar-day is-weekend" : "production-calendar-day"} title={`${dateLabel.format(date)} · ${description}`} aria-label={description}>
                        {canEdit && editing ? (
                          <button className="production-calendar-cell-edit" type="button" disabled={saving}
                            aria-label={`${entry.name}, ${dateLabel.format(date)}, ${description}`}
                            aria-expanded={picker?.entry.position === entry.position && picker.date === key}
                            onClick={(event) => {
                              const trigger = event.currentTarget;
                              setPicker((current) => current?.trigger === trigger ? null : { entry, date: key, status: status ?? null, trigger });
                            }}>
                            {status ? <span className="production-calendar-mark" data-status={status} aria-hidden="true">{statuses[status].mark}</span> : <span aria-hidden="true">+</span>}
                          </button>
                        ) : status && <span className="production-calendar-mark" data-status={status} aria-hidden="true">{statuses[status].mark}</span>}
                      </td>;
                    })}
                  </tr>
                  </Fragment>
                  );
                })}</tbody>
              </table>
            </div>
            </div>
          ) : <p className="production-calendar-message">По выбранным фильтрам инженеры не найдены.</p>}
        </div>
      )}
      {picker && createPortal(
        <div className="production-calendar-status-picker" ref={pickerRef} role="group" aria-label="Отметка дня"
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget) && event.relatedTarget !== picker.trigger) setPicker(null);
          }}>
          <div className="production-calendar-picker-heading">
            <strong>{picker.entry.name}</strong>
            <span>{dateLabel.format(new Date(picker.date))}</span>
          </div>
          {([...Object.keys(statuses), null] as (DayStatus | null)[]).map((status) => (
            <button key={status ?? "empty"} type="button" aria-pressed={picker.status === status}
              onClick={() => {
                setPicker(null);
                picker.trigger.focus({ preventScroll: true });
                void saveDay(picker.entry, picker.date, picker.status, status);
              }}>
              <span className="production-calendar-mark" data-status={status ?? "empty"} aria-hidden="true">{status ? statuses[status].mark : "–"}</span>
              <span>{status ? statuses[status].label : "Без отметки"}</span>
              {picker.status === status && <Check size={14} aria-hidden="true" />}
            </button>
          ))}
        </div>,
        document.body
      )}
      <footer className="page-footer"><span>YouGile Operations Portal <span className="footer-version">{PORTAL_VERSION}</span></span></footer>
    </section>
  );
}
