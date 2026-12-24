import { useEffect, useRef, useState, type ClipboardEvent } from "react";
import { ArrowLeft, CheckCircle2, ChevronRight, ContactRound, Eye, FileText, LoaderCircle, Mail, Pencil, Save, SlidersHorizontal, X } from "lucide-react";
import { apiFetch } from "./apiClient";
import OperatorContactsSettings from "./OperatorContactsSettings.js";
import CoordinationCcDirectory from "./CoordinationCcDirectory.js";
import CoordinationActDefaults from "./CoordinationActDefaults";
import EquipmentReturnPreview from "./EquipmentReturnPreview";
import Modal from "./Modal";
import ActMailTemplateEditor, { actMailTemplateHtml } from "./ActMailTemplateEditor";
import { sanitizeEditorHtml } from "./sanitizeEditorHtml";
import { PORTAL_VERSION } from "./version";

type LetterSigner = { name: string; powerNumber: string; powerDate?: string; powerYear?: string };
type ActVariables = {
  warranty: string; pgso: string; pgsoContractNumber?: string; pgsoDate?: string; warrantyDate?: string;
  signers?: [LetterSigner, LetterSigner]; activeSigner?: 0 | 1;
};
const emptySigner: LetterSigner = { name: "", powerNumber: "", powerDate: "" };
const signerFields = [
  ["signerName", "ФИО подписанта", "name"],
  ["signerPowerNumber", "Номер доверенности", "powerNumber"],
  ["signerPowerDate", "Дата доверенности", "powerDate"]
] as const;
type Coverage = "warranty" | "pgso" | "mixed";
const contractFields = [
  ["pgsoContractNumber", "Номер договора ПГСО", "text"],
  ["pgsoDate", "Дата договора ПГСО", "date"],
  ["warrantyDate", "Дата гарантии", "date"]
] as const;
const emptyVariables: ActVariables = { warranty: "", pgso: "" };
const variableFields = [["warranty", "Гарантия"], ["pgso", "ПГСО"]] as const;
const emptyTemplate: { subject: string; body: string; variables?: ActVariables } = { subject: "", body: "" };
const maxCcRecipients = 20;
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

const templateFields = [
  ["avrNumber", "Номер АВР", "1284"],
  ["site", "Площадка", "004217"],
  ["region", "Регион", "Московская область"],
  ["contractor", "Подрядчик", "ООО «Меридиан»"],
  ["workDate", "Дата работ", "4 декабря 2026"],
  ["equipmentList", "Список оборудования", "1. Коммутатор<br>2. Оптический модуль"],
  ["algoTable", "Регламент работ", "<table><tr><th>Этап работ</th><th>Время</th></tr><tr><td>Замена коммутатора</td><td>30 мин</td></tr></table>"]
] as const;

const equipmentTableExample = "<table><thead><tr><th>№ п/п</th><th>Наименование демонтированного оборудования</th>" +
  "<th>SN демонтированного оборудования</th><th>Наименование оборудования, предоставленного для замены</th>" +
  "<th>S/N предоставленного для замены</th></tr></thead>" +
  "<tbody><tr><td>1</td><td>Оптический модуль FT-QSFP+-LR4-PSM</td><td>SN-001</td>" +
  "<td>Оптический модуль QSFP+-LR4-PSM</td><td>SN-002</td></tr></tbody></table>";

