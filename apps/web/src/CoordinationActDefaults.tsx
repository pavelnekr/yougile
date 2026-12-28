import { useEffect, useRef, useState } from "react";
import { ArrowLeft, CheckCircle2, Eye, LoaderCircle, Pencil, Plus, Save } from "lucide-react";
import { apiFetch } from "./apiClient";
import ActMailTemplateEditor from "./ActMailTemplateEditor";
import { CoordinationMailPreview, MailCopyField, parseMailAddresses } from "./CoordinationMailFields";

type Employee = { name: string; email: string; signature: string };
type Defaults = { employees: (Employee | null)[]; activeEmployee: number | null };
const blankEmployee: Employee = { name: "", email: "", signature: "" };
export const returnMailTemplateTitle = "Шаблон письма Актирования АВР возврат";

function ActMailPreview({ title, html }: { title: string; html: string }) {
  return (
    <iframe className="act-mail-preview-frame" title={title} sandbox="" srcDoc={`<!doctype html><html lang="ru"><head>
      <meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src https: data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
      <style>body{margin:12px;color:#202a3b;font:13px/1.55 Arial,sans-serif;overflow-wrap:anywhere}a{pointer-events:none}img{max-width:100%;height:auto}</style>
      </head><body>${html}</body></html>`} />
  );
}

