/**
 * core.test.js — proof that the money primitives and the posting engine
 * behave the way the comments in those files claim they do.
 *
 * These are the tests that matter most in the whole project: if the balance
 * rule or the rounding behaviour is wrong, every report above it is wrong too
 * and nothing else can be trusted.
 */

import { describe, it, expect } from './harness.js';
import {
  allocateByWeight,
  allocateEvenly,
  convert,
  decimalsFor,
  formatAmount,
  impliedRate,
  normalizeZero,
  parseAmount,
  roundMinor,
  sumMinor,
} from '../domain/money.js';
import {
  assertBalanced,
  blankLine,
  buildReversal,
  fromDebitCredit,
  isRealCalendarDate,
  journalTotals,
  prepareJournal,
  toDebitCredit,
  toNaturalBalance,
  validateJournal,
} from '../domain/posting.js';
import { ACCOUNT_TYPE, JOURNAL_STATUS, JOURNAL_TYPE, MULTI_CURRENCY } from '../data/schema.js';

/* ------------------------------------------------------------------ */

describe('money — currency scale', () => {
  it('defaults to 2 decimal places', () => {
    expect(decimalsFor('HKD')).toBe(2);
    expect(decimalsFor('XYZ')).toBe(2);
  });
  it('knows the zero-decimal currencies', () => {
    expect(decimalsFor('JPY')).toBe(0);
    expect(decimalsFor('KRW')).toBe(0);
  });
  it('knows the three-decimal currencies', () => {
    expect(decimalsFor('KWD')).toBe(3);
  });
  it('is case-insensitive', () => {
    expect(decimalsFor('jpy')).toBe(0);
  });
});

describe('money — rounding is symmetric', () => {
  it('rounds halves away from zero in both directions', () => {
    // This is the whole point: Math.round(-2.5) is -2, which would make a
    // credit round differently from its mirroring debit.
    expect(roundMinor(2.5)).toBe(3);
    expect(roundMinor(-2.5)).toBe(-3);
    expect(roundMinor(2.4)).toBe(2);
    expect(roundMinor(-2.4)).toBe(-2);
  });
  it('leaves integers alone', () => {
    expect(roundMinor(100)).toBe(100);
    expect(roundMinor(-100)).toBe(-100);
  });
});

describe('money — parseAmount', () => {
  it('parses plain decimals', () => {
    expect(parseAmount('123.45', 'USD')).toBe(12345);
    expect(parseAmount('0.01', 'USD')).toBe(1);
  });
  it('parses thousands separators', () => {
    expect(parseAmount('1,234.56', 'USD')).toBe(123456);
    expect(parseAmount('1,234', 'USD')).toBe(123400);
  });
  it('treats accounting parentheses as negative', () => {
    expect(parseAmount('(45.00)', 'USD')).toBe(-4500);
  });
  it('handles a leading minus', () => {
    expect(parseAmount('-45.00', 'USD')).toBe(-4500);
  });
  it('strips currency symbols', () => {
    expect(parseAmount('$1,234.56', 'USD')).toBe(123456);
    expect(parseAmount('HK$ 500', 'HKD')).toBe(50000);
  });
  it('respects the currency scale', () => {
    expect(parseAmount('1000', 'JPY')).toBe(1000);
    expect(parseAmount('1.234', 'KWD')).toBe(1234);
  });
  it('rounds excess precision to the currency scale', () => {
    expect(parseAmount('1.239', 'USD')).toBe(124);
  });
  it('returns null for junk rather than defaulting to zero', () => {
    // A CSV importer that reads "N/A" as 0 corrupts the ledger silently.
    expect(parseAmount('', 'USD')).toBeNull();
    expect(parseAmount('N/A', 'USD')).toBeNull();
    expect(parseAmount('abc', 'USD')).toBeNull();
    expect(parseAmount(null, 'USD')).toBeNull();
    expect(parseAmount(undefined, 'USD')).toBeNull();
  });
  it('accepts numbers directly', () => {
    expect(parseAmount(123.45, 'USD')).toBe(12345);
  });
});