function renderExample(source: string, html = false, variables?: ActVariables, coverage: Coverage = "warranty") {
  return source.replace(/{{([A-Za-z]+)}}/g, (token, key: string) => {
    if (variables && html && key === "equipmentTable") return equipmentTableExample;
    if (variables && key === "powerSupplyLocation") return "Расположение БП смотрите в отчете по АВР.";
    if (variables && html && key === "defectiveEquipment") {
      return "В процессе проведения работ была выявлена неработоспособность полученного для АВР:<br>1 - Оптический модуль с SN SN-001";
    }
    if (variables && key === "coverage") {
      const bold = (value: string) => html ? "<strong>" + actMailTemplateHtml(value, "text") + "</strong>" : value;
      const contract = variables.pgsoContractNumber?.replace(/^№\s*/, "") || "…";
      const formatDate = (date: string) => date.split("-").reverse().join(".") + "г.";
      const warranty = "договора " + bold("ГАРАНТИИ") + (variables.warrantyDate ? " " + bold(formatDate(variables.warrantyDate)) : "");
      const pgso = "договора № " + bold(contract) + (variables.pgsoDate ? " " + bold(formatDate(variables.pgsoDate)) : "");
      const agreement = coverage === "mixed" ? pgso + " и " + warranty : coverage === "pgso" ? pgso : warranty;
      return `В рамках ${agreement} проведены АВР по запросу № ${bold("1284")} на УС ${bold("004217")}.`;
    }
    if (variables && (key === "warranty" || key === "pgso")) {
      const value = variables[key];
      return html ? actMailTemplateHtml(value, "text") : value.replace(/\r?\n/g, " ");
    }
    const signerField = variables && signerFields.find(([field]) => field === (key === "signerPowerYear" ? "signerPowerDate" : key));
    if (signerField) {
      const signer = variables?.signers?.[variables.activeSigner ?? 0];
      const raw = signer?.[signerField[2]];
      const value = (signerField[2] === "powerDate" ? raw?.split("-").reverse().join(".") ||
        (key === "signerPowerYear" ? signer?.powerYear : "") : raw) || token;
      return html ? actMailTemplateHtml(value, "text") : value;
    }
    const example = templateFields.find(([field]) => field === key)?.[2];
    return example === undefined ? token : html ? example : example.replace(/<[^>]+>/g, " ");
  });
}

function parseAddresses(value: string) {
  return value.split(/[;\r\n]/).map((part) => part.trim()).filter(Boolean);
}

function TemplateFieldPicker({ disabled, label, onInsert, isActs = false, body = false }: {
  disabled: boolean; label: string; onInsert: (token: string) => void; isActs?: boolean; body?: boolean;
}) {
  const fields = isActs ? [...templateFields, ["coverage", "Гарантия / ПГСО (из XLSM)"], ...signerFields] : templateFields;
  return (
    <select className="coordination-field-picker" aria-label={label} disabled={disabled} value="" onChange={(event) => {
      if (event.target.value) onInsert(`{{${event.target.value}}}`);
    }}>
      <option value="" disabled>+ Вставить переменную</option>
      {fields.map(([key, name]) => <option key={key} value={key}>{name}</option>)}
      {isActs && body && <option value="equipmentTable">Таблица оборудования (из XLSM)</option>}
      {isActs && body && <option value="powerSupplyLocation">Расположение БП (при замене)</option>}
      {isActs && body && <option value="defectiveEquipment">Неисправный ЗИП (из Excel)</option>}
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
                (id !== "cc" || canManageCcDirectory) &&
                (group === "acts" ? id !== "operators" : id !== "equipment-return" && id !== "defaults")
              ).map(({ id: item, title, icon: Icon }) => {
                const selected = active.group === group && active.item === item;
                return (
                  <button key={item} type="button" aria-pressed={selected} aria-controls="coordination-settings-content"
                    className={`portal-config-tab${selected ? " portal-config-tab-active" : ""}`}
                    onClick={() => setActive({ group, item })}>
                    <Icon size={17} aria-hidden="true" />
                    <span>{group === "acts" && item === "template" ? "Шаблон письма Актирование АВР" : title}</span>
                    {selected && <ChevronRight className="portal-config-tab-arrow" size={16} aria-hidden="true" />}
                  </button>
                );
              })}
            </div>
          ))}
        </nav>
        <div className="portal-config-section" id="coordination-settings-content">
          <LetterTemplateSettings key={active.group} apiPrefix={apiPrefix} isActs={active.group === "acts"} hidden={active.item !== "template"} />
          {active.group === "approval" && active.item === "operators" && <div className="operator-contacts-panel coordination-directory-panel"><OperatorContactsSettings key={active.group} apiPrefix={apiPrefix} /></div>}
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
type EquipmentReturnDraft = { numberFormat: string; paragraphs: string[]; formattedParagraphs?: string[]; montageEntries: MontageEntry[]; customerSignatureName: string };
const equipmentReturnSeparator = '<div data-act-break contenteditable="false">———</div>';

