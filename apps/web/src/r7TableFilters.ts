export type WorkRow = { number: number; cells: string[] };
export type FilterKind = "text" | "number" | "date";
export type Rule = { operator: string; value: string };
export type ColumnFilter =
  | { mode: "values"; excluded: Set<string> }
  | { mode: "rules"; kind: FilterKind; rules: Rule[]; join: "and" | "or" };
export type TableSort = { column: number; direction: "asc" | "desc" };

export const collator = new Intl.Collator("ru", { numeric: true, sensitivity: "base" });
export const fold = (value: string) => value.toLocaleLowerCase("ru");
export const cellAt = (row: WorkRow, column: number) => row.cells[column] ?? "";

export const operators = {
  text: [
    ["eq", "Равно"], ["ne", "Не равно"], ["contains", "Содержит"],
    ["excludes", "Не содержит"], ["starts", "Начинается с"], ["ends", "Заканчивается на"],
    ["gt", "После по алфавиту"], ["lt", "До по алфавиту"]
  ],
  number: [
    ["eq", "Равно"], ["ne", "Не равно"], ["gt", "Больше"], ["gte", "Больше или равно"],
    ["lt", "Меньше"], ["lte", "Меньше или равно"], ["top", "Первые N по величине"],
    ["bottom", "Последние N по величине"], ["above-average", "Выше среднего"], ["below-average", "Ниже среднего"]
  ],
  date: [
    ["eq", "В дату"], ["ne", "Кроме даты"], ["gt", "После"], ["gte", "В дату или после"],
    ["lt", "До"], ["lte", "В дату или до"], ["today", "Сегодня"],
    ["yesterday", "Вчера"], ["tomorrow", "Завтра"]
  ]
} as const;

export const needsValue = (operator: string) => !["today", "yesterday", "tomorrow", "above-average", "below-average"].includes(operator);

function timestamp(value: string) {
  const iso = /^(\d{4})-(\d{2})-(\d{2})(?:[T ].*)?$/.exec(value.trim());
  const local = /^(\d{1,2})[./](\d{1,2})[./](\d{4})(?: \d{2}:\d{2}(?::\d{2})?)?$/.exec(value.trim());
  if (!iso && !local) return null;
  const [year, month, day] = iso ? iso.slice(1, 4) : local!.slice(1, 4).reverse();
  const date = new Date(0);
  date.setUTCFullYear(Number(year), Number(month) - 1, Number(day));
  return date.getUTCMonth() === Number(month) - 1 && date.getUTCDate() === Number(day) ? date.getTime() : null;
}

function numeric(value: string) {
  const normalized = value.trim().replace(/[ \u00a0\u202f]/g, "").replace(",", ".");
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?%?$/i.test(normalized)) return null;
  const number = Number.parseFloat(normalized);
  return Number.isFinite(number) ? number / (normalized.endsWith("%") ? 100 : 1) : null;
}

export function inferKind(values: string[]): FilterKind {
  const filled = values.filter(Boolean);
  if (!filled.length) return "text";
  if (filled.every((value) => timestamp(value) !== null)) return "date";
  if (filled.every((value) => numeric(value) !== null && !/^0\d/.test(value))) return "number";
  return "text";
}

export function validRule(kind: FilterKind, rule: Rule) {
  if (!needsValue(rule.operator)) return true;
  if (rule.operator === "top" || rule.operator === "bottom") return /^\d+$/.test(rule.value.trim()) && Number(rule.value) > 0;
  if (kind === "number") return numeric(rule.value) !== null;
  if (kind === "date") return timestamp(rule.value) !== null;
  return Boolean(rule.value.trim());
}

function compare(value: string, target: string, kind: FilterKind) {
  if (kind === "text") return collator.compare(value, target);
  const parse = kind === "date" ? timestamp : numeric;
  const a = parse(value);
  const b = parse(target);
  return a === null || b === null ? null : a - b;
}

function matchesRule(value: string, kind: FilterKind, { operator, value: target }: Rule, today: number) {
  if (operator === "contains") return fold(value).includes(fold(target));
  if (operator === "excludes") return !fold(value).includes(fold(target));
  if (operator === "starts") return fold(value).startsWith(fold(target));
  if (operator === "ends") return fold(value).endsWith(fold(target));
  if (kind === "text" && (operator === "eq" || operator === "ne")) {
    return (fold(value) === fold(target)) === (operator === "eq");
  }
  if (!needsValue(operator)) {
    const offset = operator === "yesterday" ? -1 : operator === "tomorrow" ? 1 : 0;
    return timestamp(value) === today + offset * 86_400_000;
  }
  const order = compare(value, target, kind);
  if (order === null) return false;
  if (operator === "eq") return order === 0;
  if (operator === "ne") return order !== 0;
  if (operator === "gt") return order > 0;
  if (operator === "gte") return order >= 0;
  if (operator === "lt") return order < 0;
  return order <= 0;
}

function prepareRules(rows: WorkRow[], column: number, rules: Rule[]) {
  const statistical = rules.some(({ operator }) => ["top", "bottom", "above-average", "below-average"].includes(operator));
  if (!statistical) return rules;
  const numbers = rows.flatMap((row) => {
    const number = numeric(cellAt(row, column));
    return number === null ? [] : [number];
  }).sort((a, b) => a - b);
  const average = numbers.reduce((sum, number) => sum + number, 0) / numbers.length;
  return rules.map((rule) => {
    const count = Math.min(Number(rule.value), numbers.length);
    if (rule.operator === "top") return { operator: "gte", value: String(numbers[numbers.length - count]) };
    if (rule.operator === "bottom") return { operator: "lte", value: String(numbers[count - 1]) };
    if (rule.operator === "above-average") return { operator: "gt", value: String(average) };
    if (rule.operator === "below-average") return { operator: "lt", value: String(average) };
    return rule;
  });
}

export function filterRows(rows: WorkRow[], filters: Map<number, ColumnFilter>, skip?: number) {
  const active = [...filters].filter(([column]) => column !== skip).map(([column, filter]) => ({
    column,
    filter: filter.mode === "rules" && filter.kind === "number"
      ? { ...filter, rules: prepareRules(rows, column, filter.rules) }
      : filter
  }));
  if (!active.length) return rows;
  const now = new Date();
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  return rows.filter((row) => active.every(({ column, filter }) => {
    const value = cellAt(row, column);
    if (filter.mode === "values") return !filter.excluded.has(fold(value));
    const match = (rule: Rule) => matchesRule(value, filter.kind, rule, today);
    return filter.join === "and" ? filter.rules.every(match) : filter.rules.some(match);
  }));
}

export function sortRows(rows: WorkRow[], sort: TableSort | null, kind: FilterKind) {
  if (!sort) return rows;
  return [...rows].sort((left, right) => {
    const a = cellAt(left, sort.column);
    const b = cellAt(right, sort.column);
    if (!a || !b) return Number(!a) - Number(!b);
    const order = compare(a, b, kind) ?? collator.compare(a, b);
    return sort.direction === "asc" ? order : -order;
  });
}

export function distinctValues(rows: WorkRow[], column: number) {
  return [...new Map(rows.map((row) => {
    const value = cellAt(row, column);
    return [fold(value), value] as const;
  })).values()].sort((a, b) => Number(!a) - Number(!b) || collator.compare(a, b));
}
