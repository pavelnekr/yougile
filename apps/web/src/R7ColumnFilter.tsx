import { useEffect, useId, useRef, useState } from "react";
import { ArrowDownAZ, ArrowUpAZ, FilterX, X } from "lucide-react";
import { fold, needsValue, operators, validRule, type ColumnFilter, type FilterKind, type Rule } from "./r7TableFilters";

type Props = {
  title: string;
  values: string[];
  inferredKind: FilterKind;
  current?: ColumnFilter;
  onApply: (filter: ColumnFilter | null) => void;
  onSort: (direction: "asc" | "desc") => void;
  onClose: () => void;
};

const emptyRule = (): Rule => ({ operator: "eq", value: "" });

export function R7ColumnFilter({ title, values, inferredKind, current, onApply, onSort, onClose }: Props) {
  const heading = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const selectAll = useRef<HTMLInputElement>(null);
  const [search, setSearch] = useState("");
  const [mode, setMode] = useState(current?.mode ?? "values");
  const [excluded, setExcluded] = useState(() => new Set(current?.mode === "values" ? current.excluded : []));
  const [kind, setKind] = useState(current?.mode === "rules" ? current.kind : inferredKind);
  const [rules, setRules] = useState(current?.mode === "rules" ? current.rules : [emptyRule()]);
  const [join, setJoin] = useState(current?.mode === "rules" ? current.join : "and");
  const query = fold(search.trim());
  const matching = values.filter((value) => fold(value || "(Пустые)").includes(query));
  const selected = matching.filter((value) => !excluded.has(fold(value))).length;
  const canApply = mode === "values" || rules.every((rule) => validRule(kind, rule));

  useEffect(() => {
    dialog.current?.showModal();
  }, []);

  useEffect(() => {
    if (selectAll.current) selectAll.current.indeterminate = selected > 0 && selected < matching.length;
  }, [selected, matching.length, mode]);

  function toggle(valuesToUpdate: string[], checked: boolean) {
    setExcluded((previous) => {
      const next = new Set(previous);
      for (const value of valuesToUpdate) {
        if (checked) next.delete(fold(value));
        else next.add(fold(value));
      }
      return next;
    });
  }

  function updateRule(index: number, patch: Partial<Rule>) {
    setRules((previous) => previous.map((rule, position) => position === index ? { ...rule, ...patch } : rule));
  }

  return (
    <dialog ref={dialog} className="r7-filter-dialog" aria-labelledby={heading} onClose={onClose} onClick={(event) => {
      if (event.target === event.currentTarget) dialog.current?.close();
    }}>
      <form className="r7-filter-form" onSubmit={(event) => {
        event.preventDefault();
        if (!canApply) return;
        dialog.current?.close();
        onApply(mode === "rules" ? { mode, kind, rules, join } : excluded.size ? { mode, excluded } : null);
      }}>
        <div className="r7-filter-heading">
          <h2 id={heading}>{title}</h2>
          <button className="icon-button" type="button" aria-label="Закрыть фильтр" onClick={() => dialog.current?.close()}><X size={17} /></button>
        </div>
        <div className="r7-filter-actions">
          <button className="outline-button" type="button" onClick={() => { dialog.current?.close(); onSort("asc"); }}><ArrowDownAZ size={15} /> По возрастанию</button>
          <button className="outline-button" type="button" onClick={() => { dialog.current?.close(); onSort("desc"); }}><ArrowUpAZ size={15} /> По убыванию</button>
          {current && <button className="text-button" type="button" onClick={() => { dialog.current?.close(); onApply(null); }}><FilterX size={15} /> Снять фильтр</button>}
        </div>
        <label className="field-label">
          <span>Фильтрация</span>
          <select value={mode} onChange={(event) => setMode(event.target.value === "rules" ? "rules" : "values")}>
            <option value="values">По значениям</option>
            <option value="rules">По условиям</option>
          </select>
        </label>
        {mode === "values" ? (
          <>
            <label className="field-label">
              <span>Поиск по значениям</span>
              <input type="search" value={search} onChange={(event) => setSearch(event.target.value)} />
            </label>
            <label className="r7-filter-option">
              <input ref={selectAll} type="checkbox" disabled={!matching.length}
                checked={matching.length > 0 && selected === matching.length}
                onChange={(event) => toggle(matching, event.target.checked)} />
              {query ? "Выбрать найденные" : "Выбрать все"}
            </label>
            <div className="r7-filter-values" role="group" aria-label="Значения столбца">
              {matching.map((value) => (
                <label className="r7-filter-option" key={fold(value)}>
                  <input type="checkbox" checked={!excluded.has(fold(value))} onChange={(event) => toggle([value], event.target.checked)} />
                  <span>{value || "(Пустые)"}</span>
                </label>
              ))}
              {!matching.length && <p className="sites-message">Значения не найдены.</p>}
            </div>
          </>
        ) : (
          <>
            <label className="field-label">
              <span>Тип данных</span>
              <select value={kind} onChange={(event) => {
                setKind(event.target.value as FilterKind);
                setRules([emptyRule()]);
              }}>
                <option value="text">Текст</option>
                <option value="number">Числа</option>
                <option value="date">Даты</option>
              </select>
            </label>
            {rules.map((rule, index) => (
              <div className="r7-filter-rule" key={index}>
                {index === 1 && (
                  <label className="field-label">
                    <span>Объединить условия</span>
                    <select value={join} onChange={(event) => setJoin(event.target.value === "or" ? "or" : "and")}>
                      <option value="and">И</option><option value="or">Или</option>
                    </select>
                  </label>
                )}
                <label className="field-label">
                  <span>Условие {index + 1}</span>
                  <select value={rule.operator} onChange={(event) => updateRule(index, { operator: event.target.value })}>
                    {operators[kind].map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                  </select>
                </label>
                {needsValue(rule.operator) && (
                  <label className="field-label">
                    <span>Значение {index + 1}</span>
                    <input type={kind === "date" ? "date" : "text"} inputMode={kind === "number" ? "decimal" : undefined}
                      value={rule.value} onChange={(event) => updateRule(index, { value: event.target.value })} />
                  </label>
                )}
              </div>
            ))}
            <button className="text-button" type="button" onClick={() => setRules((previous) => previous.length === 1 ? [...previous, emptyRule()] : previous.slice(0, 1))}>
              {rules.length === 1 ? "Добавить условие" : "Убрать второе условие"}
            </button>
          </>
        )}
        <div className="r7-filter-actions">
          <button className="btn-primary" type="submit" disabled={!canApply}>Применить</button>
          <button className="text-button" type="button" onClick={() => dialog.current?.close()}>Отмена</button>
        </div>
      </form>
    </dialog>
  );
}