function equipmentReturnEditorHtml(draft: EquipmentReturnDraft) {
  return draft.paragraphs.map((text, index) =>
    `<div>${draft.formattedParagraphs?.[index] || actMailTemplateHtml(text, "text")}</div>`
  ).join(equipmentReturnSeparator);
}

function readEquipmentReturnEditor(html: string) {
  const template = document.createElement("template");
  template.innerHTML = html;
  const sections = [document.createElement("div")];
  for (const node of Array.from(template.content.childNodes)) {
    if (node instanceof Element && node.hasAttribute("data-act-break")) sections.push(document.createElement("div"));
    else sections[sections.length - 1].appendChild(node);
  }
  return {
    formattedParagraphs: sections.map((section) => (section.children.length > 1 || section.querySelector("p,h1,h2,h3,h4,h5,h6,b,strong,i,em,u,s,strike,del,font,[style],ul,ol,blockquote,a,img,table,hr,sub,sup,div div")) ? section.innerHTML : ""),
    paragraphs: sections.map((section) => {
      section.querySelectorAll("br").forEach((line) => line.replaceWith("\n"));
      return section.textContent?.trim() ?? "";
    })
  };
}

function EquipmentReturnSettings({ apiPrefix }: { apiPrefix: string }) {
  const endpoint = `${apiPrefix}/equipment-return-template`;
  const [draft, setDraft] = useState<EquipmentReturnDraft | null>(null);
  const [bodyHtml, setBodyHtml] = useState("");
  const [bodyRevision, setBodyRevision] = useState(0);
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
        setBodyHtml(equipmentReturnEditorHtml(data));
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

  const { paragraphs, formattedParagraphs } = readEquipmentReturnEditor(bodyHtml);
  const validBody = paragraphs.length === 5 && paragraphs.every((text) => text.length > 0 && text.length <= 4000);
  const canSave = draft?.numberFormat.trim() && validBody && draft.montageEntries.every(({ montage }) => montage.trim());

  const save = async () => {
    if (!draft || !canSave || saving) return;
    setSaving(true);
    setSaved(false);
    setError("");
    try {
      const response = await apiFetch(endpoint, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...draft, paragraphs, formattedParagraphs })
      });
      const data = await response.json() as EquipmentReturnDraft & { error?: string };
      if (!response.ok) throw new Error(data.error ?? "Не удалось сохранить настройки шаблона.");
      setDraft(data);
      setBodyHtml(equipmentReturnEditorHtml(data));
      setBodyRevision((revision) => revision + 1);
      setPreviewDraft(data);
      setSaved(true);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Не удалось сохранить настройки шаблона.");
    } finally {
      setSaving(false);
    }
  };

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
          <p id="equipment-return-body">Текст акта</p>
          <ActMailTemplateEditor key={bodyRevision} initialHtml={bodyHtml} disabled={saving} labelId="equipment-return-body"
            documentText onChange={(html) => { setBodyHtml(html); setSaved(false); }} />
          <p id="equipment-return-body-help">Сохраните четыре разделителя «———» на отдельных строках. Они задают расположение текста в Word и таблицу между пунктами 1 и 2.</p>
          {!validBody && <p role="alert">Заполните все пять частей текста. В каждой части может быть до 4000 символов.</p>}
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
            onClick={() => setPreviewDraft({ ...draft, paragraphs, formattedParagraphs })}>{previewLoading ? "Подготовка…" : "Обновить предпросмотр"}</button>
          {previewError && <div className="portal-config-feedback portal-config-feedback-error" role="alert">{previewError}</div>}
          {previewHtml && <EquipmentReturnPreview html={previewHtml} fitContent />}
        </section>
      </div>}
      {error && <div className="portal-config-feedback portal-config-feedback-error" role="alert">{error}</div>}
      {saved && <div className="portal-config-feedback portal-config-feedback-success" role="status">Шаблон сохранён.</div>}
    </section>
  );
}

