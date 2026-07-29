/**
 * reports.test.js — report arithmetic.
 *
 * The headline property: THE BALANCE SHEET MUST BALANCE. Given that every
 * stored journal sums to zero, assets − liabilities − equity must come to
 * exactly zero once the unclosed P&L is folded into equity. If that ever
 * fails, the reports are lying and nothing above them can be trusted.
 */

import { describe, it, expect } from './harness.js';
import {
  accountTotals, movementTotals, positionTotals, netProfit,
  toNatural, accountLedger, contraAccounts, cashPosition, monthlyProfitSeries,
} from '../domain/reports/balances.js';
import { buildProfitLoss } from '../views/reports/ProfitLoss.js';
import { buildBalanceSheet } from '../views/reports/BalanceSheet.js';
import { ACCOUNT_TYPE, JOURNAL_STATUS, MULTI_CURRENCY } from '../data/schema.js';
import {
  financialYear, financialQuarter, addMonths, addDays, endOfMonth, monthsInRange, monthsBetween,
} from '../utils/dates.js';

const ACCOUNTS = [
  { id: 'bank', code: '1000', name: 'Bank', type: 'ASSET', subType: 'BANK', currency: 'HKD', isBank: true, isArchived: false },
  { id: 'ar', code: '1100', name: 'Receivables', type: 'ASSET', subType: 'ACCOUNTS_RECEIVABLE', currency: MULTI_CURRENCY, isArchived: false },
  { id: 'ap', code: '2000', name: 'Payables', type: 'LIABILITY', subType: 'ACCOUNTS_PAYABLE', currency: MULTI_CURRENCY, isArchived: false },
  { id: 'capital', code: '3000', name: 'Capital', type: 'EQUITY', subType: 'EQUITY', currency: MULTI_CURRENCY, isArchived: false },
  { id: 'sales', code: '4000', name: 'Sales', type: 'REVENUE', subType: 'REVENUE', currency: MULTI_CURRENCY, isArchived: false },
  { id: 'interest', code: '4900', name: 'Interest income', type: 'REVENUE', subType: 'OTHER_INCOME', currency: MULTI_CURRENCY, isArchived: false },
  { id: 'cogs', code: '5000', name: 'Cost of goods', type: 'EXPENSE', subType: 'COST_OF_SALES', currency: MULTI_CURRENCY, isArchived: false },
  { id: 'rent', code: '6050', name: 'Rent', type: 'EXPENSE', subType: 'EXPENSE', currency: MULTI_CURRENCY, isArchived: false },
  { id: 'bankfee', code: '7100', name: 'Bank charges', type: 'EXPENSE', subType: 'OTHER_EXPENSE', currency: MULTI_CURRENCY, isArchived: false },
];
const BY_ID = new Map(ACCOUNTS.map((a) => [a.id, a]));

/** A balanced journal from [accountId, signedMinor] pairs. */
function j(id, date, pairs, status = JOURNAL_STATUS.POSTED) {
  const lines = pairs.map(([accountId, amount], i) => ({
    id: `${id}-${i}`, journalId: id, lineNo: i + 1, accountId,
    description: '', currency: 'HKD', amountMinor: amount, fxRate: 1,
    baseAmountMinor: amount, contactId: '',
  }));
  const sum = lines.reduce((s, l) => s + l.baseAmountMinor, 0);
  if (sum !== 0) throw new Error(`test journal ${id} does not balance (${sum})`);
  return { id, date, type: 'MANUAL', status, contactId: '', currency: 'HKD', narration: '', reference: '', isOutstanding: false, lines };
}