describe('money — formatAmount', () => {
  it('formats with grouping and the right scale', () => {
    expect(formatAmount(123456, 'USD')).toBe('1,234.56');
    expect(formatAmount(1000, 'JPY')).toBe('1,000');
    expect(formatAmount(1234, 'KWD')).toBe('1.234');
  });
  it('pads the fraction', () => {
    expect(formatAmount(5, 'USD')).toBe('0.05');
    expect(formatAmount(50, 'USD')).toBe('0.50');
  });
  it('supports accounting parentheses', () => {
    expect(formatAmount(-4500, 'USD', { parensForNegative: true })).toBe('(45.00)');
    expect(formatAmount(-4500, 'USD')).toBe('-45.00');
  });
  it('can append the currency code', () => {
    expect(formatAmount(12345, 'HKD', { showCurrency: true })).toBe('123.45 HKD');
  });
  it('round-trips with parseAmount', () => {
    for (const v of [0, 1, -1, 99, 100, 123456789, -123456789]) {
      expect(parseAmount(formatAmount(v, 'USD'), 'USD')).toBe(v);
    }
  });
});

describe('money — convert', () => {
  it('applies the rate: 1 unit of `from` buys `rate` units of `to`', () => {
    // 100.00 USD at 7.8 -> 780.00 HKD
    expect(convert(10000, 'USD', 'HKD', 7.8)).toBe(78000);
  });
  it('corrects for differing decimal counts', () => {
    // 100.00 USD (2dp) at 150 -> 15,000 JPY (0dp)
    expect(convert(10000, 'USD', 'JPY', 150)).toBe(15000);
    // 1,000 JPY (0dp) at 0.0067 -> 6.70 USD (2dp)
    expect(convert(1000, 'JPY', 'USD', 0.0067)).toBe(670);
  });
  it('is a no-op for the same currency at rate 1', () => {
    expect(convert(12345, 'USD', 'USD', 1)).toBe(12345);
  });
  it('rejects a same-currency conversion at a rate other than 1', () => {
    expect(() => convert(100, 'USD', 'USD', 1.5)).toThrow('must use rate 1');
  });
  it('rejects non-positive rates', () => {
    expect(() => convert(100, 'USD', 'HKD', 0)).toThrow('positive finite');
    expect(() => convert(100, 'USD', 'HKD', -1)).toThrow('positive finite');
  });
  it('rejects non-integer input', () => {
    expect(() => convert(1.5, 'USD', 'HKD', 7.8)).toThrow('integer minor-unit');
  });
});

describe('money — impliedRate', () => {
  it('derives the rate from a pair of amounts', () => {
    expect(impliedRate(10000, 'USD', 78000, 'HKD')).toBeCloseTo(7.8);
  });
  it('returns null when the source is zero', () => {
    expect(impliedRate(0, 'USD', 78000, 'HKD')).toBeNull();
  });
});

describe('money — allocation preserves the total exactly', () => {
  it('splits evenly and distributes the remainder', () => {
    expect(allocateEvenly(100, 3)).toEqual([34, 33, 33]);
    expect(sumMinor(allocateEvenly(100, 3))).toBe(100);
  });
  it('handles negatives symmetrically', () => {
    expect(sumMinor(allocateEvenly(-100, 3))).toBe(-100);
  });
  it('apportions by weight without losing a unit', () => {
    const parts = allocateByWeight(1000, [1, 1, 1]);
    expect(sumMinor(parts)).toBe(1000);
    const uneven = allocateByWeight(10000, [3, 5, 7]);
    expect(sumMinor(uneven)).toBe(10000);
  });
  it('never loses a minor unit across many random splits', () => {
    for (let i = 0; i < 200; i++) {
      const total = Math.floor(Math.random() * 1000000) - 500000;
      const parts = 2 + Math.floor(Math.random() * 8);
      expect(sumMinor(allocateEvenly(total, parts))).toBe(total);
    }
  });
});

/* ------------------------------------------------------------------ */

