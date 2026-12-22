import ExcelJS from "exceljs";
import { calendarDateDetails, compareServices, federalCalendarLabels, monthNames, statuses, type CalendarSchedule, type DayStatus } from "./productionCalendar";

const statusColors: Record<DayStatus, string> = {
  work: "FFDBE9FD",
  vacation: "FFD7F0E3",
  sick_leave: "FFFFE0DF",
  business_trip: "FFEEE3FB",
  training_or_onboarding: "FFF8ECD4"
};

const dayColors = {
  holiday: { header: "FF8A2442", cell: "FFFFF0F3" },
  day_off: { header: "FF744A13", cell: "FFFFF7E6" },
  working_weekend: { header: "FF1C6357", cell: "FFEAF7F3" },
  weekend: { header: "FF495C76", cell: "FFF0F3F8" },
  weekday: null
};

export function buildProductionCalendarWorkbook(year: number, schedule: CalendarSchedule) {
  const workbook = new ExcelJS.Workbook();
  const dayKey = (id: string, date: string, service: string, shift: number | null) => JSON.stringify([id, date, service, shift]);
  const marks = new Map(schedule.days.map((day) => [dayKey(day.engineerId, day.date, day.service, day.shift), day.status]));
  const exceptions = new Map(schedule.calendarDays?.map((day) => [day.date, day]));

  for (const [month, name] of monthNames.entries()) {
    const dates = Array.from({ length: new Date(Date.UTC(year, month + 1, 0)).getUTCDate() }, (_, index) => new Date(Date.UTC(year, month, index + 1)));
    const dayDetails = dates.map((date) => calendarDateDetails(date, exceptions));
    const sheet = workbook.addWorksheet(`${name[0].toUpperCase()}${name.slice(1)} ${year}`, {
      views: [{ state: "frozen", xSplit: 3, ySplit: 1 }]
    });
    sheet.columns = [
      { header: "Инженер", width: 32 }, { header: "Служба", width: 34 }, { header: "Смена", width: 9 },
      ...dates.map((date) => ({ header: String(date.getUTCDate()), width: 5 }))
    ];
    const header = sheet.getRow(1);
    header.height = 22;
    header.font = { bold: true, color: { argb: "FFFFFFFF" } };
    header.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF263C59" } };
    for (const column of sheet.columns.slice(2)) column.alignment = { horizontal: "center", vertical: "middle" };
    dayDetails.forEach(({ kind, label }, index) => {
      const color = dayColors[kind]?.header;
      if (!color) return;
      const cell = header.getCell(index + 4);
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: color } };
      if (label) cell.note = label;
    });

    const engineers = schedule.roster.filter((entry) => entry.monthStart === dayDetails[0].key);
    engineers.sort((a, b) => compareServices(a.service, b.service) || (a.shift ?? 0) - (b.shift ?? 0) || a.position - b.position);
    for (const engineer of engineers) {
      const row = sheet.addRow([engineer.name, engineer.service, engineer.shift]);
      dayDetails.forEach(({ key, kind }, index) => {
        const cell = row.getCell(index + 4);
        const status = marks.get(dayKey(engineer.id, key, engineer.service, engineer.shift));
        const color = status ? statusColors[status] : dayColors[kind]?.cell;
        if (status) cell.value = statuses[status].mark;
        if (color) cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: color } };
      });
    }

    if (!engineers.length) sheet.addRow(["Состав смен не задан"]);
    sheet.addRow([]);
    const legend = sheet.addRow([Object.values(statuses).map(({ mark, label }) => `${mark} — ${label}`).join("   ·   ")]);
    sheet.mergeCells(legend.number, 1, legend.number, dates.length + 3);
    legend.font = { color: { argb: "FF475569" } };
    if (exceptions.size) {
      const kinds = Object.keys(federalCalendarLabels) as (keyof typeof federalCalendarLabels)[];
      const calendarLegend = sheet.addRow(kinds.map((kind) => federalCalendarLabels[kind]));
      kinds.forEach((kind, index) => {
        const cell = calendarLegend.getCell(index + 1);
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: dayColors[kind].header } };
        cell.font = { color: { argb: "FFFFFFFF" } };
      });
      sheet.mergeCells(calendarLegend.number, 3, calendarLegend.number, 9);
    }
  }
  return workbook;
}
