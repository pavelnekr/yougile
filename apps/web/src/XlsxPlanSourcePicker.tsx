import { useEffect, useId, useState } from "react";
import { AlertCircle, Clock3, FileSpreadsheet, RefreshCw, ShieldCheck, Upload } from "lucide-react";
import { apiFetch } from "./apiClient";
import { countRu, rowForms } from "./plural";

export type XlsxPlanSource = "upload" | "history";
export type AuditBatch = {
  id: string;
  fileName: string;
  rowCount: number;
  uploadedBy: string;
  createdAt: string;
  status: "PREVIEW" | "ASSIGNING" | "COMPLETE";
};

const statusLabels = {
  PREVIEW: "Загружена",
  ASSIGNING: "В обработке",
  COMPLETE: "Завершена"
};

const auditDate = new Intl.DateTimeFormat("ru-RU", { dateStyle: "short", timeStyle: "short" });

export default function XlsxPlanSourcePicker({ mode, source, busy, onSourceChange, onUpload, onOpenAudit }: {
  mode: "assign" | "remove";
  source: XlsxPlanSource;
  busy: boolean;
  onSourceChange: (source: XlsxPlanSource) => void;
  onUpload: (file: File) => void;
  onOpenAudit: (batches: AuditBatch[]) => void;
}) {
  const radioName = useId();
  const [batches, setBatches] = useState<AuditBatch[] | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const removal = mode === "remove";
  const selected = batches?.filter(({ id }) => selectedIds.includes(id)) ?? [];

  useEffect(() => {
    if (source !== "history") return;
    const controller = new AbortController();
    setBatches(null);
    setError("");
    async function load() {
      try {
        const response = await apiFetch("/api/imports", { signal: controller.signal });
        const data = await response.json() as { items?: AuditBatch[]; error?: string };
        if (!response.ok || !data.items) throw new Error(data.error ?? "Не удалось загрузить файлы из аудита.");
        if (!controller.signal.aborted) {
          setBatches(removal ? data.items : data.items.filter(({ status }) => status === "PREVIEW"));
        }
      } catch (reason) {
        if (!controller.signal.aborted) {
          setError(reason instanceof Error ? reason.message : "Не удалось загрузить файлы из аудита.");
        }
      }
    }
    void load();
    return () => controller.abort();
  }, [removal, revision, source]);

  function selectBatch(id: string, checked: boolean) {
    setSelectedIds((previous) => removal
      ? checked ? [...previous, id] : previous.filter((item) => item !== id)
      : [id]);
  }

  return (
    <>
      <div className="removal-source-switch" role="group" aria-label="Источник XLSX">
        <button className={source === "upload" ? "removal-source-active" : ""} type="button" aria-pressed={source === "upload"} disabled={busy} onClick={() => onSourceChange("upload")}>
          <Upload size={15} /> Загрузить XLSX
        </button>
        <button className={source === "history" ? "removal-source-active" : ""} type="button" aria-pressed={source === "history"} disabled={busy} onClick={() => onSourceChange("history")}>
          <Clock3 size={15} /> Выбрать из аудита
        </button>
      </div>
      {source === "upload" ? (
        <div className="panel xlsx-upload-panel removal-upload-panel">
          <div className="xlsx-upload-icon"><FileSpreadsheet size={23} /></div>
          <h2>Загрузите XLSX-план</h2>
          <p>{removal ? "Сверим площадки и инженеров, а затем покажем, какие назначения будут сняты." : "Сверим площадки и инженеров, а затем покажем, кого можно назначить."}</p>
          <label className={`xlsx-dropzone ${busy ? "xlsx-dropzone-busy" : ""}`}>
            <Upload size={20} />
            <strong>{busy ? "Проверяем XLSX…" : "Выберите файл .xlsx"}</strong>
            <span>{busy ? "Пожалуйста, подождите" : "Только строки этого файла попадут в операцию"}</span>
            <input type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" disabled={busy} onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = "";
              if (file) onUpload(file);
            }} />
          </label>
        </div>
      ) : (
        <section className="panel removal-history-panel">
          <div className="panel-heading">
            <div>
              <h2>Файлы из аудита</h2>
              <p>{removal ? "Отметьте один или несколько файлов для снятия инженеров." : "Выберите один файл для массового назначения."}</p>
            </div>
            <button className="text-button" type="button" disabled={busy || (!batches && !error)} onClick={() => setRevision((current) => current + 1)}>
              <RefreshCw size={13} /> Обновить
            </button>
          </div>
          {error ? (
            <div className="import-audit-message import-audit-message-error" role="alert"><AlertCircle size={15} />{error}</div>
          ) : !batches ? (
            <div className="import-audit-message" role="status">Загружаем файлы из аудита…</div>
          ) : batches.length === 0 ? (
            <div className="import-audit-empty"><FileSpreadsheet size={22} /><strong>Доступных загрузок нет</strong><span>Загрузите XLSX или сохраните выборку из Р7.</span></div>
          ) : (
            <>
              <div className="removal-history-list">
                {batches.map((batch) => (
                  <label className="removal-history-item" key={batch.id}>
                    <input
                      type={removal ? "checkbox" : "radio"}
                      name={removal ? undefined : radioName}
                      disabled={busy}
                      checked={selectedIds.includes(batch.id)}
                      onChange={(event) => selectBatch(batch.id, event.target.checked)}
                    />
                    <span className="xlsx-file-icon"><FileSpreadsheet size={17} /></span>
                    <span className="removal-history-file">
                      <strong title={batch.fileName}>{batch.fileName}</strong>
                      <small>{countRu(batch.rowCount, rowForms)} · {auditDate.format(new Date(batch.createdAt))} · {batch.uploadedBy}</small>
                    </span>
                    <span className={`import-audit-status import-audit-status-${batch.status.toLowerCase()}`}>{statusLabels[batch.status]}</span>
                  </label>
                ))}
              </div>
              <div className="import-preview-action">
                <button className="btn-primary" type="button" disabled={busy || selected.length === 0} onClick={() => onOpenAudit(selected)}>
                  <ShieldCheck size={16} />
                  {busy ? "Открываем выборку…" : removal ? "Подготовить снятие" : "Подготовить назначение"}
                </button>
              </div>
            </>
          )}
        </section>
      )}
    </>
  );
}
