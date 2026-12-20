import { useEffect, useState, type FormEvent } from "react";
import { ChevronLeft, ChevronRight, Plus, Trash2 } from "lucide-react";
import { apiFetch } from "./apiClient";

type CalendarEvent = { id: string; date: string; title: string; time: string };
type Vacation = { id: string; startDate: string; endDate: string };
const weekdays = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];
const monthLabel = new Intl.DateTimeFormat("ru", { month: "long", year: "numeric" });
const dayLabel = new Intl.DateTimeFormat("ru", { weekday: "long", day: "numeric", month: "long" });
const vacationDate = new Intl.DateTimeFormat("ru", { dateStyle: "short", timeZone: "UTC" });

function dateKey(date: Date) {
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map((value) => String(value).padStart(2, "0")).join("-");
}

export default function ProfileCalendar({ userId }: { userId: string }) {
  const storageKey = "portal-profile-calendar:" + userId;
  const [selected, setSelected] = useState(() => new Date());
  const [events, setEvents] = useState<CalendarEvent[]>(() => {
    try {
      const stored: unknown = JSON.parse(localStorage.getItem(storageKey) ?? "[]");
      return Array.isArray(stored) ? stored.filter((item) => item && ["id", "date", "title", "time"].every((key) => typeof item[key] === "string")) : [];
    } catch { return []; }
  });
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState("");
  const year = selected.getFullYear();
  const [vacationData, setVacationData] = useState<{ year: number; vacations: Vacation[]; error?: string }>();
  useEffect(() => {
    const controller = new AbortController();
    async function loadVacations() {
      try {
        const response = await apiFetch(`/api/ltp2/vacations/me?year=${year}`, { signal: controller.signal });
        const data = await response.json() as { vacations?: Vacation[]; error?: string };
        if (!response.ok || !Array.isArray(data.vacations)) throw new Error(data.error || "Не удалось загрузить отпуска.");
        if (!controller.signal.aborted) setVacationData({ year, vacations: data.vacations });
      } catch (reason) {
        if (!controller.signal.aborted) setVacationData({ year, vacations: [], error: reason instanceof Error ? reason.message : "Не удалось загрузить отпуска." });
      }
    }
    void loadVacations();
    return () => controller.abort();
  }, [year]);

  const vacations = vacationData?.year === year ? vacationData.vacations : [];
  const month = selected.getMonth();
  const first = new Date(year, month, 1);
  const offset = (first.getDay() + 6) % 7;
  const size = Math.ceil((offset + new Date(year, month + 1, 0).getDate()) / 7) * 7;
  const selectedKey = dateKey(selected);
  const today = dateKey(new Date());
  const dayEvents = events.filter((event) => event.date === selectedKey).sort((a, b) => a.time.localeCompare(b.time));
  const dayVacations = vacations.filter(({ startDate, endDate }) => startDate <= selectedKey && selectedKey <= endDate);

  function save(next: CalendarEvent[]) {
    try {
      localStorage.setItem(storageKey, JSON.stringify(next));
      setEvents(next);
      setError("");
      return true;
    } catch {
      setError("Не удалось сохранить календарь в этом браузере.");
      return false;
    }
  }

  function select(date: Date) {
    setSelected(date);
    setAdding(false);
    setError("");
  }

  function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const title = String(data.get("title") ?? "").trim();
    if (!title) return;
    const id = Date.now().toString(36) + Math.random().toString(36).slice(2);
    if (save([...events, { id, date: selectedKey, title, time: String(data.get("time") ?? "") }])) setAdding(false);
  }

  return (
    <section className="profile-calendar panel" aria-labelledby="profile-calendar-title">
      <div className="profile-calendar-header">
        <div><h2 id="profile-calendar-title">Календарь</h2><p>{monthLabel.format(first)}</p></div>
        <div className="profile-calendar-nav">
          <button type="button" aria-label="Предыдущий месяц" onClick={() => select(new Date(year, month - 1, 1))}><ChevronLeft size={17} /></button>
          <button type="button" onClick={() => select(new Date())}>Сегодня</button>
          <button type="button" aria-label="Следующий месяц" onClick={() => select(new Date(year, month + 1, 1))}><ChevronRight size={17} /></button>
        </div>
      </div>
      <div className="profile-calendar-layout">
        <div className="profile-calendar-grid">
          {weekdays.map((day) => <span className="profile-calendar-weekday" key={day}>{day}</span>)}
          {Array.from({ length: size }, (_, index) => {
            const date = new Date(year, month, index - offset + 1);
            const key = dateKey(date);
            const count = events.filter((event) => event.date === key).length;
            const hasVacation = vacations.some(({ startDate, endDate }) => startDate <= key && key <= endDate);
            return <button key={key} type="button" className={[date.getMonth() === month ? "" : "is-outside", hasVacation ? "has-vacation" : ""].join(" ")}
              aria-label={dayLabel.format(date) + (hasVacation ? ". Отпуск" : "") + (count ? ". Событий: " + count : "")}
              aria-current={key === today ? "date" : undefined} aria-pressed={key === selectedKey} onClick={() => select(date)}>
              {date.getDate()}
              {count > 0 && <span className="profile-calendar-dots" aria-hidden="true">{"•".repeat(Math.min(3, count))}</span>}
            </button>;
          })}
        </div>
        <div className="profile-calendar-agenda">
          <div className="profile-calendar-agenda-header">
            <h3>{dayLabel.format(selected)}</h3>
            <button type="button" className="text-button" onClick={() => setAdding((value) => !value)} aria-expanded={adding}>
              <Plus size={15} aria-hidden="true" /> Добавить
            </button>
          </div>
          {adding && <form className="profile-calendar-form" onSubmit={add}>
            <label>Событие<input name="title" required maxLength={160} /></label>
            <label>Время<input name="time" type="time" /></label>
            <button className="btn-primary" type="submit">Сохранить</button>
          </form>}
          {error && <p role="alert">{error}</p>}
          {vacationData?.year !== year && <p role="status">Загружаем отпуска…</p>}
          {vacationData?.year === year && vacationData.error && <p role="alert">{vacationData.error}</p>}
          {dayVacations.length === 0 && dayEvents.length === 0 && vacationData?.year === year && !vacationData.error
            ? <p>На этот день событий нет.</p> : <ul>
            {dayVacations.map(({ id, startDate, endDate }) => <li key={`vacation-${id}`} className="profile-calendar-vacation">
              <div><strong>Отпуск</strong><span>{vacationDate.format(new Date(startDate))} – {vacationDate.format(new Date(endDate))}</span></div>
            </li>)}
            {dayEvents.map((event) => <li key={event.id}>
              <div>{event.time && <time>{event.time}</time>}<strong>{event.title}</strong></div>
              <button type="button" aria-label={"Удалить событие «" + event.title + "»"} onClick={() => save(events.filter(({ id }) => id !== event.id))}><Trash2 size={15} /></button>
            </li>)}
          </ul>}
        </div>
      </div>
    </section>
  );
}
