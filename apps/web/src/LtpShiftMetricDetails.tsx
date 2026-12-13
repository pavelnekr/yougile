import { useEffect, useState } from "react";
import { apiFetch } from "./apiClient.js";
import Modal from "./Modal.js";

type ReportRecord = Record<string, string>;

type DetailSource = {
  section: string;
  rows: string;
  fields: readonly (readonly [string, string])[];
};

const tap: DetailSource = {
  section: "Журнал ТАП", rows: "tapRows",
  fields: [["eventDate", "Дата события"], ["area", "Площадка"], ["device", "Устройство"], ["tt", "ТТ"], ["alert", "Алерт"], ["control", "Что требует контроля"], ["actions", "Действия"]]
};
const szr: DetailSource = {
  section: "Неотработанные события СЗР", rows: "szrRows",
  fields: [["alertTime", "Время алерта"], ["resource", "Ресурс"], ["notification", "Оповещение"], ["processTime", "Время обработки"], ["reason", "Причина"]]
};
const asbi: DetailSource = {
  section: "Незакрытые ТТ АСБИ", rows: "asbiRows",
  fields: [["tt", "ТТ"], ["priority", "Приоритет"], ["description", "Описание"], ["status", "Статус"], ["responsibleUnit", "Ответственное подразделение"]]
};

export type ShiftMetricSource = { details: DetailSource; relatedOnly?: boolean; priority?: "P1" | "P2" };

export const shiftMetricSources: Readonly<Partial<Record<string, ShiftMetricSource>>> = {
  tap_all: { details: tap, relatedOnly: true },
  tap_influence: { details: tap, relatedOnly: true },
  tap_control: { details: tap },
  szr_all: { details: szr, relatedOnly: true },
  szr_compl: { details: szr, relatedOnly: true },
  szr_not_compl: { details: szr },
  asbi_all: { details: asbi, relatedOnly: true },
  asbi_p1: { details: asbi, priority: "P1" },
  asbi_p2: { details: asbi, priority: "P2" },
  asbi_drop_traffic_all: { details: asbi, relatedOnly: true },
  asbi_drop_traffic_compl: { details: asbi, relatedOnly: true },
  asbi_not_compl_p1_p2: { details: asbi },
  naumen_long_tt: { details: {
    section: "Длительные обращения Naumen", rows: "naumenRows",
    fields: [["tt", "ТТ"], ["responsible", "Ответственный"], ["timeInWork", "Время в работе"], ["reason", "Причина"], ["lastAction", "Последнее действие"], ["nextAction", "Следующее действие"]]
  } },
  events: { details: {
    section: "Важные события", rows: "importantEventRows",
    fields: [["eventTime", "Время"], ["eventName", "Событие"], ["whatHappened", "Что произошло"], ["todoControl", "Что сделать"], ["deadline", "Срок"], ["ttLink", "ТТ"]]
  } },
  politics: { details: {
    section: "Политики", rows: "politicsRows",
    fields: [["time", "Время"], ["scope", "Область"], ["policy", "Политика"], ["basis", "Основание"], ["control", "Контроль"]]
  } },
  bz: { details: {
    section: "База знаний", rows: "bzRows",
    fields: [["section", "Раздел"], ["changeType", "Тип изменения"], ["whatChanged", "Что изменилось"], ["attention", "На что обратить внимание"]]
  } },
  errors: { details: {
    section: "Вопросы и ошибки", rows: "errorRows",
    fields: [["tt", "ТТ"], ["type", "Тип"], ["situation", "Ситуация"], ["question", "Вопрос или ошибка"], ["solution", "Решение"], ["action", "Действия"]]
  } }
};

export type ShiftMetricSelection = {
  date: string;
  dateLabel: string;
  shift: string | null;
  title: string;
  value: string;
  source: ShiftMetricSource;
};

export default function LtpShiftMetricDetails({ selection, onClose }: { selection: ShiftMetricSelection; onClose: () => void }) {
  const { date, dateLabel, shift, title, value, source } = selection;
  const [records, setRecords] = useState<ReportRecord[] | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const response = await apiFetch(`/api/ltp/shift-report?${new URLSearchParams({ date })}`, { signal: controller.signal });
        if (!response.ok) throw new Error();
        const report = await response.json() as Partial<Record<string, ReportRecord[]>>;
        const entries = report[source.details.rows] ?? [];
        if (!controller.signal.aborted) {
          setRecords(source.priority ? entries.filter((entry) => entry.priority?.trim().toUpperCase().replace("Р", "P") === source.priority) : entries);
        }
      } catch {
        if (!controller.signal.aborted) setError(true);
      }
    }
    void load();
    return () => controller.abort();
  }, [date, source]);

  return (
    <Modal labelledBy="ltp-metric-title" className="ltp-metric-dialog" onDismiss={onClose}>
      <header>
        <h2 id="ltp-metric-title">{title}</h2>
        <p>{dateLabel}{shift && ` · смена ${shift}`} · Значение в отчёте — <strong>{value}</strong></p>
      </header>
      <div className="ltp-metric-content">
        <p>Передача смены / {source.details.section}</p>
        {source.relatedOnly && <p>Итог вводится отдельно. Записи раздела дают контекст по смене.</p>}
        {error ? <p role="alert">Не удалось загрузить записи смены.</p> : !records ? (
          <p role="status">Загружаем записи…</p>
        ) : records.length ? (
          <>
            {!source.relatedOnly && Number(value) !== records.length && <p>Сохранено записей — {records.length}. Количество отличается от значения в сводке.</p>}
            <ol className="ltp-metric-records">
              {records.map((record, index) => (
                <li key={index}>
                  <dl>{source.details.fields.map(([key, label]) => {
                    const field = record[key]?.trim();
                    return field && <div key={key}><dt>{label}</dt><dd>{field}</dd></div>;
                  })}</dl>
                </li>
              ))}
            </ol>
          </>
        ) : <p>По этому показателю записи за смену отсутствуют.</p>}
      </div>
      <div className="dialog-actions"><button type="button" className="text-button" onClick={onClose}>Закрыть</button></div>
    </Modal>
  );
}
