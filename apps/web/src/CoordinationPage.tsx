import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import {
  AlertCircle,
  ArrowLeft,
  ChevronDown,
  SlidersHorizontal,
  CheckCircle2,
  Code2,
  Download,
  Eye,
  FileText,
  LoaderCircle,
  Mail,
  Package,
  Pencil,
  RefreshCw,
  RotateCcw,
  Send,
  Settings,
  Trash2,
  Upload,
  X
} from "lucide-react";
import { useStepScroll } from "./useStepScroll";
import { apiFetch } from "./apiClient";
import { SavedVbr } from "./SavedVbr";
import ConfirmDialog from "./ConfirmDialog";
import Modal from "./Modal";
import { clearAttachmentDrafts, readAttachmentDraft, writeAttachmentDraft } from "./letterAttachmentDraft";
import { CoordinationActDialog, type CoordinationActScenario } from "./CoordinationActScenarios";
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
const replacementStatusLabels = {
  partial: "Частичная замена",
  full: "Полная замена",
  none: "Замена не выполнялась"
};
type SavedAct = ActWorkbookOption & {
  vbr?: boolean; id: string; returnEquipmentCount: number; actSentAt: string | null; letterSentAt: string | null;
  replacementStatus?: keyof typeof replacementStatusLabels;
  hasDefectiveEquipmentWithoutReplacement?: boolean;
};
const actStatusLabels = {
  pending: "В работе",
  act: "Акт возврата отправлен",
  letter: "Письмо АВР отправлено",
  both: "Акт и письмо отправлены"
};
type ActStatus = keyof typeof actStatusLabels;

function savedActStatus(act: SavedAct): ActStatus {
  if (act.actSentAt && act.letterSentAt) return "both";
  if (act.actSentAt) return "act";
  if (act.letterSentAt) return "letter";
  return "pending";
}

type SavedActsResponse = { entries?: SavedAct[]; error?: string };
type VbrReportRow = { avrNumber: string; siteNumber: string; montages?: string[]; result: string };