/** Minimal chart of accounts for the posting tests. */
function makeCtx(overrides = {}) {
  const accounts = [
    { id: 'bank-hkd', code: '100', name: 'Bank HKD', type: 'ASSET', subType: 'BANK', currency: 'HKD', isArchived: false },
    { id: 'bank-usd', code: '101', name: 'Bank USD', type: 'ASSET', subType: 'BANK', currency: 'USD', isArchived: false },
    { id: 'ar', code: '110', name: 'Accounts Receivable', type: 'ASSET', subType: 'ACCOUNTS_RECEIVABLE', currency: MULTI_CURRENCY, isArchived: false },
    { id: 'sales', code: '400', name: 'Sales', type: 'REVENUE', subType: 'REVENUE', currency: MULTI_CURRENCY, isArchived: false },
    { id: 'rent', code: '500', name: 'Rent', type: 'EXPENSE', subType: 'EXPENSE', currency: MULTI_CURRENCY, isArchived: false },
    { id: 'fx', code: '600', name: 'FX Gain/Loss', type: 'EXPENSE', subType: 'OTHER_EXPENSE', currency: MULTI_CURRENCY, isArchived: false },
    { id: 'old', code: '999', name: 'Archived Account', type: 'EXPENSE', subType: 'EXPENSE', currency: MULTI_CURRENCY, isArchived: true },
  ];
  return {
    baseCurrency: 'HKD',
    accountsById: new Map(accounts.map((a) => [a.id, a])),
    fxGainLossAccountId: 'fx',
    ...overrides,
  };
}

function line(accountId, amountMinor, currency = 'HKD', fxRate = 1, baseAmountMinor = null) {
  return {
    ...blankLine(0, currency),
    accountId,
    amountMinor,
    currency,
    fxRate,
    baseAmountMinor: baseAmountMinor === null ? convert(amountMinor, currency, 'HKD', fxRate) : baseAmountMinor,
  };
}

function journal(lines, overrides = {}) {
  return {
    id: 'j1',
    date: '2026-03-15',
    type: JOURNAL_TYPE.MANUAL,
    status: JOURNAL_STATUS.POSTED,
    reference: '',
    narration: 'Test entry',
    contactId: '',
    currency: 'HKD',
    lines: lines.map((l, i) => ({ ...l, lineNo: i + 1 })),
    ...overrides,
  };
}

const errorsOf = (issues) => issues.filter((i) => i.severity === 'error').map((i) => i.code);
const warningsOf = (issues) => issues.filter((i) => i.severity === 'warning').map((i) => i.code);

/* ------------------------------------------------------------------ */

describe('posting — the balance rule', () => {
  it('accepts a balanced single-currency entry', () => {
    const j = journal([line('rent', 100000), line('bank-hkd', -100000)]);
    expect(errorsOf(validateJournal(j, makeCtx()))).toEqual([]);
  });

  it('rejects an unbalanced entry', () => {
    const j = journal([line('rent', 100000), line('bank-hkd', -99000)]);
    expect(errorsOf(validateJournal(j, makeCtx()))).toContain('OUT_OF_BALANCE');
  });

  it('rejects a one-line entry — double entry needs two sides', () => {
    const j = journal([line('rent', 100000)]);
    expect(errorsOf(validateJournal(j, makeCtx()))).toContain('TOO_FEW_LINES');
  });

  it('accepts a balanced multi-line entry', () => {
    const j = journal([
      line('rent', 60000),
      line('sales', -100000),
      line('bank-hkd', 40000),
    ]);
    expect(errorsOf(validateJournal(j, makeCtx()))).toEqual([]);
  });

  it('assertBalanced throws on an unbalanced entry', () => {
    const j = journal([line('rent', 100000), line('bank-hkd', -99000)]);
    expect(() => assertBalanced(j)).toThrow('out of balance');
  });

  it('assertBalanced passes a balanced entry', () => {
    const j = journal([line('rent', 100000), line('bank-hkd', -100000)]);
    expect(() => assertBalanced(j)).notToThrow();
  });
});

