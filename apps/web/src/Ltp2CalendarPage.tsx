import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, CalendarDays, ChevronLeft, ChevronRight, Pencil, Plus, RotateCcw } from "lucide-react";
import { apiFetch } from "./apiClient";
import { PORTAL_VERSION } from "./version";

type Employee = { id: string; name: string; balance?: VacationBalance };
type Vacation = { id: string; employeeId: string; startDate: string; endDate: string; imported?: boolean };
type VacationBalance = { allowanceDays: number | null; plannedDays: number; remainingDays: number | null; excessDays: number };
type CalendarData = { employees: Employee[]; vacations: Vacation[]; balance: VacationBalance; sourceWarning?: string };
type VacationDraft = Pick<Vacation, "startDate" | "endDate"> & { id?: string; employeeId?: string };
type LoadState = { key: string; data?: CalendarData; error?: string };

const weekdays = [["Пн", "Понедельник"], ["Вт", "Вторник"], ["Ср", "Среда"], ["Чт", "Четверг"], ["Пт", "Пятница"], ["Сб", "Суббота"], ["Вс", "Воскресенье"]];
const monthFormat = new Intl.DateTimeFormat("ru-RU", { month: "long", timeZone: "UTC" });
const dayFormat = new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "long", timeZone: "UTC" });
const fullDateFormat = new Intl.DateTimeFormat("ru-RU", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "UTC" });
const moscowDateFormat = new Intl.DateTimeFormat("ru-RU", { year: "numeric", month: "2-digit", day: "2-digit", timeZone: "Europe/Moscow" });
const minYear = 1900;
const maxYear = 9999;
function vacationBackground(count: number) {
  if (count < 2) return undefined;
  const band = 100 / count;
  const separator = Math.min(2.5, band * 0.18);
  const stops = Array.from({ length: count }, (_, index) => {
    const start = index * band;
    const end = (index + 1) * band;
    return index === count - 1
      ? `var(--ltp2-vacation-color) ${start}% 100%`
      : `var(--ltp2-vacation-color) ${start}% ${end - separator}%, #f8fbff ${end - separator}% ${end}%`;
  });
  return `linear-gradient(135deg, ${stops.join(", ")})`;
}

function todayInMoscow() {
  const parts = moscowDateFormat.formatToParts(new Date());
  return ["year", "month", "day"].map((part) => parts.find(({ type }) => type === part)?.value).join("-");
}

function utcDate(date: string) {
  return new Date(`${date}T00:00:00Z`);
}

function makeMonth(month: string) {
  const first = `${month}-01`;
  const origin = utcDate(first);
  const year = origin.getUTCFullYear();
  const monthIndex = origin.getUTCMonth();
  const lastDay = new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
  const offset = (origin.getUTCDay() + 6) % 7;
  const length = Math.ceil((offset + lastDay) / 7) * 7;
  return {
    month,
    first,
    last: `${month}-${lastDay}`,
    label: monthFormat.format(origin),
    days: Array.from({ length }, (_, index) => {
      const day = index - offset + 1;
      return day < 1 || day > lastDay ? null : `${month}-${String(day).padStart(2, "0")}`;
    })
  };
}

function periodLabel({ startDate, endDate }: Vacation) {
  const start = fullDateFormat.format(utcDate(startDate));
  return startDate === endDate ? start : `${start} – ${fullDateFormat.format(utcDate(endDate))}`;
}

