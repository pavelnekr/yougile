import { useEffect, useState, type FormEvent } from "react";
import { CheckCircle2, LoaderCircle, Save } from "lucide-react";
import { apiFetch } from "./apiClient";

const endpoint = "/api/portal-config/r7";

export function R7ConfigPanel() {
  const [configured, setConfigured] = useState<boolean | null>(null);
  const [token, setToken] = useState("");
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState("");
  const [loadAttempt, setLoadAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();

    async function load() {
      try {
        const response = await apiFetch(endpoint, { signal: controller.signal });
        if (!response.ok) throw new Error();
        const data: { tokenConfigured: boolean } = await response.json();
        setConfigured(data.tokenConfigured);
      } catch {
        if (!controller.signal.aborted) setError("Не удалось загрузить настройки Р7.");
      }
    }

    void load();
    return () => controller.abort();
  }, [loadAttempt]);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || !token.trim()) return;
    setSaving(true);
    setError("");
    setSaved(false);

    try {
      const response = await apiFetch(endpoint, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: token.trim() })
      });
      if (!response.ok) throw new Error();
      setConfigured(true);
      setToken("");
      setSaved(true);
    } catch {
      setError("Не удалось сохранить API-токен Р7.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <div className="portal-config-section-heading">
        <h2>Р7</h2>
        {configured !== null && (
          <span className="portal-config-save-state">{configured ? "Токен настроен" : "Токен не настроен"}</span>
        )}
      </div>
      {configured === null ? (
        error ? (
          <div className="portal-config-feedback portal-config-feedback-error" role="alert">
            {error}
            <button className="text-button" type="button" onClick={() => {
              setError("");
              setLoadAttempt((attempt) => attempt + 1);
            }}>Повторить</button>
          </div>
        ) : (
          <div className="portal-config-loading" role="status">
            <LoaderCircle size={16} className="template-spinner" /> Загружаем настройки Р7…
          </div>
        )
      ) : (
        <form onSubmit={save}>
          <div className="portal-config-fields">
            <label className="field-label" htmlFor="portal-config-r7-token">
              <span>API-токен Р7</span>
              <input
                id="portal-config-r7-token"
                type="password"
                autoComplete="new-password"
                maxLength={4000}
                value={token}
                disabled={saving}
                placeholder={configured ? "Введите новый токен для замены" : "Вставьте API-токен"}
                onChange={(event) => {
                  setToken(event.target.value);
                  setError("");
                  setSaved(false);
                }}
              />
            </label>
          </div>
          {error && <div className="portal-config-feedback portal-config-feedback-error" role="alert">{error}</div>}
          {saved && (
            <div className="portal-config-feedback portal-config-feedback-success" role="status">
              <CheckCircle2 size={15} /> Токен сохранён
            </div>
          )}
          <div className="portal-config-actions">
            <button className="btn-primary" type="submit" disabled={saving || !token.trim()}>
              {saving ? <LoaderCircle size={15} className="template-spinner" /> : <Save size={15} />}
              {saving ? "Сохраняем…" : "Сохранить"}
            </button>
          </div>
        </form>
      )}
    </>
  );
}
