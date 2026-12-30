import { AlignCenter, AlignJustify, AlignLeft, AlignRight, Bold, Eraser, Italic, List, ListOrdered, Redo2, Strikethrough, Subscript, Superscript, Table2, Underline, Undo2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { sanitizeEditorHtml } from "./sanitizeEditorHtml";

type DocumentEditing = {
  disabled: boolean;
  onChange: (html: string | null) => void;
};
const inlineTools = [
  ["bold", "Полужирный", Bold], ["italic", "Курсив", Italic], ["underline", "Подчёркивание", Underline],
  ["strikeThrough", "Зачёркивание", Strikethrough], ["subscript", "Нижний индекс", Subscript],
  ["superscript", "Верхний индекс", Superscript], ["removeFormat", "Очистить оформление текста", Eraser]
] as const;
const alignmentTools = [
  ["justifyLeft", "По левому краю", AlignLeft], ["justifyCenter", "По центру", AlignCenter],
  ["justifyRight", "По правому краю", AlignRight], ["justifyFull", "По ширине", AlignJustify]
] as const;
const fonts = ["Arial", "Calibri", "Georgia", "Segoe UI", "Times New Roman", "Verdana", "Courier New"];
const sizes = [8, 9, 10, 11, 12, 14, 16, 18, 20, 22, 24, 28, 32, 36, 48, 72];

export default function EquipmentReturnPreview({ html, editing, kind = "act", fitContent = false, vbr = false }: {
  html: string; editing?: DocumentEditing; kind?: "act" | "letter"; fitContent?: boolean; vbr?: boolean;
}) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const heightObserver = useRef<ResizeObserver | null>(null);
  useEffect(() => () => heightObserver.current?.disconnect(), []);

  const fitFrameHeight = () => {
    heightObserver.current?.disconnect();
    const frame = frameRef.current;
    const doc = frame?.contentDocument;
    if (!frame || !doc?.body) return;
    const resize = () => {
      const bodyStyle = doc.defaultView?.getComputedStyle(doc.body);
      const frameStyle = window.getComputedStyle(frame);
      const height = doc.body.getBoundingClientRect().height +
        Number.parseFloat(bodyStyle?.marginTop ?? "0") + Number.parseFloat(bodyStyle?.marginBottom ?? "0") +
        Number.parseFloat(frameStyle.borderTopWidth) + Number.parseFloat(frameStyle.borderBottomWidth);
      frame.style.height = `${Math.ceil(height)}px`;
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(doc.body);
    heightObserver.current = observer;
  };
  const editingRef = useRef(editing);
  editingRef.current = editing;
  const selectionRef = useRef<Range | null>(null);
  const initialHtml = useRef("");
  const [hasSelection, setHasSelection] = useState(false);
  const [hasTextSelection, setHasTextSelection] = useState(false);
  const toolbarDisabled = editing?.disabled || !hasSelection;

  const reportChange = (body: HTMLElement) => {
    editingRef.current?.onChange(body.innerHTML === initialHtml.current ? null : body.innerHTML);
  };

  const format = (command: string, value?: string) => {
    const doc = frameRef.current?.contentDocument;
    const saved = selectionRef.current;
    if (!doc?.body || toolbarDisabled || !saved || !doc.body.contains(saved.commonAncestorContainer)) return;
    const range = saved.cloneRange();
    doc.body.focus();
    const selection = doc.getSelection();
    if (!selection) return;
    selection.removeAllRanges();
    selection.addRange(range);
    if (command === "fontSize") {
      if (range.collapsed) return;
      doc.execCommand("styleWithCSS", false, "false");
      doc.execCommand(command, false, "7");
      doc.body.querySelectorAll<HTMLElement>('font[size="7"]').forEach((font) => {
        font.removeAttribute("size");
        font.style.fontSize = `${value}pt`;
      });
    } else {
      if (/^justify/.test(command)) doc.execCommand("styleWithCSS", false, "true");
      doc.execCommand(command, false, value);
      if (/^justify/.test(command)) doc.execCommand("styleWithCSS", false, "false");
    }
    reportChange(doc.body);
  };

  useEffect(() => {
    const body = frameRef.current?.contentDocument?.body;
    if (editing && body) body.contentEditable = editing.disabled ? "false" : "true";
  }, [editing?.disabled]);

  const enableEditing = () => {
    const options = editingRef.current;
    const doc = frameRef.current?.contentDocument;
    if (!options || !doc?.body) return;
    const { body } = doc;
    initialHtml.current = body.innerHTML;
    selectionRef.current = null;
    setHasSelection(false);
    setHasTextSelection(false);
    body.contentEditable = options.disabled ? "false" : "true";
    body.setAttribute("aria-label", kind === "act" ? "Текст акта" : "Текст письма");
    body.addEventListener("input", () => reportChange(body));
    body.addEventListener("paste", (event) => {
      event.preventDefault();
      const rich = sanitizeEditorHtml(event.clipboardData?.getData("text/html") ?? "");
      const text = event.clipboardData?.getData("text/plain");
      if (rich.trim()) doc.execCommand("insertHTML", false, rich);
      else if (text) doc.execCommand("insertText", false, text);
    });
    body.addEventListener("drop", (event) => event.preventDefault());
    doc.addEventListener("selectionchange", () => {
      if (!doc.hasFocus()) return;
      const selection = doc.getSelection();
      const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
      selectionRef.current = range && body.contains(range.commonAncestorContainer) ? range.cloneRange() : null;
      setHasSelection(Boolean(selectionRef.current));
      setHasTextSelection(Boolean(selectionRef.current && !selectionRef.current.collapsed));
    });
    doc.addEventListener("click", (event) => {
      if (event.target instanceof doc.defaultView!.Element && event.target.closest("a")) event.preventDefault();
    });
  };

  return (
    <>
      {editing && (
        <div className="equipment-return-format-bar" role="group" aria-label={kind === "act" ? "Форматирование акта" : "Форматирование письма"}>
          {([
            ["undo", "Отменить", Undo2], ["redo", "Повторить", Redo2],
            ["insertUnorderedList", "Маркированный список", List], ["insertOrderedList", "Нумерованный список", ListOrdered]
          ] as const).map(([command, label, Icon]) => (
            <button key={command} type="button" aria-label={label} title={label} disabled={toolbarDisabled}
              onMouseDown={(event) => event.preventDefault()} onClick={() => format(command)}><Icon size={16} /></button>
          ))}
          <select aria-label="Шрифт" disabled={toolbarDisabled} value="" onChange={(event) => format("fontName", event.target.value)}>
            <option value="" disabled>Шрифт</option>
            {fonts.map((font) => <option key={font}>{font}</option>)}
          </select>
          <select aria-label="Стиль абзаца" disabled={toolbarDisabled} value="" onChange={(event) => format("formatBlock", event.target.value)}>
            <option value="" disabled>Стиль абзаца</option>
            <option value="p">Обычный текст</option>
            <option value="h1">Заголовок 1</option>
            <option value="h2">Заголовок 2</option>
            <option value="h3">Заголовок 3</option>
          </select>
          <select aria-label="Размер шрифта" disabled={toolbarDisabled || !hasTextSelection} value="" onChange={(event) => format("fontSize", event.target.value)}>
            <option value="" disabled>Размер</option>
            {sizes.map((size) => <option key={size}>{size}</option>)}
          </select>
          <button type="button" aria-label="Вставить таблицу 2 × 2" title="Вставить таблицу 2 × 2" disabled={toolbarDisabled}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => format("insertHTML", "<table><tbody><tr><td><br></td><td><br></td></tr><tr><td><br></td><td><br></td></tr></tbody></table><p><br></p>")}>
            <Table2 size={16} />
          </button>
          <div className="equipment-return-format-group">
            {inlineTools.map(([command, label, Icon]) => (
              <button key={command} type="button" aria-label={label} title={label} disabled={toolbarDisabled}
                onMouseDown={(event) => event.preventDefault()} onClick={() => format(command)}><Icon size={16} /></button>
            ))}
          </div>
          <div className="equipment-return-format-group">
            {alignmentTools.map(([value, label, Icon]) => (
              <button key={value} type="button" aria-label={label} title={label} disabled={toolbarDisabled}
                onMouseDown={(event) => event.preventDefault()} onClick={() => format(value)}><Icon size={16} /></button>
            ))}
          </div>
          <label>Цвет <input type="color" aria-label="Цвет текста" defaultValue="#202a3b" disabled={toolbarDisabled}
            onChange={(event) => format("foreColor", event.target.value)} /></label>
          <label>Заливка <input type="color" aria-label="Цвет выделения текста" defaultValue="#fff09a" disabled={toolbarDisabled}
            onChange={(event) => format("hiliteColor", event.target.value)} /></label>
        </div>
      )}
      <iframe ref={frameRef} onLoad={fitContent ? fitFrameHeight : editing ? enableEditing : undefined} className="equipment-return-preview-frame"
      title={kind === "letter" ? "Редактор письма АВР" : editing ? "Редактор акта возврата оборудования" : "Предпросмотр акта возврата оборудования"}
      sandbox={editing || fitContent ? "allow-same-origin" : ""} srcDoc={`<!doctype html>
      <html lang="ru"><head>
      <meta charset="utf-8">
      <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
      <style>
        body { margin: 20px auto; padding: 0 20px; max-width: 760px; color: #202a3b; font: 14px/1.5 ${kind === "act" ? "'Times New Roman', serif" : "Arial, sans-serif"}; overflow-wrap: anywhere; }
        table { width: 100%; border-collapse: collapse; margin: 12px 0; }
        td, th { border: 1px solid #bac3cf; padding: 5px; vertical-align: top; }
        td p, th p { margin: 0; }
        img { max-width: 100%; height: auto; }
        ${fitContent ? `
          html { overflow: hidden; }
          body { display: flow-root; }
          body > p:first-child { margin-bottom: 0; }
          body > p:first-child + p { margin-top: 0; }
        ` : ""}
        ${vbr ? `
          body { --act-first-line: 35.45pt; }
          body > p:nth-child(-n+5) { margin-block: 0; line-height: 1.15; }
          body > ol:has(+ table) { padding-inline-start: 0; list-style-position: inside; }
          body > ol:has(+ table) > li,
          body > table:first-of-type ~ p { text-indent: var(--act-first-line); }
        ` : ""}
        ${editing ? `
          html { background: #edf0f5; }
          body { box-sizing: border-box; background: #fff; padding: 32px clamp(18px, 5vw, 52px); min-height: calc(100vh - 40px); border: 1px solid #dce2eb; }
          [contenteditable="true"] { cursor: text; border-radius: 2px; }
          body:focus { outline: none; }
        ` : ""}
      </style>
      </head><body>${html}</body></html>`} />
    </>
  );
}
