import { useEffect, useId, useState } from "react";
import { apiFetch } from "./apiClient";

export type SavedCommentTemplate = {
  type: string;
  label: string;
  workType: string;
  isCustom: boolean;
  value: string;
};

export function useSavedCommentTemplates(enabled = true) {
  const [templates, setTemplates] = useState<SavedCommentTemplate[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    setLoading(true);
    setError("");

    async function load() {
      try {
        const response = await apiFetch("/api/settings/comment-templates", { signal: controller.signal });
        const data = await response.json() as { templates?: SavedCommentTemplate[]; error?: string };
        if (!response.ok) throw new Error(data.error ?? "Не удалось загрузить шаблоны комментариев.");
        if (!data.templates) throw new Error("Сервер не вернул шаблоны комментариев.");
        if (!controller.signal.aborted) setTemplates(data.templates);
      } catch (reason) {
        if (!controller.signal.aborted) {
          setError(reason instanceof Error ? reason.message : "Не удалось загрузить шаблоны комментариев.");
        }
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }

    void load();
    return () => controller.abort();
  }, [enabled]);

  return { templates, loading, error };
}

export function SavedCommentTemplatePicker({
  templates, loading, error, selectedId, disabled, onSelect, onInsert
}: {
  templates: SavedCommentTemplate[];
  loading: boolean;
  error: string;
  selectedId: string;
  disabled: boolean;
  onSelect: (id: string) => void;
  onInsert: (text: string) => void;
}) {
  const id = useId();
  const selected = templates.find((template) => template.type === selectedId);

  return (
    <>
      <div className="saved-template-picker">
        <label className="field-label" htmlFor={id}>
          <span>Шаблон комментария</span>
          <select id={id} value={selectedId} disabled={loading || disabled} onChange={(event) => onSelect(event.target.value)}>
            <option value="">{loading ? "Загружаем шаблоны…" : "Без шаблона"}</option>
            {templates.map((template) => (
              <option key={template.type} value={template.type}>
                {template.label}{template.isCustom ? " · Другое" : ""}{template.value.trim() ? "" : " · пустой"}
              </option>
            ))}
          </select>
        </label>
        <button className="text-button" type="button" disabled={loading || disabled || !selected?.value.trim()} onClick={() => {
          if (selected) onInsert(selected.value);
        }}>
          Вставить шаблон
        </button>
      </div>
      {error && <p className="saved-template-error">{error} Можно ввести текст вручную.</p>}
    </>
  );
}