describe('posting — account rules', () => {
  it('blocks postings to an archived account', () => {
    const j = journal([line('old', 100000), line('bank-hkd', -100000)]);
    expect(errorsOf(validateJournal(j, makeCtx()))).toContain('ARCHIVED_ACCOUNT');
  });

  it('blocks a foreign-currency posting to a single-currency account', () => {
    // Bank HKD must not receive a USD line.
    const j = journal([line('rent', 78000), line('bank-hkd', -10000, 'USD', 7.8)]);
    expect(errorsOf(validateJournal(j, makeCtx()))).toContain('CURRENCY_MISMATCH');
  });

  it('allows a foreign-currency posting to a MULTI account', () => {
    const j = journal([line('sales', -10000, 'USD', 7.8), line('bank-hkd', 78000)]);
    expect(errorsOf(validateJournal(j, makeCtx()))).toEqual([]);
  });

  it('flags an unknown account', () => {
    const j = journal([line('nope', 100000), line('bank-hkd', -100000)]);
    expect(errorsOf(validateJournal(j, makeCtx()))).toContain('UNKNOWN_ACCOUNT');
  });
});

describe('posting — period lock', () => {
  it('blocks an entry dated inside a locked period', () => {
    const j = journal([line('rent', 100000), line('bank-hkd', -100000)], { date: '2025-12-31' });
    const issues = validateJournal(j, makeCtx({ lockDate: '2025-12-31' }));
    expect(errorsOf(issues)).toContain('PERIOD_LOCKED');
  });

  it('allows an entry dated after the lock', () => {
    const j = journal([line('rent', 100000), line('bank-hkd', -100000)], { date: '2026-01-01' });
    expect(errorsOf(validateJournal(j, makeCtx({ lockDate: '2025-12-31' })))).toEqual([]);
  });

  it('treats the lock date itself as locked (inclusive)', () => {
    const j = journal([line('rent', 100000), line('bank-hkd', -100000)], { date: '2025-12-31' });
    expect(errorsOf(validateJournal(j, makeCtx({ lockDate: '2025-12-31' })))).toContain('PERIOD_LOCKED');
  });
});

describe('posting — dates', () => {
  it('rejects dates that do not exist', () => {
    expect(isRealCalendarDate('2025-02-30')).toBeFalsy();
    expect(isRealCalendarDate('2025-13-01')).toBeFalsy();
    expect(isRealCalendarDate('not-a-date')).toBeFalsy();
  });
  it('accepts real dates including leap days', () => {
    expect(isRealCalendarDate('2024-02-29')).toBeTruthy();
    expect(isRealCalendarDate('2026-03-15')).toBeTruthy();
  });
  it('rejects a leap day in a non-leap year', () => {
    expect(isRealCalendarDate('2025-02-29')).toBeFalsy();
  });
});

describe('posting — foreign exchange', () => {
  it('requires a rate of exactly 1 on base-currency lines', () => {
    const j = journal([
      { ...line('rent', 100000), fxRate: 1.2 },
      line('bank-hkd', -100000),
    ]);
    expect(errorsOf(validateJournal(j, makeCtx()))).toContain('BASE_RATE_NOT_ONE');
  });

  it('rejects a non-positive rate', () => {
    const j = journal([
      { ...line('sales', -10000, 'USD', 7.8), fxRate: 0 },
      line('bank-hkd', 78000),
    ]);
    expect(errorsOf(validateJournal(j, makeCtx()))).toContain('BAD_RATE');
  });

  it('catches a base amount that contradicts the rate', () => {
    const j = journal([
      line('sales', -10000, 'USD', 7.8, -99999),
      line('bank-hkd', 78000),
    ]);
    expect(errorsOf(validateJournal(j, makeCtx()))).toContain('BASE_AMOUNT_INCONSISTENT');
  });

  it('balances a multi-currency entry on base amounts, not foreign ones', () => {
    // 1,000.00 USD of sales, banked as 7,800.00 HKD. The foreign amounts
    // (100000 and 780000) are not equal and opposite — only the base ones are.
    const j = journal([line('sales', -100000, 'USD', 7.8), line('bank-hkd', 780000)]);
    expect(errorsOf(validateJournal(j, makeCtx()))).toEqual([]);
  });
});

