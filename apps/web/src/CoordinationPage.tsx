import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  Code2,
  Download,
  Eye,
  LoaderCircle,
  Mail,
  RefreshCw,
  Send,
  Settings,
  Upload
} from "lucide-react";
import { useStepScroll } from "./useStepScroll";
import { apiFetch } from "./apiClient";
import { CoordinationActDialog, CoordinationActScenarioCards, type CoordinationActScenario } from "./CoordinationActScenarios";
import EquipmentReturnPreview from "./EquipmentReturnPreview";
import { sanitizeEditorHtml } from "./sanitizeEditorHtml";
import { insertLetterLineBreak } from "./coordinationEditor";
import { countRu, equipmentForms, recipientForms, stepForms } from "./plural";
import { PORTAL_VERSION } from "./version";

// Список подрядчиков. Должен совпадать с contractorOptions в
// apps/api/src/modules/coordination/schema.ts — сервер проверяет поле как enum.
const contractorOptions = ["ООО «Юстас»", "ФГУП «НПП Гамма»", "ООО «РТК-Сервис»"];
const regionOptions = ["ЦФО", "СЗФО", "СФО", "ЮФО", "ЮСКФО", "ДНР", "ЛНР", "ПФО", "УФО", "ДФО", "КРЫМ"];

type ActRecipient = { name: string; email: string };
type CoordinationConfig = { smtpConfigured: boolean; actRecipient?: ActRecipient | null };
type ActWorkbookOption = { siteNumber: string; avrNumber: string };
type CoordinationWorkStep = "summary" | "preview" | "equipment-return-act" | "equipment-return-act/preview" | "equipment-return-act/send";
type ActWorkSummary = ActWorkbookOption & {
  region: string;
  columns: string[];
  workRows: string[][];
  returnEquipmentCount: number;
};
type LetterPreview = {
  subject: string;
  body: string;
  fileName: string;
  siteNumber: string;
  directoryImportedAt?: string;
  recipients: string[];
  ccRecipients: string[];
  extracted: {
    avrNumber: string | null;
    site: string | null;
    equipmentCount: number;
    stepsCount: number;
  };
  warnings: string[];
};
type SentLetter = { recipients: string[]; cc: string[]; subject: string };
// Состояние панели правки таблицы: она видна, пока курсор над таблицей.
// Счётчики нужны, чтобы гасить кнопки удаления, когда строка/столбец последний.
type TableToolbarState = {
  rowCount: number;
  columnCount: number;
};

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : "Не удалось выполнить запрос.";
}

function parseRecipientInput(value: string): string[] {
  return value.split(/[;,\n\r]+/).map((address) => address.trim()).filter(Boolean);
}

