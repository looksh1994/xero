/**
 * dates.js — calendar arithmetic on 'YYYY-MM-DD' strings.
 *
 * Dates are handled as STRINGS, not Date objects, throughout the app. An
 * accounting date is a calendar date, not an instant in time: a transaction
 * dated the 31st must stay the 31st regardless of the reader's timezone.
 * Converting through Date and back is how a transaction silently becomes
 * yesterday's for anyone east of Greenwich.
 *
 * String comparison on 'YYYY-MM-DD' is also chronological comparison, which is
 * why every date filter in the codebase is a plain `<=`.
 */

const pad = (n) => String(n).padStart(2, '0');

/** Today, in LOCAL time. @returns {string} */
export function today() {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/**
 * @param {number} year
 * @param {number} month 1–12
 * @param {number} day
 * @returns {string}
 */
export function iso(year, month, day) {
  return `${year}-${pad(month)}-${pad(day)}`;
}

/** @param {string} date @returns {{year: number, month: number, day: number}} */
export function parts(date) {
  const [year, month, day] = date.split('-').map(Number);
  return { year, month, day };
}

/** Days in a month. @param {number} year @param {number} month 1–12 */
export function daysInMonth(year, month) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** First day of the month containing `date`. @param {string} date */
export function startOfMonth(date) {
  const { year, month } = parts(date);
  return iso(year, month, 1);
}

/** Last day of the month containing `date`. @param {string} date */
export function endOfMonth(date) {
  const { year, month } = parts(date);
  return iso(year, month, daysInMonth(year, month));
}

/**
 * Shift by whole months, clamping the day to the target month's length so
 * 31 January minus one month is 31 December, and 31 March plus one month is
 * 30 April rather than rolling into May.
 * @param {string} date
 * @param {number} months
 */
export function addMonths(date, months) {
  const { year, month, day } = parts(date);
  const total = (year * 12) + (month - 1) + months;
  const newYear = Math.floor(total / 12);
  const newMonth = (total % 12) + 1;
  return iso(newYear, newMonth, Math.min(day, daysInMonth(newYear, newMonth)));
}

/** @param {string} date @param {number} days */
export function addDays(date, days) {
  const { year, month, day } = parts(date);
  const d = new Date(Date.UTC(year, month - 1, day + days));
  return iso(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
}

/**
 * The financial year containing `date`, given the month it starts in.
 * @param {string} date
 * @param {number} startMonth 1–12
 * @returns {{from: string, to: string}}
 */
export function financialYear(date, startMonth = 1) {
  const { year, month } = parts(date);
  // Before the start month, we are still in the FY that began last calendar year.
  const startYear = month >= startMonth ? year : year - 1;
  const from = iso(startYear, startMonth, 1);
  return { from, to: addDays(addMonths(from, 12), -1) };
}

/**
 * The quarter containing `date`, aligned to the financial year start.
 * @param {string} date
 * @param {number} startMonth 1–12
 * @returns {{from: string, to: string}}
 */
export function financialQuarter(date, startMonth = 1) {
  const { from: fyStart } = financialYear(date, startMonth);
  const monthsIn = monthsBetween(fyStart, date);
  const quarterIndex = Math.floor(monthsIn / 3);
  const from = addMonths(fyStart, quarterIndex * 3);
  return { from, to: addDays(addMonths(from, 3), -1) };
}

/** Whole months from `a` to `b`. @param {string} a @param {string} b */
export function monthsBetween(a, b) {
  const pa = parts(a);
  const pb = parts(b);
  return (pb.year - pa.year) * 12 + (pb.month - pa.month);
}

/**
 * 'YYYY-MM' buckets covering a range, chronological.
 * @param {string} from
 * @param {string} to
 * @returns {string[]}
 */
export function monthsInRange(from, to) {
  const out = [];
  let cursor = startOfMonth(from);
  while (cursor <= to) {
    out.push(cursor.slice(0, 7));
    cursor = addMonths(cursor, 1);
  }
  return out;
}

/**
 * The quick date-range presets offered on every report.
 * @param {string} todayDate
 * @param {number} fyStartMonth
 * @returns {{key: string, label: string, from: string, to: string}[]}
 */
export function datePresets(todayDate, fyStartMonth = 1) {
  const fy = financialYear(todayDate, fyStartMonth);
  const prevFy = financialYear(addDays(fy.from, -1), fyStartMonth);
  const q = financialQuarter(todayDate, fyStartMonth);
  const lastMonthEnd = addDays(startOfMonth(todayDate), -1);

  return [
    { key: 'this-month', label: 'This month', from: startOfMonth(todayDate), to: endOfMonth(todayDate) },
    { key: 'last-month', label: 'Last month', from: startOfMonth(lastMonthEnd), to: lastMonthEnd },
    { key: 'this-quarter', label: 'This quarter', from: q.from, to: q.to },
    { key: 'this-year', label: 'This financial year', from: fy.from, to: fy.to },
    { key: 'last-year', label: 'Last financial year', from: prevFy.from, to: prevFy.to },
    { key: 'ytd', label: 'Year to date', from: fy.from, to: todayDate },
  ];
}

/**
 * Human-readable range, e.g. "1 Mar – 31 Mar 2026".
 * @param {string} from
 * @param {string} to
 */
export function formatRange(from, to) {
  if (!from) return `Up to ${formatDate(to)}`;
  const a = parts(from);
  const b = parts(to);
  if (a.year === b.year) {
    return `${a.day} ${MONTH_SHORT[a.month - 1]} – ${b.day} ${MONTH_SHORT[b.month - 1]} ${b.year}`;
  }
  return `${formatDate(from)} – ${formatDate(to)}`;
}

/** @param {string} date */
export function formatDate(date) {
  if (!date) return '';
  const { year, month, day } = parts(date);
  return `${day} ${MONTH_SHORT[month - 1]} ${year}`;
}

/** @param {string} month 'YYYY-MM' */
export function formatMonth(month) {
  const [year, m] = month.split('-').map(Number);
  return `${MONTH_SHORT[m - 1]} ${String(year).slice(2)}`;
}

export const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
