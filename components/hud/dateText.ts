/** Date stepping for the HUD. UTC throughout, so no day is ever lost to a time zone. */

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

type Style = "month-first" | "day-first" | "iso";

interface ParsedDate {
  year: number;
  /** 0-11 */
  month: number;
  day: number;
  style: Style;
  longMonth: boolean;
}

function monthIndex(word: string): number {
  const lower = word.toLowerCase();
  if (lower === "sept") return 8;
  if (lower.length < 3) return -1;
  return MONTHS.findIndex((name) => name.toLowerCase().startsWith(lower));
}

/** Date.UTC reads years 0-99 as 19xx; ancient wars need the real thing. */
function utcDate(year: number, month: number, day: number): Date {
  const date = new Date(0);
  date.setUTCFullYear(year, month, day);
  return date;
}

function daysInMonth(year: number, month: number): number {
  return utcDate(year, month + 1, 0).getUTCDate();
}

function parseDateText(text: string): ParsedDate | null {
  const trimmed = text.trim();
  let year: number;
  let month: number;
  let day: number;
  let style: Style;
  let monthWord = "";

  const monthFirst = /^([a-z]+)\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{1,4})$/i.exec(trimmed);
  const dayFirst = /^(\d{1,2})(?:st|nd|rd|th)?\s+([a-z]+)\.?,?\s+(\d{1,4})$/i.exec(trimmed);
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (monthFirst) {
    monthWord = monthFirst[1] ?? "";
    [year, month, day] = [Number(monthFirst[3]), monthIndex(monthWord), Number(monthFirst[2])];
    style = "month-first";
  } else if (dayFirst) {
    monthWord = dayFirst[2] ?? "";
    [year, month, day] = [Number(dayFirst[3]), monthIndex(monthWord), Number(dayFirst[1])];
    style = "day-first";
  } else if (iso) {
    [year, month, day] = [Number(iso[1]), Number(iso[2]) - 1, Number(iso[3])];
    style = "iso";
  } else {
    return null;
  }

  if (month < 0 || month > 11 || day < 1 || day > daysInMonth(year, month)) return null;
  return { year, month, day, style, longMonth: monthWord.length > 4 };
}

function formatDateText(date: Date, style: Style, longMonth: boolean): string {
  const year = date.getUTCFullYear();
  const day = date.getUTCDate();
  if (style === "iso") return date.toISOString().slice(0, 10);
  const name = MONTHS[date.getUTCMonth()] ?? "";
  const month = longMonth ? name : name.slice(0, 3);
  return style === "day-first" ? `${day} ${month} ${year}` : `${month} ${day}, ${year}`;
}

/** Moves a written date by whole days or months, keeping the way it was written. */
export function shiftDateText(
  text: string,
  unit: "day" | "month",
  amount: number,
): string | null {
  const parsed = parseDateText(text);
  if (!parsed) return null;
  const { year, month, day, style, longMonth } = parsed;
  let next: Date;
  if (unit === "day") {
    next = utcDate(year, month, day + amount);
  } else {
    // Jan 31 + 1 month is the last day of February, not early March.
    const first = utcDate(year, month + amount, 1);
    const last = daysInMonth(first.getUTCFullYear(), first.getUTCMonth());
    next = utcDate(first.getUTCFullYear(), first.getUTCMonth(), Math.min(day, last));
  }
  if (next.getUTCFullYear() < 1) return null;
  return formatDateText(next, style, longMonth);
}
