import { useEffect, useState } from "react";
import { CheckCircle2, LoaderCircle, Save } from "lucide-react";
import { apiFetch } from "./apiClient";

const endpoint = "/api/portal-config/production-calendar";
type CheckResult = { role: string; issues: string[]; editingIssues: string[] };

export default function ProductionCalendarConfig({ connectionConfigured }: { connectionConfigured: boolean }) {
  const [schema, setSchema] = useState("");
  const [savedSchema, setSavedSchema] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<CheckResult | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const load = async () => {
      try {
        const response = await apiFetch(endpoint, { signal: controller.signal });
        if (!response.ok) throw new Error("Не удалось загрузить настройку календаря.");
        const data = await response.json() as { schema: string; configured: boolean };
        if (controller.signal.aborted) return;
        setSchema(data.schema);
        setSavedSchema(data.configured ? data.schema : null);
      } catch {
        if (!controller.signal.aborted) setError("Не удалось загрузить настройку календаря. Обновите страницу.");
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    };
    void load();
    return () => controller.abort();
  }, []);

  const save = async () => {
    setSaving(true);
    setResult(null);
    setError("");
    try {
      const response = await apiFetch(endpoint, {
        method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ schema: schema.trim() })
      });
      const data = await response.json() as Partial<CheckResult> & { schema?: string; error?: string };
      if (data.role && data.issues && data.editingIssues) {
        setResult({ role: data.role, issues: data.issues, editingIssues: data.editingIssues });
      }
      if (response.status === 422 && data.issues?.length) return;
      if (!response.ok || !data.schema) throw new Error(data.error ?? "Не удалось сохранить схему календаря.");
      setSchema(data.schema);
      setSavedSchema(data.schema);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Не удалось проверить схему календаря.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <form className="portal-config-production-calendar" onSubmit={(event) => { event.preventDefault(); void save(); }}>
      <div className="portal-config-section-heading">
        <div>
          <h2>Производственный календарь</h2>
          <p>Календарь использует сохранённое выше подключение PostgreSQL.</p>
        </div>
        {savedSchema && <span className="portal-config-save-state">Активная схема: {savedSchema}</span>}
      </div>
      <div className="portal-config-fields">
        <label className="field-label">
          <span>Схема производственного календаря</span>
          <input required maxLength={63} value={schema} autoComplete="off" disabled={loading || saving}
            onChange={(event) => { setSchema(event.target.value); setError(""); setResult(null); }} />
        </label>
      </div>
      {!connectionConfigured && <p className="portal-config-note">Сначала сохраните подключение PostgreSQL выше.</p>}
      {error && <div className="portal-config-feedback portal-config-feedback-error" role="alert">{error}</div>}
      {result && (
        result.issues.length ? (
          <div className="portal-config-feedback portal-config-feedback-error" role="alert">
            <div><strong>Проверка роли {result.role}</strong><ul>{result.issues.map((issue) => <li key={issue}>{issue}</li>)}</ul></div>
          </div>
        ) : (
          <div role="status">
            <div className="portal-config-feedback portal-config-feedback-success"><CheckCircle2 size={15} /> Схема сохранена. Таблицы, столбцы и права чтения роли {result.role} проверены.</div>
            {result.editingIssues.length > 0 && (
              <div className="portal-config-note">
                <div>
                  <strong>Редактирование графика для роли «{result.role}»</strong>
                  <ul>{result.editingIssues.map((issue) => <li key={issue}>{issue}</li>)}</ul>
                </div>
              </div>
            )}
          </div>
        )
      )}
      <div className="portal-config-actions">
        <button type="submit" className="btn-primary" disabled={loading || saving || !connectionConfigured || !schema.trim()}>
          {saving ? <LoaderCircle size={15} className="template-spinner" /> : <Save size={15} />}
          {saving ? "Проверяем…" : "Проверить и сохранить схему"}
        </button>
      </div>
    </form>
  );
}