function CoordinationDocumentSurface({ scenario, context, busy, onClose, children }: {
  scenario: CoordinationActScenario | null;
  context?: string;
  busy: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  return scenario ? (
    <CoordinationActDialog scenario={scenario} context={context} busy={busy} onClose={onClose}>{children}</CoordinationActDialog>
  ) : <>{children}</>;
}

/** Предпросмотр письма по загруженному файлу и отправка после подтверждения. */
export default function CoordinationPage({ onBack, onSettings, actScenario: routeActScenario, canSendAct = false, scenario = "approval" }: {
  onBack: () => void;
  onSettings: () => void;
  actScenario?: CoordinationActScenario;
  canSendAct?: boolean;
  scenario?: "approval" | "acts";
}) {
  const isActs = scenario === "acts";
  const [openActScenario, setOpenActScenario] = useState<CoordinationActScenario | null>(null);
  const actScenario = routeActScenario ?? openActScenario;
  const fileAccept = isActs
    ? ".xlsm,.xlsx,application/vnd.ms-excel.sheet.macroEnabled.12,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    : ".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  const apiPrefix = isActs ? "/api/coordination/acts" : "/api/coordination";
  const title = isActs ? "Актирование АВР" : "Согласование АВР";
  const showLetter = !isActs || actScenario === "Формирование письма АВР";
  const letterType = isActs ? "актирования" : "согласования";
  const settingsLabel = `Настройки ${letterType} АВР`;
  const [config, setConfig] = useState<CoordinationConfig | null>(null);
  const [configError, setConfigError] = useState("");

  const [file, setFile] = useState<File | null>(null);
  const [actOptions, setActOptions] = useState<ActWorkbookOption[]>([]);
  const [actSite, setActSite] = useState("");
  const [actNumber, setActNumber] = useState("");
  const [inspectingWorkbook, setInspectingWorkbook] = useState(false);
  const [region, setRegion] = useState("");
  const [contractor, setContractor] = useState("");
  const [workDate, setWorkDate] = useState("");

  const [preview, setPreview] = useState<LetterPreview | null>(null);
  const [letterAttachments, setLetterAttachments] = useState<File[]>([]);
  const letterAttachmentInput = useRef<HTMLInputElement>(null);
  const showPreview = showLetter && Boolean(preview);
  const [actSummary, setActSummary] = useState<ActWorkSummary | null>(null);
  const [returnPreviewOpen, setReturnPreviewOpen] = useState(false);
  const [returnPreviewHtml, setReturnPreviewHtml] = useState("");
  const [returnSentRecipient, setReturnSentRecipient] = useState("");
  const [recipientInput, setRecipientInput] = useState("");
  const [ccInput, setCcInput] = useState("");
  const [bodyMode, setBodyMode] = useState<"rendered" | "source">("rendered");
  const [bodyRevision, setBodyRevision] = useState(0);
  const [tableToolbar, setTableToolbar] = useState<TableToolbarState | null>(null);
  const [sent, setSent] = useState<SentLetter | null>(null);

  const [pendingStep, setPendingStep] = useState<CoordinationWorkStep | null>(null);
  const [sending, setSending] = useState(false);
  const busy = pendingStep !== null || (isActs && sending);
  const [error, setError] = useState("");

  const previewStepRef = useRef<HTMLDivElement>(null);
  const summaryStepRef = useRef<HTMLElement>(null);
  const sentStepRef = useRef<HTMLDivElement>(null);
  const letterRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const latestBodyRef = useRef("");
  latestBodyRef.current = preview?.body ?? "";
  const hoverTableRef = useRef<HTMLTableElement | null>(null);
  const hoverRowRef = useRef<HTMLTableRowElement | null>(null);
  const hoverCellRef = useRef<HTMLTableCellElement | null>(null);
  const stepKey = showLetter && sent ? "sent" : showPreview ? "preview" : null;
  useStepScroll(stepKey, stepKey === "sent" ? sentStepRef : previewStepRef);
  useStepScroll(actSummary ? "summary" : null, summaryStepRef);

  useEffect(() => {
    const controller = new AbortController();
    const loadConfig = async () => {
      try {
        const response = await apiFetch(`${apiPrefix}/config`, { signal: controller.signal });
        const data = await response.json() as CoordinationConfig & { error?: string };
        if (!response.ok) throw new Error(data.error ?? "Не удалось загрузить конфигурацию оповещений.");
        if (controller.signal.aborted) return;
        setConfig({ smtpConfigured: Boolean(data.smtpConfigured), actRecipient: data.actRecipient });
        setConfigError("");
      } catch (reason) {
        if (!controller.signal.aborted) setConfigError(errorMessage(reason));
      }
    };
    void loadConfig();
    return () => controller.abort();
  }, [apiPrefix, actScenario]);

  const matchingActs = actOptions.filter(({ siteNumber, avrNumber }) =>
    siteNumber.startsWith(actSite.trim()) && avrNumber.startsWith(actNumber.trim())
  );
  const showActSiteSuggestions = /^\d{2,}$/.test(actSite.trim());
  const actSuggestionLimit = 8;
  const actNumberQuery = actNumber.trim();
  const actNumberSuggestions = /^\d{2,}$/.test(actNumberQuery)
    ? [...new Set(actOptions.map(({ avrNumber }) => avrNumber)
        .filter((number) => number !== actNumberQuery && number.startsWith(actNumberQuery)))].slice(0, actSuggestionLimit)
    : [];
  const canBuild = Boolean(file && (isActs ? actOptions.length && actNumber.trim() : region.trim() && contractor && workDate));
  const smtpReady = Boolean(config?.smtpConfigured);

  const clearActSummary = () => {
    setActSummary(null);
    setLetterAttachments([]);
    setReturnPreviewOpen(false);
    setReturnPreviewHtml("");
    setReturnSentRecipient("");
  };

  const invalidatePreview = () => {
    setPreview(null);
    if (isActs) clearActSummary();
    if (isActs) setSent(null);
    setError("");
  };

  const changeActNumber = (value: string) => {
    const candidates = actOptions.filter(({ avrNumber }) => avrNumber === value.trim());
    setActNumber(value);
    setActSite(candidates.length === 1 ? candidates[0].siteNumber : "");
    invalidatePreview();
  };

  const chooseFile = async (next: File) => {
    setFile(next);
    invalidatePreview();
    if (!isActs) return;
    setActOptions([]);
    setActSite("");
    setActNumber("");
    setSent(null);
    setInspectingWorkbook(true);
    try {
      const body = new FormData();
      body.append("data", next);
      const response = await apiFetch(`${apiPrefix}/workbook`, { method: "POST", body });
      const data = await response.json() as { entries?: ActWorkbookOption[]; error?: string };
      if (!response.ok || !data.entries) throw new Error(data.error ?? "Не удалось прочитать книгу Excel.");
      setActOptions(data.entries);
      if (data.entries.length === 1) {
        setActSite(data.entries[0].siteNumber);
        setActNumber(data.entries[0].avrNumber);
      }
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setInspectingWorkbook(false);
    }
  };

  const loadWorkStep = async (step: CoordinationWorkStep) => {
    if (!file || !canBuild || busy) return;
    let selectedAct: ActWorkbookOption | undefined;
    if (isActs) {
      const avrNumber = actNumber.trim();
      const siteNumber = actSite.trim();
      const candidates = actOptions.filter((entry) => entry.avrNumber === avrNumber);
      if (!candidates.length) {
        setError("Такого номера АВР нет в загруженном файле.");
        return;
      }
      selectedAct = siteNumber ? candidates.find((entry) => entry.siteNumber === siteNumber) : undefined;
      if (!siteNumber && candidates.length === 1) {
        selectedAct = candidates[0];
        setActSite(selectedAct.siteNumber);
      }
      if (!selectedAct) {
        setError(siteNumber
          ? "Этот номер площадки не связан с указанным АВР. Выберите площадку из подсказок."
          : "Для этого номера АВР найдено несколько площадок. Укажите номер площадки.");
        return;
      }
    }
    setPendingStep(step);
    setError("");
    if (step === "summary" || step === "preview") {
      setPreview(null);
      setSent(null);
    }
    if (step === "summary") clearActSummary();
    if (step === "equipment-return-act/send") setReturnSentRecipient("");
    try {
      const body = new FormData();
      body.append("data", file);
      if (selectedAct) {
        body.append("siteNumber", selectedAct.siteNumber);
        body.append("avrNumber", selectedAct.avrNumber);
      } else {
        body.append("region", region.trim());
        body.append("contractor", contractor);
        body.append("workDate", workDate);
      }
      if (step === "equipment-return-act/send") body.append("recipient", config?.actRecipient?.email ?? "");
      const response = await apiFetch(`${apiPrefix}/${step}`, { method: "POST", body });
      if (!response.ok) {
        const data = await response.json() as { error?: string; actRecipient?: ActRecipient | null };
        if (step === "equipment-return-act/send" && data.actRecipient !== undefined) {
          setConfig((previous) => previous && { ...previous, actRecipient: data.actRecipient });
        }
        throw new Error(data.error ?? "Не удалось выполнить запрос.");
      }
      if (step === "equipment-return-act" && selectedAct) {
        const url = URL.createObjectURL(await response.blob());
        const link = document.createElement("a");
        link.href = url;
        link.download = `Акт возврата ${selectedAct.siteNumber}-${selectedAct.avrNumber}.docx`;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 0);
        return;
      }
      if (step === "equipment-return-act/preview") {
        const data = await response.json() as { html: string };
        setReturnPreviewHtml(data.html);
        return;
      }
      if (step === "equipment-return-act/send") {
        const data = await response.json() as { recipient: string };
        setReturnSentRecipient(data.recipient);
        return;
      }
      if (step === "summary") {
        setActSummary(await response.json() as ActWorkSummary);
        return;
      }
      const data = await response.json() as LetterPreview;
      if (typeof data.subject !== "string" || typeof data.body !== "string") {
        throw new Error("Сервер вернул неполные данные письма.");
      }
      setPreview(data);
      setRecipientInput(data.recipients.join("; "));
      const toAddresses = new Set(data.recipients.map((address) => address.toLowerCase()));
      setCcInput((data.ccRecipients ?? []).filter((address) => !toAddresses.has(address.toLowerCase())).join("; "));
      setBodyMode("rendered");
      setBodyRevision((value) => value + 1);
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setPendingStep(null);
    }
  };

  const sendLetter = async () => {
    if (!preview || sending) return;
    setSending(true);
    setError("");
    try {
      const letter = JSON.stringify({
        subject: preview.subject,
        body: preview.body,
        siteNumber: preview.siteNumber,
        directoryImportedAt: preview.directoryImportedAt,
        recipients: parseRecipientInput(recipientInput),
        cc: parseRecipientInput(ccInput)
      });
      let request: RequestInit = { method: "POST", headers: { "Content-Type": "application/json" }, body: letter };
      if (isActs && letterAttachments.length) {
        const form = new FormData();
        form.append("letter", letter);
        for (const attachment of letterAttachments) form.append("attachments", attachment);
        request = { method: "POST", body: form };
      }
      const response = await apiFetch(`${apiPrefix}/send`, request);
      const data = await response.json() as { sent?: boolean; recipients?: string[]; cc?: string[]; error?: string; actRecipient?: string };
      if (isActs && response.status === 409 && data.actRecipient) setRecipientInput(data.actRecipient);
      if (!response.ok || !data.sent) throw new Error(data.error ?? "Не удалось отправить письмо.");
      setSent({ recipients: data.recipients ?? [], cc: data.cc ?? [], subject: preview.subject });
      setPreview(null);
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setSending(false);
    }
  };

  const resetAll = () => {
    setFile(null);
    setActOptions([]);
    setActSite("");
    setActNumber("");
    setRegion("");
    setContractor("");
    setWorkDate("");
    setPreview(null);
    clearActSummary();
    setRecipientInput("");
    setCcInput("");
    setSent(null);
    setBodyMode("rendered");
    setError("");
  };

  const updateSubject = (subject: string) => {
    if (preview) setPreview({ ...preview, subject });
  };

  const updateBody = (nextBody: string) => {
    if (preview) setPreview({ ...preview, body: nextBody });
  };

  // В режиме «Просмотр» текст письма правится на месте (contentEditable). React не
  // должен переписывать его содержимое на каждый ввод — иначе слетает каретка, —
  // поэтому innerHTML выставляется только при сборке письма и при возврате из
  // режима «HTML-код». Сам ввод уходит в preview.body через onInput.
  useLayoutEffect(() => {
    hoverTableRef.current = null;
    hoverRowRef.current = null;
    hoverCellRef.current = null;
    setTableToolbar(null);
    if (bodyMode !== "rendered") return;
    const element = letterRef.current;
    if (element) element.innerHTML = sanitizeEditorHtml(latestBodyRef.current);
  }, [bodyMode, bodyRevision, showPreview]);

  // Панель показывается, пока курсор над таблицей. Позицию меняем только через
  // ref (style), без состояния: иначе mousemove перерисовывал бы страницу на
  // каждом пикселе. Счётчики в состоянии нужны лишь для гашения кнопок удаления.
  const refreshTableToolbar = (table: HTMLTableElement, row: HTMLTableRowElement) => {
    const rowCount = table.rows.length;
    const columnCount = row.cells.length;
    setTableToolbar((prev) =>
      prev && prev.rowCount === rowCount && prev.columnCount === columnCount
        ? prev
        : { rowCount, columnCount }
    );
  };

  // Панель встаёт над наведённой ячейкой (для шапки — под ней), по центру
  // курсора. Так она не оказывается под курсором и не мешает ткнуть в ячейку, а
  // подъём на панель не задевает соседнюю строку — операция идёт по той ячейке,
  // которую пользователь видит.
  const positionToolbar = (event?: { clientX: number }) => {
    const toolbar = toolbarRef.current;
    const frame = frameRef.current;
    const cell = hoverCellRef.current;
    if (!toolbar || !frame || !cell) return;
    const frameRect = frame.getBoundingClientRect();
    const cellRect = cell.getBoundingClientRect();
    const row = cell.parentElement as HTMLTableRowElement;
    const above = row.rowIndex > 0;
    const width = toolbar.offsetWidth;
    const centerX = (event ? event.clientX : cellRect.left + cellRect.width / 2) - frameRect.left + frame.scrollLeft;
    const minLeft = frame.scrollLeft + 4;
    const maxLeft = frame.scrollLeft + frame.clientWidth - width - 4;
    const left = Math.max(minLeft, Math.min(centerX - width / 2, Math.max(minLeft, maxLeft)));
    const cellTop = cellRect.top - frameRect.top + frame.scrollTop;
    const cellBottom = cellRect.bottom - frameRect.top + frame.scrollTop;
    toolbar.style.left = `${left}px`;
    toolbar.style.top = `${above ? cellTop + 2 : cellBottom - 2}px`;
    toolbar.style.transform = above ? "translateY(-100%)" : "none";
  };

  const clearTableHover = () => {
    hoverTableRef.current = null;
    hoverRowRef.current = null;
    hoverCellRef.current = null;
    setTableToolbar(null);
  };

  const handleLetterMouseMove = (event: ReactMouseEvent<HTMLDivElement>) => {
    const cell = (event.target as HTMLElement).closest("td, th") as HTMLTableCellElement | null;
    const table = cell?.closest("table") as HTMLTableElement | null;
    const row = cell?.parentElement as HTMLTableRowElement | null;
    if (!cell || !table || !row) {
      if (hoverTableRef.current) clearTableHover();
      return;
    }
    hoverTableRef.current = table;
    hoverRowRef.current = row;
    hoverCellRef.current = cell;
    refreshTableToolbar(table, row);
    positionToolbar(event);
  };

  // Правки идут прямо в DOM письма, после чего innerHTML целиком уходит в
  // preview.body — тот же путь, что и при обычном вводе в contentEditable.
  const syncLetterBody = () => {
    const element = letterRef.current;
    if (element) updateBody(element.innerHTML);
  };

  // Панель монтируется после того, как состояние стало непустым: ставим её на
  // место сразу, не дожидаясь следующего движения мыши.
  useLayoutEffect(() => {
    if (tableToolbar) positionToolbar();
  }, [tableToolbar]);

  const copyCellShell = (reference: HTMLTableCellElement): HTMLTableCellElement => {
    const cell = document.createElement(reference.tagName.toLowerCase()) as HTMLTableCellElement;
    const className = reference.getAttribute("class");
    if (className) cell.setAttribute("class", className);
    const style = reference.getAttribute("style");
    if (style) cell.setAttribute("style", style);
    cell.appendChild(document.createElement("br"));
    return cell;
  };

  const addTableRow = () => {
    const table = hoverTableRef.current;
    const row = hoverRowRef.current;
    if (!table || !row) return;
    const newRow = document.createElement("tr");
    Array.from(row.cells).forEach((reference) => newRow.appendChild(copyCellShell(reference)));
    row.after(newRow);
    syncLetterBody();
    if (hoverRowRef.current) {
      refreshTableToolbar(table, hoverRowRef.current);
      positionToolbar();
    }
  };

  const removeTableRow = () => {
    const table = hoverTableRef.current;
    const row = hoverRowRef.current;
    if (!table || !row || table.rows.length <= 1) return;
    const rowIndex = row.rowIndex;
    const columnIndex = hoverCellRef.current?.cellIndex ?? 0;
    row.remove();
    const rows = table.rows;
    const nextRow = rows[Math.min(rowIndex, rows.length - 1)];
    hoverRowRef.current = nextRow;
    hoverCellRef.current = nextRow.cells[Math.min(columnIndex, nextRow.cells.length - 1)] ?? null;
    syncLetterBody();
    if (hoverRowRef.current) {
      refreshTableToolbar(table, hoverRowRef.current);
      positionToolbar();
    } else {
      clearTableHover();
    }
  };

  const addTableColumn = () => {
    const table = hoverTableRef.current;
    const cell = hoverCellRef.current;
    if (!table || !cell) return;
    const columnIndex = cell.cellIndex;
    const targetRow = hoverRowRef.current;
    Array.from(table.rows).forEach((row) => {
      const reference = row.cells[columnIndex];
      if (!reference) return;
      const newCell = copyCellShell(reference);
      reference.after(newCell);
      if (row === targetRow) hoverCellRef.current = newCell;
    });
    syncLetterBody();
    if (hoverRowRef.current) {
      refreshTableToolbar(table, hoverRowRef.current);
      positionToolbar();
    }
  };

  const removeTableColumn = () => {
    const table = hoverTableRef.current;
    const targetRow = hoverRowRef.current;
    if (!table || !targetRow || targetRow.cells.length <= 1) return;
    const columnIndex = hoverCellRef.current?.cellIndex ?? 0;
    Array.from(table.rows).forEach((row) => {
      const target = row.cells[columnIndex];
      if (target && row.cells.length > 1) target.remove();
    });
    hoverCellRef.current = targetRow.cells[Math.min(columnIndex, targetRow.cells.length - 1)] ?? null;
    syncLetterBody();
    refreshTableToolbar(table, targetRow);
    positionToolbar();
  };

  const closeActDialog = () => {
    if (busy) return;
    setError("");
    setOpenActScenario(null);
    if (routeActScenario) onBack();
  };

  return (
    <section className="section-view assignment-page coordination-page">
      {!isActs && <div className="eyebrow"><span className="eyebrow-line" /> ПИСЬМО {letterType.toUpperCase()} АВР · ОТПРАВКА ПО SMTP</div>}
      <header className="section-hero sites-page-heading">
        <div>
          <h1>{title}</h1>
          <p>{isActs ? "Акты возврата и письма по данным книги Excel." : `Загрузите DOCX-файл. Портал соберёт письмо ${letterType} АВР для проверки перед отправкой.`}</p>
        </div>
        <div className="coordination-heading-actions">
          {!isActs && (preview || sent) && <span className="sites-total">{countRu(preview ? parseRecipientInput(recipientInput).length : sent?.recipients.length ?? 0, recipientForms)}</span>}
          <button type="button" className="text-button" onClick={() => { setError(""); onBack(); }}>
            <ArrowLeft size={14} aria-hidden="true" /> Назад
          </button>
          <button type="button" className="icon-button" onClick={onSettings} aria-label={settingsLabel} title={settingsLabel}>
            <Settings size={17} aria-hidden="true" />
          </button>
        </div>
      </header>

      {error && !actScenario && <div className="assignment-error" role="alert"><AlertCircle size={15} />{error}</div>}

      {(!sent || isActs) && (
        <>
          <div className="panel coordination-form-panel">
            <div className="assignment-panel-heading">
              <div>
                <h2>{isActs ? "Исходные данные" : "1. Данные письма"}</h2>
                <p>{isActs
                  ? "Укажите номер АВР из загруженного файла. Номер площадки нужен, если у АВР несколько площадок."
                  : "Из документа извлекаются номер АВР, площадка, список оборудования и алгоритм работ."}</p>
              </div>
              {file && <button className="text-button" disabled={busy || inspectingWorkbook} onClick={resetAll}>Сбросить</button>}
            </div>

            <label className={`xlsx-dropzone coordination-dropzone ${busy ? "xlsx-dropzone-busy" : ""}`}>
              <Upload size={20} />
              <strong>{busy || inspectingWorkbook ? "Разбираем документ…" : file ? file.name : isActs ? "Выберите файл .xlsm или .xlsx" : "Выберите файл .docx"}</strong>
              <span>{busy || inspectingWorkbook ? "Пожалуйста, подождите" : file ? "Выберите другой файл, чтобы заменить текущий" : isActs
                ? "Файл Excel со столбцами «ID УС» и «№»"
                : "Word-документ с планом работ: таблицы оборудования и регламента"}</span>
              <input
                type="file"
                accept={fileAccept}
                disabled={busy || inspectingWorkbook}
                onChange={(event) => {
                  const next = event.currentTarget.files?.[0];
                  event.currentTarget.value = "";
                  if (next) void chooseFile(next);
                }}
              />
            </label>

            {isActs ? <div className="coordination-fields coordination-act-fields">
              <label className="field-label" htmlFor="coordination-act-number">
                <span>Номер АВР</span>
                <input id="coordination-act-number" list={actNumberSuggestions.length ? "coordination-act-numbers" : undefined} inputMode="numeric" autoComplete="off"
                  placeholder="Введите первые две цифры" value={actNumber} disabled={busy || !actOptions.length}
                  onChange={(event) => changeActNumber(event.target.value)} />
                {actNumberSuggestions.length > 0 && <datalist id="coordination-act-numbers">
                  {actNumberSuggestions.map((number) => <option key={number} value={number} />)}
                </datalist>}
              </label>
              <label className="field-label" htmlFor="coordination-act-site">
                <span>Номер площадки</span>
                <input id="coordination-act-site" list={showActSiteSuggestions ? "coordination-act-sites" : undefined} inputMode="numeric" autoComplete="off"
                  placeholder="Введите первые две цифры" value={actSite} disabled={busy || !actOptions.length}
                  onChange={(event) => { setActSite(event.target.value); invalidatePreview(); }} />
                {showActSiteSuggestions && <datalist id="coordination-act-sites">
                  {[...new Set(matchingActs.map(({ siteNumber }) => siteNumber))].slice(0, actSuggestionLimit).map((site) => <option key={site} value={site} />)}
                </datalist>}
              </label>
            </div> : <div className="coordination-fields">
              <label className="field-label" htmlFor="coordination-region">
                <span>Регион</span>
                <select
                  id="coordination-region"
                  value={region}
                  disabled={busy}
                  onChange={(event) => { setRegion(event.target.value); invalidatePreview(); }}
                >
                  <option value="">Выберите регион</option>
                  {regionOptions.map((option) => <option key={option} value={option}>{option}</option>)}
                </select>
              </label>
              <label className="field-label" htmlFor="coordination-contractor">
                <span>Подрядная организация</span>
                <select
                  id="coordination-contractor"
                  value={contractor}
                  disabled={busy}
                  onChange={(event) => { setContractor(event.target.value); invalidatePreview(); }}
                >
                  <option value="">Выберите подрядчика</option>
                  {contractorOptions.map((option) => <option key={option} value={option}>{option}</option>)}
                </select>
              </label>
              <label className="field-label" htmlFor="coordination-work-date">
                <span>День работ</span>
                <input
                  id="coordination-work-date"
                  type="date"
                  value={workDate}
                  disabled={busy}
                  onChange={(event) => { setWorkDate(event.target.value); invalidatePreview(); }}
                />
              </label>
            </div>}

            <button className="btn-primary coordination-build-button" disabled={busy || !canBuild} onClick={() => void loadWorkStep(isActs ? "summary" : "preview")}>
              {pendingStep === (isActs ? "summary" : "preview")
                ? <><LoaderCircle size={15} className="template-spinner" /> {isActs ? "Загружаем сводку…" : "Собираем письмо…"}</>
                : <><Send size={15} /> {isActs ? "Вывести сводку по работам" : preview ? "Пересобрать письмо" : "Сформировать письмо"}</>}
            </button>
            {!canBuild && !busy && !inspectingWorkbook && !error && (
              <span className="coordination-form-hint">{isActs
                ? !file ? "Загрузите книгу Excel." : "Укажите номер АВР."
                : "Загрузите DOCX-файл и заполните регион, подрядчика и день работ."}</span>
            )}
          </div>

          {!isActs && configError && <div className="assignment-error"><AlertCircle size={15} />{configError}</div>}

          {actSummary && (
            <section className="panel coordination-preview-panel" ref={summaryStepRef} aria-labelledby="coordination-summary-title">
              <div className="assignment-panel-heading">
                <div>
                  <h2 id="coordination-summary-title">Сводка по работам</h2>
                  <p>АВР №{actSummary.avrNumber} · Площадка ID {actSummary.siteNumber}{actSummary.region && ` · ${actSummary.region}`}</p>
                </div>
              </div>
              <div className="operator-contacts-table-wrap coordination-summary-table-wrap" role="region" tabIndex={0} aria-label="Строки из книги Excel">
                <table className="operator-contacts-table coordination-summary-table">
                  <thead>
                    <tr>
                      {actSummary.columns.map((label) => (
                        <th key={label} scope="col">{label}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {actSummary.workRows.map((row, index) => (
                      <tr key={index}>
                        {actSummary.columns.map((column, columnIndex) => <td key={column}>{row[columnIndex] || "—"}</td>)}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
          {actSummary && (
            <CoordinationActScenarioCards onOpen={(mode) => { setError(""); setOpenActScenario(mode); }} disabled={busy}
              hasReturnEquipment={actSummary.returnEquipmentCount > 0} />
          )}
        </>
      )}
      <CoordinationDocumentSurface scenario={actScenario}
        context={actSummary && actScenario ? `АВР №${actSummary.avrNumber} · Площадка ID ${actSummary.siteNumber}` : undefined}
        busy={busy} onClose={closeActDialog}>
      {actScenario && error && <div className="assignment-error" role="alert"><AlertCircle size={15} />{error}</div>}
      {actScenario && !actSummary && (
        <div className="panel coordination-form-panel">Сначала сформируйте сводку по работам в «Актировании АВР».</div>
      )}
      {actSummary && actScenario === "Акт возврата оборудования" && (
        actSummary.returnEquipmentCount > 0 ? (
          <>
            <section className="panel coordination-form-panel" aria-label="Акт возврата">
              <div className="coordination-preview-actions equipment-return-act-actions">
                <button type="button" className="outline-button" aria-expanded={returnPreviewOpen} aria-controls="equipment-return-act-preview"
                  disabled={busy} onClick={() => {
                    setReturnPreviewOpen(!returnPreviewOpen);
                    if (!returnPreviewOpen && !returnPreviewHtml) void loadWorkStep("equipment-return-act/preview");
                  }}>
                  <Eye size={15} aria-hidden="true" /> {returnPreviewOpen ? "Свернуть предпросмотр" : "Просмотреть акт"}
                </button>
                <button type="button" className="outline-button" disabled={busy} onClick={() => void loadWorkStep("equipment-return-act")}>
                  <Download size={15} aria-hidden="true" /> {pendingStep === "equipment-return-act" ? "Формируем акт…" : "Скачать акт (DOCX)"}
                </button>
              </div>
              <div id="equipment-return-act-preview" hidden={!returnPreviewOpen}>
                {pendingStep === "equipment-return-act/preview" && <p role="status">Формируем предпросмотр…</p>}
                {returnPreviewHtml && <EquipmentReturnPreview html={returnPreviewHtml} />}
                {!returnPreviewHtml && !busy && (
                  <button type="button" className="text-button" onClick={() => void loadWorkStep("equipment-return-act/preview")}>
                    Повторить загрузку
                  </button>
                )}
              </div>
            </section>
            {canSendAct && (
              <section className="panel coordination-preview-panel" aria-labelledby="equipment-return-send-title">
                <div className="assignment-panel-heading"><h2 id="equipment-return-send-title">Отправка акта</h2></div>
                <form className="equipment-return-act-send" onSubmit={(event) => {
                  event.preventDefault();
                  if (smtpReady && config?.actRecipient && !busy) void loadWorkStep("equipment-return-act/send");
                }}>
                  <div className="field-label">
                    <span>Получатель</span>
                    <strong>{config?.actRecipient ? `${config.actRecipient.name} · ${config.actRecipient.email}` : "Активный сотрудник не выбран"}</strong>
                  </div>
                  <button type="submit" className="btn-primary" disabled={busy || !smtpReady || !config?.actRecipient}>
                    <Send size={15} aria-hidden="true" /> {pendingStep === "equipment-return-act/send" ? "Отправляем…" : "Отправить акт"}
                  </button>
                </form>
                {returnSentRecipient && <p className="coordination-result-body" role="status">Акт отправлен на {returnSentRecipient}.</p>}
                {!smtpReady && <span className="coordination-form-hint">{configError || "Отправка доступна после настройки SMTP."}</span>}
              </section>
            )}
          </>
        ) : <div className="panel coordination-form-panel">Нет позиций с отметкой «Замена не потребовалась».</div>
      )}
      {actSummary && actScenario === "Формирование письма АВР" && (
        <>
          {!sent && (
            <div className="panel coordination-form-panel">
              <input ref={letterAttachmentInput} type="file" multiple hidden disabled={busy} onChange={(event) => {
                const files = Array.from(event.currentTarget.files ?? []);
                setLetterAttachments((current) => [...current, ...files]);
                event.currentTarget.value = "";
              }} />
              <button type="button" className="outline-button coordination-build-button" disabled={busy} onClick={() => letterAttachmentInput.current?.click()}>
                <Upload size={15} aria-hidden="true" /> Загрузить вложения
              </button>
              {letterAttachments.length > 0 && (
                <ul aria-label="Вложения письма">
                  {letterAttachments.map((attachment, index) => (
                    <li key={index}>
                      {attachment.name}{" "}
                      <button type="button" className="text-button" disabled={busy} aria-label={`Удалить вложение ${attachment.name}`}
                        onClick={() => setLetterAttachments((current) => current.filter((_, item) => item !== index))}>Удалить</button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
          {!preview && !sent && (
            <div className="panel coordination-form-panel">
              <button type="button" className="btn-primary coordination-build-button" disabled={busy} onClick={() => void loadWorkStep("preview")}>
                <Eye size={15} aria-hidden="true" /> {pendingStep === "preview" ? "Готовим предпросмотр…" : "Предпросмотр письма"}
              </button>
            </div>
          )}
          {configError && <div className="assignment-error" role="alert">{configError}</div>}
        </>
      )}
      {preview && showLetter && (
            <div className="panel coordination-preview-panel" ref={previewStepRef}>
              <div className="assignment-panel-heading">
                <div>
                  <h2>{isActs ? "Предпросмотр письма" : "2. Предпросмотр письма"}</h2>
                  <p>{preview.fileName} · тему и текст можно отредактировать перед отправкой, а таблицу — дополнить строками и столбцами</p>
                </div>
                <span className="preview-valid-label"><CheckCircle2 size={14} /> Готово к отправке</span>
              </div>

              <div className="coordination-meta">
                <span>{preview.extracted.avrNumber ? `АВР №${preview.extracted.avrNumber}` : "АВР не найден"}</span>
                <span>{preview.extracted.site ? `Площадка ID ${preview.extracted.site}` : "Площадка не найдена"}</span>
                <span>{countRu(preview.extracted.equipmentCount, equipmentForms)} оборудования</span>
                {!isActs && <span>{countRu(preview.extracted.stepsCount, stepForms)} алгоритма</span>}
              </div>

              {preview.warnings.length > 0 && (
                <div className="coordination-warnings">
                  {preview.warnings.map((warning) => (
                    <div className="coordination-warning" key={warning}><AlertCircle size={14} />{warning}</div>
                  ))}
                </div>
              )}

              <div className="coordination-address-fields">
                <label className="field-label" htmlFor="coordination-recipients">
                  <span>Кому</span>
                  <textarea id="coordination-recipients" value={recipientInput} rows={isActs ? 1 : 2} maxLength={3000} disabled={sending} readOnly={isActs} placeholder="Адреса через точку с запятой или с новой строки" onChange={(event) => setRecipientInput(event.target.value)} />
                </label>
                {!isActs && <label className="field-label" htmlFor="coordination-cc">
                  <span>Копия</span>
                  <textarea id="coordination-cc" value={ccInput} rows={2} maxLength={3000} disabled={sending} placeholder="Необязательно: адреса через точку с запятой или с новой строки" onChange={(event) => setCcInput(event.target.value)} />
                </label>}
                <p className="coordination-address-hint"><Mail size={13} /> {isActs
                  ? "Получатель выбран в разделе «Настройки по умолчанию»."
                  : "В «Кому» подставлены адреса площадки, а в «Копию» — адреса из настроек, региона и подрядчика. Проверьте получателей перед отправкой."}{!smtpReady && " SMTP не настроен — отправка недоступна."}</p>
              </div>

              <label className="field-label coordination-subject-field" htmlFor="coordination-subject">
                <span>Тема письма</span>
                <input
                  id="coordination-subject"
                  value={preview.subject}
                  maxLength={500}
                  onChange={(event) => updateSubject(event.target.value)}
                />
              </label>

              <div className="coordination-body-heading">
                <span className="coordination-body-label">Текст письма</span>
                <div className="coordination-mode-switch" role="tablist" aria-label="Режим отображения письма">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={bodyMode === "rendered"}
                    className={bodyMode === "rendered" ? "coordination-mode-active" : ""}
                    onClick={() => setBodyMode("rendered")}
                  >
                    <Eye size={13} /> Просмотр
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={bodyMode === "source"}
                    className={bodyMode === "source" ? "coordination-mode-active" : ""}
                    onClick={() => setBodyMode("source")}
                  >
                    <Code2 size={13} /> HTML-код
                  </button>
                </div>
              </div>

              {bodyMode === "rendered" ? (
                <div className="coordination-letter-frame" ref={frameRef} onMouseLeave={clearTableHover}>
                  <div
                    ref={letterRef}
                    className="coordination-letter coordination-letter-editable"
                    contentEditable
                    suppressContentEditableWarning
                    role="textbox"
                    aria-multiline="true"
                    aria-label="Текст письма"
                    onKeyDown={insertLetterLineBreak}
                    onInput={(event) => updateBody(event.currentTarget.innerHTML)}
                    onPaste={(event) => {
                      event.preventDefault();
                      const html = sanitizeEditorHtml(event.clipboardData.getData("text/html"));
                      if (html.trim()) document.execCommand("insertHTML", false, html);
                      else document.execCommand("insertText", false, event.clipboardData.getData("text/plain"));
                    }}
                    onDrop={(event) => event.preventDefault()}
                    onMouseMove={handleLetterMouseMove}
                  />
                  {tableToolbar && (
                    <div
                      ref={toolbarRef}
                      className="coordination-table-toolbar"
                      role="toolbar"
                      aria-label="Правка таблицы письма"
                    >
                      <button type="button" title="Добавить строку ниже" onClick={addTableRow}>+ строка</button>
                      <button
                        type="button"
                        title="Удалить строку"
                        disabled={tableToolbar.rowCount <= 1}
                        onClick={removeTableRow}
                      >
                        − строка
                      </button>
                      <button type="button" title="Добавить столбец справа" onClick={addTableColumn}>+ столбец</button>
                      <button
                        type="button"
                        title="Удалить столбец"
                        disabled={tableToolbar.columnCount <= 1}
                        onClick={removeTableColumn}
                      >
                        − столбец
                      </button>
                    </div>
                  )}
                </div>
              ) : (
                <textarea
                  className="coordination-body-source"
                  value={preview.body}
                  rows={16}
                  maxLength={750_000}
                  onChange={(event) => updateBody(event.target.value)}
                  aria-label="HTML-код письма"
                />
              )}

              <div className="coordination-preview-actions">
                <button
                  className="btn-primary"
                  disabled={sending || !smtpReady || !preview.subject.trim() || !preview.body.trim()}
                  onClick={() => void sendLetter()}
                >
                  {sending ? <><LoaderCircle size={15} className="template-spinner" /> Отправляем…</> : <><Send size={15} /> Отправить письмо</>}
                </button>
                <button className="text-button" disabled={sending} onClick={isActs ? closeActDialog : () => setPreview(null)}>
                  {isActs ? "К сводке" : "Изменить данные"}
                </button>
              </div>
              {!smtpReady && <span className="coordination-form-hint">Отправка включается настройкой SMTP-сервера в «Конфигурация портала» → «Оповещения».</span>}
            </div>
      )}

      {sent && showLetter && (
        <div className="panel coordination-result-panel" ref={sentStepRef}>
          <div className="assignment-panel-heading">
            <div>
              <h2>Письмо отправлено</h2>
              <p>Тема: {sent.subject}</p>
            </div>
            <span className="preview-valid-label"><CheckCircle2 size={14} /> Отправлено</span>
          </div>
          <div className="coordination-result-body">
            <CheckCircle2 size={17} />
            <span>
              Письмо ушло получателям: {sent.recipients.join(", ") || "—"}
              {" · "}{countRu(sent.recipients.length, recipientForms)}
              {sent.cc.length > 0 && <> · Копия: {sent.cc.join(", ")}</>}
            </span>
          </div>
          <div className="coordination-preview-actions">
            <button className="outline-button" onClick={() => { resetAll(); if (isActs) closeActDialog(); }}><RefreshCw size={14} /> Новое письмо</button>
          </div>
        </div>
      )}
      </CoordinationDocumentSurface>

      <footer className="page-footer">
        <span>YouGile Operations Portal <span className="footer-version">{PORTAL_VERSION}</span></span>
        {!isActs && <span><Mail size={14} /> Адресатов можно изменить перед отправкой, отправка журналируется</span>}
      </footer>
    </section>
  );
}