/** A small but complete set of books. */
const BOOKS = [
  // Prior year: owner puts in 100,000; earns 30,000; pays 10,000 rent.
  j('p1', '2025-01-05', [['bank', 10000000], ['capital', -10000000]]),
  j('p2', '2025-06-10', [['bank', 3000000], ['sales', -3000000]]),
  j('p3', '2025-06-20', [['rent', 1000000], ['bank', -1000000]]),
  // Current year.
  j('c1', '2026-02-10', [['bank', 5000000], ['sales', -5000000]]),
  j('c2', '2026-02-15', [['cogs', 2000000], ['bank', -2000000]]),
  j('c3', '2026-03-01', [['rent', 1200000], ['bank', -1200000]]),
  j('c4', '2026-03-05', [['ar', 800000], ['sales', -800000]]),
  j('c5', '2026-03-10', [['bank', 40000], ['interest', -40000]]),
  j('c6', '2026-03-12', [['bankfee', 5000], ['bank', -5000]]),
  j('c7', '2026-03-20', [['rent', 600000], ['ap', -600000]]),
  // A draft, which must be invisible to every report.
  j('d1', '2026-03-25', [['rent', 9999900], ['bank', -9999900]], JOURNAL_STATUS.DRAFT),
];

const FY26 = { from: '2026-01-01', to: '2026-12-31' };

/* ------------------------------------------------------------------ */

describe('reports — account totals', () => {
  it('sums postings per account', () => {
    const totals = accountTotals(BOOKS, { dateFrom: '2026-01-01', dateTo: '2026-12-31' });
    // Rent: 12,000 + 6,000 = 18,000
    expect(totals.get('rent')).toBe(1800000);
    // Sales is a credit, so it sums negative: -(50,000 + 8,000)
    expect(totals.get('sales')).toBe(-5800000);
  });

  it('excludes drafts', () => {
    const totals = accountTotals(BOOKS, { dateFrom: '2026-01-01', dateTo: '2026-12-31' });
    // The 99,999 draft rent must not appear.
    expect(totals.get('rent')).toBe(1800000);
  });

  it('respects the date range at both ends inclusively', () => {
    const totals = accountTotals(BOOKS, { dateFrom: '2026-03-01', dateTo: '2026-03-01' });
    expect(totals.get('rent')).toBe(1200000);
  });

  it('excludes prior periods from a movement query', () => {
    const totals = movementTotals(BOOKS, { dateFrom: '2026-01-01', dateTo: '2026-12-31' });
    // 2025's 10,000 rent is not in the 2026 movement.
    expect(totals.get('rent')).toBe(1800000);
  });

  it('includes everything since inception in a position query', () => {
    const totals = positionTotals(BOOKS, '2026-12-31');
    // Rent since the beginning: 10,000 + 12,000 + 6,000 = 28,000
    expect(totals.get('rent')).toBe(2800000);
  });

  it('ignores dateFrom on a position query — a position is always cumulative', () => {
    const withFrom = positionTotals(BOOKS, '2026-12-31', { dateFrom: '2026-01-01' });
    expect(withFrom.get('bank')).toBe(positionTotals(BOOKS, '2026-12-31').get('bank'));
  });
});

describe('reports — natural balance presentation', () => {
  it('flips credit-balance types so they read positive', () => {
    expect(toNatural(-5800000, ACCOUNT_TYPE.REVENUE)).toBe(5800000);
    expect(toNatural(-600000, ACCOUNT_TYPE.LIABILITY)).toBe(600000);
    expect(toNatural(-10000000, ACCOUNT_TYPE.EQUITY)).toBe(10000000);
  });

  it('leaves debit-balance types alone', () => {
    expect(toNatural(1800000, ACCOUNT_TYPE.EXPENSE)).toBe(1800000);
    expect(toNatural(4835000, ACCOUNT_TYPE.ASSET)).toBe(4835000);
  });

  it('never returns negative zero', () => {
    expect(Object.is(toNatural(0, ACCOUNT_TYPE.REVENUE), 0)).toBeTruthy();
  });
});

describe('reports — net profit', () => {
  it('is revenue less expenses, positive for a profit', () => {
    const totals = movementTotals(BOOKS, { dateFrom: '2026-01-01', dateTo: '2026-12-31' });
    // Revenue 58,000 + interest 400 = 58,400; expenses 20,000 + 18,000 + 50 = 38,050
    expect(netProfit(totals, BY_ID)).toBe(5840000 - 3805000);
  });

  it('is negative for a loss', () => {
    const loss = [j('x', '2026-01-01', [['rent', 500000], ['bank', -500000]])];
    expect(netProfit(accountTotals(loss, {}), BY_ID)).toBe(-500000);
  });

  it('ignores balance sheet accounts', () => {
    const capitalOnly = [j('x', '2026-01-01', [['bank', 500000], ['capital', -500000]])];
    expect(netProfit(accountTotals(capitalOnly, {}), BY_ID)).toBe(0);
  });
});

