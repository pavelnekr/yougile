export const statuses = {
  work: { label: "Работа", mark: "Р" },
  vacation: { label: "Отпуск", mark: "От" },
  sick_leave: { label: "Больничный", mark: "Б" },
  business_trip: { label: "Командировка", mark: "К" },
  training_or_onboarding: { label: "Обучение или оформление", mark: "О" }
};

export type DayStatus = keyof typeof statuses;
type Assignment = { service: string; shift: number | null };
export type RosterEntry = Assignment & { id: string; name: string; monthStart: string; position: number; color: string | null };
export const federalCalendarLabels = {
  holiday: "Праздник",
  day_off: "Перенесённый выходной",
  working_weekend: "Рабочий день по переносу"
};

type CalendarException = { date: string; kind: keyof typeof federalCalendarLabels; label: string };
export type CalendarSchedule = {
  roster: RosterEntry[];
  days: (Assignment & { engineerId: string; date: string; status: DayStatus })[];
  calendarDays?: CalendarException[] | null;
};

const monthLabel = new Intl.DateTimeFormat("ru-RU", { month: "long", timeZone: "UTC" });
export const monthNames = Array.from({ length: 12 }, (_, month) => monthLabel.format(Date.UTC(2000, month, 1)));

export function calendarDateDetails(date: Date, exceptions: ReadonlyMap<string, CalendarException>): {
  key: string;
  kind: CalendarException["kind"] | "weekend" | "weekday";
  label: string | undefined;
} {
  const key = date.toISOString().slice(0, 10);
  const exception = exceptions.get(key);
  const ordinaryKind = date.getUTCDay() === 0 || date.getUTCDay() === 6 ? "weekend" : "weekday";
  return { key, kind: exception?.kind ?? ordinaryKind, label: exception?.label };
}

const scheduleCollator = new Intl.Collator("ru-RU", { numeric: true });
const serviceOrder = ["Дежурная служба 1/3 (L1)", "Дежурная смена 1/3 (L2)", "Дневная смена 5/2"];

export function compareServices(a: string, b: string) {
  const indexA = serviceOrder.indexOf(a);
  const indexB = serviceOrder.indexOf(b);
  return (indexA < 0 ? serviceOrder.length : indexA) -
    (indexB < 0 ? serviceOrder.length : indexB) || scheduleCollator.compare(a, b);
}
