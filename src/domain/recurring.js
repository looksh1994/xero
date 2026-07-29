/**
 * recurring.js — scheduled transaction templates.
 *
 * ── QUEUE, DO NOT AUTO-POST (the chosen default) ──
 *
 * When a template falls due, the app creates a DRAFT and lists it as awaiting
 * confirmation. It does not post to the ledger by itself. The reasons matter:
 *
 *   - a real amount usually differs from the template (a utility bill is never
 *     exactly last month's), so a posted entry would often need correcting;
 *   - entries appearing without a human action can silently land inside a
 *     period you are about to lock, or a period you already reported on;
 *   - "why is there a transaction I didn't enter?" is a genuinely alarming
 *     question to have to answer about your own books.
 *
 * `autoPost` exists per template for anything genuinely fixed (a standing rent
 * payment), but defaults to false.
 *
 * ── OCCURRENCES ARE COMPUTED FROM startDate, NEVER FROM THE LAST RUN ──
 *
 * Occurrence N is always `startDate + (N × interval)` periods. Stepping
 * forward from the previous occurrence instead would let the day-of-month
 * drift: a template starting 31 January would step to 28 February, then to
 * 28 March, and never return to the 31st. Anchoring on startDate means a
 * monthly template keeps its intended day and merely clamps in short months.
 */

import { addDays, addMonths, monthsBetween } from '../utils/dates.js';
import { RECURRENCE_FREQUENCY } from '../data/schema.js';

/**
 * The date of the Nth occurrence (0-based) of a template.
 * @param {{frequency: string, interval: number, startDate: string}} template
 * @param {number} n
 * @returns {string} 'YYYY-MM-DD'
 */
export function occurrenceDate(template, n) {
  const step = Math.max(1, template.interval || 1);
  const offset = n * step;
  switch (template.frequency) {
    case RECURRENCE_FREQUENCY.DAILY:
      return addDays(template.startDate, offset);
    case RECURRENCE_FREQUENCY.WEEKLY:
      return addDays(template.startDate, offset * 7);
    case RECURRENCE_FREQUENCY.MONTHLY:
      return addMonths(template.startDate, offset);
    case RECURRENCE_FREQUENCY.YEARLY:
      return addMonths(template.startDate, offset * 12);
    default:
      throw new Error(`occurrenceDate: unknown frequency "${template.frequency}"`);
  }
}

/**
 * Every occurrence from the template's start up to and including `upTo`,
 * excluding any at or before `after`.
 *
 * `after` is normally the last date already generated, so a template that has
 * been dormant for months produces every missed occurrence rather than only
 * the most recent one — the user needs to see all of them, not silently lose
 * the gap.
 *
 * @param {{frequency: string, interval: number, startDate: string, endDate: string}} template
 * @param {string} upTo 'YYYY-MM-DD'
 * @param {string} [after] exclusive lower bound
 * @param {number} [limit=500] safety valve against a runaway daily template
 * @returns {string[]}
 */
export function occurrencesUpTo(template, upTo, after = '', limit = 500) {
  const out = [];
  const end = template.endDate && template.endDate < upTo ? template.endDate : upTo;

  for (let n = 0; n < limit; n++) {
    const date = occurrenceDate(template, n);
    if (date > end) break;
    if (!after || date > after) out.push(date);
  }
  return out;
}

/**
 * The next date this template is due on or after a given date.
 * @param {object} template
 * @param {string} onOrAfter 'YYYY-MM-DD'
 * @returns {string|null} null when the template has finished
 */
export function nextOccurrenceOnOrAfter(template, onOrAfter, limit = 2000) {
  for (let n = 0; n < limit; n++) {
    const date = occurrenceDate(template, n);
    if (template.endDate && date > template.endDate) return null;
    if (date >= onOrAfter) return date;
  }
  return null;
}

/**
 * How many occurrences a template has produced by a date. Used to show
 * "12 of 24" on templates with a fixed end.
 * @param {object} template
 * @param {string} asAt
 * @returns {{done: number, total: number|null}}
 */
export function occurrenceCount(template, asAt) {
  const done = occurrencesUpTo(template, asAt).length;
  const total = template.endDate ? occurrencesUpTo(template, template.endDate).length : null;
  return { done, total };
}

/**
 * Which templates are due, and on which dates.
 *
 * A template is due for every occurrence falling on or before `today` that has
 * not already been generated. `lastGeneratedDate` is the watermark; templates
 * that have never run start from the beginning.
 *
 * @param {import('../data/schema.js').RecurringTemplate[]} templates
 * @param {string} today 'YYYY-MM-DD'
 * @returns {{template: object, dates: string[]}[]} only templates with something due
 */
export function dueTemplates(templates, today) {
  const out = [];
  for (const template of templates) {
    if (!template.isActive) continue;
    if (template.endDate && template.endDate < template.startDate) continue;
    const dates = occurrencesUpTo(template, today, template.lastGeneratedDate || '');
    if (dates.length) out.push({ template, dates });
  }
  return out;
}

/**
 * Human-readable schedule, e.g. "Every 2 weeks" or "Monthly on the 15th".
 * @param {object} template
 * @returns {string}
 */