describe('reports — profit & loss statement', () => {
  const totals = movementTotals(BOOKS, { dateFrom: FY26.from, dateTo: FY26.to });
  const pl = buildProfitLoss(totals, ACCOUNTS);

  it('reports revenue positive', () => {
    expect(pl.revenue.total).toBe(5800000);
  });

  it('separates other income from trading revenue', () => {
    expect(pl.otherIncome.total).toBe(40000);
  });

  it('computes gross profit as revenue less cost of sales', () => {
    expect(pl.grossProfit).toBe(5800000 - 2000000);
  });

  it('computes operating profit after operating expenses', () => {
    expect(pl.operatingProfit).toBe(5800000 - 2000000 - 1800000);
  });

  it('computes net profit including other income and expenses', () => {
    expect(pl.netProfit).toBe(5800000 - 2000000 - 1800000 + 40000 - 5000);
  });

  it('agrees with netProfit() computed independently', () => {
    // Two different code paths to the same number — if they ever disagree,
    // one of them is wrong and the statement is untrustworthy.
    expect(pl.netProfit).toBe(netProfit(totals, BY_ID));
  });

  it('omits accounts with no postings', () => {
    const codes = pl.expenses.groups.flatMap((g) => g.accounts.map((a) => a.account.code));
    expect(codes).toContain('6050');
    expect(codes.length).toBe(1);
  });
});

describe('reports — balance sheet balances', () => {
  const bs = buildBalanceSheet(BOOKS, ACCOUNTS, BY_ID, FY26);

  it('balances exactly — assets less liabilities equals equity', () => {
    // The single most important assertion in the reporting layer.
    expect(bs.difference).toBe(0);
  });

  it('reports assets positive', () => {
    // Bank: 100,000 + 30,000 − 10,000 + 50,000 − 20,000 − 12,000 + 400 − 50 = 138,350
    // AR: 8,000. Total 146,350.
    expect(bs.assets.total).toBe(14635000);
  });

  it('reports liabilities positive', () => {
    expect(bs.liabilities.total).toBe(600000);
  });

  it('folds prior-period profit into retained earnings brought forward', () => {
    // 2025: 30,000 revenue − 10,000 rent = 20,000
    expect(bs.broughtForward).toBe(2000000);
  });

  it('shows the current period profit separately', () => {
    expect(bs.periodProfit).toBe(5800000 - 2000000 - 1800000 + 40000 - 5000);
  });

  it('has net assets equal to total equity', () => {
    expect(bs.netAssets).toBe(bs.equity.total);
  });

  it('still balances when the period start predates every transaction', () => {
    const early = buildBalanceSheet(BOOKS, ACCOUNTS, BY_ID, { from: '2020-01-01', to: '2026-12-31' });
    expect(early.difference).toBe(0);
    expect(early.broughtForward).toBe(0);
  });

  it('still balances mid-period', () => {
    const mid = buildBalanceSheet(BOOKS, ACCOUNTS, BY_ID, { from: '2026-01-01', to: '2026-03-05' });
    expect(mid.difference).toBe(0);
  });

  it('still balances on a date before anything happened', () => {
    const empty = buildBalanceSheet(BOOKS, ACCOUNTS, BY_ID, { from: '2024-01-01', to: '2024-12-31' });
    expect(empty.difference).toBe(0);
  });

  it('excludes drafts, so a huge draft cannot distort it', () => {
    // The 99,999 draft would blow the statement apart if it were counted.
    expect(bs.difference).toBe(0);
    expect(bs.assets.total).toBe(14635000);
  });

  it('agrees with the P&L on the period profit', () => {
    const pl = buildProfitLoss(movementTotals(BOOKS, { dateFrom: FY26.from, dateTo: FY26.to }), ACCOUNTS);
    expect(bs.periodProfit).toBe(pl.netProfit);
  });
});