async function readWorkbookResponse<T>(response: Response): Promise<T> {
  if (response.status === 413) {
    throw new Error("Файл превышает лимит загрузки на сервере (HTTP 413).");
  }
  try {
    return await response.json() as T;
  } catch {
    throw new Error(`Сервер вернул неожиданный ответ при загрузке Excel (HTTP ${response.status}).`);
  }
}
type ActDelivery = { act?: SavedAct; statusWarning?: string };
type BatchDelivery = {
  id: string;
  act?: SavedAct;
  errors: string[];
  warnings: string[];
};
type BatchResult = { sent: number; skipped: number; results: BatchDelivery[] };
type BatchMailAddresses = { recipients: string[]; cc: string[] };
type BatchAddressRow = { id: string; returnAct?: BatchMailAddresses; letter?: BatchMailAddresses };
type BatchSelection = { actIds: string[]; revision: string; rows: BatchAddressRow[] };
type CoordinationWorkStep = "summary" | "preview" | "equipment-return-act" | "equipment-return-act/preview" | "equipment-return-act/mail";
type ActWorkSummary = ActWorkbookOption & {
  region: string;
  columns: string[];
  workRows: string[][];
  defectiveEquipment?: { name: string; serial: string }[];
};
type LetterPreview = {
  subject: string;
  body: string;
  fileName: string;
  siteNumber: string;
  directoryImportedAt?: string;
  recipients: string[];
  ccRecipients: string[];
  addressDraft?: { to: string; cc: string } | null;
  addressDefaults?: { to: string; cc: string };
  bodyDefault?: string | null;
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
export default function CoordinationPage({ onBack, onSettings, actScenario: routeActScenario, canSendAct = false, scenario = "approval", attachmentDraftOwner }: {
  onBack: () => void;
  onSettings: () => void;
  actScenario?: CoordinationActScenario;
  canSendAct?: boolean;
  scenario?: "approval" | "acts";
  attachmentDraftOwner?: string;
}) {
  const isActs = scenario === "acts";
  const [openActScenario, setOpenActScenario] = useState<CoordinationActScenario | null>(null);
  const actScenario = openActScenario;
  const fileAccept = isActs
    ? ".xlsm,.xlsx,application/vnd.ms-excel.sheet.macroEnabled.12,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    : ".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  const apiPrefix = isActs ? "/api/coordination/acts" : "/api/coordination";
  const title = isActs ? "Актирование АВР" : "Согласование АВР";
  const isVbr = actScenario === "Акт ВБР";
  const isReturnMail = isVbr || actScenario === "Акт возврата оборудования";
  const letterSettingPrefix = isReturnMail ? "return-letter" : "letter";
  const showLetter = !isVbr && (!isActs || Boolean(actScenario));
  const letterType = isActs ? "актирования" : "согласования";
  const settingsLabel = `Настройки ${letterType} АВР`;
  const [config, setConfig] = useState<CoordinationConfig | null>(null);
  const [configError, setConfigError] = useState("");

  const [file, setFile] = useState<File | null>(null);
  const [actOptions, setActOptions] = useState<ActWorkbookOption[]>([]);
  const [vbrReport, setVbrReport] = useState<{ message: string; rows: VbrReportRow[] } | null>(null);
  const [savedActs, setSavedActs] = useState<SavedAct[]>([]);
  const [savedKind, setSavedKind] = useState<"АВР" | "ВБР">("АВР");
  const [selectedActIds, setSelectedActIds] = useState<Set<string>>(() => new Set());
  const [batchSending, setBatchSending] = useState(false);
  const [loadingBatchAddresses, setLoadingBatchAddresses] = useState(false);
  const [batchConfirmation, setBatchConfirmation] = useState<BatchSelection | null>(null);
  const [deleteConfirmation, setDeleteConfirmation] = useState<SavedAct[] | null>(null);
  const [deletingActs, setDeletingActs] = useState(false);
  const [deletedActCount, setDeletedActCount] = useState<number | null>(null);
  const [batchResult, setBatchResult] = useState<BatchResult | null>(null);
  const [savedActQuery, setSavedActQuery] = useState("");
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [savedActStatusFilter, setSavedActStatusFilter] = useState("all");
  const [loadingSavedActs, setLoadingSavedActs] = useState(isActs);
  const [savedActsError, setSavedActsError] = useState("");
  const [savedActsReload, setSavedActsReload] = useState(0);
  const [savingActs, setSavingActs] = useState<"АВР" | "ВБР" | null>(null);
  const [vbrRevision, setVbrRevision] = useState(0);
  const [documentAct, setDocumentAct] = useState<SavedAct | null>(null);
  const [actNumber, setActNumber] = useState("");
  const [inspectingWorkbook, setInspectingWorkbook] = useState(false);
  const [region, setRegion] = useState("");
  const [contractor, setContractor] = useState("");
  const [workDate, setWorkDate] = useState("");

  const [preview, setPreview] = useState<LetterPreview | null>(null);
  const [letterAttachments, setLetterAttachments] = useState<{ id: string; name: string; size: number }[]>([]);
  const [loadedDraftKey, setLoadedDraftKey] = useState<string | null>(null);
  const [savingAttachmentDraft, setSavingAttachmentDraft] = useState(false);
  const [attachmentDraftNotice, setAttachmentDraftNotice] = useState("");
  const [attachmentDraftReload, setAttachmentDraftReload] = useState(0);
  const attachmentPath = actScenario === "Формирование письма АВР" && documentAct
    ? `${apiPrefix}/saved/${documentAct.id}/letter-files` : null;
  const localDraftKey = documentAct && attachmentDraftOwner && canSendAct
    ? JSON.stringify([attachmentDraftOwner, documentAct.id]) : null;
  const loadingAttachmentDraft = Boolean(attachmentPath && loadedDraftKey !== attachmentPath);

  useEffect(() => {
    if (!attachmentPath) return;
    const controller = new AbortController();
    const load = async () => {
      try {
        const response = await apiFetch(attachmentPath, { signal: controller.signal });
        const result = await response.json() as { files?: typeof letterAttachments; error?: string };
        if (!response.ok || !result.files) throw new Error(result.error ?? "Не удалось загрузить вложения.");
        if (controller.signal.aborted) return;
        setLetterAttachments(result.files);
        if (localDraftKey) {
          const local = await readAttachmentDraft(localDraftKey).catch(() => [] as File[]);
          if (local.length && !controller.signal.aborted) {
            const body = new FormData();
            for (const file of local) body.append("attachments", file);
            const upload = await apiFetch(attachmentPath, { method: "POST", body, signal: controller.signal });
            const data = await upload.json() as typeof result;
            if (!upload.ok || !data.files) {
              throw new Error(data.error ?? "Не удалось перенести локальные вложения на сервер.");
            }
            await writeAttachmentDraft(localDraftKey, []).catch(() => {});
            if (controller.signal.aborted) return;
            setLetterAttachments(data.files);
          }
        }
        if (!controller.signal.aborted) {
          setLoadedDraftKey(attachmentPath);
          setAttachmentDraftNotice("");
        }
      } catch (reason) {
        if (!controller.signal.aborted) setAttachmentDraftNotice(errorMessage(reason));
      }
    };
    void load();
    return () => controller.abort();
  }, [attachmentPath, localDraftKey, attachmentDraftReload]);
  const letterAttachmentInput = useRef<HTMLInputElement>(null);
  const showPreview = showLetter && Boolean(preview);
  const [actSummary, setActSummary] = useState<ActWorkSummary | null>(null);
  const [returnPreviewOpen, setReturnPreviewOpen] = useState(false);
  const [returnPreviewHtml, setReturnPreviewHtml] = useState("");
  const [returnEditor, setReturnEditor] = useState<{ draft: string | null; html: string; revision: string } | null>(null);
  const [returnDocumentAction, setReturnDocumentAction] = useState<"load" | "save" | "upload" | null>(null);
  const [returnDocumentNotice, setReturnDocumentNotice] = useState("");
  useEffect(() => {
    if (returnDocumentNotice !== "Акт загружен.") return;
    const timeout = window.setTimeout(() => setReturnDocumentNotice(""), 3000);
    return () => window.clearTimeout(timeout);
  }, [returnDocumentNotice]);
  const returnUploadInput = useRef<HTMLInputElement>(null);
  const [recipientInput, setRecipientInput] = useState("");
  const [ccInput, setCcInput] = useState("");
  const [savedAddresses, setSavedAddresses] = useState("");
  const savedAddressesRef = useRef("");
  const [addressSaveError, setAddressSaveError] = useState("");
  const addressSaveQueue = useRef<Promise<void>>(Promise.resolve());
  const currentAddresses = JSON.stringify({ to: recipientInput, cc: ccInput });
  const canPersistAddresses = Boolean(isActs && canSendAct && preview && documentAct);
  const addressDraftChanged = canPersistAddresses && currentAddresses !== savedAddresses;
  const persistAddresses = useCallback(() => {
    if (!documentAct || !canPersistAddresses) return Promise.resolve();
    const actId = documentAct.id;
    const operation = addressSaveQueue.current.catch(() => {}).then(async () => {
      if (savedAddressesRef.current === currentAddresses) return;
      const response = await apiFetch(documentAct.vbr ? `${apiPrefix}/saved-vbr/${actId}/addresses` : `${apiPrefix}/saved/${actId}/${letterSettingPrefix}-addresses`, {
        method: "PUT", headers: { "Content-Type": "application/json" }, body: currentAddresses
      });
      if (!response.ok) {
        const data = await response.json() as { error?: string };
        throw new Error(data.error ?? "Не удалось сохранить адресатов письма.");
      }
      savedAddressesRef.current = currentAddresses;
      setSavedAddresses(currentAddresses);
      setAddressSaveError("");
    });
    addressSaveQueue.current = operation;
    return operation;
  }, [apiPrefix, documentAct, canPersistAddresses, currentAddresses, letterSettingPrefix]);

  const saveAddressesInBackground = useCallback(() => {
    void persistAddresses().catch((reason) => setAddressSaveError(errorMessage(reason)));
  }, [persistAddresses]);

  useEffect(() => {
    if (!addressDraftChanged) return;
    const timer = window.setTimeout(saveAddressesInBackground, 500);
    return () => window.clearTimeout(timer);
  }, [addressDraftChanged, saveAddressesInBackground]);
  const [bodyMode, setBodyMode] = useState<"rendered" | "source" | "editor">("rendered");
  const [letterEditorHtml, setLetterEditorHtml] = useState("");
  const [savedLetterContent, setSavedLetterContent] = useState<{ subject: string; body: string } | null>(null);
  const [savingLetterContent, setSavingLetterContent] = useState(false);
  const [letterContentNotice, setLetterContentNotice] = useState("");
  const letterContentChanged = Boolean(isActs && preview && savedLetterContent &&
    (preview.subject !== savedLetterContent.subject || preview.body !== savedLetterContent.body));
  const [bodyRevision, setBodyRevision] = useState(0);
  const [tableToolbar, setTableToolbar] = useState<TableToolbarState | null>(null);
  const [sent, setSent] = useState<SentLetter | null>(null);

  const [pendingStep, setPendingStep] = useState<CoordinationWorkStep | null>(null);
  const [sending, setSending] = useState(false);
  const busy = pendingStep !== null || (isActs && (sending || savingActs !== null || deletingActs || batchSending || loadingBatchAddresses || savingAttachmentDraft || savingLetterContent || returnDocumentAction !== null));
  const [error, setError] = useState("");

  const previewStepRef = useRef<HTMLDivElement>(null);
  const sentStepRef = useRef<HTMLDivElement>(null);
  const letterRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const latestBodyRef = useRef("");
  latestBodyRef.current = preview?.body ?? "";
  const hoverTableRef = useRef<HTMLTableElement | null>(null);
  const hoverRowRef = useRef<HTMLTableRowElement | null>(null);
  const hoverCellRef = useRef<HTMLTableCellElement | null>(null);
  const stepKey = showLetter && sent ? "sent" : showPreview && !isReturnMail ? "preview" : null;
  useStepScroll(stepKey, stepKey === "sent" ? sentStepRef : previewStepRef);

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

  useEffect(() => {
    if (!isActs) return;
    const controller = new AbortController();
    setLoadingSavedActs(true);
    setSavedActsError("");
    const load = async () => {
      try {
        const response = await apiFetch(`${apiPrefix}/saved`, { signal: controller.signal });
        const data = await response.json() as SavedActsResponse;
        if (!response.ok || !data.entries) throw new Error(data.error ?? "Не удалось загрузить сохранённые АВР.");
        if (!controller.signal.aborted) setSavedActs(data.entries);
      } catch (reason) {
        if (!controller.signal.aborted) setSavedActsError(errorMessage(reason));
      } finally {
        if (!controller.signal.aborted) setLoadingSavedActs(false);
      }
    };
    void load();
    return () => controller.abort();
  }, [isActs, apiPrefix, savedActsReload]);

  const savedActSearch = savedActQuery.trim();
  const visibleSavedActs = savedActs.filter((act) =>
    (act.avrNumber.includes(savedActSearch) || act.siteNumber.includes(savedActSearch)) &&
    (savedActStatusFilter === "all" || savedActStatus(act) === savedActStatusFilter)
  );
  const selectedActs = savedActs.filter((act) => selectedActIds.has(act.id));
  const visibleSelectedCount = visibleSavedActs.filter((act) => selectedActIds.has(act.id)).length;
  const allVisibleSelected = visibleSavedActs.length > 0 && visibleSelectedCount === visibleSavedActs.length;
  const availableNumbers = new Set(actOptions.map((option) => option.avrNumber));
  const requestedNumbers = [...new Set(actNumber.split(",").map((number) => number.trim()).filter(Boolean))];
  const missingNumbers = requestedNumbers.filter((number) => !availableNumbers.has(number));
  const lastComma = actNumber.lastIndexOf(",");
  const lastNumberInput = actNumber.slice(lastComma + 1);
  const actNumberPrefix = actNumber.slice(0, actNumber.length - lastNumberInput.trimStart().length);
  const actNumberQuery = lastNumberInput.trim();
  const actNumberSuggestions = /^\d{2,}$/.test(actNumberQuery)
    ? [...availableNumbers].filter((number) => !requestedNumbers.includes(number) && number.startsWith(actNumberQuery)).slice(0, 8)
    : [];
  const canBuild = Boolean(file && region.trim() && contractor && workDate);
  const smtpReady = Boolean(config?.smtpConfigured);

  const clearDocument = () => {
    setSavedLetterContent(null);
    setLetterContentNotice("");
    setAddressSaveError("");
    setPreview(null);
    setSent(null);
    setLetterAttachments([]);
    setLoadedDraftKey(null);
    setAttachmentDraftNotice("");
    setReturnPreviewOpen(false);
    setReturnPreviewHtml("");
    setReturnEditor(null);
    setReturnDocumentNotice("");
  };

  const invalidatePreview = () => {
    clearDocument();
    if (isActs) setActSummary(null);
    setError("");
  };

  const changeActNumber = (value: string) => {
    setActNumber(value);
    setError("");
  };

  const chooseFile = async (next: File) => {
    setFile(next);
    invalidatePreview();
    if (!isActs) return;
    setActOptions([]);
    setActNumber("");
    setSent(null);
    setInspectingWorkbook(true);
    try {
      const body = new FormData();
      body.append("data", next);
      const response = await apiFetch(`${apiPrefix}/workbook`, { method: "POST", body });
      const data = await readWorkbookResponse<{ entries?: ActWorkbookOption[]; error?: string }>(response);
      if (!response.ok || !data.entries) throw new Error(data.error ?? "Не удалось прочитать книгу Excel.");
      setActOptions(data.entries);
      if (data.entries.length === 1) {
        setActNumber(data.entries[0].avrNumber);
      }
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setInspectingWorkbook(false);
    }
  };

  const saveSelectedActs = async (kind: "АВР" | "ВБР" = "АВР") => {
    if (!file || busy || loadingSavedActs || !requestedNumbers.length || (kind === "АВР" && missingNumbers.length) || !canSendAct) return;
    setSavingActs(kind);
    setError("");
    try {
      const body = new FormData();
      body.append("data", file);
      body.append("avrNumbers", requestedNumbers.join(","));
      const response = await apiFetch(`${apiPrefix}/${kind === "ВБР" ? "saved-vbr" : "saved"}`, { method: "POST", body });
      const data = await readWorkbookResponse<SavedActsResponse & { saved?: boolean; report?: VbrReportRow[] }>(response);
      if (kind === "ВБР" && data.report) {
        setVbrReport({ message: data.error ?? "Подходящие площадки сохранены. Часть площадок пропущена.", rows: data.report });
        if (!response.ok) return;
      }
      if (!response.ok) throw new Error(data.error ?? `Не удалось сохранить ${kind}.`);
      if (kind === "ВБР" && data.saved) setVbrRevision((value) => value + 1);
      else if (kind === "АВР" && data.entries) setSavedActs(data.entries);
      else throw new Error(`Не удалось сохранить ${kind}.`);
      setSavedKind(kind);
      setSavedActsError("");
      setActSummary(null);
      setActNumber("");
    } catch (reason) {
      if (kind === "ВБР") {
        const rows = requestedNumbers.flatMap(avrNumber => {
          const sites = actOptions.filter(entry => entry.avrNumber === avrNumber);
          return sites.length ? sites.map(site => ({ ...site, result: "Сохранение не подтверждено." }))
            : [{ avrNumber, siteNumber: "", result: "Номер АВР не найден в книге." }];
        });
        setVbrReport({ message: errorMessage(reason), rows });
      } else setError(errorMessage(reason));
    } finally {
      setSavingActs(null);
    }
  };

  const applyDelivery = ({ act, statusWarning }: ActDelivery) => {
    if (act) setSavedActs((current) => current.map((item) => item.id === act.id ? act : item));
    if (statusWarning) setError(statusWarning);
  };

  const updateReturnDocument = async (action: "load" | "save" | "upload", file?: File) => {
    if (busy || !documentAct || !canSendAct) return;
    let request: RequestInit;
    if (action === "upload") {
      if (!file) return;
      const form = new FormData();
      form.append("document", file);
      request = { method: "PUT", body: form };
    } else if (action === "save") {
      if (!returnEditor?.draft?.trim()) return;
      request = {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ html: returnEditor.draft, revision: returnEditor.revision })
      };
    } else {
      request = { method: "GET" };
    }
    setError("");
    setReturnDocumentNotice("");
    setReturnDocumentAction(action);
    try {
      const response = await apiFetch(documentAct.vbr ? `${apiPrefix}/saved-vbr/${documentAct.id}/document` : `${apiPrefix}/equipment-return-act/${documentAct.id}/document`, request);
      const data = await response.json() as { error?: string; html?: string; revision?: string; act?: SavedAct };
      if (!response.ok) throw new Error(data.error ?? "Не удалось обработать акт возврата.");
      if (action === "load" && data.html !== undefined && data.revision) {
        setReturnEditor({ draft: null, html: data.html, revision: data.revision });
      } else if (data.act && data.html !== undefined) {
        applyDelivery(data);
        setDocumentAct({ ...data.act, vbr: documentAct.vbr });
        setReturnPreviewHtml(data.html);
        setReturnPreviewOpen(true);
        setReturnEditor(null);
        setReturnDocumentNotice(action === "upload" ? "Акт загружен." : "Изменения акта сохранены.");
      } else {
        throw new Error("Сервер вернул неполные данные акта.");
      }
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setReturnDocumentAction(null);
    }
  };

  const deleteSelectedActs = async (acts: SavedAct[]) => {
    if (busy || !canSendAct || !acts.length) return;
    setDeletingActs(true);
    setDeletedActCount(null);
    setError("");
    const ids = new Set(acts.map((act) => act.id));
    try {
      const response = await apiFetch(`${apiPrefix}/saved`, {
        method: "DELETE", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ actIds: [...ids] })
      });
      const data = await response.json() as { count?: number; error?: string };
      if (!response.ok || data.count === undefined) throw new Error(data.error ?? "Не удалось удалить выбранные АВР.");
      setSavedActs((current) => current.filter((act) => !ids.has(act.id)));
      setSelectedActIds((current) => new Set([...current].filter((id) => !ids.has(id))));
      setActSummary(null);
      setBatchResult(null);
      setDeletedActCount(data.count);
      if (attachmentDraftOwner) {
        await clearAttachmentDrafts([...ids].map((id) => JSON.stringify([attachmentDraftOwner, id]))).catch(() => {});
      }
    } catch (reason) {
      setError(errorMessage(reason));
      setSavedActsReload((value) => value + 1);
    } finally {
      setDeletingActs(false);
    }
  };

  const previewSelectedAddresses = async () => {
    if (busy || !canSendAct || !smtpReady || !selectedActs.length) return;
    const actIds = selectedActs.map((act) => act.id);
    setLoadingBatchAddresses(true);
    setError("");
    try {
      const response = await apiFetch(`${apiPrefix}/send-selected/preview`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ actIds })
      });
      const data = await response.json() as Partial<BatchSelection> & { error?: string };
      if (!response.ok || !data.revision || !data.rows) throw new Error(data.error ?? "Не удалось загрузить адресатов.");
      setBatchConfirmation({ actIds, revision: data.revision, rows: data.rows });
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setLoadingBatchAddresses(false);
    }
  };

  const sendSelected = async ({ actIds, revision }: BatchSelection) => {
    if (!canSendAct || busy || !smtpReady) return;
    setBatchSending(true);
    setBatchResult(null);
    setError("");
    try {
      const response = await apiFetch(`${apiPrefix}/send-selected`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ actIds, revision })
      });
      const data = await response.json() as Partial<BatchResult> & { error?: string };
      if (!response.ok || !data.results || data.sent === undefined || data.skipped === undefined) {
        throw new Error(data.error ?? "Не удалось получить результат отправки. Проверьте статусы АВР перед повтором.");
      }
      const delivered = new Map(data.results.flatMap(({ act }) => act ? [[act.id, act] as const] : []));
      setSavedActs((current) => current.map((act) => delivered.get(act.id) ?? act));
      setSelectedActIds(new Set(data.results.filter(({ errors, warnings }) => errors.length && !warnings.length).map(({ id }) => id)));
      setBatchResult({ sent: data.sent, skipped: data.skipped, results: data.results });
    } catch (reason) {
      setError(errorMessage(reason));
      setSavedActsReload((value) => value + 1);
    } finally {
      setBatchSending(false);
    }
  };

  const loadWorkStep = async (step: CoordinationWorkStep, selectedAct = documentAct) => {
    if (busy || (isActs ? !selectedAct : !canBuild)) return;
    setPendingStep(step);
    setError("");
    if (step === "summary" || step === "preview" || step === "equipment-return-act/mail") {
      setPreview(null);
      setSent(null);
    }
    if (step === "summary") setActSummary(null);
    try {
      let request: RequestInit;
      if (selectedAct) {
        request = {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ actId: selectedAct.id })
        };
      } else {
        if (!file) return;
        const body = new FormData();
        body.append("data", file);
        body.append("region", region.trim());
        body.append("contractor", contractor);
        body.append("workDate", workDate);
        request = { method: "POST", body };
      }
      const vbrStep = step === "equipment-return-act" ? "docx" : step.split("/").pop();
      const response = selectedAct?.vbr
        ? await apiFetch(`${apiPrefix}/saved-vbr/${selectedAct.id}/${vbrStep}`)
        : await apiFetch(`${apiPrefix}/${step}`, request);
      if (!response.ok) {
        const data = await response.json() as { error?: string };
        throw new Error(data.error ?? "Не удалось выполнить запрос.");
      }
      if (step === "equipment-return-act" && selectedAct) {
        const url = URL.createObjectURL(await response.blob());
        const link = document.createElement("a");
        link.href = url;
        link.download = `${selectedAct.vbr ? "Акт ВБР" : "Акт возврата"} ${selectedAct.siteNumber}-${selectedAct.avrNumber}.docx`;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 0);
        return;
      }
      if (step === "equipment-return-act/preview") {
        const data = await response.json() as { html: string };
        setReturnPreviewHtml(data.html);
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
      setSavedLetterContent({ subject: data.subject, body: data.body });
      const toAddresses = new Set(data.recipients.map((address) => address.toLowerCase()));
      const addresses = data.addressDraft ?? {
        to: data.recipients.join("; "),
        cc: (data.ccRecipients ?? []).filter((address) => !toAddresses.has(address.toLowerCase())).join("; ")
      };
      setRecipientInput(addresses.to);
      setCcInput(addresses.cc);
      savedAddressesRef.current = JSON.stringify(addresses);
      setSavedAddresses(savedAddressesRef.current);
      setBodyMode("rendered");
      setBodyRevision((value) => value + 1);
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setPendingStep(null);
    }
  };

  const updateAttachments = async (change: File[] | string) => {
    if (!attachmentPath || savingAttachmentDraft) return;
    setSavingAttachmentDraft(true);
    setAttachmentDraftNotice("");
    try {
      let response: Response;
      if (typeof change === "string") {
        response = await apiFetch(`${attachmentPath}/${change}`, { method: "DELETE" });
      } else {
        const body = new FormData();
        for (const file of change) body.append("attachments", file);
        response = await apiFetch(attachmentPath, { method: "POST", body });
      }
      const data = await response.json() as { files?: typeof letterAttachments; error?: string };
      if (!response.ok || !data.files) {
        if (response.status === 409) setAttachmentDraftReload((value) => value + 1);
        throw new Error(data.error ?? "Не удалось обновить вложения.");
      }
      setLetterAttachments(data.files);
    } catch (reason) {
      setAttachmentDraftNotice(errorMessage(reason));
    } finally {
      setSavingAttachmentDraft(false);
    }
  };

  const persistLetterContent = async (content: { subject: string; body: string }) => {
    if (!documentAct || !canSendAct) return;
    const response = await apiFetch(documentAct.vbr ? `${apiPrefix}/saved-vbr/${documentAct.id}/draft` : `${apiPrefix}/saved/${documentAct.id}/${letterSettingPrefix}-draft`, {
      method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ subject: content.subject, body: content.body })
    });
    const data = await response.json() as { act?: SavedAct; error?: string };
    if (!response.ok || !data.act) throw new Error(data.error ?? "Не удалось сохранить письмо АВР.");
    applyDelivery(data);
    setSavedLetterContent({ subject: content.subject, body: content.body });
    setLetterContentNotice(documentAct.vbr ? "Тема и текст письма сохранены." : "Тема и текст сохранены для массовой отправки.");
  };

  const saveLetterContent = async (restoreBody = false) => {
    if (!preview || busy || (!restoreBody && !letterContentChanged)) return;
    const body = restoreBody ? preview.bodyDefault : preview.body;
    if (!body) return;
    const subject = restoreBody ? savedLetterContent?.subject ?? preview.subject : preview.subject;
    setSavingLetterContent(true);
    setError("");
    try {
      await persistLetterContent({ subject, body });
      if (restoreBody) {
        setPreview((current) => current && { ...current, body });
        setLetterEditorHtml(sanitizeEditorHtml(body));
        setBodyRevision((value) => value + 1);
        setLetterContentNotice("Исходный текст восстановлен и сохранён.");
      }
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setSavingLetterContent(false);
    }
  };

  const sendLetter = async () => {
    if (!preview || sending || (isReturnMail && returnEditor) || savingLetterContent || loadingAttachmentDraft || savingAttachmentDraft || (isActs && (!documentAct || !canSendAct))) return;
    setSending(true);
    setError("");
    try {
      await persistAddresses();
      if (letterContentChanged) await persistLetterContent(preview);
      const letter = JSON.stringify({
        subject: preview.subject,
        body: preview.body,
        siteNumber: preview.siteNumber,
        actId: documentAct?.id,
        directoryImportedAt: preview.directoryImportedAt,
        recipients: parseRecipientInput(recipientInput),
        cc: parseRecipientInput(ccInput)
      });
      const response = await apiFetch(documentAct?.vbr ? `${apiPrefix}/saved-vbr/${documentAct.id}/send` : `${apiPrefix}/${isReturnMail ? "equipment-return-act/send" : "send"}`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: letter
      });
      const data = await response.json() as { sent?: boolean; recipients?: string[]; cc?: string[]; error?: string } & ActDelivery;
      if (!response.ok || !data.sent) throw new Error(data.error ?? "Не удалось отправить письмо.");
      setSent({ recipients: data.recipients ?? [], cc: data.cc ?? [], subject: preview.subject });
      setPreview(null);
      applyDelivery(data);
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setSending(false);
    }
  };

  const resetAll = () => {
    setFile(null);
    setActOptions([]);
    setActNumber("");
    setRegion("");
    setContractor("");
    setWorkDate("");
    setPreview(null);
    setActSummary(null);
    clearDocument();
    setRecipientInput("");
    setCcInput("");
    setSent(null);
    setBodyMode("rendered");
    setError("");
  };

  const updateSubject = (subject: string) => {
    setLetterContentNotice("");
    if (preview) setPreview({ ...preview, subject });
  };

  const updateBody = (nextBody: string) => {
    setLetterContentNotice("");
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

  const closeActDialog = async () => {
    if (busy) return;
    try {
      await persistAddresses();
    } catch (reason) {
      setAddressSaveError(errorMessage(reason));
      return;
    }
    setError("");
    if (documentAct?.vbr) setVbrRevision(value => value + 1);
    setOpenActScenario(null);
    setDocumentAct(null);
    clearDocument();
    if (routeActScenario) onBack();
  };

  const openDocument = (option: SavedAct, mode: CoordinationActScenario) => {
    clearDocument();
    setError("");
    setDocumentAct(option);
    setOpenActScenario(mode);
    if (mode === "Формирование письма АВР") void loadWorkStep("preview", option);
    else if (mode === "Акт ВБР") {
      setReturnPreviewOpen(true);
      void loadWorkStep("equipment-return-act/preview", option);
    }
    else if (!option.vbr && option.returnEquipmentCount > 0) void loadWorkStep("equipment-return-act/mail", option);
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
          <button type="button" className="text-button" disabled={batchSending} onClick={() => { setError(""); onBack(); }}>
            <ArrowLeft size={14} aria-hidden="true" /> Назад
          </button>
          <button type="button" className="icon-button" disabled={batchSending} onClick={onSettings} aria-label={settingsLabel} title={settingsLabel}>
            <Settings size={17} aria-hidden="true" />
          </button>
        </div>
      </header>

      {error && !actScenario && <div className="assignment-error" role="alert"><AlertCircle size={15} />{error}</div>}

      {(!sent || isActs) && (
        <>
          {(!isActs || canSendAct) && (
          <div className="panel coordination-form-panel">
            <div className="assignment-panel-heading">
              <div>
                <h2>{isActs ? "Исходные данные" : "1. Данные письма"}</h2>
                <p>{isActs
                  ? "Загрузите книгу Excel и укажите номера АВР через запятую."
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

            {isActs ? <form className="coordination-fields coordination-act-fields" onSubmit={(event) => {
              event.preventDefault();
              void saveSelectedActs();
            }}>
              <label className="field-label" htmlFor="coordination-act-number">
                <span>Номера АВР</span>
                <input id="coordination-act-number" list={actNumberSuggestions.length ? "coordination-act-numbers" : undefined} autoComplete="off"
                  placeholder="802, 843, 856" value={actNumber} disabled={busy || !actOptions.length}
                  onChange={(event) => changeActNumber(event.target.value)} />
                {actNumberSuggestions.length > 0 && <datalist id="coordination-act-numbers">
                  {actNumberSuggestions.map((number) => <option key={number} value={actNumberPrefix + number} />)}
                </datalist>}
              </label>
              {missingNumbers.length > 0 && (
                <span className="coordination-form-hint coordination-act-missing">В книге Excel не найдены АВР № {missingNumbers.join(", ")}.</span>
              )}
              <div className="coordination-act-save-actions">
                <button type="submit" className="btn-primary"
                  disabled={busy || inspectingWorkbook || loadingSavedActs || !requestedNumbers.length || missingNumbers.length > 0}>
                  {savingActs === "АВР" ? "Сохраняем…" : "Сохранить АВР"}
                </button>
                <button type="button" className="btn-primary" onClick={() => void saveSelectedActs("ВБР")}
                  disabled={busy || inspectingWorkbook || loadingSavedActs || !requestedNumbers.length}>
                  {savingActs === "ВБР" ? "Сохраняем…" : "Сохранить ВБР"}
                </button>
              </div>
            </form> : <div className="coordination-fields">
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

            {!isActs && <button className="btn-primary coordination-build-button" disabled={busy || !canBuild} onClick={() => void loadWorkStep("preview")}>
              {pendingStep === "preview"
                ? <><LoaderCircle size={15} className="template-spinner" /> Собираем письмо…</>
                : <><Send size={15} /> {preview ? "Пересобрать письмо" : "Сформировать письмо"}</>}
            </button>}
            {!isActs && !canBuild && !busy && !error && (
              <span className="coordination-form-hint">Загрузите DOCX-файл и заполните регион, подрядчика и день работ.</span>
            )}
          </div>
          )}

          {!isActs && configError && <div className="assignment-error"><AlertCircle size={15} />{configError}</div>}

          {isActs && <section className="panel coordination-saved-acts" aria-label="Сохранённые акты">
            <div className="coordination-act-filters">
              <div className="assignment-panel-heading coordination-saved-heading">
                <div className="coordination-saved-switch" role="group" aria-label="Вид сохранённых актов">
                  {(["АВР", "ВБР"] as const).map((kind) => (
                    <button type="button" key={kind} aria-pressed={savedKind === kind} onClick={() => setSavedKind(kind)}>
                      Сохранённые {kind}
                    </button>
                  ))}
                </div>
                  <button type="button" className="coordination-filter-toggle" aria-expanded={filtersOpen}
                    onClick={() => setFiltersOpen(open => !open)}>
                    <SlidersHorizontal size={13} aria-hidden="true" /> Фильтры <ChevronDown size={12} aria-hidden="true" />
                  </button>
              </div>
            </div>
            {savedKind === "ВБР" ? <SavedVbr filtersOpen={filtersOpen} key={vbrRevision} url={`${apiPrefix}/saved-vbr`} canDelete={canSendAct}
              onOpen={(day, avrNumber, siteNumber) => openDocument({ vbr: true, id: [day, avrNumber, siteNumber].join("/"),
                avrNumber, siteNumber, returnEquipmentCount: 1, actSentAt: null, letterSentAt: null }, "Акт ВБР")} /> : <>
          {loadingSavedActs && <p role="status">Загружаем сохранённые АВР…</p>}
          {isActs && savedActsError && (
            <div className="assignment-error" role="alert">
              <AlertCircle size={15} />{savedActsError}
              <button type="button" className="text-button" disabled={busy} onClick={() => setSavedActsReload((value) => value + 1)}>Повторить</button>
            </div>
          )}
          {isActs && deletedActCount !== null && <p className="coordination-form-hint" role="status">Удалено АВР: {deletedActCount}.</p>}
          {isActs && !loadingSavedActs && !savedActsError && !savedActs.length && <p>Сохранённых АВР пока нет.</p>}
          {isActs && savedActs.length > 0 && (
            <>
              {filtersOpen && <div className="coordination-act-filters">
                <div className="coordination-act-filter-controls">
                  <label className="field-label coordination-number-filter">
                    <span>Номер АВР/Площадка</span>
                    <input type="search" inputMode="numeric" value={savedActQuery}
                      onChange={(event) => setSavedActQuery(event.target.value)} />
                  </label>
                  <label className="field-label">
                    <span>Статус</span>
                    <select value={savedActStatusFilter} onChange={(event) => setSavedActStatusFilter(event.target.value)}>
                      <option value="all">Все статусы</option>
                      {Object.entries(actStatusLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                    </select>
                  </label>
                  <button type="button" className="icon-button coordination-address-reset" disabled={!savedActQuery && savedActStatusFilter === "all"}
                    aria-label="Сбросить фильтры" title="Сбросить фильтры"
                    onClick={() => { setSavedActQuery(""); setSavedActStatusFilter("all"); }}>
                    <RotateCcw size={14} aria-hidden="true" />
                  </button>
                </div>
              </div>}
              {batchResult && (
                <div className="coordination-act-batch-result" role="status">
                  <p>{batchResult.sent > 0 ? `Отправлено писем: ${batchResult.sent}.` : "Новых писем не отправлено."}
                    {batchResult.skipped > 0 && " Уже отправленные письма и письма без подходящих строк пропущены."}</p>
                  {batchResult.results.some(({ errors, warnings }) => errors.length || warnings.length) && (
                    <ul>
                      {batchResult.results.flatMap(({ id, errors, warnings }) => {
                        const act = savedActs.find((item) => item.id === id);
                        return [...errors, ...warnings].map((message) => (
                          <li key={`${id}-${message}`}>{act ? `АВР №${act.avrNumber}, площадка ${act.siteNumber}. ` : ""}{message}</li>
                        ));
                      })}
                    </ul>
                  )}
                </div>
              )}
              {visibleSavedActs.length === 0 ? (
                <p className="coordination-act-no-results">По выбранным фильтрам АВР не найдены.</p>
              ) : (
                <>
                  {canSendAct && (
                    <div className="coordination-act-select-all">
                    <label>
                      <input type="checkbox" checked={allVisibleSelected} disabled={busy}
                        ref={(input) => {
                          if (input) input.indeterminate = visibleSelectedCount > 0 && !allVisibleSelected;
                        }}
                        onChange={(event) => {
                          const checked = event.target.checked;
                          setSelectedActIds((current) => {
                            const next = new Set(current);
                            for (const { id } of visibleSavedActs) {
                              if (checked) next.add(id);
                              else next.delete(id);
                            }
                            return next;
                          });
                        }} />
                      {allVisibleSelected ? "Снять выделение с показанных АВР" : "Выбрать все показанные АВР"}
                    </label>
                    {selectedActs.length > 0 && (
                      <p className="coordination-act-selection-info" role="status">
                        Выбрано АВР: {selectedActs.length}.
                        {!smtpReady && " Для отправки требуется настроить SMTP."}
                      </p>
                    )}
                    <div className="coordination-act-batch-actions">
                      {selectedActs.length > 0 && (
                        <button type="button" className="outline-button coordination-act-delete-button"
                          disabled={busy || loadingSavedActs} onClick={() => setDeleteConfirmation(selectedActs)}>
                          <Trash2 size={15} aria-hidden="true" /> {deletingActs ? "Удаляем АВР…" : "Удалить АВР"}
                        </button>
                      )}
                      <button type="button" className="btn-primary" onClick={() => void previewSelectedAddresses()}
                        disabled={busy || loadingSavedActs || !selectedActs.length || !smtpReady}>
                        <Send size={15} aria-hidden="true" /> {batchSending ? "Отправляем письма…" : loadingBatchAddresses ? "Загружаем адресатов…" : "Отправить письма"}
                      </button>
                    </div>
                    </div>
                  )}
                  <ul className="coordination-act-list" aria-label="Результаты фильтрации">
                    {visibleSavedActs.map((option) => {
                      const number = option.avrNumber;
                      const status = savedActStatus(option);
                      const summary = actSummary?.avrNumber === number && actSummary.siteNumber === option.siteNumber ? actSummary : null;
                      return (
                        <li key={option.id} className="coordination-act-item" data-selected={selectedActIds.has(option.id)}>
                          <div className="coordination-act-row">
                            <div className="coordination-act-row-start" data-selectable={canSendAct}>
                              {canSendAct && (
                                <label className="coordination-act-selection">
                                  <input type="checkbox" checked={selectedActIds.has(option.id)} disabled={busy}
                                    aria-label={`Выбрать АВР №${number}, площадка ${option.siteNumber}`}
                                    onChange={(event) => {
                                      const checked = event.target.checked;
                                      setSelectedActIds((current) => {
                                        const next = new Set(current);
                                        if (checked) next.add(option.id);
                                        else next.delete(option.id);
                                        return next;
                                      });
                                    }} />
                                </label>
                              )}
                              <div className="coordination-act-list-label">
                                <span className="coordination-act-reference">АВР <span className="coordination-act-number">№{number}</span></span>
                                <span className="coordination-act-site">Площадка ID {option.siteNumber}</span>
                              </div>
                              <div className="coordination-act-status-actions">
                                <span className="coordination-act-status" data-sent={status !== "pending"}>
                                  {actStatusLabels[status]}
                                </span>
                                <button type="button" className="text-button coordination-act-summary-button" disabled={busy}
                                  aria-expanded={Boolean(summary)} aria-controls={summary ? "coordination-inline-summary" : undefined}
                                  onClick={() => summary ? setActSummary(null) : void loadWorkStep("summary", option)}>
                                  <Eye size={14} aria-hidden="true" /> Сводка
                                </button>
                                {option.replacementStatus && (
                                  <span className="coordination-act-status" data-replacement={option.replacementStatus}>
                                    {replacementStatusLabels[option.replacementStatus]}
                                  </span>
                                )}
                              </div>
                            </div>
                            <div className="coordination-act-row-actions" role="group" aria-label={`Документы для АВР №${number}, площадка ${option.siteNumber}`}>
                              {option.returnEquipmentCount > 0 && <button type="button" className="outline-button coordination-act-return-button" disabled={busy}
                                aria-haspopup="dialog"
                                onClick={() => openDocument(option, "Акт возврата оборудования")}><FileText size={15} aria-hidden="true" /> Акт возврата оборудования</button>}
                              {(option.replacementStatus !== "none" || option.hasDefectiveEquipmentWithoutReplacement) && <button type="button" className="outline-button coordination-act-letter-button" disabled={busy}
                                aria-haspopup="dialog"
                                onClick={() => openDocument(option, "Формирование письма АВР")}><Mail size={15} aria-hidden="true" /> Формирование письма</button>}
                            </div>
                          </div>
                          {summary && (
                            <section id="coordination-inline-summary" className="coordination-act-inline-summary" aria-labelledby="coordination-summary-title">
                              <h2 id="coordination-summary-title">Сводка по работам{summary.region && ` · ${summary.region}`}</h2>
                              {summary.defectiveEquipment && summary.defectiveEquipment.length > 0 && (
                                <section className="coordination-defective-equipment" aria-labelledby="coordination-defective-equipment-title">
                                  <h3 id="coordination-defective-equipment-title">
                                    <Package size={16} aria-hidden="true" /> Неисправный ЗИП
                                  </h3>
                                  <ul>
                                    {summary.defectiveEquipment.map(({ name, serial }, index) => (
                                      <li key={index}><span>{name}</span><span className="coordination-defective-serial">SN {serial}</span></li>
                                    ))}
                                  </ul>
                                </section>
                              )}
                              <div className="operator-contacts-table-wrap coordination-summary-table-wrap" role="region" tabIndex={0} aria-label="Строки из книги Excel">
                                <table className="operator-contacts-table coordination-summary-table">
                                  <thead><tr>{summary.columns.map((label) => <th key={label} scope="col">{label}</th>)}</tr></thead>
                                  <tbody>
                                    {summary.workRows.map((row, index) => (
                                      <tr key={index}>
                                        {summary.columns.map((column, columnIndex) => <td key={column}>{row[columnIndex] || "—"}</td>)}
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </div>
                            </section>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </>
              )}
            </>
          )}
            </>}
          </section>}
        </>
      )}
      {vbrReport && <Modal labelledBy="vbr-save-result" className="vbr-save-report" onDismiss={() => setVbrReport(null)}>
        <div className="dialog-heading"><h2 id="vbr-save-result">Результат сохранения ВБР</h2></div>
        <div className="dialog-body"><p className="vbr-report-message"><AlertCircle size={15} aria-hidden="true" />{vbrReport.message}</p>
          <div className="vbr-report-table" tabIndex={0} role="region" aria-label="Результаты по площадкам">
            <table><thead><tr>{["АВР", "ID площадки", "Монтаж", "Результат"].map(label => <th scope="col" key={label}>{label}</th>)}</tr></thead>
              <tbody>{vbrReport.rows.map(row => <tr key={row.avrNumber + ":" + row.siteNumber}>
                <th scope="row">№{row.avrNumber}</th><td>{row.siteNumber || "—"}</td>
                <td>{row.montages?.join(", ") || "—"}</td><td>{row.result}</td>
              </tr>)}</tbody>
            </table>
          </div>
        </div>
        <div className="dialog-actions"><button type="button" className="btn-primary" onClick={() => setVbrReport(null)}>Закрыть</button></div>
      </Modal>}
      {batchConfirmation && (
        <ConfirmDialog title="Отправить письма?" confirmLabel="Отправить письма"
          onCancel={() => setBatchConfirmation(null)}
          onConfirm={() => {
            setBatchConfirmation(null);
            void sendSelected(batchConfirmation);
          }}>
          <p>Выбрано АВР: <strong>{batchConfirmation.actIds.length}</strong></p>
          <ul className="coordination-confirm-recipients">
            {batchConfirmation.rows.map(({ id, returnAct, letter }) => {
              const act = savedActs.find((item) => item.id === id);
              return (
                <li key={id}>
                  <strong>{act ? `АВР №${act.avrNumber}, площадка ${act.siteNumber}` : "АВР"}</strong>
                  {returnAct && <div>Акт возврата → {returnAct.recipients.join("; ") || "Получатели не указаны"}</div>}
                  {returnAct && returnAct.cc.length > 0 && <div>Копия акта возврата → {returnAct.cc.join("; ")}</div>}
                  {letter && <div>Письмо АВР → {letter.recipients.join("; ") || "Получатели не указаны"}</div>}
                  {letter && letter.cc.length > 0 && <div>Копия письма → {letter.cc.join("; ")}</div>}
                  {!returnAct && !letter && <div>Нет писем к отправке</div>}
                </li>
              );
            })}
          </ul>
        </ConfirmDialog>
      )}
      {deleteConfirmation && (
        <ConfirmDialog title="Удалить выбранные АВР?" confirmLabel="Удалить"
          onCancel={() => setDeleteConfirmation(null)}
          onConfirm={() => {
            setDeleteConfirmation(null);
            void deleteSelectedActs(deleteConfirmation);
          }}>
          <p>Будут удалены сохранённые записи, акты, черновики писем и вложения. Восстановить их нельзя.</p>
          <p>Выбрано АВР: <strong>{deleteConfirmation.length}</strong></p>
          <ul className="coordination-confirm-recipients">
            {deleteConfirmation.map((act) => <li key={act.id}>АВР №{act.avrNumber}, площадка {act.siteNumber}</li>)}
          </ul>
        </ConfirmDialog>
      )}
      <CoordinationDocumentSurface scenario={actScenario}
        context={documentAct ? `АВР №${documentAct.avrNumber} · Площадка ID ${documentAct.siteNumber}` : undefined}
        busy={busy} onClose={closeActDialog}>
      {actScenario && error && <div className="assignment-error" role="alert"><AlertCircle size={15} />{error}</div>}
      {documentAct && isReturnMail && (
        documentAct.returnEquipmentCount > 0 ? (
          <>
            <section className="panel coordination-form-panel" aria-labelledby="equipment-return-attachment-title">
              <header className="equipment-return-attachment-heading">
                <h3 id="equipment-return-attachment-title">Акт прикреплён к письму</h3>
                <p>
                  {canSendAct
                    ? "Файл DOCX можно просмотреть, отредактировать или скачать. Чтобы заменить его, загрузите новую версию."
                    : "Файл DOCX можно просмотреть или скачать."}
                </p>
              </header>
              <div className="coordination-preview-actions equipment-return-act-actions">
                <button type="button" className="outline-button" aria-expanded={returnPreviewOpen && !returnEditor} aria-controls="equipment-return-act-preview"
                  disabled={busy || Boolean(returnEditor)} onClick={() => {
                    setReturnPreviewOpen(!returnPreviewOpen);
                    if (!returnPreviewOpen && !returnPreviewHtml) void loadWorkStep("equipment-return-act/preview");
                  }}>
                  <Eye size={15} aria-hidden="true" /> {returnPreviewOpen ? "Свернуть предпросмотр" : "Просмотреть акт"}
                </button>
                <button type="button" className="outline-button" disabled={busy} onClick={() => void loadWorkStep("equipment-return-act")}>
                  <Download size={15} aria-hidden="true" /> {pendingStep === "equipment-return-act" ? "Формируем акт…" : "Скачать акт (DOCX)"}
                </button>
                {canSendAct && (
                  <>
                    <button type="button" className="outline-button" disabled={busy || Boolean(returnEditor)}
                      onClick={() => void updateReturnDocument("load")}>
                      <Pencil size={15} aria-hidden="true" /> {returnDocumentAction === "load" ? "Открываем редактор…" : "Редактировать акт"}
                    </button>
                    <input ref={returnUploadInput} type="file" accept=".docx" hidden disabled={busy || Boolean(returnEditor)}
                      onChange={(event) => {
                        const file = event.currentTarget.files?.[0];
                        event.currentTarget.value = "";
                        if (file) void updateReturnDocument("upload", file);
                      }} />
                    <button type="button" className="outline-button" disabled={busy || Boolean(returnEditor)}
                      onClick={() => returnUploadInput.current?.click()}>
                      <Upload size={15} aria-hidden="true" /> {returnDocumentAction === "upload" ? "Загружаем акт…" : "Загрузить акт (DOCX)"}
                    </button>
                  </>
                )}
              </div>
              {returnDocumentNotice && <p className="coordination-result-body" role="status">{returnDocumentNotice}</p>}
              {returnEditor && (
                <form className="equipment-return-document-editor" onSubmit={(event) => {
                  event.preventDefault();
                  void updateReturnDocument("save");
                }}>
                  <div className="equipment-return-document-toolbar">
                    <div>
                      <h3>Редактирование акта</h3>
                    </div>
                    <div className="equipment-return-document-actions">
                      <button type="submit" className="btn-primary" disabled={busy || !returnEditor.draft?.trim()}>
                        {returnDocumentAction === "save" ? "Сохраняем…" : "Сохранить акт"}
                      </button>
                      <button type="button" className="outline-button" disabled={busy} onClick={() => setReturnEditor(null)}>Отмена</button>
                    </div>
                  </div>
                  <EquipmentReturnPreview vbr={isVbr} html={returnEditor.html} editing={{
                    disabled: busy,
                    onChange: (draft) => setReturnEditor((current) => current && { ...current, draft })
                  }} />
                </form>
              )}
              <div id="equipment-return-act-preview" hidden={!returnPreviewOpen || Boolean(returnEditor)}>
                {pendingStep === "equipment-return-act/preview" && <p role="status">Формируем предпросмотр…</p>}
                {returnPreviewHtml && <EquipmentReturnPreview vbr={isVbr} html={returnPreviewHtml} />}
                {!returnPreviewHtml && !busy && (
                  <button type="button" className="text-button" onClick={() => void loadWorkStep("equipment-return-act/preview")}>
                    Повторить загрузку
                  </button>
                )}
              </div>
            </section>
            {pendingStep === "equipment-return-act/mail" && <p role="status">Формируем письмо…</p>}
            {!isVbr && !preview && !sent && error && !busy && (
              <button type="button" className="outline-button" onClick={() => void loadWorkStep("equipment-return-act/mail")}>
                <RefreshCw size={15} aria-hidden="true" /> Повторить загрузку письма
              </button>
            )}
          </>
        ) : <div className="panel coordination-form-panel">Нет позиций с отметкой «Замена не потребовалась».</div>
      )}
      {documentAct && actScenario === "Формирование письма АВР" && (
        <>
          {!sent && (
            <div className="panel coordination-attachment-bar">
              <input ref={letterAttachmentInput} type="file" multiple hidden disabled={busy || loadingAttachmentDraft || !canSendAct} onChange={(event) => {
                const files = Array.from(event.currentTarget.files ?? []);
                if (files.length) void updateAttachments(files);
                event.currentTarget.value = "";
              }} />
              <button type="button" className="outline-button coordination-attachment-upload" disabled={busy || loadingAttachmentDraft || !canSendAct} onClick={() => letterAttachmentInput.current?.click()}>
                <Upload size={15} aria-hidden="true" /> Загрузить вложения
              </button>
              {loadingAttachmentDraft && !attachmentDraftNotice && <p role="status">Загружаем вложения…</p>}
              {attachmentDraftNotice && <p role="status">{attachmentDraftNotice}</p>}
              {loadingAttachmentDraft && attachmentDraftNotice && <button type="button" className="text-button"
                onClick={() => { setAttachmentDraftNotice(""); setAttachmentDraftReload((value) => value + 1); }}>Повторить загрузку</button>}
              {letterAttachments.length > 0 && (
                <ul className="coordination-letter-attachments" aria-label="Вложения письма">
                  {letterAttachments.map((attachment) => (
                    <li key={attachment.id}>
                      <a href={`${attachmentPath}/${attachment.id}`} title={attachment.name}>{attachment.name}</a>
                      <button type="button" className="icon-button" disabled={busy || !canSendAct} aria-label={`Удалить вложение ${attachment.name}`}
                        title="Удалить вложение" onClick={() => void updateAttachments(attachment.id)}>
                        <X size={13} aria-hidden="true" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
          {pendingStep === "preview" && (
            <p className="coordination-form-hint" role="status">Формируем письмо…</p>
          )}
          {!isVbr && !preview && !sent && error && !busy && (
            <div className="panel coordination-form-panel">
              <button type="button" className="outline-button coordination-build-button"
                onClick={() => void loadWorkStep("preview", documentAct)}>
                <RefreshCw size={15} aria-hidden="true" /> Повторить загрузку письма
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
                  <h2>{isVbr ? "Письмо с актом ВБР" : isReturnMail ? "Письмо с актом возврата" : isActs ? "Письмо АВР" : "2. Предпросмотр письма"}</h2>
                  <p>{isVbr ? "Акт ВБР в формате DOCX будет приложен к письму." : isReturnMail ? "Акт возврата в формате DOCX будет приложен к письму." : `${preview.fileName} · тему и текст можно отредактировать перед отправкой, а таблицу — дополнить строками и столбцами`}</p>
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

              <div className={`coordination-address-fields${isActs ? " coordination-act-address-fields" : ""}`}>
                {([
                  { id: "coordination-recipients", label: "Кому", value: recipientInput, reset: preview.addressDefaults?.to,
                    update: setRecipientInput, placeholder: "Адреса через точку с запятой или с новой строки" },
                  { id: "coordination-cc", label: "Копия", value: ccInput, reset: preview.addressDefaults?.cc,
                    update: setCcInput, placeholder: "Необязательно: адреса через точку с запятой или с новой строки" }
                ]).map(({ id, label, value, reset, update, placeholder }) => (
                  <div key={id} className="coordination-address-row">
                    <label className="field-label" htmlFor={id}>
                      <span>{label}</span>
                      <textarea id={id} value={value} rows={isActs ? 1 : 2} maxLength={3000} disabled={sending}
                        readOnly={isActs && !canSendAct} placeholder={placeholder}
                        onBlur={saveAddressesInBackground} onChange={(event) => update(event.target.value)} />
                    </label>
                    {isActs && canSendAct && reset !== undefined && (
                      <button type="button" className="icon-button coordination-address-reset" disabled={sending || reset === value}
                        aria-label={`Восстановить исходное значение поля «${label}»`} title="Восстановить исходное значение"
                        onClick={() => update(reset)}>
                        <RotateCcw size={14} aria-hidden="true" />
                      </button>
                    )}
                  </div>
                ))}
                <p className="coordination-address-hint"><Mail size={13} /> {isActs
                  ? "Адреса сохраняются автоматически для этого АВР."
                  : "В «Кому» подставлены адреса площадки, а в «Копию» — адреса из настроек, региона и подрядчика. Проверьте получателей перед отправкой."}{!smtpReady && " SMTP не настроен — отправка недоступна."}</p>
              </div>
              {isActs && addressSaveError && <p role="alert" className="coordination-form-hint">{addressSaveError}
                {" "}<button type="button" className="text-button" onClick={saveAddressesInBackground}>Повторить сохранение</button>
              </p>}

              <label className="field-label coordination-subject-field" htmlFor="coordination-subject">
                <span>Тема письма</span>
                <input
                  id="coordination-subject"
                  value={preview.subject}
                  maxLength={500}
                  disabled={savingLetterContent || sending}
                  readOnly={isActs && !canSendAct}
                  onChange={(event) => updateSubject(event.target.value)}
                />
              </label>

              <div className="coordination-body-heading">
                <span className="coordination-body-label">Текст письма</span>
                <div className="coordination-letter-mode-actions">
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
                    {isActs && canSendAct && (
                      <button type="button" role="tab" aria-selected={bodyMode === "editor"}
                        className={bodyMode === "editor" ? "coordination-mode-active" : ""} disabled={sending}
                        onClick={() => {
                          if (bodyMode === "editor") return;
                          setLetterEditorHtml(sanitizeEditorHtml(preview.body));
                          setBodyMode("editor");
                        }}>
                        <Pencil size={13} /> Редактор
                      </button>
                    )}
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
                  {isActs && canSendAct && (
                    <button type="button" className="icon-button coordination-address-reset"
                      disabled={busy || !preview.bodyDefault || preview.bodyDefault === preview.body}
                      aria-label="Восстановить исходный текст письма"
                      title={preview.bodyDefault ? "Восстановить исходный текст письма" : "Исходный текст недоступен"}
                      onClick={() => void saveLetterContent(true)}>
                      <RotateCcw size={14} aria-hidden="true" />
                    </button>
                  )}
                </div>
              </div>

              {bodyMode === "editor" ? (
                <EquipmentReturnPreview key={bodyRevision} kind="letter" html={letterEditorHtml} editing={{
                  disabled: sending || savingLetterContent,
                  onChange: (html) => updateBody(html ?? letterEditorHtml)
                }} />
              ) : bodyMode === "rendered" ? (
                <div className="coordination-letter-frame" ref={frameRef} onMouseLeave={clearTableHover}>
                  <div
                    ref={letterRef}
                    className="coordination-letter coordination-letter-editable"
                    contentEditable={!sending && !savingLetterContent && (!isActs || canSendAct)}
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
                  disabled={sending || savingLetterContent}
                  readOnly={isActs && !canSendAct}
                  onChange={(event) => updateBody(event.target.value)}
                  aria-label="HTML-код письма"
                />
              )}

              <div className="coordination-preview-actions">
                {isActs && canSendAct && (
                  <button type="button" className="outline-button" disabled={busy || !letterContentChanged || !preview.subject.trim() || !preview.body.trim()}
                    onClick={() => void saveLetterContent()}>
                    {savingLetterContent ? "Сохраняем…" : "Сохранить письмо"}
                  </button>
                )}
                <button
                  className="btn-primary"
                  disabled={sending || (isReturnMail && (busy || Boolean(returnEditor))) || savingLetterContent || loadingAttachmentDraft || savingAttachmentDraft || (isActs && !canSendAct) || !smtpReady || !preview.subject.trim() || !preview.body.trim()}
                  onClick={() => void sendLetter()}
                >
                  {sending ? <><LoaderCircle size={15} className="template-spinner" /> Отправляем…</> : <><Send size={15} /> {isReturnMail ? "Отправить акт" : "Отправить письмо"}</>}
                </button>
                <button className="text-button" disabled={sending} onClick={isActs ? closeActDialog : () => setPreview(null)}>
                  {isActs ? "К сводке" : "Изменить данные"}
                </button>
              </div>
              {isActs && (letterContentChanged || letterContentNotice) && (
                <p className="coordination-form-hint" role="status">{letterContentChanged ? "Есть несохранённые изменения письма." : letterContentNotice}</p>
              )}
              {!smtpReady && <span className="coordination-form-hint">Отправка включается настройкой SMTP-сервера в «Конфигурация портала» → «Оповещения».</span>}
            </div>
      )}

      {sent && showLetter && (
        <div className="panel coordination-result-panel" ref={sentStepRef}>
          <div className="assignment-panel-heading">
            <div>
              <h2>{isVbr ? "Акт ВБР отправлен" : isReturnMail ? "Акт возврата отправлен" : "Письмо отправлено"}</h2>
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
            <button className="outline-button" onClick={isActs ? closeActDialog : resetAll}><RefreshCw size={14} /> Новое письмо</button>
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
