import { useEffect, useRef, useState, type ClipboardEvent } from "react";
import { ArrowLeft, Bold, CheckCircle2, ChevronRight, ContactRound, Eye, FileText, Italic, List, LoaderCircle, Mail, Save, SlidersHorizontal, X } from "lucide-react";
import { apiFetch } from "./apiClient";
import { insertLetterLineBreak } from "./coordinationEditor";
import OperatorContactsSettings from "./OperatorContactsSettings.js";
import CoordinationCcDirectory from "./CoordinationCcDirectory.js";
import CoordinationActDefaults from "./CoordinationActDefaults";
import EquipmentReturnPreview from "./EquipmentReturnPreview";
import { PORTAL_VERSION } from "./version";

const emptyTemplate = { subject: "", body: "" };
const maxCcRecipients = 20;
const fontSizes = [8, 9, 10, 11, 12, 14, 16, 18, 20, 22, 24, 26, 28, 36, 48, 72];
const nativeFontSize = "7";
const fontFamilies = ["Arial", "Segoe UI", "Verdana", "Georgia", "Times New Roman", "Courier New"];
const emptyFormatting = { size: "", family: "" };
const settingsGroups = [{ id: "approval", title: "Согласование АВР" }, { id: "acts", title: "Актирование АВР" }] as const;
const settingsItems = [
  { id: "template", title: "Шаблон письма", icon: FileText },
  { id: "operators", title: "Email операторов", icon: ContactRound },
  { id: "cc", title: "Копия писем АВР", icon: Mail },
  { id: "equipment-return", title: "Шаблон акта возврата оборудования", icon: FileText },
  { id: "defaults", title: "Настройки по умолчанию", icon: SlidersHorizontal }
] as const;
type SettingsItem = typeof settingsItems[number]["id"];
type SettingsGroup = typeof settingsGroups[number]["id"];