describe('reports — negative zero must not escape anywhere', () => {
  // Three separate incidents traced to -0 during this build. Rather than
  // patching each site as it surfaced, every producer now routes through
  // normalizeZero, and this suite sweeps the whole surface so a fourth
  // instance fails here rather than in a report the user is reading.
  const breakEven = [
    j('b1', '2026-01-10', [['bank', 100000], ['sales', -100000]]),
    j('b2', '2026-01-20', [['rent', 100000], ['bank', -100000]]),
  ];
  const isPositiveZero = (v) => Object.is(v, 0);

  it('net profit on a break-even period is +0', () => {
    const profit = netProfit(accountTotals(breakEven, {}), BY_ID);
    expect(isPositiveZero(profit)).toBeTruthy();
  });

  it('net profit with no P&L accounts at all is +0', () => {
    const capitalOnly = [j('x', '2026-01-01', [['bank', 500000], ['capital', -500000]])];
    expect(isPositiveZero(netProfit(accountTotals(capitalOnly, {}), BY_ID))).toBeTruthy();
  });

  it('toNatural returns +0 for every account type', () => {
    for (const type of ['ASSET', 'LIABILITY', 'EQUITY', 'REVENUE', 'EXPENSE']) {
      expect(isPositiveZero(toNatural(0, type))).toBeTruthy();
      expect(isPositiveZero(toNatural(-0, type))).toBeTruthy();
    }
  });

  it('balance sheet figures are all +0 on an empty period', () => {
    const bs = buildBalanceSheet(breakEven, ACCOUNTS, BY_ID, { from: '2024-01-01', to: '2024-12-31' });
    for (const value of [bs.difference, bs.broughtForward, bs.periodProfit,
                         bs.netAssets, bs.assets.total, bs.liabilities.total, bs.equity.total]) {
      expect(isPositiveZero(value)).toBeTruthy();
    }
  });

  it('brought-forward earnings are +0 when nothing preceded the period', () => {
    const bs = buildBalanceSheet(breakEven, ACCOUNTS, BY_ID, { from: '2026-01-01', to: '2026-12-31' });
    expect(isPositiveZero(bs.broughtForward)).toBeTruthy();
    expect(isPositiveZero(bs.periodProfit)).toBeTruthy();
  });

  it('P&L totals are +0 when a section has no activity', () => {
    const pl = buildProfitLoss(accountTotals(breakEven, {}), ACCOUNTS);
    expect(isPositiveZero(pl.otherIncome.total)).toBeTruthy();
    expect(isPositiveZero(pl.costOfSales.total)).toBeTruthy();
    expect(isPositiveZero(pl.netProfit)).toBeTruthy();
  });

  it('the monthly series reports +0 for a quiet month', () => {
    const series = monthlyProfitSeries(breakEven, ['2026-06'], BY_ID);
    expect(isPositiveZero(series[0].revenue)).toBeTruthy();
    expect(isPositiveZero(series[0].profit)).toBeTruthy();
  });

  it('cash position is +0 with no bank activity', () => {
    expect(isPositiveZero(cashPosition(new Map(), ACCOUNTS))).toBeTruthy();
  });

  it('an account ledger opening balance is +0, not -0', () => {
    const { opening } = accountLedger(breakEven, 'ar', { dateFrom: '2026-01-01', dateTo: '2026-12-31' });
    expect(isPositiveZero(opening)).toBeTruthy();
  });
});