describe('posting — FX rounding residue', () => {
  it('posts a real sub-tolerance residue to the FX account instead of failing', () => {
    // A genuine rounding artefact, not a contrived one. 100.00 USD of revenue
    // split three ways at 7.77:
    //   credit 100.00 USD -> 777.00 HKD exactly
    //   debit   33.33 USD -> 258.9741 -> 258.97   (rounded down)
    //   debit   33.33 USD -> 258.9741 -> 258.97   (rounded down)
    //   debit   33.34 USD -> 259.0518 -> 259.05   (rounded down)
    // debits total 776.99 against a credit of 777.00 — one minor unit short,
    // through no fault of the user.
    const j = journal([
      line('sales', -10000, 'USD', 7.77),
      line('rent', 3333, 'USD', 7.77),
      line('rent', 3333, 'USD', 7.77),
      line('rent', 3334, 'USD', 7.77),
    ]);

    // Confirm the premise: the conversion really does leave a residue.
    expect(sumMinor(j.lines.map((l) => l.baseAmountMinor))).toBe(-1);

    const prepared = prepareJournal(j, makeCtx());

    // A balancing line was appended, to the configured FX account.
    expect(prepared.lines.length).toBe(5);
    expect(prepared.lines[4].accountId).toBe('fx');
    expect(prepared.lines[4].baseAmountMinor).toBe(1);
    expect(() => assertBalanced(prepared)).notToThrow();
  });

  it('lets validation pass such an entry, with a warning rather than an error', () => {
    const j = journal([
      line('sales', -10000, 'USD', 7.77),
      line('rent', 3333, 'USD', 7.77),
      line('rent', 3333, 'USD', 7.77),
      line('rent', 3334, 'USD', 7.77),
    ]);
    const issues = validateJournal(j, makeCtx());
    expect(errorsOf(issues)).toEqual([]);
    expect(warningsOf(issues)).toContain('FX_ROUNDING');
  });

  it('recomputes base amounts rather than trusting the input', () => {
    // Feed a deliberately wrong base amount; prepareJournal must overwrite it.
    const j = journal([
      line('sales', -10000, 'USD', 7.8, -1),
      line('bank-hkd', 78000),
    ]);
    const prepared = prepareJournal(j, makeCtx());
    expect(prepared.lines[0].baseAmountMinor).toBe(-78000);
    expect(() => assertBalanced(prepared)).notToThrow();
  });

  it('refuses to invent a balancing line for a genuinely wrong entry', () => {
    // 500.00 HKD out is a real error, far beyond any rounding tolerance.
    const j = journal([line('rent', 100000), line('bank-hkd', -50000)]);
    expect(() => prepareJournal(j, makeCtx())).toThrow('out of balance');
  });

  it('errors when a residue needs an FX account and none is configured', () => {
    const j = journal([
      line('sales', -10000, 'USD', 7.77),
      line('rent', 3333, 'USD', 7.77),
      line('rent', 3333, 'USD', 7.77),
      line('rent', 3334, 'USD', 7.77),
    ]);
    const issues = validateJournal(j, makeCtx({ fxGainLossAccountId: '' }));
    expect(errorsOf(issues)).toContain('NO_FX_ROUNDING_ACCOUNT');
  });

  it('allows no tolerance at all for a single-currency entry', () => {
    // Nothing was converted, so a discrepancy cannot be rounding — it is a bug.
    const j = journal([line('rent', 100000), line('bank-hkd', -100001)]);
    expect(errorsOf(validateJournal(j, makeCtx()))).toContain('OUT_OF_BALANCE');
  });
});

