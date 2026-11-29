/** Local calendar days, the same way the server counts them (YYYY-MM-DD, local time). */

export function localDay(time = new Date()): string {
  return `${time.getFullYear()}-${String(time.getMonth() + 1).padStart(2, "0")}-${String(time.getDate()).padStart(2, "0")}`;
}

/** Local midnight at the start of a YYYY-MM-DD day, in ms; `plus` days later. */
export function dayStartMs(day: string, plus = 0): number {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  return new Date(y, m - 1, d + plus).getTime();
}

export function addLocalDays(n: number, from = new Date()): string {
  const d = new Date(from.getFullYear(), from.getMonth(), from.getDate() + n);
  return localDay(d);
}

/** Whole days from today to a YYYY-MM-DD day (0 on the day). */
export function daysUntil(day: string): number {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  const t = new Date();
  return Math.round((new Date(y, m - 1, d).getTime() - new Date(t.getFullYear(), t.getMonth(), t.getDate()).getTime()) / 86_400_000);
}

/** Latest date a goal can aim for: three years out (the server checks the same). */
export const latestGoalDay = () => addLocalDays(3 * 365);

/** A suggested date from the plan's size: about two ideas a day, at least three days out. */
export const suggestedGoalDay = (left: number) => addLocalDays(Math.max(3, Math.ceil(left / 2)));

/** "Fri, Dec 5", with the year when it isn't this year. */
export const longDay = (day: string) => {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric", year: y === new Date().getFullYear() ? undefined : "numeric" });
};

/** "Dec 9", with the year when it isn't this year ("Dec 9, 2028"). */
export const shortDay = (day: string) => {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { month: "short", day: "numeric", year: y === new Date().getFullYear() ? undefined : "numeric" });
};
