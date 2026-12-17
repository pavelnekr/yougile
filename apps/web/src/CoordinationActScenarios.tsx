import { ArrowRight, FileText, Mail, X } from "lucide-react";
import type { ReactNode } from "react";
import Modal from "./Modal";

const scenarios = [
  { title: "Акт возврата оборудования", icon: FileText, color: "green" },
  { title: "Формирование письма АВР", icon: Mail, color: "blue" }
] as const;

export type CoordinationActScenario = typeof scenarios[number]["title"];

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

export function CoordinationActScenarioCards({ onOpen, disabled, hasReturnEquipment }: {
  onOpen: (scenario: CoordinationActScenario) => void;
  disabled: boolean;
  hasReturnEquipment: boolean;
}) {
  const visibleScenarios = scenarios.filter(({ title }) => hasReturnEquipment || title !== "Акт возврата оборудования");
  return (
    <section className="actions-grid coordination-landing-grid coordination-scenario-grid coordination-acts-scenarios" aria-label="Сценарии актирования">
      {visibleScenarios.map(({ title, icon: Icon, color }) => (
        <button key={title} type="button" className="action-card" aria-haspopup="dialog" disabled={disabled} onClick={() => onOpen(title)}>
          <div className="action-card-top"><span className={`action-icon ${color}`}><Icon size={19} aria-hidden="true" /></span></div>
          <h3>{title}</h3>
          <span className="action-link">Открыть <ArrowRight size={15} aria-hidden="true" /></span>
        </button>
      ))}
    </section>
  );
}