describe('posting — prepareJournal housekeeping', () => {
  it('drops empty rows and renumbers the rest', () => {
    const j = journal([
      line('rent', 100000),
      line('', 0),
      line('bank-hkd', -100000),
    ]);
    const prepared = prepareJournal(j, makeCtx());
    expect(prepared.lines.length).toBe(2);
    expect(prepared.lines[0].lineNo).toBe(1);
    expect(prepared.lines[1].lineNo).toBe(2);
  });

  it('says nothing at all about an untouched spare row', () => {
    const j = journal([line('rent', 100000), line('bank-hkd', -100000), line('', 0)]);
    const issues = validateJournal(j, makeCtx());
    expect(errorsOf(issues)).toEqual([]);
    expect(warningsOf(issues)).toEqual([]);
  });

  it('warns when a row has an account chosen but no amount', () => {
    // This one the user did start filling in, so silence would be wrong —
    // but it is not an error either, since the row is simply dropped.
    const j = journal([line('rent', 100000), line('bank-hkd', -100000), line('sales', 0)]);
    const issues = validateJournal(j, makeCtx());
    expect(errorsOf(issues)).toEqual([]);
    expect(warningsOf(issues)).toContain('ZERO_LINE');
  });

  it('does not mutate the input journal', () => {
    const j = journal([line('rent', 100000), line('bank-hkd', -100000), line('', 0)]);
    const before = j.lines.length;
    prepareJournal(j, makeCtx());
    expect(j.lines.length).toBe(before);
  });

  it('forces the rate to 1 on base-currency lines', () => {
    const j = journal([
      { ...line('rent', 100000), fxRate: 3 },
      line('bank-hkd', -100000),
    ]);
    expect(prepareJournal(j, makeCtx()).lines[0].fxRate).toBe(1);
  });
});

describe('regressions — bugs the first test run caught', () => {
  it('validation never throws, even on inputs convert() rejects', () => {
    // Was: a stray rate on a base-currency line made convert() throw out of
    // validateJournal, crashing the entry form instead of flagging the field.
    const j = journal([
      { ...line('rent', 100000), fxRate: 1.2 },
      line('bank-hkd', -100000),
    ]);
    expect(() => validateJournal(j, makeCtx())).notToThrow();
    expect(errorsOf(validateJournal(j, makeCtx()))).toContain('BASE_RATE_NOT_ONE');
  });

  it('validation survives structurally broken lines without throwing', () => {
    const j = journal([
      { accountId: 'rent', amountMinor: 'oops', currency: null, fxRate: -1, baseAmountMinor: undefined, lineNo: 1 },
      line('bank-hkd', -100000),
    ]);
    expect(() => validateJournal(j, makeCtx())).notToThrow();
  });

  it('ignores an untouched spare row but still catches an amount with no account', () => {
    // Was: the spare row at the bottom of the grid was flagged NO_ACCOUNT,
    // making every well-formed entry look invalid.
    const withSpare = journal([line('rent', 100000), line('bank-hkd', -100000), line('', 0)]);
    expect(errorsOf(validateJournal(withSpare, makeCtx()))).toEqual([]);

    // A row with money in it and no account is a real mistake, not a spare row.
    const withOrphanAmount = journal([line('rent', 100000), line('bank-hkd', -100000), line('', 5000)]);
    expect(errorsOf(validateJournal(withOrphanAmount, makeCtx()))).toContain('NO_ACCOUNT');
  });

  it('normalizeZero collapses -0 and leaves everything else alone', () => {
    expect(Object.is(normalizeZero(-0), 0)).toBeTruthy();
    expect(Object.is(normalizeZero(0), 0)).toBeTruthy();
    expect(normalizeZero(-5)).toBe(-5);
    expect(normalizeZero(5)).toBe(5);
  });

  it('toDebitCredit yields +0 in the unused column', () => {
    expect(Object.is(toDebitCredit(100).credit, 0)).toBeTruthy();
    expect(Object.is(toDebitCredit(-100).debit, 0)).toBeTruthy();
    expect(Object.is(toDebitCredit(0).debit, 0)).toBeTruthy();
    expect(Object.is(toDebitCredit(0).credit, 0)).toBeTruthy();
  });

  it('never produces negative zero', () => {
    // Was: fromDebitCredit(0, 0) returned -0. Object.is(-0, 0) is false, -0
    // survives JSON, and a stored -0 makes an unchanged line look edited.
    expect(Object.is(fromDebitCredit(0, 0), 0)).toBeTruthy();
    expect(Object.is(roundMinor(-0.4), 0)).toBeTruthy();
    expect(Object.is(roundMinor(-0), 0)).toBeTruthy();
    expect(Object.is(convert(0, 'USD', 'HKD', 7.8), 0)).toBeTruthy();
    expect(Object.is(sumMinor([100, -100]), 0)).toBeTruthy();
  });

  it('round-trips zero through the debit/credit projection', () => {
    for (const v of [0, 1, -1, 99999, -99999]) {
      const { debit, credit } = toDebitCredit(v);
      expect(Object.is(fromDebitCredit(debit, credit), v)).toBeTruthy();
    }
  });
});

