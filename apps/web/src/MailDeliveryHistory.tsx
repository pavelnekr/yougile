import { useEffect, useState } from "react";
import { AlertCircle, Mail, RefreshCw } from "lucide-react";
import { apiFetch } from "./apiClient";

export type RecipientDelivery = {
  address: string;
  state: "smtp_accepted" | "smtp_rejected" | "delivered" | "delayed" | "failed" | "unknown";
  reason?: string;
};
type DeliveryRecord = {
  id: string;
  kind: "approval" | "act" | "letter";
  subject: string;
  sentAt: string;
  statuses: RecipientDelivery[];
};
const labels: Record<RecipientDelivery["state"], string> = {
  smtp_accepted: "Принято SMTP",
  smtp_rejected: "Отклонено SMTP",
  delivered: "Доставка подтверждена",
  delayed: "Доставка задерживается",
  failed: "Не доставлено",
  unknown: "Статус неизвестен"
};
const kindLabels = { approval: "Согласование", act: "Акт возврата", letter: "Письмо АВР" };

export function RecipientDeliveryList({ statuses }: { statuses: RecipientDelivery[] }) {
  return <ul className="mail-delivery-list">
    {statuses.map(({ address, state, reason }, index) => <li key={address + index}>
      <span className="mail-delivery-address">{address}</span>
      <span className="mail-delivery-status" data-state={state}>{labels[state]}</span>
      {reason && <small>{reason}</small>}
    </li>)}
  </ul>;
}

export default function MailDeliveryHistory({ scenario, refreshKey }: { scenario: "approval" | "acts"; refreshKey?: unknown }) {
  const [records, setRecords] = useState<DeliveryRecord[]>([]);
  const [monitoring, setMonitoring] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    let stopped = false;
    let controller: AbortController | undefined;
    const load = async () => {
      if (controller) return;
      controller = new AbortController();
      try {
        const response = await apiFetch("/api/coordination/mail-deliveries", { signal: controller.signal });
        const data = await response.json() as { records?: DeliveryRecord[]; monitoring?: boolean; error?: string };
        if (!response.ok || !data.records) throw new Error(data.error || "Не удалось получить журнал доставки.");
        if (!stopped) {
          setRecords(data.records);
          setMonitoring(Boolean(data.monitoring));
          setError("");
        }
      } catch (reason) {
        if (!stopped) setError(reason instanceof Error ? reason.message : "Журнал доставки недоступен.");
      } finally {
        controller = undefined;
        if (!stopped) setLoading(false);
      }
    };
    void load();
    const timer = window.setInterval(() => { void load(); }, 30_000);
    return () => { stopped = true; window.clearInterval(timer); controller?.abort(); };
  }, [refresh, refreshKey]);

  const visible = records.filter(record => scenario === "approval" ? record.kind === "approval" : record.kind !== "approval");
  return <details className="panel coordination-result-panel mail-delivery-history">
    <summary><Mail size={17} /> Журнал доставки писем {visible.length > 0 && <span>({visible.length})</span>}</summary>
    <div className="mail-delivery-history-content">
      <div className="mail-delivery-heading">
        <p className="coordination-form-hint">{monitoring
          ? "Уведомления о доставке обновляются автоматически. Не все серверы подтверждают доставку."
          : "Проверка DSN по IMAP не настроена. Доступен только ответ SMTP при отправке."}</p>
        <button type="button" className="outline-button" onClick={() => setRefresh(value => value + 1)}><RefreshCw size={14} /> Обновить</button>
      </div>
      {loading && <p>Загрузка журнала…</p>}
      {error && <p role="alert"><AlertCircle size={14} /> {error}</p>}
      {!loading && !error && !visible.length && <p>Новых отправок пока нет.</p>}
      {visible.map(record => <div className="mail-delivery-record" key={record.id}>
        <strong>{record.subject}</strong>
        <small>{kindLabels[record.kind]} · {new Date(record.sentAt).toLocaleString("ru-RU")}</small>
        <RecipientDeliveryList statuses={record.statuses} />
      </div>)}
    </div>
  </details>;
}