export default function CoordinationActDefaults({ canEdit, scenario }: { canEdit: boolean; scenario: "approval" | "acts" }) {
  const isApproval = scenario === "approval";
  const endpoint = isApproval ? "/api/coordination/defaults" : "/api/coordination/acts/defaults";
  const [settings, setSettings] = useState<Defaults | null>(null);
  const [editingSlot, setEditingSlot] = useState<number | null>(null);
  const [editorRevision, setEditorRevision] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    void apiFetch(endpoint, { signal: controller.signal }).then(async (response) => {
      const data = await response.json() as Defaults & { error?: string };
      if (!response.ok) throw new Error(data.error ?? "Не удалось загрузить настройки.");
      if (!controller.signal.aborted) {
        setSettings(data);
      }
    }).catch((reason: unknown) => {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "Не удалось загрузить настройки.");
    });
    return () => controller.abort();
  }, [endpoint]);

  const editEmployee = (slot: number, field: keyof Employee, value: string) => {
    if (!settings) return;
    const employees: Defaults["employees"] = [...settings.employees];
    const employee = { ...(employees[slot] ?? blankEmployee), [field]: value };
    employees[slot] = employee;
    setSettings({ ...settings, employees });
    setNotice("");
  };

  const save = async () => {
    if (!settings || !canEdit || saving) return;
    const employees = settings.employees.map((employee) =>
      employee && (employee.name.trim() || employee.email.trim() || employee.signature.trim()) ? employee : null);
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
      setNotice(isApproval ? "Настройки сохранены." : active ? `Получатель актов — ${active.name}.` : "Настройки сохранены. Получатель актов не выбран.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Не удалось сохранить настройки.");
    } finally {
      setSaving(false);
    }
  };

  const editedEmployee = editingSlot === null ? null : settings?.employees[editingSlot];
  const editorHtml = editedEmployee?.signature ?? "";

  return (
    <section className="coordination-settings-subsection coordination-act-defaults">
      <h2>Настройки по умолчанию</h2>
      <p>{isApproval
        ? "Подпись выбранного сотрудника добавляется в письмо согласования, а его email — в копию. Адресаты подбираются по площадке из справочника операторов."
        : "Письмо уйдёт активному сотруднику. Его подпись добавится после общего текста письма."}</p>
      {settings && (
        <form onSubmit={(event) => { event.preventDefault(); void save(); }}>
          <div className={`coordination-act-employees${editingSlot === null ? "" : " coordination-act-employees-expanded"}`}>
            {(editingSlot === null ? settings.employees.map((_, index) => index) : [editingSlot]).map((slot) => {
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
                    {isApproval ? "Подпись и копия по умолчанию" : "Активный получатель"}
                  </label>
                  {editingSlot === null && (
                    <button type="button" className="outline-button coordination-act-template-button"
                      onClick={() => setEditingSlot(slot)}>
                      <Pencil size={14} aria-hidden="true" /> {canEdit ? "Редактировать подпись" : "Просмотреть подпись"}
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
              <p className="field-label" id="act-employee-mail-template">Подпись сотрудника</p>
              <ActMailTemplateEditor key={`${editingSlot}-${editorRevision}`} initialHtml={editorHtml}
                disabled={!canEdit || saving} onChange={(html) => editEmployee(editingSlot, "signature", html)} />
              <section className="coordination-act-template-preview" aria-labelledby="act-employee-mail-preview">
                <h3 id="act-employee-mail-preview">Предпросмотр подписи</h3>
                <ActMailPreview title="Предпросмотр подписи сотрудника" html={editorHtml} />
              </section>
            </div>
          )}
          {canEdit && <div className="coordination-act-defaults-actions">
            {editingSlot === null && (
              <button type="button" className="outline-button" disabled={saving} onClick={() => {
                setSettings({ ...settings, employees: [...settings.employees, null] });
                setNotice("");
              }}>
                <Plus size={15} aria-hidden="true" /> Добавить сотрудника
              </button>
            )}
            <button type="submit" className="btn-primary" disabled={saving}>{saving ? "Сохранение…" : "Сохранить"}</button>
          </div>}
        </form>
      )}
      {error && <div className="portal-config-feedback portal-config-feedback-error" role="alert">{error}</div>}
      {notice && <div className="portal-config-feedback portal-config-feedback-success" role="status">{notice}</div>}
    </section>
  );
}

export function CoordinationReturnMailTemplate({ canEdit }: { canEdit: boolean }) {
  const endpoint = "/api/coordination/acts/return-mail-template";
  const [body, setBody] = useState<string | null>(null);
  const [subject, setSubject] = useState("");
  const subjectInput = useRef<HTMLInputElement>(null);
  const [signature, setSignature] = useState("");
  const [recipient, setRecipient] = useState("");
  const [ccAddresses, setCcAddresses] = useState<string[]>([]);
  const [ccInput, setCcInput] = useState("");
  const [previewOpen, setPreviewOpen] = useState(false);
  const cc = [...ccAddresses, ...parseMailAddresses(ccInput)];
  const [revision, setRevision] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    void apiFetch(endpoint, { signal: controller.signal }).then(async (response) => {
      const data = await response.json() as { body: string; subject: string; signature?: string; recipient?: string; cc?: string[]; error?: string };
      if (!response.ok) throw new Error(data.error ?? "Не удалось загрузить шаблон.");
      if (!controller.signal.aborted) {
        setBody(data.body);
        setSubject(data.subject);
        setSignature(data.signature ?? "");
        setRecipient(data.recipient ?? "");
        setCcAddresses(data.cc ?? []);
      }
    }).catch((reason: unknown) => {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "Не удалось загрузить шаблон.");
    });
    return () => controller.abort();
  }, []);

  const save = async () => {
    if (body === null || !canEdit || saving) return;
    setSaving(true);
    setError("");
    setSaved(false);
    try {
      const response = await apiFetch(endpoint, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ body, subject, cc })
      });
      const data = await response.json() as { body: string; subject: string; cc: string[]; error?: string };
      if (!response.ok) throw new Error(data.error ?? "Не удалось сохранить шаблон.");
      setBody(data.body);
      setSubject(data.subject);
      setCcAddresses(data.cc);
      setCcInput("");
      setRevision((current) => current + 1);
      setSaved(true);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Не удалось сохранить шаблон.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="coordination-settings-grid coordination-settings-grid-stacked" aria-label={returnMailTemplateTitle}>
      {body === null && error && <div className="portal-config-feedback portal-config-feedback-error" role="alert">{error}</div>}
      {body !== null && (
        <>
          <form className="coordination-settings-form" onSubmit={(event) => { event.preventDefault(); void save(); }}>
            <h2>Редактирование шаблона</h2>
            <MailCopyField id="act-return-mail-cc" addresses={ccAddresses} input={ccInput} disabled={!canEdit || saving}
              onAddressesChange={(addresses) => { setCcAddresses(addresses); setSaved(false); }}
              onInputChange={(value) => { setCcInput(value); if (value) setSaved(false); }} />
            <div className="coordination-settings-field-header">
              <label htmlFor="act-return-mail-subject">Тема</label>
              <select className="coordination-field-picker" aria-label="Вставить переменную в тему" value=""
                disabled={!canEdit || saving} onChange={(event) => {
                  const token = event.target.value;
                  if (!token) return;
                  const input = subjectInput.current;
                  const start = input?.selectionStart ?? subject.length;
                  const end = input?.selectionEnd ?? start;
                  const next = subject.slice(0, start) + token + subject.slice(end);
                  if (next.length > 500) return;
                  setSubject(next);
                  setSaved(false);
                  requestAnimationFrame(() => {
                    input?.focus();
                    input?.setSelectionRange(start + token.length, start + token.length);
                  });
                }}>
                <option value="" disabled>+ Вставить переменную</option>
                <option value="{{avrNumber}}">Номер АВР</option>
                <option value="{{site}}">Площадка</option>
              </select>
            </div>
            <input id="act-return-mail-subject" className="coordination-subject-input" ref={subjectInput} type="text" maxLength={500} required value={subject}
              disabled={!canEdit || saving} onChange={(event) => { setSubject(event.target.value); setSaved(false); }} />
            <div className="coordination-settings-field-header"><span id="act-return-mail-body-label">Текст письма</span></div>
            <ActMailTemplateEditor key={revision} labelId="act-return-mail-body-label" initialHtml={body}
              disabled={!canEdit || saving} onChange={(html) => { setBody(html); setSaved(false); }} />
            {error && <div className="portal-config-feedback portal-config-feedback-error" role="alert">{error}</div>}
            {saved && <div className="portal-config-feedback portal-config-feedback-success" role="status"><CheckCircle2 size={15} />Шаблон сохранён.</div>}
            <div className="coordination-settings-actions">
              {canEdit && <button type="submit" className="btn-primary" disabled={saving}>
                {saving ? <LoaderCircle size={16} className="template-spinner" /> : <Save size={16} />}
                {saving ? "Сохраняем…" : "Сохранить настройки"}
              </button>}
              <button type="button" className="text-button coordination-preview-toggle" aria-expanded={previewOpen}
                aria-controls="act-return-mail-preview" onClick={() => setPreviewOpen((open) => !open)}>
                <Eye size={16} /> {previewOpen ? "Скрыть предпросмотр" : "Предпросмотр"}
              </button>
            </div>
          </form>
          <CoordinationMailPreview id="act-return-mail-preview" open={previewOpen} recipient={recipient} cc={cc}
            subject={subject.replace(/{{avrNumber}}/g, "1284").replace(/{{site}}/g, "004217")} html={body + signature} />
        </>
      )}
    </section>
  );
}