function readBodyFormatting(editor: HTMLDivElement) {
  const selection = window.getSelection();
  const anchor = selection?.anchorNode;
  if (!anchor || !editor.contains(anchor)) return null;
  if (!selection.isCollapsed) return emptyFormatting;

  const element = anchor instanceof Element ? anchor : anchor.parentElement ?? editor;
  const style = window.getComputedStyle(element);
  const points = Math.round(Number.parseFloat(style.fontSize) * 75) / 100;
  const primaryFamily = style.fontFamily.split(",")[0].trim().replace(/^["']|["']$/g, "");
  const family = fontFamilies.find((name) => name.toLowerCase() === primaryFamily.toLowerCase()) ?? primaryFamily;
  return { size: Number.isFinite(points) ? String(points) : "", family };
}
const templateFields = [
  ["avrNumber", "Номер АВР", "1284"],
  ["site", "Площадка", "004217"],
  ["region", "Регион", "Московская область"],
  ["contractor", "Подрядчик", "ООО «Меридиан»"],
  ["workDate", "Дата работ", "4 декабря 2026"],
  ["equipmentList", "Список оборудования", "1. Коммутатор<br>2. Оптический модуль"],
  ["algoTable", "Регламент работ", "<table><tr><th>Этап работ</th><th>Время</th></tr><tr><td>Замена коммутатора</td><td>30 мин</td></tr></table>"]
] as const;

function renderExample(source: string, html = false) {
  return source.replace(/{{([A-Za-z]+)}}/g, (token, key: string) => {
    const example = templateFields.find(([field]) => field === key)?.[2];
    return example === undefined ? token : html ? example : example.replace(/<[^>]+>/g, " ");
  });
}

function parseAddresses(value: string) {
  return value.split(/[;\r\n]/).map((part) => part.trim()).filter(Boolean);
}

function TemplateFieldPicker({ disabled, label, onInsert }: { disabled: boolean; label: string; onInsert: (token: string) => void }) {
  return (
    <select className="coordination-field-picker" aria-label={label} disabled={disabled} value="" onChange={(event) => {
      if (event.target.value) onInsert(`{{${event.target.value}}}`);
    }}>
      <option value="" disabled>+ Вставить переменную</option>
      {templateFields.map(([key, name]) => <option key={key} value={key}>{name}</option>)}
    </select>
  );
}

function CoordinationSettingsHeader({ title, onBack }: { title: string; onBack: () => void }) {
  return (
    <header className="section-hero portal-config-hero">
      <span className="section-hero-icon" aria-hidden="true"><SlidersHorizontal size={24} /></span>
      <div><h1>{title}</h1><p>Согласование/Оповещение</p></div>
      <button className="text-button" type="button" onClick={onBack}><ArrowLeft size={16} aria-hidden="true" /> Назад</button>
    </header>
  );
}

export default function CoordinationSettingsPage({ onBack, canManageCcDirectory, canEditDefaults = false, scenario }: {
  onBack: () => void;
  canManageCcDirectory: boolean;
  canEditDefaults?: boolean;
  scenario?: SettingsGroup;
}) {
  const [active, setActive] = useState<{ group: SettingsGroup; item: SettingsItem }>({ group: scenario ?? "approval", item: "template" });
  const apiPrefix = active.group === "acts" ? "/api/coordination/acts" : "/api/coordination";
  const title = scenario === "acts" ? "Настройки актирования АВР" : scenario === "approval" ? "Настройки согласования АВР" : "Настройки";

  return (
    <section className="section-view portal-config-page coordination-settings-page">
      <CoordinationSettingsHeader title={title} onBack={onBack} />
      <div className="portal-config-layout">
        <nav className="portal-config-tabs" aria-label={scenario ? title : "Настройки по сценариям"}>
          {settingsGroups.filter(({ id }) => !scenario || id === scenario).map(({ id: group, title: groupTitle }) => (
            <div className="portal-config-tab-group" role="group" aria-label={groupTitle} key={group}>
              {!scenario && <div className="portal-config-tab-group-label" aria-hidden="true">{groupTitle}</div>}
              {settingsItems.filter(({ id }) =>
                (id !== "cc" || canManageCcDirectory) && (group === "acts" || (id !== "equipment-return" && id !== "defaults"))
              ).map(({ id: item, title, icon: Icon }) => {
                const selected = active.group === group && active.item === item;
                return (
                  <button key={item} type="button" aria-pressed={selected} aria-controls="coordination-settings-content"
                    className={`portal-config-tab${selected ? " portal-config-tab-active" : ""}`}
                    onClick={() => setActive({ group, item })}>
                    <Icon size={17} aria-hidden="true" />
                    <span>{title}</span>
                    {selected && <ChevronRight className="portal-config-tab-arrow" size={16} aria-hidden="true" />}
                  </button>
                );
              })}
            </div>
          ))}
        </nav>
        <div className="portal-config-section" id="coordination-settings-content">
          <LetterTemplateSettings key={active.group} apiPrefix={apiPrefix} hidden={active.item !== "template"} />
          {active.item === "operators" && <div className="operator-contacts-panel coordination-directory-panel"><OperatorContactsSettings key={active.group} apiPrefix={apiPrefix} /></div>}
          {active.item === "cc" && canManageCcDirectory && <div className="operator-contacts-panel coordination-directory-panel"><CoordinationCcDirectory key={active.group} apiPrefix={apiPrefix} /></div>}
          {active.item === "equipment-return" && <EquipmentReturnSettings apiPrefix={apiPrefix} />}
          {active.item === "defaults" && <CoordinationActDefaults canEdit={canEditDefaults} />}
        </div>
      </div>
      <footer className="page-footer"><span>YouGile Operations Portal <span className="footer-version">{PORTAL_VERSION}</span></span><span>Изменения применяются к новым письмам</span></footer>
    </section>
  );
}

type MontageEntry = { montage: string; representative: string; signatureName: string; powerNumber: string; powerDate: string };
type EquipmentReturnDraft = { numberFormat: string; paragraphs: string[]; montageEntries: MontageEntry[]; customerSignatureName: string };
const equipmentReturnParagraphLabels = ["Подзаголовок", "Вводная часть", "Пункт 1. Передача оборудования", "Пункт 2. Ответственность сторон", "Пункт 3. Экземпляры акта"];

function EquipmentReturnSettings({ apiPrefix }: { apiPrefix: string }) {
  const endpoint = `${apiPrefix}/equipment-return-template`;
  const [draft, setDraft] = useState<EquipmentReturnDraft | null>(null);
  const [previewDraft, setPreviewDraft] = useState<EquipmentReturnDraft | null>(null);
  const [previewHtml, setPreviewHtml] = useState("");
  const [previewError, setPreviewError] = useState("");
  const [previewLoading, setPreviewLoading] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    void apiFetch(endpoint, { signal: controller.signal }).then(async (response) => {
      const data = await response.json() as EquipmentReturnDraft & { error?: string };
      if (!response.ok) throw new Error(data.error ?? "Не удалось загрузить настройки шаблона.");
      if (!controller.signal.aborted) {
        setDraft(data);
        setPreviewDraft(data);
      }
    }).catch((reason: unknown) => {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "Не удалось загрузить настройки шаблона.");
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [endpoint]);

  useEffect(() => {
    if (!previewDraft) return;
    const controller = new AbortController();
    setPreviewLoading(true);
    setPreviewError("");
    void apiFetch(`${endpoint}/preview`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(previewDraft),
      signal: controller.signal
    }).then(async (response) => {
      const data = await response.json() as { html?: string; error?: string };
      if (!response.ok || !data.html) throw new Error(data.error ?? "Не удалось подготовить предпросмотр.");
      if (!controller.signal.aborted) setPreviewHtml(data.html);
    }).catch((reason: unknown) => {
      if (!controller.signal.aborted) setPreviewError(reason instanceof Error ? reason.message : "Не удалось подготовить предпросмотр.");
    }).finally(() => { if (!controller.signal.aborted) setPreviewLoading(false); });
    return () => controller.abort();
  }, [endpoint, previewDraft]);

  const save = async () => {
    if (!draft || saving) return;
    setSaving(true);
    setSaved(false);
    setError("");
    try {
      const response = await apiFetch(endpoint, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(draft)
      });
      const data = await response.json() as EquipmentReturnDraft & { error?: string };
      if (!response.ok) throw new Error(data.error ?? "Не удалось сохранить настройки шаблона.");
      setDraft(data);
      setPreviewDraft(data);
      setSaved(true);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Не удалось сохранить настройки шаблона.");
    } finally {
      setSaving(false);
    }
  };

  const canSave = draft?.numberFormat.trim() && draft.paragraphs.every((text) => text.trim())
    && draft.montageEntries.every(({ montage }) => montage.trim());

  const setMontageEntries = (montageEntries: MontageEntry[]) => {
    if (!draft) return;
    setDraft({ ...draft, montageEntries });
    setSaved(false);
  };

  const editMontageEntry = (index: number, field: keyof MontageEntry, value: string) => {
    if (!draft) return;
    setMontageEntries(draft.montageEntries.map((entry, row) => row === index ? { ...entry, [field]: value } : entry));
  };

  return (
    <section className="coordination-settings-subsection equipment-return-settings">
      <h2>Шаблон акта возврата оборудования</h2>
      <p>В таблицу акта попадают позиции с отметкой «Замена не потребовалась» из выбранной сводки.</p>
      <a href={`${endpoint}/docx`} download>Скачать исходный шаблон Word</a>
      {loading && <p role="status">Загружаем шаблон…</p>}
      {draft && <div className="equipment-return-editor">
        <form onSubmit={(event) => { event.preventDefault(); void save(); }}>
          <label htmlFor="equipment-return-number">Формат номера акта
            <input id="equipment-return-number" value={draft.numberFormat} maxLength={120} disabled={saving}
              aria-describedby="equipment-return-number-help" onChange={(event) => { setDraft({ ...draft, numberFormat: event.target.value }); setSaved(false); }} />
          </label>
          <p id="equipment-return-number-help"><code>{"{{region}}"}</code> — ФО, <code>{"{{site}}"}</code> — ID УС, <code>{"{{avrNumber}}"}</code> — номер АВР.</p>
          {equipmentReturnParagraphLabels.map((label, index) => (
            <label key={label}>
              {label}
              <textarea rows={index === 0 ? 2 : index === 1 ? 7 : 3} maxLength={4000} disabled={saving}
                aria-describedby={index === 1 ? "equipment-return-montage-variables" : undefined}
                value={draft.paragraphs[index] ?? ""} onChange={(event) => {
                  const text = event.target.value;
                  setDraft({ ...draft, paragraphs: draft.paragraphs.map((part, i) => i === index ? text : part) });
                  setSaved(false);
                }} />
            </label>
          ))}
          <p id="equipment-return-montage-variables">Вводная часть использует переменные <code>{"{{montageRepresentative}}"}</code>, <code>{"{{montagePowerNumber}}"}</code> и <code>{"{{montagePowerDate}}"}</code> для данных исполнителя.</p>
          <label>ФИО для подписи заказчика
            <input value={draft.customerSignatureName} maxLength={120} disabled={saving}
              onChange={(event) => { setDraft({ ...draft, customerSignatureName: event.target.value }); setSaved(false); }} />
          </label>
          <details className="equipment-return-montage">
            <summary>Данные по монтажу</summary>
            <p>Введите значение из столбца «Монтаж». Остальные поля можно оставить пустыми. В акте на их месте будут линии для заполнения. Предпросмотр использует первую запись из списка.</p>
            {draft.montageEntries.map((entry, index) => (
              <fieldset key={index} disabled={saving}>
                <legend>{entry.montage || "Новая запись"}</legend>
                <label>Значение «Монтаж»
                  <input value={entry.montage} maxLength={120} onChange={(event) => editMontageEntry(index, "montage", event.target.value)} />
                </label>
                <label>Представитель после слов «в лице»
                  <input value={entry.representative} maxLength={300} onChange={(event) => editMontageEntry(index, "representative", event.target.value)} />
                </label>
                <label>ФИО для подписи исполнителя
                  <input value={entry.signatureName} maxLength={120} placeholder="Фамилия И. О."
                    onChange={(event) => editMontageEntry(index, "signatureName", event.target.value)} />
                </label>
                <div className="equipment-return-montage-authorization">
                  <label>Номер доверенности
                    <input value={entry.powerNumber} maxLength={120} onChange={(event) => editMontageEntry(index, "powerNumber", event.target.value)} />
                  </label>
                  <label>Дата доверенности
                    <input type="date" value={entry.powerDate} onChange={(event) => editMontageEntry(index, "powerDate", event.target.value)} />
                  </label>
                </div>
                <button type="button" className="text-button" onClick={() => setMontageEntries(draft.montageEntries.filter((_, row) => row !== index))}>
                  Удалить запись
                </button>
              </fieldset>
            ))}
            <button type="button" className="outline-button" disabled={saving || draft.montageEntries.length >= 100}
              onClick={() => setMontageEntries([...draft.montageEntries, { montage: "", representative: "", signatureName: "", powerNumber: "", powerDate: "" }])}>
              Добавить запись
            </button>
          </details>
          <button type="submit" className="btn-primary" disabled={saving || !canSave}>{saving ? "Сохранение…" : "Сохранить шаблон"}</button>
        </form>
        <section className="equipment-return-preview" aria-labelledby="equipment-return-preview-title">
          <h3 id="equipment-return-preview-title">Предпросмотр на тестовых данных</h3>
          <button type="button" className="outline-button" disabled={previewLoading || !canSave}
            onClick={() => setPreviewDraft({ ...draft })}>{previewLoading ? "Подготовка…" : "Обновить предпросмотр"}</button>
          {previewError && <div className="portal-config-feedback portal-config-feedback-error" role="alert">{previewError}</div>}
          {previewHtml && <EquipmentReturnPreview html={previewHtml} />}
        </section>
      </div>}
      {error && <div className="portal-config-feedback portal-config-feedback-error" role="alert">{error}</div>}
      {saved && <div className="portal-config-feedback portal-config-feedback-success" role="status">Шаблон сохранён.</div>}
    </section>
  );
}