export function describeSchedule(template) {
  const n = Math.max(1, template.interval || 1);
  const day = Number((template.startDate || '').split('-')[2]);

  switch (template.frequency) {
    case RECURRENCE_FREQUENCY.DAILY:
      return n === 1 ? 'Every day' : `Every ${n} days`;
    case RECURRENCE_FREQUENCY.WEEKLY: {
      const weekday = weekdayName(template.startDate);
      return n === 1 ? `Every ${weekday}` : `Every ${n} weeks on ${weekday}`;
    }
    case RECURRENCE_FREQUENCY.MONTHLY: {
      const suffix = ordinal(day);
      const base = n === 1 ? 'Monthly' : `Every ${n} months`;
      // Flag the clamping behaviour rather than letting it surprise anyone.
      return day > 28
        ? `${base} on the ${suffix} (or the last day in shorter months)`
        : `${base} on the ${suffix}`;
    }
    case RECURRENCE_FREQUENCY.YEARLY:
      return n === 1 ? 'Every year' : `Every ${n} years`;
    default:
      return 'Unknown schedule';
  }
}

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** @param {string} date */
export function weekdayName(date) {
  const [y, m, d] = date.split('-').map(Number);
  return WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
}

/** @param {number} n */
export function ordinal(n) {
  if (!Number.isFinite(n)) return '';
  const rem100 = n % 100;
  if (rem100 >= 11 && rem100 <= 13) return `${n}th`;
  switch (n % 10) {
    case 1: return `${n}st`;
    case 2: return `${n}nd`;
    case 3: return `${n}rd`;
    default: return `${n}th`;
  }
}

/**
 * Build a journal from a template for a specific date.
 *
 * The stored template is opaque JSON (variable structure), so it is parsed
 * here and only here. A malformed template must not be able to produce a
 * malformed journal, so the result still goes through validateJournal /
 * prepareJournal like any other entry.
 *
 * @param {import('../data/schema.js').RecurringTemplate} template
 * @param {string} date 'YYYY-MM-DD'
 * @param {object} ctx
 * @param {string} ctx.baseCurrency
 * @param {string} ctx.userId
 * @param {string} ctx.timestamp
 * @returns {import('../data/schema.js').JournalWithLines}
 */
export function journalFromTemplate(template, date, ctx) {
  let spec;
  try {
    spec = JSON.parse(template.templateJson || '{}');
  } catch {
    throw new Error(`Template "${template.name}" contains invalid data and cannot be generated.`);
  }

  const lines = (spec.lines || []).map((line, i) => ({
    id: '',
    journalId: '',
    lineNo: i + 1,
    accountId: line.accountId || '',
    description: line.description || '',
    currency: line.currency || ctx.baseCurrency,
    amountMinor: Number(line.amountMinor) || 0,
    fxRate: Number(line.fxRate) || 1,
    baseAmountMinor: 0, // recomputed by prepareJournal
    contactId: line.contactId || '',
  }));

  return {
    id: '',
    date,
    type: template.journalType,
    // Always DRAFT here. The caller posts it only when autoPost is set, so
    // the queue-by-default behaviour cannot be bypassed by a template.
    status: 'DRAFT',
    reference: spec.reference || '',
    narration: spec.narration || template.name,
    contactId: spec.contactId || '',
    currency: spec.currency || ctx.baseCurrency,
    isOutstanding: Boolean(spec.isOutstanding),
    dueDate: '',
    sourceTemplateId: template.id,
    sourceBankLineId: '',
    reversesJournalId: '',
    createdBy: ctx.userId,
    createdAt: ctx.timestamp,
    updatedBy: ctx.userId,
    updatedAt: ctx.timestamp,
    lines,
  };
}

/**
 * Serialise a journal into a template body.
 * @param {import('../data/schema.js').JournalWithLines} journal
 * @returns {string} JSON
 */
export function templateJsonFromJournal(journal) {
  return JSON.stringify({
    narration: journal.narration,
    reference: journal.reference,
    contactId: journal.contactId,
    currency: journal.currency,
    isOutstanding: journal.isOutstanding,
    lines: (journal.lines || []).map((l) => ({
      accountId: l.accountId,
      description: l.description,
      currency: l.currency,
      amountMinor: l.amountMinor,
      fxRate: l.fxRate,
      contactId: l.contactId,
    })),
  });
}

/**
 * Validate a template before saving.
 * @param {object} template
 * @returns {string[]} problems; empty means valid
 */
export function validateTemplate(template) {
  const problems = [];
  if (!template.name || !template.name.trim()) problems.push('Give the template a name.');
  if (!template.startDate) problems.push('Choose a start date.');
  if (!Object.values(RECURRENCE_FREQUENCY).includes(template.frequency)) {
    problems.push('Choose how often it repeats.');
  }
  if (!Number.isInteger(template.interval) || template.interval < 1) {
    problems.push('The repeat interval must be a whole number of 1 or more.');
  }
  if (template.endDate && template.startDate && template.endDate < template.startDate) {
    problems.push('The end date is before the start date.');
  }

  let spec = null;
  try { spec = JSON.parse(template.templateJson || '{}'); }
  catch { problems.push('The template data is corrupt.'); }

  if (spec) {
    const lines = spec.lines || [];
    const usable = lines.filter((l) => l.accountId && l.amountMinor);
    if (usable.length < 2) problems.push('The template needs at least two lines with an account and an amount.');
    const total = usable.reduce((sum, l) => sum + (Number(l.amountMinor) || 0), 0);
    // Only meaningful for a single-currency template; multi-currency ones are
    // balanced in base currency by prepareJournal at generation time.
    const singleCurrency = new Set(usable.map((l) => l.currency)).size <= 1;
    if (singleCurrency && total !== 0) {
      problems.push('The template does not balance — debits must equal credits.');
    }
  }
  return problems;
}
