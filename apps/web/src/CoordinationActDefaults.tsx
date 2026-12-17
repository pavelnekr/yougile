import { useEffect, useState } from "react";
import { ArrowLeft, Pencil } from "lucide-react";
import { apiFetch } from "./apiClient";
import ActMailTemplateEditor, { actMailTemplateHtml } from "./ActMailTemplateEditor";

type Employee = { name: string; email: string; mailTemplate: string; mailTemplateFormat: "text" | "html" };
type Defaults = { employees: [Employee | null, Employee | null]; activeEmployee: 0 | 1 | null };
const slots = [0, 1] as const;
const blankEmployee: Employee = { name: "", email: "", mailTemplate: "", mailTemplateFormat: "text" };

export default function CoordinationActDefaults({ canEdit }: { canEdit: boolean }) {
  const endpoint = "/api/coordination/acts/defaults";
  const [settings, setSettings] = useState<Defaults | null>(null);
  const [defaultMailHtml, setDefaultMailHtml] = useState("");
  const [editingSlot, setEditingSlot] = useState<0 | 1 | null>(null);
  const [editorRevision, setEditorRevision] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    void apiFetch(endpoint, { signal: controller.signal }).then(async (response) => {
      const data = await response.json() as Defaults & { defaultMailHtml?: string; error?: string };
      if (!response.ok) throw new Error(data.error ?? "Не удалось загрузить настройки.");
      if (!controller.signal.aborted) {
        setSettings(data);
        setDefaultMailHtml(data.defaultMailHtml ?? "");
      }
    }).catch((reason: unknown) => {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "Не удалось загрузить настройки.");
    });
    return () => controller.abort();
  }, []);

  const editEmployee = (slot: 0 | 1, field: "name" | "email" | "mailTemplate", value: string) => {
    if (!settings) return;
    const employees: Defaults["employees"] = [...settings.employees];
    const employee = { ...(employees[slot] ?? blankEmployee), [field]: value };
    if (field === "mailTemplate") employee.mailTemplateFormat = "html";
    employees[slot] = employee;
    setSettings({ ...settings, employees });
    setNotice("");
  };

  const save = async () => {
    if (!settings || !canEdit || saving) return;
    const employees: Defaults["employees"] = [...settings.employees];
    for (const slot of slots) {
      const employee = employees[slot];
      if (employee && !employee.name.trim() && !employee.email.trim() && !employee.mailTemplate.trim()) employees[slot] = null;
    }
    const activeEmployee = settings.activeEmployee !== null && employees[settings.activeEmployee] ? settings.activeEmployee : null;
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const response = await apiFetch(endpoint, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ employees, activeEmployee })
      });
      const data = await response.json() as Defaults & { error?: string };
      if (!response.ok) throw new Error(data.error ?? "Не удалось сохранить настройки.");
      setSettings(data);
      setEditorRevision((revision) => revision + 1);
      const active = data.activeEmployee === null ? null : data.employees[data.activeEmployee];
      setNotice(active ? `Получатель актов — ${active.name}.` : "Настройки сохранены. Получатель актов не выбран.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Не удалось сохранить настройки.");
    } finally {
      setSaving(false);
    }
  };

  const editedEmployee = editingSlot === null ? null : settings?.employees[editingSlot];
  const editorHtml = editedEmployee ? actMailTemplateHtml(editedEmployee.mailTemplate, editedEmployee.mailTemplateFormat) : "";

  return (
    <section className="coordination-settings-subsection coordination-act-defaults">
      <h2>Настройки по умолчанию</h2>
      <p>Письмо уйдёт активному сотруднику с его шаблоном. Если поле шаблона пустое, используется общий текст.</p>
      {settings && (
        <form onSubmit={(event) => { event.preventDefault(); void save(); }}>
          <div className={`coordination-act-employees${editingSlot === null ? "" : " coordination-act-employees-expanded"}`}>
            {(editingSlot === null ? slots : [editingSlot]).map((slot) => {
              const employee = settings.employees[slot] ?? blankEmployee;
              return (
                <fieldset key={slot} disabled={!canEdit || saving}>
                  <legend>Сотрудник {slot + 1}</legend>
                  <label>Имя
                    <input type="text" maxLength={120} value={employee.name} onChange={(event) => editEmployee(slot, "name", event.target.value)} />
                  </label>
                  <label>Email
                    <input type="email" maxLength={254} value={employee.email} onChange={(event) => editEmployee(slot, "email", event.target.value)} />
                  </label>
                  <label className="coordination-act-active-employee">
                    <input type="radio" name="act-active-employee" checked={settings.activeEmployee === slot}
                      disabled={!employee.name.trim() || !employee.email.trim()} onChange={() => {
                        setSettings({ ...settings, activeEmployee: slot });
                        setNotice("");
                      }} />
                    Активный получатель
                  </label>
                  {editingSlot === null && (
                    <button type="button" className="outline-button coordination-act-template-button"
                      onClick={() => setEditingSlot(slot)}>
                      <Pencil size={14} aria-hidden="true" /> {canEdit ? "Редактировать шаблон письма" : "Просмотреть шаблон письма"}
                    </button>
                  )}
                </fieldset>
              );
            })}
          </div>
          {editingSlot !== null && (
            <div className="coordination-act-template-editor">
              <button type="button" className="text-button" disabled={saving} onClick={() => setEditingSlot(null)}>
                <ArrowLeft size={14} aria-hidden="true" /> К сотрудникам
              </button>
              <p className="field-label" id="act-employee-mail-template">Шаблон письма с актом</p>
              <ActMailTemplateEditor key={`${editingSlot}-${editorRevision}`} initialHtml={editorHtml}
                disabled={!canEdit || saving} onChange={(html) => editEmployee(editingSlot, "mailTemplate", html)} />
              <section className="coordination-act-template-preview" aria-labelledby="act-employee-mail-preview">
                <h3 id="act-employee-mail-preview">Предпросмотр письма</h3>
                <iframe className="act-mail-preview-frame" title="Предпросмотр письма с актом" sandbox="" srcDoc={`<!doctype html><html lang="ru"><head>
                  <meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src https: data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
                  <style>body{margin:12px;color:#202a3b;font:13px/1.55 Arial,sans-serif;overflow-wrap:anywhere}a{pointer-events:none}img{max-width:100%;height:auto}</style>
                  </head><body>${editorHtml || defaultMailHtml}</body></html>`} />
              </section>
            </div>
          )}
          {canEdit && <button type="submit" className="btn-primary" disabled={saving}>{saving ? "Сохранение…" : "Сохранить"}</button>}
        </form>
      )}
      {error && <div className="portal-config-feedback portal-config-feedback-error" role="alert">{error}</div>}
      {notice && <div className="portal-config-feedback portal-config-feedback-success" role="status">{notice}</div>}
    </section>
  );
}
