import type { ReactNode } from "react";
import { X } from "lucide-react";

export function parseMailAddresses(value: string) {
  return value.split(/[;\r\n]/).map((part) => part.trim()).filter(Boolean);
}

export function MailCopyField({ id, addresses, input, disabled, onAddressesChange, onInputChange }: {
  id: string;
  addresses: string[];
  input: string;
  disabled: boolean;
  onAddressesChange: (addresses: string[]) => void;
  onInputChange: (value: string) => void;
}) {
  const commit = (value: string) => {
    const added = parseMailAddresses(value);
    if (added.length) onAddressesChange([...addresses, ...added]);
    onInputChange("");
  };
  return (
    <>
      <label htmlFor={id}>Копия</label>
      <div className="coordination-address-field">
        {addresses.map((address, index) => (
          <span className="coordination-address-chip" key={`${address}-${index}`}>
            <span>{address}</span>
            <button type="button" disabled={disabled} aria-label={`Удалить ${address}`}
              onClick={() => onAddressesChange(addresses.filter((_, position) => position !== index))}><X size={14} /></button>
          </span>
        ))}
        <input id={id} type="text" inputMode="email" autoCapitalize="none" spellCheck={false} disabled={disabled}
          value={input} placeholder={addresses.length ? "Добавить адрес" : "name@example.ru"} aria-describedby={`${id}-help`}
          onChange={(event) => {
            const parts = event.target.value.split(";");
            const pending = parts.pop() ?? "";
            const added = parseMailAddresses(parts.join(";"));
            if (added.length) onAddressesChange([...addresses, ...added]);
            onInputChange(pending);
          }}
          onPaste={(event) => {
            const pasted = event.clipboardData.getData("text");
            if (!/[;\r\n]/.test(pasted)) return;
            event.preventDefault();
            const field = event.currentTarget;
            commit(field.value.slice(0, field.selectionStart ?? 0) + pasted + field.value.slice(field.selectionEnd ?? 0));
          }}
          onBlur={() => commit(input)}
          onKeyDown={(event) => {
            if (event.key !== "Enter") return;
            event.preventDefault();
            commit(input);
          }} />
      </div>
      <p className="coordination-settings-hint" id={`${id}-help`}>Введите адреса через точку с запятой.</p>
    </>
  );
}

export function CoordinationMailPreview({ id, open, recipient, cc, subject, html, children }: {
  id: string;
  open: boolean;
  recipient: ReactNode;
  cc: string[];
  subject: string;
  html: string;
  children?: ReactNode;
}) {
  return (
    <section id={id} className={`coordination-letter-preview${open ? " coordination-letter-preview-open" : ""}`} aria-labelledby={`${id}-heading`}>
      <h2 id={`${id}-heading`}>Предпросмотр письма</h2>
      <p className="coordination-settings-hint">Пример заполнения</p>
      {children}
      <div className="coordination-preview-paper">
        <dl>
          <dt>Кому</dt><dd>{recipient || "—"}</dd>
          <dt>Копия</dt><dd>{cc.join(", ") || "—"}</dd>
        </dl>
        <h3>{subject || "Без темы"}</h3>
        <iframe title="Текст письма в предпросмотре" sandbox="" srcDoc={`<!doctype html><html lang="ru"><head>
          <meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src https: data:; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'">
          <style>body{margin:0;color:#282a26;font:11px/1.65 "Segoe UI",sans-serif;overflow-wrap:anywhere;pointer-events:none} p{margin:0 0 12px} table{width:100%;border-collapse:collapse} th,td{border:1px solid #d6d5ce;padding:5px;text-align:left} img{max-width:100%;height:auto}</style>
          </head><body>${html}</body></html>`} />
      </div>
    </section>
  );
}
