import { useEffect, useState } from "react";
import Modal from "./Modal";
import { FileText } from "lucide-react";
import ActMailTemplateEditor from "./ActMailTemplateEditor";
import { apiFetch } from "./apiClient";

export type VbrMailSelection = { day: string; acts: { number: string; site: string }[] };
type Draft = { subject: string; body: string; to: string; cc: string };
const addresses = (value: string) => [...new Set(value.split(/[;,\n]+/).map(part => part.trim()).filter(Boolean))];

export function VbrGroupMail({ url, selection, onClose, onSent }: {
  url: string; selection: VbrMailSelection; onClose: () => void; onSent: (notice: string) => void;
}) {
  const [draft, setDraft] = useState<Draft>();
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      setError("");
      try {
        const response = await apiFetch(url + "/group-mail", { method: "POST", signal: controller.signal,
          headers: { "Content-Type": "application/json" }, body: JSON.stringify(selection) });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Не удалось подготовить письмо.");
        if (!controller.signal.aborted) setDraft({ subject: data.subject, body: data.body, to: data.recipients.join("; "), cc: data.cc.join("; ") });
      } catch (reason) { if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "Не удалось подготовить письмо."); }
    }
    void load();
    return () => controller.abort();
  }, [url, selection, retry]);
  async function send() {
    if (!draft || sending) return;
    setSending(true);
    setError("");
    try {
      const response = await apiFetch(url + "/group-mail/send", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...selection, recipients: addresses(draft.to), cc: addresses(draft.cc), subject: draft.subject, body: draft.body }) });
      const data = await response.json();
      if (!response.ok || !data.sent) throw new Error(data.error || "Не удалось отправить письмо.");
      onSent(data.warning || `Письмо отправлено. Вложено актов: ${selection.acts.length}.`);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Не удалось отправить письмо."); }
    finally { setSending(false); }
  }
  return <Modal labelledBy="vbr-group-mail-title" className="coordination-act-dialog vbr-mail" onDismiss={() => { if (!sending) onClose(); }}>
    <div className="dialog-heading"><h2 id="vbr-group-mail-title">Письмо с актами ВБР</h2></div>
    <div className="coordination-act-dialog-body vbr-mail-body">
      <details open><summary>Вложения за {selection.day.split("-").reverse().join(".")} ({selection.acts.length})</summary>
        <ul>{selection.acts.map(act =>
          <li key={act.number + "/" + act.site}><FileText size={14} aria-hidden="true" />Акт ВБР {act.site}-{act.number}.docx</li>)}</ul>
      </details>
      {draft && <>
        <div className="vbr-mail-addresses">
        {([["to", "Кому"], ["cc", "Копия"]] as const).map(([key, label]) =>
          <label key={key} className="field-label">{label}<input value={draft[key]} disabled={sending}
            onChange={event => setDraft({ ...draft, [key]: event.target.value })} /></label>)}
        </div>
        <label className="field-label">Тема
          <input value={draft.subject} disabled={sending} onChange={event => setDraft({ ...draft, subject: event.target.value })} />
        </label>
        <div className="vbr-mail-editor">
        <span className="field-label" id="vbr-group-body">Текст письма</span>
        <ActMailTemplateEditor initialHtml={draft.body} labelId="vbr-group-body" disabled={sending}
          onChange={body => setDraft(current => current && { ...current, body })} />
        </div>
      </>}
      {!draft && !error && <p role="status">Готовим письмо…</p>}
      {error && <div className="assignment-error" role="alert">{error}</div>}
      {!draft && error && <button className="text-button" onClick={() => setRetry(value => value + 1)}>Повторить</button>}
    </div>
    <div className="dialog-actions"><button className="text-button" disabled={sending} onClick={onClose}>Закрыть</button>
      <button className="btn-primary" disabled={sending || !draft?.subject.trim() || !draft.body.trim() || !addresses(draft.to).length}
        onClick={() => void send()}>{sending ? "Отправляем…" : "Отправить письмо"}</button></div>
  </Modal>;
}
