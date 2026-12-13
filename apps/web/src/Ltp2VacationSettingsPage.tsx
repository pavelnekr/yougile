import { useEffect, useState, type FormEvent } from "react";
import { ArrowLeft, ChevronLeft, ChevronRight, Settings2 } from "lucide-react";
import { apiFetch } from "./apiClient.js";

type Employee = { id: string; displayName: string; login: string; allowanceDays: number; usedDays: number; plannedDays: number };
const endpoint = "/api/ltp2/team-vacations";

function EmployeeRow({ employee, year }: { employee: Employee; year: number }) {
  const [allowance, setAllowance] = useState(employee.allowanceDays);
  const [days, setDays] = useState(String(employee.allowanceDays));
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; error?: boolean }>();
  const valid = /^\d+$/.test(days) && Number(days) <= 366;
  const remaining = allowance - employee.usedDays - employee.plannedDays;

  async function save(event: FormEvent) {
    event.preventDefault();
    if (saving || !valid || Number(days) === allowance) return;
    setSaving(true);
    setFeedback(undefined);
    try {
      const response = await apiFetch(`${endpoint}/allowance`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ employeeId: employee.id, year, days: Number(days) })
      });
      const result = await response.json() as { days?: number; error?: string };
      if (!response.ok || result.days === undefined) throw new Error(result.error ?? "Не удалось сохранить лимит.");
      setAllowance(result.days);
      setDays(String(result.days));
      setFeedback({ text: "Сохранено" });
    } catch (error) {
      setFeedback({ text: error instanceof Error ? error.message : "Не удалось сохранить лимит.", error: true });
    } finally {
      setSaving(false);
    }
  }

  return (
    <tr>
      <th scope="row">{employee.displayName}<small>{employee.login}</small></th>
      <td>{employee.usedDays}</td>
      <td>{employee.plannedDays}</td>
      <td>{Math.max(0, remaining)}{remaining < 0 && <small>Сверх лимита: {-remaining}</small>}</td>
      <td>
        <form onSubmit={save}>
          <input
            type="number" min={0} max={366} step={1} required value={days} disabled={saving}
            aria-label={`Годовой лимит отпуска для ${employee.displayName}`}
            onChange={(event) => { setDays(event.target.value); setFeedback(undefined); }}
          />
          <button type="submit" className="text-button" disabled={saving || !valid || Number(days) === allowance}>
            {saving ? "Сохраняем…" : "Сохранить"}
          </button>
        </form>
        {feedback && <small role={feedback.error ? "alert" : "status"}>{feedback.text}</small>}
      </td>
    </tr>
  );
}

function TeamVacations({ year }: { year: number }) {
  const [employees, setEmployees] = useState<Employee[] | null>(null);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const response = await apiFetch(`${endpoint}?year=${year}`, { signal: controller.signal });
        const result = await response.json() as { employees?: Employee[]; error?: string };
        if (!response.ok || !result.employees) throw new Error(result.error ?? "Не удалось загрузить сведения об отпусках.");
        if (!controller.signal.aborted) setEmployees(result.employees);
      } catch (error) {
        if (!controller.signal.aborted) setError(error instanceof Error ? error.message : "Не удалось загрузить сведения об отпусках.");
      }
    }
    void load();
    return () => controller.abort();
  }, [year, retry]);

  if (error) return <div className="ltp2-settings-empty" role="alert">
    {error} <button className="text-button" type="button" onClick={() => { setError(""); setRetry(retry + 1); }}>Повторить</button>
  </div>;
  if (!employees) return <p className="ltp2-settings-empty" role="status">Загружаем сведения об отпусках…</p>;
  if (!employees.length) return <p className="ltp2-settings-empty">За вами пока не закреплены сотрудники.</p>;

  return (
    <div className="ltp2-team-scroll">
      <table className="ltp2-team-table" aria-label={`Дни отпуска сотрудников за ${year} год`}>
        <thead>
          <tr><th scope="col">Сотрудник</th><th scope="col">Использовано</th><th scope="col">Запланировано</th><th scope="col">Осталось</th><th scope="col">Годовой лимит</th></tr>
        </thead>
        <tbody>{employees.map((employee) => <EmployeeRow key={employee.id} employee={employee} year={year} />)}</tbody>
      </table>
    </div>
  );
}

export default function Ltp2VacationSettingsPage({ onBack }: { onBack: () => void }) {
  const [year, setYear] = useState(() => Number(new Intl.DateTimeFormat("ru-RU", { year: "numeric", timeZone: "Europe/Moscow" }).format(new Date())));
  return (
    <section className="section-view ltp2-settings-page">
      <div className="section-hero">
        <span className="section-hero-icon" aria-hidden="true"><Settings2 size={22} /></span>
        <div><h1>Настройки</h1></div>
        <button className="text-button" type="button" onClick={onBack}><ArrowLeft size={15} aria-hidden="true" /> Назад</button>
      </div>
      <section className="panel" aria-labelledby="ltp2-team-vacations">
        <header className="ltp2-calendar-bar">
          <div><h2 id="ltp2-team-vacations">Отпуска сотрудников</h2><p className="ltp2-team-note">Календарные дни</p></div>
          <div className="ltp2-calendar-navigation">
            <button type="button" className="icon-button" aria-label="Предыдущий год" disabled={year === 1900} onClick={() => setYear(year - 1)}><ChevronLeft size={16} /></button>
            <strong aria-live="polite">{year}</strong>
            <button type="button" className="icon-button" aria-label="Следующий год" disabled={year === 9999} onClick={() => setYear(year + 1)}><ChevronRight size={16} /></button>
          </div>
        </header>
        <TeamVacations key={year} year={year} />
      </section>
    </section>
  );
}