function LetterTemplateSettings({ apiPrefix, hidden }: { apiPrefix: string; hidden: boolean }) {
  const [template, setTemplate] = useState(emptyTemplate);
  const [savedTemplate, setSavedTemplate] = useState(emptyTemplate);
  const [ccRecipients, setCcRecipients] = useState<string[]>([]);
  const [savedCcRecipients, setSavedCcRecipients] = useState<string[]>([]);
  const [addressInput, setAddressInput] = useState("");
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [previewOpen, setPreviewOpen] = useState(false);
  const [bodyFormatting, setBodyFormatting] = useState(emptyFormatting);
  const subjectRef = useRef<HTMLInputElement>(null);
  const bodyEditorRef = useRef<HTMLDivElement>(null);
  const bodySelection = useRef<Range | null>(null);
  const pendingFontSize = useRef<{ points: string; existing: Set<HTMLElement> } | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void apiFetch(`${apiPrefix}/config`, { signal: controller.signal })
      .then(async (response) => {
        const data = await response.json() as { template?: typeof emptyTemplate; ccRecipients?: string[]; error?: string };
        if (!response.ok || !data.template) throw new Error(data.error ?? "Не удалось загрузить настройки.");
        if (controller.signal.aborted) return;
        setTemplate(data.template);
        setSavedTemplate(data.template);
        const recipients = Array.isArray(data.ccRecipients) ? data.ccRecipients : [];
        setCcRecipients(recipients);
        setSavedCcRecipients(recipients);
      })
      .catch((reason: unknown) => {
        if (!controller.signal.aborted) setLoadError(reason instanceof Error ? reason.message : "Не удалось загрузить настройки.");
      })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [apiPrefix]);

  useEffect(() => {
    if (!loading && bodyEditorRef.current) {
      bodyEditorRef.current.innerHTML = savedTemplate.body;
      bodySelection.current = null;
      pendingFontSize.current = null;
    }
  }, [loading, savedTemplate]);

  useEffect(() => {
    const updateFormatting = () => {
      const editor = bodyEditorRef.current;
      if (!editor || document.activeElement !== editor) return;
      const formatting = readBodyFormatting(editor);
      if (formatting) setBodyFormatting(formatting);
    };
    document.addEventListener("selectionchange", updateFormatting);
    return () => document.removeEventListener("selectionchange", updateFormatting);
  }, []);

  const recipients = [...ccRecipients, ...parseAddresses(addressInput)];
  const ccChanged = JSON.stringify(recipients) !== JSON.stringify(savedCcRecipients);
  const templateChanged = template.subject !== savedTemplate.subject || template.body !== savedTemplate.body;
  const templateDisabled = saving;

  const commitAddresses = (value: string) => {
    const addresses = parseAddresses(value);
    if (addresses.length) setCcRecipients((current) => [...current, ...addresses]);
    setAddressInput("");
  };

  const pasteAddresses = (event: ClipboardEvent<HTMLInputElement>) => {
    const pasted = event.clipboardData.getData("text");
    if (!/[;\r\n]/.test(pasted)) return;
    event.preventDefault();
    const input = event.currentTarget;
    commitAddresses(input.value.slice(0, input.selectionStart ?? 0) + pasted + input.value.slice(input.selectionEnd ?? 0));
  };

  const insertSubjectField = (token: string) => {
    const input = subjectRef.current;
    if (!input) return;
    const start = input.selectionStart ?? input.value.length;
    const end = input.selectionEnd ?? start;
    const subject = input.value.slice(0, start) + token + input.value.slice(end);
    if (subject.length > input.maxLength) return;
    setTemplate((current) => ({ ...current, subject }));
    requestAnimationFrame(() => {
      input.focus();
      input.setSelectionRange(start + token.length, start + token.length);
    });
  };

  const syncEditorBody = (editor: HTMLDivElement) => {
    const pending = pendingFontSize.current;
    if (pending) {
      // The browser's editing command accepts legacy sizes. Store actual points in the email HTML.
      editor.querySelectorAll<HTMLElement>(`font[size="${nativeFontSize}"]`).forEach((font) => {
        if (pending.existing.has(font)) return;
        font.style.fontSize = `${pending.points}pt`;
        font.removeAttribute("size");
      });
    }
    const body = editor.innerHTML;
    setTemplate((current) => ({ ...current, body }));
  };

  const editBody = (command: string, value?: string) => {
    const editor = bodyEditorRef.current;
    if (!editor || templateDisabled) return;
    editor.focus();
    const selection = window.getSelection();
    const range = bodySelection.current;
    if (selection && range && editor.contains(range.commonAncestorContainer)) {
      selection.removeAllRanges();
      selection.addRange(range);
    } else if (selection && !editor.contains(selection.anchorNode)) {
      selection.selectAllChildren(editor);
      selection.collapseToEnd();
    }
    const sizingSelection = command === "fontSize" && selection && !selection.isCollapsed;
    if (command === "fontSize" && value) {
      pendingFontSize.current = {
        points: value,
        existing: new Set(editor.querySelectorAll<HTMLElement>(`font[size="${nativeFontSize}"]`))
      };
      document.execCommand(command, false, nativeFontSize);
    } else {
      document.execCommand(command, false, value);
    }
    syncEditorBody(editor);
    if (sizingSelection) pendingFontSize.current = null;
    const formatting = readBodyFormatting(editor);
    if (formatting) {
      // Formatting at a caret applies to subsequent typing before there is an HTML element to inspect.
      if (selection?.isCollapsed && command === "fontSize" && value) formatting.size = value;
      if (selection?.isCollapsed && command === "fontName" && value) formatting.family = value;
      setBodyFormatting(formatting);
    }
  };

  const saveSettings = async () => {
    if (saving || loading || loadError) return;
    setError("");
    setNotice("");
    if (recipients.length > maxCcRecipients) {
      setError(`Можно добавить не больше ${maxCcRecipients} адресов в копию.`);
      return;
    }
    if (recipients.some((address) => address.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address))) {
      setError("Проверьте адреса электронной почты для копии.");
      return;
    }
    if (new Set(recipients.map((address) => address.toLowerCase())).size !== recipients.length) {
      setError("Адреса для копии не должны повторяться.");
      return;
    }
    const nextTemplate = { subject: template.subject.trim(), body: template.body.trim() };
    if (templateChanged && (!nextTemplate.subject || !nextTemplate.body || nextTemplate.body.length > 100_000)) {
      setError("Укажите тему и текст письма. Текст с форматированием может содержать до 100 000 символов.");
      return;
    }

    setSaving(true);
    let templateSaved = false;
    try {
      if (templateChanged) {
        const response = await apiFetch(`${apiPrefix}/template`, {
          method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(nextTemplate)
        });
        const data = await response.json() as { template?: typeof emptyTemplate; error?: string };
        if (!response.ok || !data.template) throw new Error(data.error ?? "Не удалось сохранить шаблон.");
        setTemplate(data.template);
        setSavedTemplate(data.template);
        templateSaved = true;
      }
      if (ccChanged) {
        const response = await apiFetch(`${apiPrefix}/avr-cc-recipients`, {
          method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ recipients })
        });
        const data = await response.json() as { recipients?: string[]; error?: string };
        if (!response.ok || !data.recipients) throw new Error(data.error ?? "Не удалось сохранить адреса для копии.");
        setCcRecipients(data.recipients);
        setSavedCcRecipients(data.recipients);
        setAddressInput("");
      }
      setNotice("Настройки сохранены.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Не удалось сохранить настройки.");
      if (templateSaved) setNotice("Шаблон письма сохранён.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div hidden={hidden}>
        {loading ? <div className="portal-config-loading"><LoaderCircle size={16} className="template-spinner" /> Загружаем настройки…</div>
          : loadError ? <div className="portal-config-feedback portal-config-feedback-error" role="alert">{loadError}</div>
          : (
            <div className="coordination-settings-grid">
              <form className="coordination-settings-form" onSubmit={(event) => { event.preventDefault(); void saveSettings(); }}>
                <h2>Редактирование шаблона</h2>
                <label htmlFor="coordination-settings-cc">Копия</label>
                <div className="coordination-address-field">
                  {ccRecipients.map((address, index) => (
                    <span className="coordination-address-chip" key={`${address}-${index}`}>
                      <span>{address}</span>
                      <button type="button" disabled={saving} aria-label={`Удалить ${address}`} onClick={() => setCcRecipients((current) => current.filter((_, position) => position !== index))}><X size={14} /></button>
                    </span>
                  ))}
                  <input id="coordination-settings-cc" type="text" inputMode="email" autoCapitalize="none" spellCheck={false} disabled={saving}
                    value={addressInput} placeholder={ccRecipients.length ? "Добавить адрес" : "name@example.ru"} aria-describedby="coordination-settings-cc-help"
                    onChange={(event) => {
                      const parts = event.target.value.split(";");
                      const pending = parts.pop() ?? "";
                      const added = parts.map((part) => part.trim()).filter(Boolean);
                      if (added.length) setCcRecipients((current) => [...current, ...added]);
                      setAddressInput(pending);
                    }}
                    onPaste={pasteAddresses}
                    onBlur={() => commitAddresses(addressInput)}
                    onKeyDown={(event) => {
                      if (event.key !== "Enter") return;
                      event.preventDefault();
                      commitAddresses(addressInput);
                    }}
                  />
                </div>
                <p className="coordination-settings-hint" id="coordination-settings-cc-help">Введите адреса через точку с запятой.</p>

                <div className="coordination-settings-field-header">
                  <label htmlFor="coordination-settings-subject">Тема</label>
                  <TemplateFieldPicker disabled={saving} label="Вставить переменную в тему" onInsert={insertSubjectField} />
                </div>
                <input className="coordination-subject-input" id="coordination-settings-subject" ref={subjectRef} value={template.subject} maxLength={500}
                  readOnly={templateDisabled} onChange={(event) => setTemplate((current) => ({ ...current, subject: event.target.value }))} />

                <div className="coordination-settings-field-header">
                  <span id="coordination-settings-body-label">Текст письма</span>
                  <TemplateFieldPicker disabled={saving} label="Вставить переменную в текст письма" onInsert={(token) => editBody("insertText", token)} />
                </div>
                <div className="coordination-editor-box">
                  <div className="coordination-editor-toolbar" role="group" aria-label="Форматирование текста">
                    <button type="button" disabled={saving} aria-label="Полужирный" title="Полужирный" onClick={() => editBody("bold")}><Bold size={16} /></button>
                    <button type="button" disabled={saving} aria-label="Курсив" title="Курсив" onClick={() => editBody("italic")}><Italic size={16} /></button>
                    <button type="button" disabled={saving} aria-label="Маркированный список" title="Маркированный список" onClick={() => editBody("insertUnorderedList")}><List size={17} /></button>
                    <select className="coordination-editor-select" aria-label="Размер текста в пунктах" disabled={saving} value={bodyFormatting.size} onChange={(event) => editBody("fontSize", event.target.value)}>
                      <option value="" disabled>Размер текста</option>
                      {bodyFormatting.size && !fontSizes.includes(Number(bodyFormatting.size)) && <option value={bodyFormatting.size}>{bodyFormatting.size}</option>}
                      {fontSizes.map((size) => <option key={size} value={size}>{size}</option>)}
                    </select>
                    <select className="coordination-editor-select" aria-label="Шрифт" disabled={saving} value={bodyFormatting.family} onChange={(event) => editBody("fontName", event.target.value)}>
                      <option value="" disabled>Шрифт</option>
                      {bodyFormatting.family && !fontFamilies.includes(bodyFormatting.family) && <option value={bodyFormatting.family}>{bodyFormatting.family}</option>}
                      {fontFamilies.map((family) => <option key={family} value={family}>{family}</option>)}
                    </select>
                  </div>
                  <div ref={bodyEditorRef} className="coordination-template-editor" contentEditable={!templateDisabled} suppressContentEditableWarning
                    role="textbox" aria-labelledby="coordination-settings-body-label" aria-multiline="true" aria-readonly={templateDisabled} tabIndex={0}
                    onKeyDown={insertLetterLineBreak}
                    onInput={(event) => {
                      syncEditorBody(event.currentTarget);
                      const formatting = readBodyFormatting(event.currentTarget);
                      if (formatting) setBodyFormatting(formatting);
                    }}
                    onPaste={(event) => {
                      event.preventDefault();
                      const text = event.clipboardData.getData("text/plain");
                      if (text) document.execCommand("insertText", false, text);
                    }}
                    onBlur={(event) => {
                      pendingFontSize.current = null;
                      const selection = window.getSelection();
                      bodySelection.current = selection?.rangeCount && event.currentTarget.contains(selection.anchorNode)
                        ? selection.getRangeAt(0).cloneRange() : null;
                    }}
                  />
                </div>
                {error && <div className="portal-config-feedback portal-config-feedback-error" role="alert">{error}</div>}
                {notice && <div className="portal-config-feedback portal-config-feedback-success" role="status"><CheckCircle2 size={15} />{notice}</div>}
                <div className="coordination-settings-actions">
                  <button type="submit" className="btn-primary" disabled={saving || (!ccChanged && !templateChanged)}>
                    {saving ? <LoaderCircle size={16} className="template-spinner" /> : <Save size={16} />}
                    {saving ? "Сохраняем…" : "Сохранить настройки"}
                  </button>
                  <button type="button" className="text-button coordination-preview-toggle" aria-expanded={previewOpen} aria-controls="coordination-letter-preview" onClick={() => setPreviewOpen((open) => !open)}>
                    <Eye size={16} /> {previewOpen ? "Скрыть предпросмотр" : "Предпросмотр"}
                  </button>
                </div>
              </form>

              <section id="coordination-letter-preview" className={`coordination-letter-preview${previewOpen ? " coordination-letter-preview-open" : ""}`} aria-labelledby="coordination-preview-heading">
                <h2 id="coordination-preview-heading">Предпросмотр письма</h2>
                <p className="coordination-settings-hint">Пример заполнения</p>
                <div className="coordination-preview-paper">
                  <dl>
                    <dt>Кому</dt><dd>operator@example.ru <span>(по площадке из файла)</span></dd>
                    <dt>Копия</dt><dd>{recipients.join(", ") || "—"}</dd>
                  </dl>
                  <h3>{renderExample(template.subject) || "Без темы"}</h3>
                  <iframe title="Текст письма в предпросмотре" sandbox="" srcDoc={`<!doctype html><html lang="ru"><head>
                    <meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'">
                    <style>body{margin:0;color:#282a26;font:11px/1.65 "Segoe UI",sans-serif;overflow-wrap:anywhere;pointer-events:none} p{margin:0 0 12px} table{width:100%;border-collapse:collapse} th,td{border:1px solid #d6d5ce;padding:5px;text-align:left}</style>
                    </head><body>${renderExample(template.body, true)}</body></html>`} />
                </div>
              </section>
            </div>
          )}
    </div>
  );
}
