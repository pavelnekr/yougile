import { useEffect, useState, type FormEvent } from "react";
import { Save } from "lucide-react";
import { apiFetch } from "./apiClient";

type Groups = { regions: Record<string, string>; contractors: Record<string, string> };
type GroupFields = { name: string; emails: string[] }[];

export default function CoordinationCcDirectory({ apiPrefix }: { apiPrefix: string }) {
  const endpoint = `${apiPrefix}/operator-contacts/cc-directory`;
  const [groups, setGroups] = useState<Groups | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    const toFields = (fields: GroupFields) => Object.fromEntries(fields.map(({ name, emails }) => [name, emails.join("\n")]));
    void apiFetch(endpoint, { signal: controller.signal }).then(async (response) => {
      const data = await response.json() as { regions: GroupFields; contractors: GroupFields; error?: string };
      if (!response.ok) throw new Error(data.error ?? "Не удалось загрузить адреса.");
      if (!controller.signal.aborted) setGroups({ regions: toFields(data.regions), contractors: toFields(data.contractors) });
    }).catch((cause: unknown) => {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "Не удалось загрузить адреса.");
    });
    return () => controller.abort();
  }, [endpoint]);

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
    <section className="coordination-settings-subsection coordination-cc-directory">
      <p id="coordination-cc-help">До 15 адресов на регион или подрядчика. Разделяйте адреса точкой с запятой или новой строкой.</p>
      {!groups && !error && <p role="status">Загружаем адреса…</p>}
      {groups && <form onSubmit={save}>
        <div className="coordination-cc-groups">
          {([["regions", "Регионы"], ["contractors", "Подрядчики"]] as const).map(([key, title]) => (
            <fieldset key={key} disabled={saving}>
              <legend>{title}</legend>
              {Object.entries(groups[key]).map(([name, value]) => (
                <label className="field-label" key={name}>
                  <span>{name}</span>
                  <textarea rows={value.split(/\r\n|\r|\n/).length} value={value} inputMode="email" autoCapitalize="none" spellCheck={false} aria-describedby="coordination-cc-help" onChange={(event) => {
                    const address = event.target.value;
                    setGroups((current) => current && ({ ...current, [key]: { ...current[key], [name]: address } }));
                    setNotice("");
                    setError("");
                  }} />
                </label>
              ))}
            </fieldset>
          ))}
        </div>
        <div className="operator-contacts-actions coordination-cc-actions">
          {error && <span className="portal-config-feedback portal-config-feedback-error" role="alert">{error}</span>}
          {notice && <span className="portal-config-feedback portal-config-feedback-success" role="status">{notice}</span>}
          <button type="submit" className="btn-primary" disabled={saving}><Save size={15} />{saving ? "Сохраняем…" : "Сохранить адреса"}</button>
        </div>
      </form>}
      {!groups && error && <p className="portal-config-feedback portal-config-feedback-error" role="alert">{error}</p>}
    </section>
  );
}
