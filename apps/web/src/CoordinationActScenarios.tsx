import { X } from "lucide-react";
import type { ReactNode } from "react";
import Modal from "./Modal";

export type CoordinationActScenario = "Акт ВБР" | "Акт возврата оборудования" | "Формирование письма АВР";

export function CoordinationActDialog({ scenario, context, busy, onClose, children }: {
  scenario: CoordinationActScenario;
  context?: string;
  busy: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <Modal labelledBy="coordination-act-dialog-title" className="coordination-act-dialog" onDismiss={() => { if (!busy) onClose(); }}>
      <header className="dialog-heading">
        <div>
          <h2 id="coordination-act-dialog-title">{scenario}</h2>
          {context && <p>{context}</p>}
        </div>
        <button type="button" className="icon-button" aria-label="Закрыть" disabled={busy} onClick={onClose}>
          <X size={18} aria-hidden="true" />
        </button>
      </header>
      <div className="coordination-act-dialog-body">{children}</div>
    </Modal>
  );
}
