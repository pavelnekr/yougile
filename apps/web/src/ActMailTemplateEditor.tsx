import { useLayoutEffect, useRef, useState } from "react";
import { Bold, Check, ImagePlus, Italic, Link2, List, ListOrdered, Upload } from "lucide-react";
import { insertLetterLineBreak } from "./coordinationEditor";

const buttons = [
  { command: "bold", label: "Полужирный", Icon: Bold },
  { command: "italic", label: "Курсив", Icon: Italic },
  { command: "insertUnorderedList", label: "Маркированный список", Icon: List },
  { command: "insertOrderedList", label: "Нумерованный список", Icon: ListOrdered }
];
const fontFamilies = ["Arial", "Segoe UI", "Verdana", "Georgia", "Times New Roman", "Courier New"];

export function actMailTemplateHtml(value: string, format: "text" | "html") {
  if (format === "html") return value;
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\r?\n/g, "<br>");
}

export default function ActMailTemplateEditor({ initialHtml, disabled, onChange }: {
  initialHtml: string;
  disabled: boolean;
  onChange: (html: string) => void;
}) {
  const editorRef = useRef<HTMLDivElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const source = useRef(initialHtml);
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
    if (editorRef.current) editorRef.current.innerHTML = source.current;
  }, []);

  const sync = () => {
    const editor = editorRef.current;
    if (!editor) return;
    if (selectedImage && !editor.contains(selectedImage)) setSelectedImage(null);
    if (pendingSize.current) {
      for (const font of editor.querySelectorAll<HTMLElement>('font[size="7"]')) {
        font.style.fontSize = `${pendingSize.current}pt`;
        font.removeAttribute("size");
      }
    }
    onChange(editor.textContent?.trim() || editor.querySelector("img") ? editor.innerHTML : "");
  };

  const validImageWidth = /^[1-9]\d{0,3}$/.test(imageWidth.trim());
  const resizeImage = () => {
    if (disabled || !validImageWidth || !selectedImage || !editorRef.current?.contains(selectedImage)) return;
    selectedImage.setAttribute("width", imageWidth.trim());
    selectedImage.removeAttribute("height");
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

  const runCommand = (command: string, value?: string) => {
    const selection = restoreSelection();
    if (!selection) return;
    const sizingSelection = command === "fontSize" && !selection.isCollapsed;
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
    if (!selection) return;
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
    setLink("");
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
      if (!selection || typeof reader.result !== "string") return;
      selection.collapseToEnd();
      document.execCommand("insertImage", false, reader.result);
      sync();
    };
    reader.readAsDataURL(file);
  };

  return (
    <div className="coordination-editor-box act-mail-editor">
      <div className="coordination-editor-toolbar" role="group" aria-label="Форматирование текста">
        {buttons.map(({ command, label, Icon }) => (
          <button key={command} type="button" disabled={disabled} title={label} aria-label={label}
            onMouseDown={(event) => event.preventDefault()} onClick={() => runCommand(command)}>
            <Icon size={16} aria-hidden="true" />
          </button>
        ))}
        <button type="button" disabled={disabled} title="Вставить ссылку" aria-label="Вставить ссылку" aria-expanded={insertMode === "link"}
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
        role="textbox" aria-labelledby="act-employee-mail-template" aria-multiline="true" aria-readonly={disabled} tabIndex={0}
        onKeyDown={insertLetterLineBreak} onInput={sync}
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
          const text = event.clipboardData.getData("text/plain");
          if (text) document.execCommand("insertText", false, text);
        }}
        onDrop={(event) => event.preventDefault()}
      />
    </div>
  );
}
