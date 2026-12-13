const dayMs = 86_400_000;
export const defaultVacationAllowance = 28;
const moscowDate = new Intl.DateTimeFormat("ru-RU", { year: "numeric", month: "2-digit", day: "2-digit", timeZone: "Europe/Moscow" });

export function countVacationDays(vacations: { startDate: Date; endDate: Date }[], yearStart: Date, yearEnd: Date) {
  const periods = vacations.map(({ startDate, endDate }) => ({
    start: Math.max(startDate.getTime(), yearStart.getTime()),
    end: Math.min(endDate.getTime(), yearEnd.getTime())
  })).filter(({ start, end }) => start <= end).sort((a, b) => a.start - b.start);

  let total = 0;
  let next = yearStart.getTime();
  for (const { start, end } of periods) {
    const firstUnused = Math.max(start, next);
    if (firstUnused > end) continue;
    total += (end - firstUnused) / dayMs + 1;
    next = end + dayMs;
  }
  return total;
}

export function vacationUsage(vacations: Parameters<typeof countVacationDays>[0], yearStart: Date, yearEnd: Date, now = new Date()) {
  const parts = moscowDate.formatToParts(now);
  const { year, month, day } = Object.fromEntries(parts.map(({ type, value }) => [type, Number(value)]));
  const todayUtc = Date.UTC(year, month - 1, day);
  const usedDays = countVacationDays(vacations, yearStart, new Date(Math.min(yearEnd.getTime(), todayUtc - dayMs)));
  const totalDays = countVacationDays(vacations, yearStart, yearEnd);
  return { usedDays, plannedDays: totalDays - usedDays };
}