describe('reports — account ledger', () => {
  it('runs a balance forward from an opening figure', () => {
    const { opening, rows, closing } = accountLedger(BOOKS, 'bank', { dateFrom: '2026-01-01', dateTo: '2026-12-31' });
    // Opening = 2025 movements: 100,000 + 30,000 − 10,000 = 120,000
    expect(opening).toBe(12000000);
    expect(closing).toBe(opening + rows.reduce((s, r) => s + r.line.baseAmountMinor, 0));
  });

  it('orders rows oldest first', () => {
    const { rows } = accountLedger(BOOKS, 'bank', { dateFrom: '2026-01-01', dateTo: '2026-12-31' });
    const dates = rows.map((r) => r.journal.date);
    expect(dates).toEqual([...dates].sort());
  });

  it('excludes drafts', () => {
    const { rows } = accountLedger(BOOKS, 'bank', { dateFrom: '2026-01-01', dateTo: '2026-12-31' });
    expect(rows.some((r) => r.journal.id === 'd1')).toBeFalsy();
  });

  it('reports the contra account for each posting', () => {
    const journal = j('t1', '2026-01-01', [['rent', 100000], ['bank', -100000]]);
    expect(contraAccounts(journal, 'rent')).toEqual(['bank']);
    expect(contraAccounts(journal, 'bank')).toEqual(['rent']);
  });

  it('reports every contra account on a split entry', () => {
    const split = j('t2', '2026-01-01', [['rent', 60000], ['cogs', 40000], ['bank', -100000]]);
    expect(contraAccounts(split, 'bank').sort()).toEqual(['cogs', 'rent']);
  });
});

describe('reports — cash position', () => {
  it('totals only accounts flagged as bank', () => {
    const totals = positionTotals(BOOKS, '2026-12-31');
    // Only 'bank' is flagged isBank; AR must not be counted as cash.
    expect(cashPosition(totals, ACCOUNTS)).toBe(13835000);
  });
});

describe('reports — monthly series', () => {
  it('buckets revenue and expenses by month', () => {
    const series = monthlyProfitSeries(BOOKS, ['2026-02', '2026-03'], BY_ID);
    expect(series[0].revenue).toBe(5000000);
    expect(series[0].expenses).toBe(2000000);
    expect(series[0].profit).toBe(3000000);
  });

  it('excludes drafts from the series', () => {
    const series = monthlyProfitSeries(BOOKS, ['2026-03'], BY_ID);
    // March expenses: rent 12,000 + bank fee 50 + rent 6,000 = 18,050
    expect(series[0].expenses).toBe(1805000);
  });
});

/* ------------------------------------------------------------------ */

describe('dates — financial periods', () => {
  it('handles a January financial year start', () => {
    expect(financialYear('2026-03-15', 1)).toEqual({ from: '2026-01-01', to: '2026-12-31' });
  });

  it('handles an April financial year start, before the start month', () => {
    // 15 March 2026 falls in the FY that began 1 April 2025.
    expect(financialYear('2026-03-15', 4)).toEqual({ from: '2025-04-01', to: '2026-03-31' });
  });

  it('handles an April financial year start, after the start month', () => {
    expect(financialYear('2026-05-15', 4)).toEqual({ from: '2026-04-01', to: '2027-03-31' });
  });

  it('aligns quarters to the financial year', () => {
    expect(financialQuarter('2026-05-15', 4)).toEqual({ from: '2026-04-01', to: '2026-06-30' });
    expect(financialQuarter('2026-02-15', 4)).toEqual({ from: '2026-01-01', to: '2026-03-31' });
  });

  it('clamps the day when shifting months', () => {
    // 31 March + 1 month must be 30 April, not 1 May.
    expect(addMonths('2026-03-31', 1)).toBe('2026-04-30');
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28');
    expect(addMonths('2024-01-31', 1)).toBe('2024-02-29');
  });

  it('handles month ends and leap years', () => {
    expect(endOfMonth('2024-02-10')).toBe('2024-02-29');
    expect(endOfMonth('2025-02-10')).toBe('2025-02-28');
  });

  it('adds days across month and year boundaries', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2026-01-01', -1)).toBe('2025-12-31');
  });

  it('lists the months in a range', () => {
    expect(monthsInRange('2026-01-15', '2026-04-02')).toEqual(['2026-01', '2026-02', '2026-03', '2026-04']);
  });

  it('counts whole months between dates', () => {
    expect(monthsBetween('2026-01-01', '2026-04-01')).toBe(3);
    expect(monthsBetween('2025-10-01', '2026-02-01')).toBe(4);
  });
});
