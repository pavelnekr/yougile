import { useEffect, useState } from "react";
import { ArrowLeft, Clock3 } from "lucide-react";
import { apiFetch } from "./apiClient";
import { compareServices, statuses, type DayStatus } from "./productionCalendar";
import { PORTAL_VERSION } from "./version";

type DayRow = { position: number; id: string; name: string; service: string; shift: number | null; status: DayStatus | null };

const hours = Array.from({ length: 24 }, (_, hour) => `${String(hour).padStart(2, "0")}:00`);
const dayLabel = new Intl.DateTimeFormat("ru-RU", { dateStyle: "full", timeZone: "UTC" });

function parseDay(value: string | null) {
  if (!value || !/^(19\d{2}|[2-9]\d{3})-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value ? date : null;
}

export default function ProductionCalendarDayPage({ date, position, onBack }: {
  date: string | null; position?: string | null; onBack: (month: string | null) => void;
}) {
  const day = parseDay(date);
  const dateKey = day && date;
  const worksView = position !== undefined;
  const invalidPosition = worksView && (!position || !/^[1-9]\d{0,9}$/.test(position) || Number(position) > 2147483647);
  const [rows, setRows] = useState<DayRow[]>();
  const [engineer, setEngineer] = useState("");
  const [service, setService] = useState("");
  const [shift, setShift] = useState("");
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    if (!dateKey || invalidPosition) return;
    const controller = new AbortController();
    const load = async () => {
      try {
        const query = new URLSearchParams({ date: dateKey });
        if (position) query.set("position", position);
        const response = await apiFetch(`/api/ltp2/production-calendar/day?${query}`, { signal: controller.signal });
        const data = await response.json() as { rows?: DayRow[]; error?: string };
        if (!response.ok || !Array.isArray(data.rows)) throw new Error(data.error ?? "Не удалось загрузить график на день.");
        if (!controller.signal.aborted) setRows(data.rows);
      } catch (reason) {
        if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "Не удалось загрузить график на день.");
      }
    };
    void load();
    return () => controller.abort();
  }, [dateKey, invalidPosition, position, revision]);

  const engineers = [...new Map(rows?.map((row) => [row.id, row.name])).entries()];
  const services = [...new Set(rows?.map((row) => row.service))].sort(compareServices);
  const shifts = [...new Set(rows?.map((row) => row.shift))].sort((a, b) => (a ?? 0) - (b ?? 0));
  const filtered = rows?.filter((row) => (!engineer || engineer === row.id) && (!service || service === row.service) &&
    (!shift || shift === String(row.shift)));
  const selectedEngineer = worksView ? rows?.[0] : null;

  return (
    <section className="section-view production-calendar production-calendar-day-page">
      <header className="section-hero">
        <span className="section-hero-icon" aria-hidden="true"><Clock3 size={22} /></span>
        <div>
          <h1>{worksView ? "Работы за день" : "График на день"}</h1>
          {day && <p>{selectedEngineer && `${selectedEngineer.name} · `}{dayLabel.format(day)}</p>}
        </div>
        <button className="text-button" type="button" onClick={() => onBack(dateKey?.slice(0, 7) ?? null)}><ArrowLeft size={15} /> Назад</button>
      </header>
      <div className="panel production-calendar-panel">
        {!dateKey || invalidPosition ? <p className="production-calendar-message" role="alert">Откройте нужную {worksView ? "отметку" : "дату"} из производственного календаря.</p> : error ? (
          <div className="production-calendar-message" role="alert">
            <span>{error}</span>
            <button className="outline-button" type="button" onClick={() => { setError(""); setRevision((value) => value + 1); }}>Повторить</button>
          </div>
        ) : !rows ? <p className="production-calendar-message" role="status">Загружаем график…</p> : worksView && !selectedEngineer ? (
          <p className="production-calendar-message" role="status">Инженер не найден в графике на выбранный день.</p>
        ) : (
          <>
            {!worksView && <div className="production-calendar-filters">
              <label className="field-label production-calendar-engineer"><span>Инженер</span>
                <select value={engineer} onChange={(event) => setEngineer(event.target.value)}>
                  <option value="">Все инженеры</option>
                  {engineers.map(([id, name]) => <option value={id} key={id}>{name}</option>)}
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
                  {shifts.map((number) => <option key={String(number)} value={String(number)}>{number === null ? "Без номера смены" : `Смена ${number}`}</option>)}
                </select>
              </label>
              {(engineer || service || shift) && <button type="button" className="text-button" onClick={() => { setEngineer(""); setService(""); setShift(""); }}>Сбросить</button>}
            </div>}
            {worksView || filtered?.length ? (
              <>
                {!worksView && <p className="production-calendar-hour-note" id="production-calendar-hour-note">В графике указаны отметки за день. Часы начала и окончания работы пока не заданы.</p>}
                <div className="production-calendar-grid production-calendar-hour-grid">
                  <div className="production-calendar-scroll" role="region" aria-label="Почасовой график" tabIndex={0}>
                    <table aria-label={worksView ? "Работы и часы" : "Инженеры и часы"} aria-describedby={worksView ? undefined : "production-calendar-hour-note"}>
                      <thead><tr><th scope="col">{worksView ? "Наименование работы" : "Инженер"}</th>{hours.map((hour, index) => (
                        <th scope="col" key={hour} aria-label={index === 23 ? "С 23:00 до 24:00" : undefined}>
                          <span className="production-calendar-hour-label"><span>{hour}</span>{index === 23 && <span>24:00</span>}</span>
                        </th>
                      ))}</tr></thead>
                      <tbody>{worksView ? (
                        <tr>
                          <th scope="row">Работы пока не добавлены</th>
                          {hours.map((hour) => <td key={hour} />)}
                        </tr>
                      ) : filtered?.map((row) => {
                        const status = row.status ? statuses[row.status] : null;
                        return <tr key={row.position}>
                          <th scope="row">
                            <div className="production-calendar-hour-person">
                              <div>
                                <strong>{row.name}</strong>
                                <span className="production-calendar-hour-assignment">{row.service}{row.shift !== null && ` · смена ${row.shift}`}</span>
                              </div>
                              {status && <span className="production-calendar-mark" data-status={row.status} role="img" aria-label={status.label} title={status.label}>{status.mark}</span>}
                            </div>
                          </th>
                          {hours.map((hour) => <td key={hour} />)}
                        </tr>;
                      })}</tbody>
                    </table>
                  </div>
                </div>
              </>
            ) : <p className="production-calendar-message" role="status">{rows.length ? "По выбранным фильтрам инженеры не найдены." : "На этот месяц состав смен не задан."}</p>}
          </>
        )}
      </div>
      <footer className="page-footer"><span>YouGile Operations Portal <span className="footer-version">{PORTAL_VERSION}</span></span></footer>
    </section>
  );
}
