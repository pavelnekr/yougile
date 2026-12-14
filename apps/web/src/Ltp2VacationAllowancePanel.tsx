import { useEffect, useState } from "react";
import { apiFetch } from "./apiClient";

type EmployeeOption = { id: string; displayName: string; login: string };
const endpoint = "/api/admin/ltp2/vacation-allowances";

export default function Ltp2VacationAllowancePanel({ employees }: { employees: EmployeeOption[] }) {
  const [employeeId, setEmployeeId] = useState("");
  const [year, setYear] = useState(() => new Intl.DateTimeFormat("ru-RU", { timeZone: "Europe/Moscow", year: "numeric" }).format(new Date()));
  const [days, setDays] = useState("");
  const [loadedKey, setLoadedKey] = useState("");
  const [reload, setReload] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const validYear = /^\d{4}$/.test(year) && Number(year) >= 1900;
  const key = employeeId && validYear ? `${employeeId}/${year}` : "";
  const loading = Boolean(key && key !== loadedKey);
  const validDays = !days || (/^\d+$/.test(days) && Number(days) <= 366);

  useEffect(() => {
    if (!employeeId || !validYear) return;
    const controller = new AbortController();
    async function load() {
      try {
        const query = new URLSearchParams({ employeeId, year });
        const response = await apiFetch(`${endpoint}?${query}`, { signal: controller.signal });
        const data = await response.json() as { days?: number | null; error?: string };
        if (!response.ok || data.days === undefined) throw new Error(data.error ?? "Не удалось загрузить лимит отпуска.");
        if (controller.signal.aborted) return;
        setDays(data.days === null ? "" : String(data.days));
        setLoadedKey(key);
      } catch (reason) {
        if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "Не удалось загрузить лимит отпуска.");
      }
    }
    void load();
    return () => controller.abort();
  }, [employeeId, key, reload, validYear, year]);

  function resetFormState() {
    setLoadedKey("");
    setDays("");
    setError("");
    setNotice("");
  }

  async function saveAllowance() {
    if (!key || loading || saving || !validDays) return;
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const response = await apiFetch(endpoint, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ employeeId, year: Number(year), days: days ? Number(days) : null })
      });
      const data = await response.json() as { days?: number | null; error?: string };
      if (!response.ok || data.days === undefined) throw new Error(data.error ?? "Не удалось сохранить лимит отпуска.");
      setDays(data.days === null ? "" : String(data.days));
      setNotice(data.days === null ? "Лимит снят." : "Лимит сохранён.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Не удалось сохранить лимит отпуска.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <details className="panel admin-vacation-allowance">
      <summary>Лимиты отпусков 2ЛТП</summary>
      <form onSubmit={(event) => { event.preventDefault(); void saveAllowance(); }}>
        <label className="field-label">
          <span>Сотрудник</span>
          <select value={employeeId} disabled={saving} onChange={(event) => { resetFormState(); setEmployeeId(event.target.value); }}>
            <option value="">Выберите сотрудника</option>
            {employees.map(({ id, displayName, login }) => <option key={id} value={id}>{displayName} · {login}</option>)}
          </select>
        </label>
        <label className="field-label">
          <span>Год</span>
          <input type="number" min={1900} max={9999} required value={year} disabled={saving} onChange={(event) => { resetFormState(); setYear(event.target.value); }} />
        </label>
        <label className="field-label">
          <span>Календарные дни</span>
          <input type="number" min={0} max={366} step={1} value={days} placeholder="Лимит не задан" disabled={!key || loading || saving} onChange={(event) => { setDays(event.target.value); setNotice(""); }} />
        </label>
        <button type="submit" className="btn-primary" disabled={!key || loading || saving || !validDays}>{saving ? "Сохраняем…" : "Сохранить лимит"}</button>
        <p className="admin-vacation-hint">Пустое поле снимает лимит на выбранный год.</p>
        {loading && !error && <p className="admin-vacation-hint" role="status">Загружаем лимит…</p>}
        {error && (
          <div className="admin-vacation-hint" role="alert">
            {error}
            {loading && <button className="text-button" type="button" onClick={() => { setError(""); setReload((current) => current + 1); }}>Повторить</button>}
          </div>
        )}
        {notice && <p className="admin-vacation-hint" role="status">{notice}</p>}
      </form>
    </details>
  );
}
