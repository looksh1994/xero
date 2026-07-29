/**
 * recurring.test.js — schedule arithmetic.
 *
 * The subtle property here: occurrences are computed from startDate, never by
 * stepping from the previous occurrence. Otherwise a monthly template starting
 * 31 January drifts to the 28th and never recovers.
 */

import { describe, it, expect } from './harness.js';
import {
  occurrenceDate, occurrencesUpTo, nextOccurrenceOnOrAfter, occurrenceCount,
  dueTemplates, describeSchedule, ordinal, validateTemplate,
  journalFromTemplate, templateJsonFromJournal,
} from '../domain/recurring.js';

const tpl = (over = {}) => ({
  id: 't1', name: 'Rent', journalType: 'SPEND',
  templateJson: JSON.stringify({
    narration: 'Monthly rent',
    lines: [
      { accountId: 'rent', amountMinor: 1200000, currency: 'HKD', fxRate: 1 },
      { accountId: 'bank', amountMinor: -1200000, currency: 'HKD', fxRate: 1 },
    ],
  }),
  frequency: 'MONTHLY', interval: 1,
  startDate: '2026-01-15', endDate: '',
  nextRunDate: '', lastGeneratedDate: '',
  autoPost: false, isActive: true, createdAt: '',
  ...over,
});

/* ------------------------------------------------------------------ */

describe('recurring — occurrence dates', () => {
  it('counts daily intervals', () => {
    const t = tpl({ frequency: 'DAILY', interval: 1, startDate: '2026-01-01' });
    expect(occurrenceDate(t, 0)).toBe('2026-01-01');
    expect(occurrenceDate(t, 3)).toBe('2026-01-04');
  });

  it('counts multi-day intervals', () => {
    const t = tpl({ frequency: 'DAILY', interval: 10, startDate: '2026-01-01' });
    expect(occurrenceDate(t, 2)).toBe('2026-01-21');
  });

  it('counts weekly intervals', () => {
    const t = tpl({ frequency: 'WEEKLY', interval: 1, startDate: '2026-01-05' });
    expect(occurrenceDate(t, 1)).toBe('2026-01-12');
    expect(occurrenceDate(t, 4)).toBe('2026-02-02');
  });

  it('counts fortnightly intervals', () => {
    const t = tpl({ frequency: 'WEEKLY', interval: 2, startDate: '2026-01-05' });
    expect(occurrenceDate(t, 1)).toBe('2026-01-19');
  });

  it('counts monthly intervals', () => {
    const t = tpl({ startDate: '2026-01-15' });
    expect(occurrenceDate(t, 1)).toBe('2026-02-15');
    expect(occurrenceDate(t, 11)).toBe('2026-12-15');
    expect(occurrenceDate(t, 12)).toBe('2027-01-15');
  });

  it('counts quarterly intervals', () => {
    const t = tpl({ interval: 3, startDate: '2026-01-31' });
    expect(occurrenceDate(t, 1)).toBe('2026-04-30');
  });

  it('counts yearly intervals', () => {
    const t = tpl({ frequency: 'YEARLY', interval: 1, startDate: '2026-03-01' });
    expect(occurrenceDate(t, 2)).toBe('2028-03-01');
  });
});

describe('recurring — month-end anchoring', () => {
  // The property that stepping-from-last-occurrence would break.
  const t = tpl({ startDate: '2026-01-31' });

  it('clamps into a short month', () => {
    expect(occurrenceDate(t, 1)).toBe('2026-02-28');
    expect(occurrenceDate(t, 3)).toBe('2026-04-30');
  });

  it('RETURNS to the 31st in months that have one', () => {
    // This is the whole point. Stepping from 28 February would give 28 March
    // and the template would never see the 31st again.
    expect(occurrenceDate(t, 2)).toBe('2026-03-31');
    expect(occurrenceDate(t, 4)).toBe('2026-05-31');
  });

  it('handles February in a leap year', () => {
    const leap = tpl({ startDate: '2024-01-31' });
    expect(occurrenceDate(leap, 1)).toBe('2024-02-29');
  });

  it('handles a 29 February start rolling through non-leap years', () => {
    const t29 = tpl({ frequency: 'YEARLY', startDate: '2024-02-29' });
    expect(occurrenceDate(t29, 1)).toBe('2025-02-28');
    // And recovers on the next leap year.
    expect(occurrenceDate(t29, 4)).toBe('2028-02-29');
  });
});

