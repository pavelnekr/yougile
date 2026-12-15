import { useEffect, useRef, useState } from "react";
import { CheckCircle2, Eye, LoaderCircle, Trash2, Upload } from "lucide-react";
import { apiFetch } from "./apiClient";
import ConfirmDialog from "./ConfirmDialog";

type OperatorContactRow = {
  region: string;
  site: string;
  siteNumber: string | null;
  operator: string;
  contacts: string;
  emails: string[];
  invalidEmails: string[];
};

type DirectoryStatus = {
  configured: boolean;
  rowCount: number;
  importedAt: string | null;
  importedBy: string | null;
  canManage: boolean;
};

function messageOf(error: unknown) {
  return error instanceof Error ? error.message : "Не удалось выполнить запрос.";
}

export default function OperatorContactsSettings({ apiPrefix }: { apiPrefix: string }) {
  const endpoint = `${apiPrefix}/operator-contacts`;
  const [status, setStatus] = useState<DirectoryStatus | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [filePassword, setFilePassword] = useState("");
  const [rows, setRows] = useState<OperatorContactRow[] | null>(null);
  const [viewImportedAt, setViewImportedAt] = useState("");
  const [pending, setPending] = useState<"upload" | "view" | "clear" | null>(null);
  const busy = pending !== null;
  const fileInput = useRef<HTMLInputElement>(null);
  const [clearOpen, setClearOpen] = useState(false);
  const [loadingStatus, setLoadingStatus] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const refreshStatus = async (signal?: AbortSignal) => {
    const response = await apiFetch(`${endpoint}/status`, { signal });
    const data = await response.json() as DirectoryStatus & { error?: string };
    if (!response.ok) throw new Error(data.error ?? "Не удалось загрузить состояние справочника.");
    setStatus(data);
  };

  useEffect(() => {
    const controller = new AbortController();
    void refreshStatus(controller.signal)
      .catch((reason: unknown) => { if (!controller.signal.aborted) setError(messageOf(reason)); })
      .finally(() => { if (!controller.signal.aborted) setLoadingStatus(false); });
    return () => controller.abort();
  }, [endpoint]);

  const upload = async () => {
    if (!file || !filePassword || busy) return;
    setPending("upload"); setError(""); setNotice(""); setRows(null);
    try {
      const body = new FormData();
      body.append("file", file);
      body.append("password", filePassword);
      const response = await apiFetch(`${endpoint}/upload`, { method: "POST", body });
      const data = await response.json() as { rowCount?: number; importedAt?: string; error?: string; message?: string };
      if (!response.ok || !data.importedAt) throw new Error(data.error ?? "Не удалось загрузить справочник.");
      await refreshStatus();
      setNotice(data.message ?? `Справочник обновлён: ${data.rowCount ?? 0} строк.`);
      setFile(null);
      if (fileInput.current) fileInput.current.value = "";
    } catch (reason) { setError(messageOf(reason)); }
    finally { setFilePassword(""); setPending(null); }
  };

  const reveal = async () => {
    if (busy) return;
    setPending("view"); setError(""); setNotice(""); setRows(null);
    try {
      const response = await apiFetch(`${endpoint}/view`, { method: "POST" });
      const data = await response.json() as { rows?: OperatorContactRow[]; importedAt?: string; error?: string };
      if (!response.ok || !data.rows) throw new Error(data.error ?? "Не удалось открыть справочник.");
      setRows(data.rows);
      setViewImportedAt(data.importedAt ?? "");
    } catch (reason) { setError(messageOf(reason)); }
    finally { setPending(null); }
  };

  const clearDirectory = async () => {
    if (busy) return;
    setPending("clear"); setError(""); setNotice(""); setRows(null);
    try {
      const response = await apiFetch(endpoint, { method: "DELETE" });
      const data = await response.json() as { deleted?: boolean; error?: string; message?: string };
      if (!response.ok) throw new Error(data.error ?? "Не удалось очистить справочник.");
      setStatus({ configured: false, rowCount: 0, importedAt: null, importedBy: null, canManage: true });
      setFile(null); setFilePassword(""); setClearOpen(false);
      if (fileInput.current) fileInput.current.value = "";
      setNotice(data.message ?? "Справочник удалён.");
    } catch (reason) { setError(messageOf(reason)); setClearOpen(false); }
    finally { setPending(null); }
  };

  const importedAt = status?.importedAt
    ? new Date(status.importedAt).toLocaleString("ru-RU")
    : "—";

  return (
    <div className="operator-contacts-settings">
      <section aria-labelledby="operator-contacts-title">
        <header className="operator-contacts-header">
          <h2 id="operator-contacts-title">Справочник email операторов</h2>
          <p>По номеру площадки портал подбирает получателей письма.</p>
        </header>

        {loadingStatus && <p role="status">Загрузка сведений о справочнике…</p>}
        {!loadingStatus && status && (
          <div className="operator-contacts-summary">
            <dl className="operator-contacts-details">
              <div>
                <dt>Статус</dt>
                <dd className={status.configured ? "operator-contacts-configured" : undefined}>
                  {status.configured ? "Загружен" : "Не загружен"}
                </dd>
              </div>
              {status.configured && (
                <>
                  <div><dt>Записей</dt><dd>{status.rowCount.toLocaleString("ru-RU")}</dd></div>
                  <div><dt>Обновлён</dt><dd>{importedAt}</dd></div>
                  {status.importedBy && <div><dt>Загрузил</dt><dd>{status.importedBy}</dd></div>}
                </>
              )}
            </dl>
            {status.configured && status.canManage && (
              <div className="operator-contacts-actions operator-contacts-summary-actions">
                <button type="button" className="outline-button" disabled={busy} onClick={() => rows ? setRows(null) : void reveal()}>
                  {pending === "view" ? <LoaderCircle size={15} className="template-spinner" aria-hidden="true" /> : <Eye size={15} aria-hidden="true" />}
                  {pending === "view" ? "Открытие…" : rows ? "Скрыть справочник" : "Просмотреть справочник"}
                </button>
                <button type="button" className="outline-button" disabled={busy} onClick={() => setClearOpen(true)}>
                  <Trash2 size={15} aria-hidden="true" /> Удалить справочник
                </button>
              </div>
            )}
          </div>
        )}

        {rows && (
          <div className="operator-contacts-results">
            <p id="operator-contacts-table-caption">
              Записей в таблице: {rows.length.toLocaleString("ru-RU")}
              {viewImportedAt && ` · версия от ${new Date(viewImportedAt).toLocaleString("ru-RU")}`}
            </p>
            <div className="operator-contacts-table-wrap" role="region" tabIndex={0} aria-labelledby="operator-contacts-table-caption">
              <table className="operator-contacts-table" aria-labelledby="operator-contacts-table-caption">
                <thead><tr><th scope="col">Номер</th><th scope="col">Округ</th><th scope="col">Площадка</th><th scope="col">Оператор</th><th scope="col">Контакты</th><th scope="col">Проверка</th></tr></thead>
                <tbody>{rows.map((row, index) => (
                  <tr key={`${row.siteNumber ?? "missing"}-${index}`}>
                    <td>{row.siteNumber ?? "—"}</td><td>{row.region || "—"}</td><td>{row.site || "—"}</td><td>{row.operator || "—"}</td><td>{row.contacts || "—"}</td>
                    <td>{row.invalidEmails.length ? `Некорректно: ${row.invalidEmails.join(", ")}` : row.emails.length ? `Адресов: ${row.emails.length}` : "Нет адресов"}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          </div>
        )}
      </section>

      {status?.canManage && (
        <section className="operator-contacts-import" aria-labelledby="operator-contacts-import-title">
          <header className="operator-contacts-header">
            <h3 id="operator-contacts-import-title">{status.configured ? "Обновление справочника" : "Загрузка справочника"}</h3>
            <p id="operator-contacts-file-help">Загрузите защищённый паролем XLSX с колонками «Округ», «Площадка», «Оператор» и «Контакты». Укажите номер в начале поля «Площадка».</p>
          </header>
          <form onSubmit={(event) => { event.preventDefault(); void upload(); }}>
            <div className="operator-contacts-fields">
              <label htmlFor="operator-contacts-file">Файл Excel (.xlsx)
                <input ref={fileInput} id="operator-contacts-file" type="file" disabled={busy} aria-describedby="operator-contacts-file-help"
                  accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={(event) => setFile(event.target.files?.[0] ?? null)} />
              </label>
              <label htmlFor="operator-contacts-password">Пароль от файла
                <input id="operator-contacts-password" type="password" disabled={busy} autoComplete="off"
                  value={filePassword} maxLength={255} onChange={(event) => setFilePassword(event.target.value)} />
              </label>
            </div>
            <div className="operator-contacts-actions">
              <button type="submit" className="outline-button" disabled={!file || !filePassword || busy}>
                {pending === "upload" ? <LoaderCircle size={15} className="template-spinner" aria-hidden="true" /> : <Upload size={15} aria-hidden="true" />}
                {pending === "upload" ? "Загрузка…" : status.configured ? "Обновить справочник" : "Загрузить справочник"}
              </button>
              {status.configured && <span className="operator-contacts-help">Новый файл заменит текущий справочник.</span>}
            </div>
          </form>
        </section>
      )}
      {error && <div className="portal-config-feedback portal-config-feedback-error" role="alert">{error}</div>}
      {notice && <div className="portal-config-feedback portal-config-feedback-success" role="status"><CheckCircle2 size={15} aria-hidden="true" />{notice}</div>}
      {clearOpen && (
        <ConfirmDialog
          title="Удалить справочник?"
          confirmLabel={pending === "clear" ? "Удаление…" : "Удалить справочник"}
          onCancel={() => { if (!busy) setClearOpen(false); }}
          onConfirm={() => void clearDirectory()}
        >
          Зашифрованный справочник email операторов будет удалён из базы. Для восстановления потребуется загрузить файл заново.
        </ConfirmDialog>
      )}
    </div>
  );
}
