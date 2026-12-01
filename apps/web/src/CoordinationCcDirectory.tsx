import { useEffect, useState, type FormEvent } from "react";
import { Save } from "lucide-react";
import { apiFetch } from "./apiClient";

type Groups = { regions: Record<string, string>; contractors: Record<string, string> };
type GroupFields = { name: string; emails: string[] }[];
const endpoint = "/api/coordination/operator-contacts/cc-directory";

export default function CoordinationCcDirectory() {
  const [groups, setGroups] = useState<Groups | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    const toFields = (fields: GroupFields) => Object.fromEntries(fields.map(({ name, emails }) => [name, emails.join("; ")]));
    void apiFetch(endpoint, { signal: controller.signal }).then(async (response) => {
      const data = await response.json() as { regions: GroupFields; contractors: GroupFields; error?: string };
      if (!response.ok) throw new Error(data.error ?? "Не удалось загрузить адреса.");
      if (!controller.signal.aborted) setGroups({ regions: toFields(data.regions), contractors: toFields(data.contractors) });
    }).catch((cause: unknown) => {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "Не удалось загрузить адреса.");
    });
    return () => controller.abort();
  }, []);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!groups || saving) return;
    setSaving(true);
    setError("");
    setNotice("");
    const toAddresses = (fields: Record<string, string>) => Object.fromEntries(
      Object.entries(fields).map(([name, value]) => [name, value.split(/[;\r\n]/).map((part) => part.trim()).filter(Boolean)])
    );
    try {
      const response = await apiFetch(endpoint, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ regions: toAddresses(groups.regions), contractors: toAddresses(groups.contractors) })
      });
      if (!response.ok) {
        const data = await response.json() as { error?: string };
        throw new Error(data.error ?? "Не удалось сохранить адреса.");
      }
      setNotice("Адреса сохранены.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Не удалось сохранить адреса.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="coordination-settings-subsection">
      <h2>Копия писем АВР по регионам и подрядчикам</h2>
      <p>Укажите до 15 адресов в каждом поле. Разделяйте адреса точкой с запятой или новой строкой.</p>
      {!groups && !error && <p role="status">Загружаем адреса…</p>}
      {groups && <form onSubmit={save}>
        {([["regions", "Регионы"], ["contractors", "Подрядчики"]] as const).map(([key, title]) => (
          <fieldset key={key} disabled={saving}>
            <legend>{title}</legend>
            {Object.entries(groups[key]).map(([name, value]) => (
              <label className="field-label" key={name}>
                {name}
                <textarea rows={2} value={value} autoCapitalize="none" spellCheck={false} onChange={(event) => {
                  const address = event.target.value;
                  setGroups((current) => current && ({ ...current, [key]: { ...current[key], [name]: address } }));
                  setNotice("");
                  setError("");
                }} />
              </label>
            ))}
          </fieldset>
        ))}
        <div className="operator-contacts-actions">
          <button type="submit" className="btn-primary" disabled={saving}><Save size={15} />{saving ? "Сохраняем…" : "Сохранить адреса"}</button>
        </div>
      </form>}
      {error && <p className="portal-config-feedback portal-config-feedback-error" role="alert">{error}</p>}
      {notice && <p className="portal-config-feedback portal-config-feedback-success" role="status">{notice}</p>}
    </section>
  );
}