describe('recurring — occurrences in a window', () => {
  it('lists every occurrence up to a date', () => {
    const t = tpl({ startDate: '2026-01-15' });
    expect(occurrencesUpTo(t, '2026-04-01')).toEqual(['2026-01-15', '2026-02-15', '2026-03-15']);
  });

  it('includes an occurrence falling exactly on the end date', () => {
    const t = tpl({ startDate: '2026-01-15' });
    expect(occurrencesUpTo(t, '2026-03-15')).toContain('2026-03-15');
  });

  it('stops at the template end date', () => {
    const t = tpl({ startDate: '2026-01-15', endDate: '2026-02-28' });
    expect(occurrencesUpTo(t, '2026-12-31')).toEqual(['2026-01-15', '2026-02-15']);
  });

  it('excludes anything at or before the watermark', () => {
    const t = tpl({ startDate: '2026-01-15' });
    expect(occurrencesUpTo(t, '2026-04-01', '2026-02-15')).toEqual(['2026-03-15']);
  });

  it('catches up every missed occurrence after a dormant period', () => {
    // A template untouched for six months must surface all six, not just one.
    const t = tpl({ startDate: '2026-01-15' });
    expect(occurrencesUpTo(t, '2026-06-20', '2026-01-15').length).toBe(5);
  });

  it('respects the safety limit on a runaway daily template', () => {
    const t = tpl({ frequency: 'DAILY', interval: 1, startDate: '2000-01-01' });
    expect(occurrencesUpTo(t, '2030-01-01', '', 50).length).toBe(50);
  });
});

describe('recurring — next occurrence', () => {
  it('finds the next date on or after a given day', () => {
    const t = tpl({ startDate: '2026-01-15' });
    expect(nextOccurrenceOnOrAfter(t, '2026-02-01')).toBe('2026-02-15');
  });

  it('returns the same day when it is itself an occurrence', () => {
    const t = tpl({ startDate: '2026-01-15' });
    expect(nextOccurrenceOnOrAfter(t, '2026-02-15')).toBe('2026-02-15');
  });

  it('returns null once the template has ended', () => {
    const t = tpl({ startDate: '2026-01-15', endDate: '2026-03-15' });
    expect(nextOccurrenceOnOrAfter(t, '2026-04-01')).toBeNull();
  });
});

describe('recurring — counts', () => {
  it('reports progress against a fixed end date', () => {
    const t = tpl({ startDate: '2026-01-15', endDate: '2026-12-15' });
    const { done, total } = occurrenceCount(t, '2026-04-01');
    expect(done).toBe(3);
    expect(total).toBe(12);
  });

  it('reports no total for an open-ended template', () => {
    expect(occurrenceCount(tpl(), '2026-04-01').total).toBeNull();
  });
});

describe('recurring — due queue', () => {
  it('lists templates with outstanding occurrences', () => {
    const due = dueTemplates([tpl({ startDate: '2026-01-15' })], '2026-03-20');
    expect(due.length).toBe(1);
    expect(due[0].dates).toEqual(['2026-01-15', '2026-02-15', '2026-03-15']);
  });

  it('skips inactive templates', () => {
    expect(dueTemplates([tpl({ isActive: false })], '2026-06-01').length).toBe(0);
  });

  it('skips templates already generated up to date', () => {
    const t = tpl({ startDate: '2026-01-15', lastGeneratedDate: '2026-03-15' });
    expect(dueTemplates([t], '2026-03-20').length).toBe(0);
  });

  it('skips templates whose start is in the future', () => {
    expect(dueTemplates([tpl({ startDate: '2027-01-01' })], '2026-06-01').length).toBe(0);
  });

  it('resumes correctly from the watermark', () => {
    const t = tpl({ startDate: '2026-01-15', lastGeneratedDate: '2026-02-15' });
    expect(dueTemplates([t], '2026-04-20')[0].dates).toEqual(['2026-03-15', '2026-04-15']);
  });
});