function LetterTemplateSettings({ apiPrefix, hidden, isActs }: { apiPrefix: string; hidden: boolean; isActs: boolean }) {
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
  const [previewCoverage, setPreviewCoverage] = useState<Coverage>("warranty");
  const [signerDraft, setSignerDraft] = useState<LetterSigner | null>(null);
  const [editorRevision, setEditorRevision] = useState(0);
  const subjectRef = useRef<HTMLInputElement>(null);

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

  const recipients = [...ccRecipients, ...parseAddresses(addressInput)];
  const ccChanged = JSON.stringify(recipients) !== JSON.stringify(savedCcRecipients);
  const variables = isActs ? template.variables ?? emptyVariables : undefined;
  const activeSigner = variables?.activeSigner ?? 0;
  const signers = variables?.signers ?? [emptySigner, emptySigner];
  const variablesChanged = variables && (
    [...variableFields, ...contractFields].some(([key]) => (variables[key] ?? "") !== (savedTemplate.variables?.[key] ?? "")) ||
    activeSigner !== (savedTemplate.variables?.activeSigner ?? 0) ||
    JSON.stringify(signers) !== JSON.stringify(savedTemplate.variables?.signers ?? [emptySigner, emptySigner])
  );
  const templateChanged = Boolean(variablesChanged) || template.subject !== savedTemplate.subject || template.body !== savedTemplate.body;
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
    const nextTemplate = { subject: template.subject.trim(), body: template.body.trim(), variables };
    const variablesOnly = isActs && !nextTemplate.subject && !nextTemplate.body;
    if (templateChanged && !variablesOnly && (!nextTemplate.subject || !nextTemplate.body || nextTemplate.body.length > 500_000)) {
      setError("Укажите тему и текст письма. Текст с форматированием может содержать до 500 000 символов.");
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
        setEditorRevision((revision) => revision + 1);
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
                  <TemplateFieldPicker isActs={isActs} disabled={saving} label="Вставить переменную в тему" onInsert={insertSubjectField} />
                </div>
                <input className="coordination-subject-input" id="coordination-settings-subject" ref={subjectRef} value={template.subject} maxLength={500}
                  readOnly={templateDisabled} onChange={(event) => setTemplate((current) => ({ ...current, subject: event.target.value }))} />

                <div className="coordination-settings-field-header">
                  <span id="coordination-settings-body-label">Текст письма</span>
                </div>
                <ActMailTemplateEditor key={editorRevision} initialHtml={template.body} disabled={templateDisabled}
                  labelId="coordination-settings-body-label" onChange={(body) => setTemplate((current) => ({ ...current, body }))}
                  renderInsertField={(insert) => <TemplateFieldPicker isActs={isActs} body disabled={saving} label="Вставить переменную в текст письма" onInsert={insert} />} />
                {variables && (
                  <section className="coordination-letter-variables" aria-labelledby="act-letter-variables">
                    <h3 id="act-letter-variables">Переменные письма</h3>
                    <p className="coordination-settings-hint">Вставьте «Гарантия / ПГСО (из XLSM)» в шаблон, чтобы текст выбирался по загруженному файлу.</p>
                    <p className="coordination-settings-hint">«Расположение БП (при замене)» добавляет строку, если в столбце «Тип оборудования» указан блок питания и замена потребовалась.</p>
                    {contractFields.map(([key, label, type]) => (
                      <label key={key} className="coordination-variable-field">{label}
                        <input className="coordination-subject-input" type={type} maxLength={type === "text" ? 150 : undefined} disabled={saving} value={variables[key] ?? ""}
                          onChange={(event) => setTemplate({ ...template, variables: { ...variables, [key]: event.target.value } })} />
                      </label>
                    ))}
                    <div className="coordination-letter-signer">
                      <label className="coordination-variable-field">Подписант
                        <select className="coordination-subject-input" disabled={saving} value={activeSigner} onChange={(event) => {
                          const activeSigner = event.target.value === "1" ? 1 : 0;
                          setTemplate((current) => ({ ...current, variables: { ...variables, activeSigner } }));
                        }}>
                          {signers.map((signer, index) => <option key={index} value={index}>{signer.name || `Подписант ${index + 1}`}</option>)}
                        </select>
                      </label>
                      <button type="button" className="outline-button" disabled={saving}
                        onClick={() => setSignerDraft({ ...signers[activeSigner] })}>
                        <Pencil size={15} aria-hidden="true" /> Редактировать
                      </button>
                    </div>
                    <p className="coordination-settings-hint">Добавьте данные подписанта в шаблон через «Вставить переменную».</p>
                  </section>
                )}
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
              {signerDraft && variables && (
                <Modal labelledBy="coordination-letter-signer-title" onDismiss={() => setSignerDraft(null)}>
                  <div className="dialog-heading"><h2 id="coordination-letter-signer-title">Подписант {activeSigner + 1}</h2></div>
                  <form className="coordination-letter-signer-form" onSubmit={(event) => {
                    event.preventDefault();
                    const nextSigners: [LetterSigner, LetterSigner] = [signers[0], signers[1]];
                    nextSigners[activeSigner] = {
                      ...signerDraft, name: signerDraft.name.trim(), powerNumber: signerDraft.powerNumber.trim()
                    };
                    setTemplate((current) => ({ ...current, variables: { ...variables, signers: nextSigners } }));
                    setSignerDraft(null);
                  }}>
                    {signerFields.map(([, label, key]) => (
                      <label key={key} className="coordination-variable-field">{label}
                        <input className="coordination-subject-input" type={key === "powerDate" ? "date" : "text"} value={signerDraft[key] ?? ""}
                          maxLength={key === "powerDate" ? undefined : 150}
                          onChange={(event) => setSignerDraft({ ...signerDraft, [key]: event.target.value })} />
                      </label>
                    ))}
                    <div className="dialog-actions">
                      <button type="button" className="text-button" onClick={() => setSignerDraft(null)}>Отмена</button>
                      <button type="submit" className="btn-primary">Применить</button>
                    </div>
                  </form>
                </Modal>
              )}

              <section id="coordination-letter-preview" className={`coordination-letter-preview${previewOpen ? " coordination-letter-preview-open" : ""}`} aria-labelledby="coordination-preview-heading">
                <h2 id="coordination-preview-heading">Предпросмотр письма</h2>
                <p className="coordination-settings-hint">Пример заполнения</p>
                {isActs && <label className="field-label">Гарантия / ПГСО
                  <select value={previewCoverage} onChange={(event) => setPreviewCoverage(event.target.value as Coverage)}>
                    {variableFields.map(([key, label]) => <option value={key} key={key}>{label}</option>)}
                    <option value="mixed">ПГСО и гарантия</option>
                  </select>
                </label>}
                <div className="coordination-preview-paper">
                  <dl>
                    <dt>Кому</dt><dd>operator@example.ru <span>(по площадке из файла)</span></dd>
                    <dt>Копия</dt><dd>{recipients.join(", ") || "—"}</dd>
                  </dl>
                  <h3>{renderExample(template.subject, false, variables, previewCoverage) || "Без темы"}</h3>
                  <iframe title="Текст письма в предпросмотре" sandbox="" srcDoc={`<!doctype html><html lang="ru"><head>
                    <meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src https: data:; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'">
                    <style>body{margin:0;color:#282a26;font:11px/1.65 "Segoe UI",sans-serif;overflow-wrap:anywhere;pointer-events:none} p{margin:0 0 12px} table{width:100%;border-collapse:collapse} th,td{border:1px solid #d6d5ce;padding:5px;text-align:left} img{max-width:100%;height:auto}</style>
                    </head><body>${renderExample(sanitizeEditorHtml(template.body), true, variables, previewCoverage)}</body></html>`} />
                </div>
              </section>
            </div>
          )}
    </div>
  );
}
