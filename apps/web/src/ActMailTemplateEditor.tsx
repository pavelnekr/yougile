import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { AlignCenter, AlignJustify, AlignLeft, AlignRight, Eraser, IndentDecrease, IndentIncrease, Minus, Quote, Redo2, Strikethrough, Undo2, Unlink2, Bold, Check, ImagePlus, Italic, Link2, List, ListOrdered, Underline, Upload } from "lucide-react";
import { sanitizeEditorHtml } from "./sanitizeEditorHtml";

const buttons = [
  { command: "undo", label: "Отменить", Icon: Undo2 },
  { command: "redo", label: "Повторить", Icon: Redo2 },
  { command: "bold", label: "Полужирный", Icon: Bold },
  { command: "italic", label: "Курсив", Icon: Italic },
  { command: "underline", label: "Подчёркивание", Icon: Underline },
  { command: "strikeThrough", label: "Зачёркивание", Icon: Strikethrough },
  { command: "insertUnorderedList", label: "Маркированный список", Icon: List },
  { command: "insertOrderedList", label: "Нумерованный список", Icon: ListOrdered },
  { command: "justifyLeft", label: "По левому краю", Icon: AlignLeft },
  { command: "justifyCenter", label: "По центру", Icon: AlignCenter },
  { command: "justifyRight", label: "По правому краю", Icon: AlignRight },
  { command: "justifyFull", label: "По ширине", Icon: AlignJustify },
  { command: "indent", label: "Увеличить отступ", Icon: IndentIncrease },
  { command: "outdent", label: "Уменьшить отступ", Icon: IndentDecrease },
  { command: "formatBlock", value: "blockquote", label: "Цитата", Icon: Quote },
  { command: "unlink", label: "Удалить ссылку", Icon: Unlink2 },
  { command: "insertHorizontalRule", label: "Горизонтальная линия", Icon: Minus },
  { command: "removeFormat", label: "Очистить форматирование", Icon: Eraser }
];
const fontFamilies = ["Arial", "Segoe UI", "Verdana", "Georgia", "Times New Roman", "Courier New"];

export function actMailTemplateHtml(value: string, format: "text" | "html") {
  if (format === "html") return sanitizeEditorHtml(value);
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\r?\n/g, "<br>");
}