describe('recurring — generated journals', () => {
  const ctx = { baseCurrency: 'HKD', userId: 'u1', timestamp: '2026-03-15T00:00:00Z' };

  it('always produces a DRAFT, never a posted entry', () => {
    // The queue-by-default behaviour must not be bypassable by a template.
    const journal = journalFromTemplate(tpl(), '2026-03-15', ctx);
    expect(journal.status).toBe('DRAFT');
  });

  it('links back to the template that produced it', () => {
    expect(journalFromTemplate(tpl(), '2026-03-15', ctx).sourceTemplateId).toBe('t1');
  });

  it('carries the template lines through', () => {
    const journal = journalFromTemplate(tpl(), '2026-03-15', ctx);
    expect(journal.lines.length).toBe(2);
    expect(journal.lines[0].amountMinor).toBe(1200000);
    expect(journal.lines[1].amountMinor).toBe(-1200000);
  });

  it('uses the requested date, not the template start', () => {
    expect(journalFromTemplate(tpl(), '2026-07-15', ctx).date).toBe('2026-07-15');
  });

  it('rejects a corrupt template rather than producing a broken journal', () => {
    expect(() => journalFromTemplate(tpl({ templateJson: '{not json' }), '2026-03-15', ctx))
      .toThrow('cannot be generated');
  });

  it('round-trips a journal into a template and back', () => {
    const journal = journalFromTemplate(tpl(), '2026-03-15', ctx);
    const json = templateJsonFromJournal(journal);
    const rebuilt = journalFromTemplate(tpl({ templateJson: json }), '2026-04-15', ctx);
    expect(rebuilt.lines.map((l) => l.amountMinor)).toEqual([1200000, -1200000]);
  });
});

describe('recurring — validation', () => {
  it('accepts a well-formed template', () => {
    expect(validateTemplate(tpl())).toEqual([]);
  });

  it('requires a name', () => {
    expect(validateTemplate(tpl({ name: '' })).length > 0).toBeTruthy();
  });

  it('rejects an end date before the start', () => {
    const problems = validateTemplate(tpl({ startDate: '2026-06-01', endDate: '2026-01-01' }));
    expect(problems.some((p) => p.includes('before the start'))).toBeTruthy();
  });

  it('rejects an interval below 1', () => {
    expect(validateTemplate(tpl({ interval: 0 })).length > 0).toBeTruthy();
  });

  it('rejects a template that does not balance', () => {
    const unbalanced = tpl({
      templateJson: JSON.stringify({
        lines: [
          { accountId: 'rent', amountMinor: 1200000, currency: 'HKD', fxRate: 1 },
          { accountId: 'bank', amountMinor: -900000, currency: 'HKD', fxRate: 1 },
        ],
      }),
    });
    expect(validateTemplate(unbalanced).some((p) => p.includes('does not balance'))).toBeTruthy();
  });

  it('rejects a template with fewer than two usable lines', () => {
    const thin = tpl({
      templateJson: JSON.stringify({ lines: [{ accountId: 'rent', amountMinor: 1000, currency: 'HKD', fxRate: 1 }] }),
    });
    expect(validateTemplate(thin).some((p) => p.includes('at least two lines'))).toBeTruthy();
  });

  it('does not require multi-currency templates to balance in their own currencies', () => {
    // Those are balanced in base currency at generation time by prepareJournal.
    const fx = tpl({
      templateJson: JSON.stringify({
        lines: [
          { accountId: 'rent', amountMinor: 100000, currency: 'USD', fxRate: 7.8 },
          { accountId: 'bank', amountMinor: -780000, currency: 'HKD', fxRate: 1 },
        ],
      }),
    });
    expect(validateTemplate(fx).some((p) => p.includes('does not balance'))).toBeFalsy();
  });
});

describe('recurring — descriptions', () => {
  it('describes simple schedules', () => {
    expect(describeSchedule(tpl({ frequency: 'DAILY', interval: 1 }))).toBe('Every day');
    expect(describeSchedule(tpl({ frequency: 'DAILY', interval: 3 }))).toBe('Every 3 days');
    expect(describeSchedule(tpl({ frequency: 'YEARLY', interval: 1 }))).toBe('Every year');
  });

  it('names the weekday for weekly schedules', () => {
    // 2026-01-05 is a Monday.
    expect(describeSchedule(tpl({ frequency: 'WEEKLY', interval: 1, startDate: '2026-01-05' })))
      .toBe('Every Monday');
  });

  it('warns about clamping on late-month schedules', () => {
    const text = describeSchedule(tpl({ startDate: '2026-01-31' }));
    expect(text.includes('last day in shorter months')).toBeTruthy();
  });

  it('does not warn for a safe day of month', () => {
    expect(describeSchedule(tpl({ startDate: '2026-01-15' }))).toBe('Monthly on the 15th');
  });

  it('forms ordinals correctly', () => {
    expect(ordinal(1)).toBe('1st');
    expect(ordinal(2)).toBe('2nd');
    expect(ordinal(3)).toBe('3rd');
    expect(ordinal(4)).toBe('4th');
    expect(ordinal(11)).toBe('11th');
    expect(ordinal(12)).toBe('12th');
    expect(ordinal(13)).toBe('13th');
    expect(ordinal(21)).toBe('21st');
    expect(ordinal(31)).toBe('31st');
  });
});