export default function Ltp2CalendarPage({ userId, canEdit, canEditTeam, onBack }: {
  userId: string;
  canEdit: boolean;
  canEditTeam: boolean;
  onBack: () => void;
}) {
  const today = todayInMoscow();
  const currentYear = Number(today.slice(0, 4));
  const [year, setYear] = useState(currentYear);
  const [employeeId, setEmployeeId] = useState("");
  const [selectedDay, setSelectedDay] = useState("");
  const [revision, setRevision] = useState(0);
  const [loadState, setLoadState] = useState<LoadState | null>(null);
  const [draft, setDraft] = useState<VacationDraft>({ startDate: "", endDate: "" });
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [editError, setEditError] = useState("");
  const [notice, setNotice] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const agendaRef = useRef<HTMLElement>(null);
  const months = useMemo(() => Array.from({ length: 12 }, (_, index) =>
    makeMonth(`${year}-${String(index + 1).padStart(2, "0")}`)
  ), [year]);
  const yearStart = `${year}-01-01`;
  const yearEnd = `${year}-12-31`;
  const activeStart = selectedDay || yearStart;
  const activeEnd = selectedDay || yearEnd;
  const requestKey = `${year}/${revision}`;
  const loaded = loadState?.key === requestKey ? loadState : null;
  const selectedEmployee = employeeId !== userId
    ? loaded?.data?.employees.find(({ id }) => id === employeeId)
    : undefined;
  const balance = selectedEmployee ? selectedEmployee.balance : loaded?.data?.balance;
  const balanceTitle = selectedEmployee?.name ?? "Мой отпуск";

  useEffect(() => {
    const controller = new AbortController();
    const query = new URLSearchParams({ year: String(year) });
    async function load() {
      try {
        const response = await apiFetch(`/api/ltp2/vacations?${query}`, { signal: controller.signal });
        const payload = await response.json() as Partial<CalendarData> & { error?: string };
        if (!response.ok || !payload.employees || !payload.vacations || !payload.balance) {
          throw new Error(payload.error ?? "Не удалось загрузить календарь отпусков.");
        }
        if (controller.signal.aborted) return;
        const { employees, vacations, balance, sourceWarning } = payload;
        setLoadState({ key: requestKey, data: { employees, vacations, balance, sourceWarning } });
        setEmployeeId((current) => employees.some(({ id }) => id === current) ? current : "");
      } catch (error) {
        if (!controller.signal.aborted) {
          setLoadState({ key: requestKey, error: error instanceof Error ? error.message : "Не удалось загрузить календарь отпусков." });
        }
      }
    }
    void load();
    return () => controller.abort();
  }, [requestKey, year]);

  const people = useMemo(() => new Map(loaded?.data?.employees.map(({ id, name }) => [id, name])), [loaded]);
  const visibleVacations = useMemo(() => {
    if (activeEnd < activeStart) return [];
    return (loaded?.data?.vacations ?? []).filter((entry) =>
      (!employeeId || entry.employeeId === employeeId) && entry.startDate <= activeEnd && entry.endDate >= activeStart
    ).sort((a, b) => a.startDate.localeCompare(b.startDate) || (people.get(a.employeeId) ?? "").localeCompare(people.get(b.employeeId) ?? "", "ru"));
  }, [activeEnd, activeStart, employeeId, loaded, people]);

  function changeYear(value: number) {
    if (value < minYear || value > maxYear) return;
    setYear(value);
    setSelectedDay("");
  }

  function openEditor(vacation?: Vacation) {
    const startDate = selectedDay || (today >= activeStart && today <= activeEnd ? today : activeStart);
    setDraft(vacation ?? { startDate, endDate: startDate });
    setEditError("");
    setConfirmDelete(false);
    dialog.current?.showModal();
  }

  async function submitVacation(remove = false) {
    if (saving || !canEdit || (remove && (!draft.id || draft.employeeId !== userId))) return;
    setSaving(true);
    setEditError("");
    setNotice("");
    try {
      const endpoint = draft.id ? `/api/ltp2/vacations/${encodeURIComponent(draft.id)}` : "/api/ltp2/vacations";
      const response = await apiFetch(endpoint, remove ? { method: "DELETE" } : {
        method: draft.id ? "PUT" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ startDate: draft.startDate, endDate: draft.endDate })
      });
      if (!response.ok) {
        const payload = await response.json() as { error?: string };
        throw new Error(payload.error ?? "Не удалось сохранить изменения.");
      }
      dialog.current?.close();
      if (!remove) {
        changeYear(Number(draft.startDate.slice(0, 4)));
        setEmployeeId(draft.employeeId ?? userId);
      }
      setRevision((current) => current + 1);
      setNotice(remove ? "Отпуск удалён." : "Отпуск сохранён.");
    } catch (error) {
      setEditError(error instanceof Error ? error.message : "Не удалось сохранить изменения.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="section-view ltp2-calendar-page">
      <div className="section-hero">
        <span className="section-hero-icon" aria-hidden="true"><CalendarDays size={22} /></span>
        <div><h1>Календарь отпусков</h1><p>Рабочее пространство «Календарь»</p></div>
        <button className="text-button" type="button" onClick={onBack}><ArrowLeft size={15} /> Назад</button>
      </div>

      {(balance || (loaded?.data?.employees.length ?? 0) > 1 || selectedDay) && <section className="panel ltp2-calendar-toolbar" aria-label="Сводка и фильтры отпусков">
        {(balance || selectedEmployee) && (
          <div className="ltp2-toolbar-balance" aria-label={`${balanceTitle}, отпуск за ${year} год`}>
            <div className="ltp2-toolbar-balance-main">
              <strong>{balanceTitle}</strong>
              {balance && balance.remainingDays !== null && <span>Осталось <b>{balance.remainingDays} дн.</b></span>}
            </div>
            {balance && balance.allowanceDays !== null && balance.allowanceDays > 0 && (
              <progress max={balance.allowanceDays} value={Math.min(balance.plannedDays, balance.allowanceDays)} aria-label="Доля запланированного отпуска" />
            )}
            <small>
              {balance ? <>Запланировано {balance.plannedDays}{balance.allowanceDays !== null ? ` из ${balance.allowanceDays}` : ""} дн.
                {balance.excessDays > 0 && <strong className="ltp2-toolbar-excess"> · Сверх лимита {balance.excessDays} дн.</strong>}
              </> : "Данные об отпуске недоступны"}
            </small>
          </div>
        )}
        <div className="ltp2-toolbar-filters">
          {(loaded?.data?.employees.length ?? 0) > 1 && (
            <>
              <div className="ltp2-toolbar-toggle" role="group" aria-label="Чьи отпуска показывать">
                <button type="button" aria-pressed={!employeeId} onClick={() => setEmployeeId("")}>Все</button>
                <button type="button" aria-pressed={employeeId === userId} onClick={() => setEmployeeId(userId)}>Мои</button>
              </div>
              <select className="ltp2-toolbar-employee" aria-label="Выбрать сотрудника" value={employeeId === userId ? "" : employeeId} onChange={(event) => setEmployeeId(event.target.value)}>
                <option value="">Сотрудник</option>
                {loaded?.data?.employees.filter(({ id }) => id !== userId).map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
              </select>
            </>
          )}
          {selectedDay && (
            <button className="outline-button" type="button" aria-label="Снять фильтр по дате" onClick={() => setSelectedDay("")}>
              <RotateCcw size={14} /> {dayFormat.format(utcDate(selectedDay))}
            </button>
          )}
        </div>
      </section>}

      {notice && <p className="ltp2-calendar-notice" role="status">{notice}</p>}
      {loaded?.data?.sourceWarning && <p className="ltp2-calendar-notice" role="status">{loaded.data.sourceWarning}</p>}
      <div className="ltp2-calendar-layout">
        <section className="panel ltp2-calendar-year" aria-labelledby="ltp2-calendar-year-heading">
          <div className="ltp2-calendar-bar">
            <div className="ltp2-calendar-year-caption">
              <h2 id="ltp2-calendar-year-heading">{year} год</h2>
              <span className="ltp2-calendar-legend"><span aria-hidden="true" /> Отпуск</span>
            </div>
            <div className="ltp2-calendar-navigation">
              <button className="icon-button" type="button" aria-label="Предыдущий год" disabled={year === minYear} onClick={() => changeYear(year - 1)}><ChevronLeft size={18} /></button>
              <button className="text-button" type="button" onClick={() => changeYear(currentYear)}>Текущий год</button>
              <button className="icon-button" type="button" aria-label="Следующий год" disabled={year === maxYear} onClick={() => changeYear(year + 1)}><ChevronRight size={18} /></button>
            </div>
          </div>
          <div className="ltp2-calendar-months" aria-busy={!loaded}>
            {months.map(({ month, label, days }) => (
              <section className="ltp2-calendar-month" key={month} aria-label={label}>
                <h3>{label}</h3>
                <div className="ltp2-calendar-grid">
                  {weekdays.map(([short, full]) => <abbr className="ltp2-calendar-weekday" key={short} title={full}>{short}</abbr>)}
                  {days.map((day, index) => {
                    if (!day) return <span key={index} className="ltp2-calendar-spacer" aria-hidden="true" />;
                    const inRange = day >= activeStart && day <= activeEnd;
                    const ids = inRange ? [...new Set(visibleVacations
                      .filter((entry) => entry.startDate <= day && day <= entry.endDate)
                      .map((entry) => entry.employeeId))].sort() : [];
                    const names = ids.map((id) => people.get(id) ?? "Сотрудник");
                    const background = vacationBackground(ids.length);
                    const selected = day === selectedDay;
                    const dayClass = ["ltp2-calendar-day", day === today && "is-today", !inRange && "is-muted", names.length > 0 && "has-vacation", index % 7 >= 5 && "is-weekend"].filter(Boolean).join(" ");
                    return (
                      <button key={day} className={dayClass} type="button" aria-pressed={selected}
                        style={background ? { background } : undefined}
                        aria-label={`${dayFormat.format(utcDate(day))}${names.length ? `, в отпуске: ${names.join(", ")}` : ""}`}
                        title={names.length ? names.join(", ") : undefined}
                        onClick={() => {
                          setSelectedDay(selected ? "" : day);
                          const agenda = agendaRef.current;
                          if (!selected && agenda && agenda.getBoundingClientRect().top > window.innerHeight - 100) {
                            agenda.scrollIntoView({ block: "start" });
                          }
                        }}>
                        <span className="ltp2-calendar-day-number" aria-current={day === today ? "date" : undefined}>{Number(day.slice(-2))}</span>
                        {names.length === 1 && <span className="ltp2-calendar-day-dot" aria-hidden="true" />}
                        {names.length > 1 && <span className="ltp2-calendar-day-count" aria-hidden="true">{names.length}</span>}
                      </button>
                    );
                  })}
                </div>
              </section>
            ))}
          </div>
        </section>

        <section ref={agendaRef} className="panel ltp2-calendar-agenda" aria-labelledby="ltp2-calendar-agenda-heading">
          <div className="ltp2-calendar-bar">
            <h2 id="ltp2-calendar-agenda-heading">Отпуска{selectedDay ? ` · ${dayFormat.format(utcDate(selectedDay))}` : ""}</h2>
            {canEdit && <button className="btn-primary" type="button" aria-haspopup="dialog" onClick={() => openEditor()}><Plus size={15} /> Добавить свой отпуск</button>}
          </div>
          {!loaded ? <p className="ltp2-calendar-placeholder" role="status">Загружаем отпуска…</p>
            : loaded.error ? (
              <div className="ltp2-calendar-placeholder" role="alert">
                <p>{loaded.error}</p>
                <button className="outline-button" type="button" onClick={() => setRevision((current) => current + 1)}>Повторить</button>
              </div>
            ) : visibleVacations.length ? (
              <ul className="ltp2-calendar-agenda-list">
                {visibleVacations.map((vacation) => (
                  <li key={vacation.id}>
                    <div><strong>
                      {people.get(vacation.employeeId)}
                    </strong><span>{periodLabel(vacation)}</span></div>
                    {canEdit && !vacation.imported && (vacation.employeeId === userId || canEditTeam) && (
                      <button className="icon-button" type="button" aria-label={`Изменить отпуск сотрудника ${people.get(vacation.employeeId)} за период ${periodLabel(vacation)}`} onClick={() => openEditor(vacation)}><Pencil size={16} /></button>
                    )}
                  </li>
                ))}
              </ul>
            ) : <p className="ltp2-calendar-placeholder">За выбранный период отпусков нет.</p>}
        </section>
      </div>

      {canEdit && (
        <dialog ref={dialog} className="ltp2-vacation-dialog" aria-labelledby="ltp2-vacation-title" onCancel={(event) => { if (saving) event.preventDefault(); }}>
          <form onSubmit={(event) => { event.preventDefault(); void submitVacation(confirmDelete); }}>
            <h2 id="ltp2-vacation-title">{confirmDelete ? "Удалить отпуск?" : draft.id ? "Изменить отпуск" : "Добавить отпуск"}</h2>
            {draft.employeeId && draft.employeeId !== userId && <p>{people.get(draft.employeeId)}</p>}
            {confirmDelete ? <p>Период исчезнет из календаря.</p> : (
              <div className="ltp2-vacation-fields">
                <label className="field-label">
                  <span>Начало отпуска</span>
                  <input type="date" required min="1900-01-01" max="9999-12-31" disabled={saving} value={draft.startDate} onChange={(event) => {
                    const startDate = event.target.value;
                    setDraft((current) => ({ ...current, startDate, endDate: current.endDate < startDate ? startDate : current.endDate }));
                    setEditError("");
                  }} />
                </label>
                <label className="field-label">
                  <span>Конец отпуска</span>
                  <input type="date" required min={draft.startDate || "1900-01-01"} max="9999-12-31" disabled={saving} value={draft.endDate} onChange={(event) => { setDraft((current) => ({ ...current, endDate: event.target.value })); setEditError(""); }} />
                </label>
              </div>
            )}
            {editError && <p className="assignment-error" role="alert">{editError}</p>}
            <div className="ltp2-vacation-actions">
              {draft.id && draft.employeeId === userId && !confirmDelete && <button className="text-button ltp2-vacation-delete" type="button" disabled={saving} onClick={() => { setConfirmDelete(true); setEditError(""); }}>Удалить</button>}
              <div className="modal-actions">
                <button className="outline-button" type="button" disabled={saving} onClick={() => {
                  if (confirmDelete) { setConfirmDelete(false); setEditError(""); }
                  else dialog.current?.close();
                }}>Отмена</button>
                <button className="btn-primary" type="submit" disabled={saving}>{saving ? "Подождите…" : confirmDelete ? "Удалить отпуск" : "Сохранить"}</button>
              </div>
            </div>
          </form>
        </dialog>
      )}
      <footer className="page-footer"><span>YouGile Operations Portal <span className="footer-version">{PORTAL_VERSION}</span></span></footer>
    </section>
  );
}