export default function ActMailTemplateEditor({ initialHtml, disabled, onChange, labelId = "act-employee-mail-template", documentText = false, renderInsertField }: {
  initialHtml: string;
  disabled: boolean;
  onChange: (html: string) => void;
  labelId?: string;
  documentText?: boolean;
  renderInsertField?: (insert: (value: string) => void) => ReactNode;
}) {
  const editorRef = useRef<HTMLDivElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const source = useRef(initialHtml);
  const lastSectionHtml = useRef("");
  const sectionBreakCount = useRef(0);
  const rangeRef = useRef<Range | null>(null);
  const pendingSize = useRef("");
  const [insertMode, setInsertMode] = useState<"link" | "image" | null>(null);
  const [link, setLink] = useState("");
  const [linkError, setLinkError] = useState("");
  const [uploadError, setUploadError] = useState("");
  const [selectedImage, setSelectedImage] = useState<HTMLImageElement | null>(null);
  const [imageWidth, setImageWidth] = useState("");
  const [fontSize, setFontSize] = useState("");

  useLayoutEffect(() => {
    const html = sanitizeEditorHtml(source.current, documentText);
    if (editorRef.current) {
      editorRef.current.innerHTML = html;
      sectionBreakCount.current = editorRef.current.querySelectorAll(":scope > [data-act-break]").length;
    }
    lastSectionHtml.current = html;
  }, []);

  const sync = () => {
    const editor = editorRef.current;
    if (!editor) return;
    if (selectedImage && !editor.contains(selectedImage)) setSelectedImage(null);
    if (documentText && editor.querySelectorAll(":scope > [data-act-break]").length !== sectionBreakCount.current) {
      editor.innerHTML = lastSectionHtml.current;
      return;
    }
    if (pendingSize.current) {
      for (const font of editor.querySelectorAll<HTMLElement>('font[size="7"]')) {
        font.style.fontSize = `${pendingSize.current}pt`;
        font.removeAttribute("size");
      }
    }
    const html = sanitizeEditorHtml(editor.innerHTML, documentText);
    if (documentText) lastSectionHtml.current = html;
    onChange(documentText || editor.textContent?.trim() || editor.querySelector("img,hr,table") ? html : "");
  };

  const validImageWidth = /^[1-9]\d{0,3}$/.test(imageWidth.trim());
  const resizeImage = () => {
    if (disabled || !validImageWidth || !selectedImage || !editorRef.current?.contains(selectedImage)) return;
    selectedImage.setAttribute("width", imageWidth.trim());
    if (selectedImage.naturalWidth) selectedImage.height = Math.max(1, Math.round(Number(imageWidth) * selectedImage.naturalHeight / selectedImage.naturalWidth));
    selectedImage.style.removeProperty("width");
    selectedImage.style.height = "auto";
    sync();
  };

  const restoreSelection = () => {
    const editor = editorRef.current;
    if (!editor || disabled) return null;
    const wasFocused = document.activeElement === editor;
    editor.focus();
    const selection = window.getSelection();
    const saved = rangeRef.current;
    if (selection && !wasFocused && saved && editor.contains(saved.commonAncestorContainer)) {
      selection.removeAllRanges();
      selection.addRange(saved);
    } else if (selection && !editor.contains(selection.anchorNode)) {
      selection.selectAllChildren(editor);
      selection.collapseToEnd();
    }
    return selection;
  };

  const crossesSection = (selection: Selection | null) => documentText && Boolean(selection?.rangeCount &&
    Array.from(editorRef.current?.querySelectorAll("[data-act-break]") ?? []).some((separator) => selection.getRangeAt(0).intersectsNode(separator)));

  const runCommand = (command: string, value?: string) => {
    const selection = restoreSelection();
    if (!selection || (command !== "undo" && command !== "redo" && crossesSection(selection))) return;
    const sizingSelection = command === "fontSize" && !selection.isCollapsed;
    if (command === "unlink") selectLink(selection);
    if (command === "fontSize" && value) {
      pendingSize.current = value;
      document.execCommand(command, false, "7");
    } else {
      document.execCommand(command, false, value);
    }
    sync();
    if (sizingSelection) pendingSize.current = "";
  };

  const sizeInPoints = fontSize.trim().replace(",", ".").replace(/^\./, "0.");
  const validSize = /^\d+(?:\.\d+)?$/.test(sizeInPoints) && Number.isFinite(Number(sizeInPoints)) && Number(sizeInPoints) > 0;
  const applyFontSize = () => {
    if (validSize) runCommand("fontSize", sizeInPoints);
  };

  const selectLink = (selection: Selection) => {
    if (!selection.isCollapsed) return;
    const node = selection.anchorNode;
    const anchor = (node instanceof Element ? node : node?.parentElement)?.closest("a");
    if (anchor && editorRef.current?.contains(anchor)) {
      const range = document.createRange();
      range.selectNodeContents(anchor);
      selection.removeAllRanges();
      selection.addRange(range);
    }
  };

  const applyLink = () => {
    let url: URL;
    try {
      url = new URL(link.trim());
      const protocols = insertMode === "image" ? ["https:"] : ["https:", "http:", "mailto:"];
      if (!protocols.includes(url.protocol)) throw new Error();
    } catch {
      setLinkError(insertMode === "image" ? "Укажите HTTPS-ссылку на изображение." : "Укажите ссылку с https://, http:// или mailto:.");
      return;
    }
    const selection = restoreSelection();
    if (!selection || crossesSection(selection)) return;
    if (insertMode === "link") selectLink(selection);
    if (insertMode === "image") {
      selection.collapseToEnd();
      document.execCommand("insertImage", false, url.href);
    } else if (selection.isCollapsed) {
      const anchor = document.createElement("a");
      anchor.href = url.href;
      anchor.textContent = link.trim();
      document.execCommand("insertHTML", false, anchor.outerHTML);
    } else {
      document.execCommand("createLink", false, url.href);
    }
    sync();
    setInsertMode(null);
    setLink("");
    setLinkError("");
  };

  const toggleInsert = (mode: "link" | "image") => {
    setInsertMode(insertMode === mode ? null : mode);
    const node = window.getSelection()?.anchorNode ?? rangeRef.current?.startContainer;
    const anchor = (node instanceof Element ? node : node?.parentElement)?.closest("a");
    setLink(mode === "link" ? anchor?.getAttribute("href") ?? "" : "");
    setLinkError("");
  };

  const uploadImage = (file: File) => {
    setUploadError("");
    if (!["image/png", "image/jpeg", "image/gif"].includes(file.type) || file.size > 256 * 1024) {
      setUploadError("Выберите PNG, JPEG или GIF размером до 256 КБ.");
      return;
    }
    const reader = new FileReader();
    reader.onerror = () => setUploadError("Не удалось прочитать изображение.");
    reader.onload = () => {
      const selection = restoreSelection();
      if (!selection || crossesSection(selection) || typeof reader.result !== "string") return;
      selection.collapseToEnd();
      document.execCommand("insertImage", false, reader.result);
      sync();
    };
    reader.readAsDataURL(file);
  };

  const editTable = (action: string) => {
    const selection = restoreSelection();
    if (!selection || crossesSection(selection)) return;
    if (action === "insert") {
      document.execCommand("insertHTML", false, "<table><tbody><tr><th>Заголовок</th><th>Заголовок</th></tr><tr><td><br></td><td><br></td></tr></tbody></table><p><br></p>");
    } else {
      const node = selection.anchorNode;
      const cell = (node instanceof Element ? node : node?.parentElement)?.closest<HTMLTableCellElement>("td,th");
      const originalTable = cell?.closest("table");
      const originalRow = cell?.parentElement as HTMLTableRowElement | undefined;
      if (!originalTable || !cell || !originalRow) return;
      const table = originalTable.cloneNode(true) as HTMLTableElement;
      const row = table.rows[originalRow.rowIndex];
      if (action === "add-row") {
        const next = row.cloneNode(true) as HTMLTableRowElement;
        for (const item of next.cells) item.replaceChildren(document.createElement("br"));
        row.after(next);
      }
      if (action === "delete-row") row.remove();
      if (action === "add-column" || action === "delete-column") {
        const index = cell.cellIndex;
        for (const item of table.rows) {
          if (action === "add-column") {
            const next = document.createElement(item.cells[index]?.localName === "th" ? "th" : "td");
            next.append(document.createElement("br"));
            item.insertBefore(next, item.cells[index + 1] ?? null);
          } else item.cells[index]?.remove();
        }
      }
      const range = document.createRange();
      range.selectNode(originalTable);
      selection.removeAllRanges();
      selection.addRange(range);
      if (action === "delete-table" || !table.querySelector("td,th")) document.execCommand("delete");
      else document.execCommand("insertHTML", false, table.outerHTML);
    }
    sync();
  };

  return (
    <div className="coordination-editor-box act-mail-editor">
      <div className="coordination-editor-toolbar" role="group" aria-label="Форматирование текста">
        {renderInsertField?.((value) => runCommand("insertText", value))}
        {buttons.map(({ command, value, label, Icon }) => (
          <button key={command} type="button" disabled={disabled} title={label} aria-label={label}
            onMouseDown={(event) => event.preventDefault()} onClick={() => runCommand(command, value)}>
            <Icon size={16} aria-hidden="true" />
          </button>
        ))}
        <button type="button" disabled={disabled} title="Вставить или изменить ссылку" aria-label="Вставить или изменить ссылку" aria-expanded={insertMode === "link"}
          onClick={() => toggleInsert("link")}><Link2 size={16} aria-hidden="true" /></button>
        <button type="button" disabled={disabled} title="Вставить изображение" aria-label="Вставить изображение" aria-expanded={insertMode === "image"}
          onClick={() => toggleInsert("image")}><ImagePlus size={16} aria-hidden="true" /></button>
        <button type="button" disabled={disabled} title="Загрузить изображение с компьютера" aria-label="Загрузить изображение с компьютера"
          onClick={() => imageInputRef.current?.click()}><Upload size={16} aria-hidden="true" /></button>
        <input ref={imageInputRef} type="file" accept="image/png,image/jpeg,image/gif" hidden disabled={disabled} onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          if (file) uploadImage(file);
        }} />
        <select className="coordination-editor-select" aria-label="Стиль абзаца" disabled={disabled} value=""
          onChange={(event) => runCommand("formatBlock", event.currentTarget.value)}>
          <option value="" disabled>Стиль абзаца</option>
          <option value="p">Абзац</option>
          <option value="h1">Заголовок 1</option>
          <option value="h2">Заголовок 2</option>
          <option value="h3">Заголовок 3</option>
        </select>
        <select className="coordination-editor-select" aria-label="Таблица" disabled={disabled} value=""
          onChange={(event) => editTable(event.currentTarget.value)}>
          <option value="" disabled>Таблица</option>
          <option value="insert">Вставить таблицу</option>
          <option value="add-row">Добавить строку</option>
          <option value="delete-row">Удалить строку</option>
          <option value="add-column">Добавить столбец</option>
          <option value="delete-column">Удалить столбец</option>
          <option value="delete-table">Удалить таблицу</option>
        </select>
        <select className="coordination-editor-select" aria-label="Шрифт" disabled={disabled} defaultValue=""
          onChange={(event) => {
            runCommand("fontName", event.currentTarget.value);
            event.currentTarget.value = "";
          }}>
          <option value="" disabled>Шрифт</option>
          {fontFamilies.map((family) => <option key={family} value={family}>{family}</option>)}
        </select>
        <input className="act-mail-color" type="color" aria-label="Цвет текста" title="Цвет текста" disabled={disabled} defaultValue="#202a3b"
          onChange={(event) => runCommand("foreColor", event.currentTarget.value)} />
        <input className="act-mail-color" type="color" aria-label="Цвет выделения" title="Цвет выделения" disabled={disabled} defaultValue="#fff29d"
          onChange={(event) => runCommand("hiliteColor", event.currentTarget.value)} />
        <div className="act-mail-font-size">
          <input type="text" inputMode="decimal" aria-label="Размер текста в пунктах" placeholder="Размер, пт"
            disabled={disabled} value={fontSize} aria-invalid={Boolean(fontSize.trim()) && !validSize}
            onChange={(event) => setFontSize(event.target.value)} onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                applyFontSize();
              }
            }} />
          <button type="button" disabled={disabled || !validSize} title="Применить размер текста" aria-label="Применить размер текста"
            onClick={applyFontSize}><Check size={15} aria-hidden="true" /></button>
        </div>
      </div>
      {uploadError && <div className="portal-config-feedback portal-config-feedback-error" role="alert">{uploadError}</div>}
      {selectedImage && (
        <div className="act-mail-editor-link">
          <label className="field-label">Ширина изображения, пикс.
            <input type="text" inputMode="numeric" value={imageWidth} disabled={disabled} aria-invalid={!validImageWidth}
              onChange={(event) => setImageWidth(event.target.value)} onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  resizeImage();
                }
              }} />
          </label>
          <button type="button" className="outline-button" disabled={disabled || !validImageWidth} onClick={resizeImage}>Применить размер</button>
        </div>
      )}
      {insertMode && (
        <div className="act-mail-editor-link">
          <label className="field-label">{insertMode === "image" ? "Адрес изображения" : "Адрес ссылки"}
            <input type="text" value={link} placeholder="https://…" disabled={disabled} onChange={(event) => setLink(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  applyLink();
                }
              }} />
          </label>
          <button type="button" className="outline-button" disabled={disabled} onClick={applyLink}>Вставить</button>
          {linkError && <span role="alert">{linkError}</span>}
        </div>
      )}
      <div ref={editorRef} className="coordination-template-editor" contentEditable={!disabled} suppressContentEditableWarning
        role="textbox" aria-labelledby={labelId} aria-multiline="true" aria-readonly={disabled} tabIndex={0}
        onKeyDown={(event) => {
          if (!documentText) return;
          const selection = window.getSelection();
          if (!selection?.rangeCount) return;
          if (["Backspace", "Delete"].includes(event.key)) {
            const range = selection.getRangeAt(0);
            const separators = Array.from(event.currentTarget.querySelectorAll("[data-act-break]"));
            if (separators.some((separator) => range.intersectsNode(separator))) event.preventDefault();
          }
        }}
        onInput={sync}
        onClick={(event) => {
          const image = event.target instanceof HTMLImageElement ? event.target : null;
          setSelectedImage(image);
          if (image) setImageWidth(image.getAttribute("width") || String(image.width || image.naturalWidth || ""));
        }}
        onBlur={(event) => {
          const selection = window.getSelection();
          if (selection?.rangeCount && event.currentTarget.contains(selection.getRangeAt(0).commonAncestorContainer)) {
            rangeRef.current = selection.getRangeAt(0).cloneRange();
          }
          pendingSize.current = "";
        }}
        onPaste={(event) => {
          event.preventDefault();
          if (crossesSection(window.getSelection())) return;
          const text = event.clipboardData.getData("text/plain");
          const html = sanitizeEditorHtml(event.clipboardData.getData("text/html"));
          if (html.trim()) document.execCommand("insertHTML", false, html);
          else if (text) document.execCommand("insertText", false, text);
          sync();
        }}
        onLoadCapture={(event) => {
          const image = event.target;
          if (!(image instanceof HTMLImageElement) || !image.naturalWidth || image.hasAttribute("height")) return;
          const width = Number(image.getAttribute("width")) || Math.min(600, image.naturalWidth);
          image.setAttribute("width", String(width));
          image.setAttribute("height", String(Math.max(1, Math.min(9999, Math.round(width * image.naturalHeight / image.naturalWidth)))));
          if (!disabled) sync();
        }}
        onBeforeInput={(event) => {
          if (crossesSection(window.getSelection())) event.preventDefault();
        }}
        onCut={(event) => {
          if (crossesSection(window.getSelection())) event.preventDefault();
        }}
        onDrop={(event) => event.preventDefault()}
      />
    </div>
  );
}