describe('posting — reversal', () => {
  it('negates every line and stays balanced', () => {
    const j = journal([line('rent', 100000), line('bank-hkd', -100000)]);
    const rev = buildReversal(j, { date: '2026-04-01', userId: 'u1', timestamp: '2026-04-01T00:00:00Z' });
    expect(rev.lines[0].amountMinor).toBe(-100000);
    expect(rev.lines[1].amountMinor).toBe(100000);
    expect(() => assertBalanced(rev)).notToThrow();
  });

  it('links back to the original and clears the id', () => {
    const j = journal([line('rent', 100000), line('bank-hkd', -100000)]);
    const rev = buildReversal(j, { date: '2026-04-01', userId: 'u1', timestamp: '2026-04-01T00:00:00Z' });
    expect(rev.reversesJournalId).toBe('j1');
    expect(rev.id).toBe('');
  });

  it('can be dated outside a locked period', () => {
    const j = journal([line('rent', 100000), line('bank-hkd', -100000)], { date: '2025-06-30' });
    const rev = buildReversal(j, { date: '2026-04-01', userId: 'u1', timestamp: '2026-04-01T00:00:00Z' });
    expect(errorsOf(validateJournal(rev, makeCtx({ lockDate: '2025-12-31' })))).toEqual([]);
  });
});

describe('posting — debit/credit presentation', () => {
  it('projects a signed amount into two columns', () => {
    expect(toDebitCredit(100)).toEqual({ debit: 100, credit: 0 });
    expect(toDebitCredit(-100)).toEqual({ debit: 0, credit: 100 });
  });

  it('collapses two columns back into one signed amount', () => {
    expect(fromDebitCredit(100, 0)).toBe(100);
    expect(fromDebitCredit(0, 100)).toBe(-100);
  });

  it('rejects a line with both a debit and a credit', () => {
    expect(() => fromDebitCredit(100, 50)).toThrow('not both');
  });

  it('round-trips', () => {
    for (const v of [0, 1, -1, 99999, -99999]) {
      const { debit, credit } = toDebitCredit(v);
      expect(fromDebitCredit(debit, credit)).toBe(v);
    }
  });

  it('shows credit-balance accounts positive to the reader', () => {
    // Revenue is stored as a credit (negative) but reads positive on a P&L.
    expect(toNaturalBalance(-50000, ACCOUNT_TYPE.REVENUE)).toBe(50000);
    expect(toNaturalBalance(-50000, ACCOUNT_TYPE.LIABILITY)).toBe(50000);
    // Assets and expenses are already debit-positive.
    expect(toNaturalBalance(50000, ACCOUNT_TYPE.ASSET)).toBe(50000);
    expect(toNaturalBalance(50000, ACCOUNT_TYPE.EXPENSE)).toBe(50000);
  });

  it('totals the debit and credit columns for the form footer', () => {
    const t = journalTotals([line('rent', 100000), line('bank-hkd', -100000)]);
    expect(t.debitMinor).toBe(100000);
    expect(t.creditMinor).toBe(100000);
    expect(t.isBalanced).toBeTruthy();
  });

  it('reports the difference when the form does not balance', () => {
    const t = journalTotals([line('rent', 100000), line('bank-hkd', -90000)]);
    expect(t.differenceMinor).toBe(10000);
    expect(t.isBalanced).toBeFalsy();
  });
});
