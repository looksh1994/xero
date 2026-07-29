/**
 * cashflow.test.js — the cash flow statement.
 *
 * The property that matters most: BOTH METHODS MUST RECONCILE to the actual
 * movement in the cash accounts. A cash flow statement that does not tie to the
 * bank balance is worse than no statement at all, because it looks authoritative
 * while being wrong.
 */

import { describe, it, expect } from './harness.js';
import {
  buildCashFlow, directCashFlow, indirectCashFlow, netCashMovement,
  cashAt, isCashAccount, activityFor, ACTIVITY,
} from '../domain/reports/cashflow.js';
import { JOURNAL_STATUS, MULTI_CURRENCY } from '../data/schema.js';

const ACCOUNTS = [
  { id: 'bank', code: '1000', name: 'Bank', type: 'ASSET', subType: 'BANK', isBank: true, isArchived: false },
  { id: 'cash', code: '1020', name: 'Petty cash', type: 'ASSET', subType: 'BANK', isBank: true, isArchived: false },
  { id: 'ar', code: '1100', name: 'Receivables', type: 'ASSET', subType: 'ACCOUNTS_RECEIVABLE', isBank: false, isArchived: false },
  { id: 'stock', code: '1200', name: 'Inventory', type: 'ASSET', subType: 'INVENTORY', isBank: false, isArchived: false },
  { id: 'equip', code: '1400', name: 'Equipment', type: 'ASSET', subType: 'FIXED_ASSET', isBank: false, isArchived: false },
  { id: 'ap', code: '2000', name: 'Payables', type: 'LIABILITY', subType: 'ACCOUNTS_PAYABLE', isBank: false, isArchived: false },
  { id: 'card', code: '2100', name: 'Credit card', type: 'LIABILITY', subType: 'CREDIT_CARD', isBank: true, isArchived: false },
  { id: 'loan', code: '2600', name: 'Bank loan', type: 'LIABILITY', subType: 'NONCURRENT_LIABILITY', isBank: false, isArchived: false },
  { id: 'capital', code: '3000', name: 'Capital', type: 'EQUITY', subType: 'EQUITY', isBank: false, isArchived: false },
  { id: 'sales', code: '4000', name: 'Sales', type: 'REVENUE', subType: 'REVENUE', isBank: false, isArchived: false },
  { id: 'rent', code: '6050', name: 'Rent', type: 'EXPENSE', subType: 'EXPENSE', isBank: false, isArchived: false },
];
const BY_ID = new Map(ACCOUNTS.map((a) => [a.id, a]));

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

const RANGE = { from: '2026-01-01', to: '2026-12-31' };

/* ------------------------------------------------------------------ */

describe('cashflow — what counts as cash', () => {
  it('treats a bank asset as cash', () => {
    expect(isCashAccount(BY_ID.get('bank'))).toBeTruthy();
  });

  it('does NOT treat a credit card as cash, even though it is reconcilable', () => {
    // A card is flagged isBank so statements can be imported against it, but
    // it is borrowing, not money you hold. Counting it as cash would make
    // paying it down look like cash leaving twice.
    expect(isCashAccount(BY_ID.get('card'))).toBeFalsy();
  });

  it('does not treat receivables as cash', () => {
    expect(isCashAccount(BY_ID.get('ar'))).toBeFalsy();
  });
});

describe('cashflow — activity classification', () => {
  it('puts trading accounts in operating', () => {
    expect(activityFor(BY_ID.get('sales'))).toBe(ACTIVITY.OPERATING);
    expect(activityFor(BY_ID.get('rent'))).toBe(ACTIVITY.OPERATING);
  });

  it('puts working capital in operating', () => {
    expect(activityFor(BY_ID.get('ar'))).toBe(ACTIVITY.OPERATING);
    expect(activityFor(BY_ID.get('ap'))).toBe(ACTIVITY.OPERATING);
    expect(activityFor(BY_ID.get('stock'))).toBe(ACTIVITY.OPERATING);
  });

  it('puts long-term assets in investing', () => {
    expect(activityFor(BY_ID.get('equip'))).toBe(ACTIVITY.INVESTING);
  });

  it('puts capital and long-term borrowing in financing', () => {
    expect(activityFor(BY_ID.get('capital'))).toBe(ACTIVITY.FINANCING);
    expect(activityFor(BY_ID.get('loan'))).toBe(ACTIVITY.FINANCING);
  });
});

/* ------------------------------------------------------------------ */

/** A trading year exercising every activity class. */
const BOOKS = [
  j('o1', '2025-12-01', [['bank', 2000000], ['capital', -2000000]]),   // prior year opening
  j('a1', '2026-01-10', [['bank', 5000000], ['capital', -5000000]]),   // financing in
  j('a2', '2026-01-15', [['equip', 3000000], ['bank', -3000000]]),     // investing out
  j('a3', '2026-02-01', [['bank', 4000000], ['sales', -4000000]]),     // cash sale
  j('a4', '2026-02-10', [['ar', 1500000], ['sales', -1500000]]),       // credit sale, no cash
  j('a5', '2026-03-01', [['rent', 1200000], ['bank', -1200000]]),      // cash expense
  j('a6', '2026-03-05', [['rent', 300000], ['ap', -300000]]),          // accrued expense, no cash
  j('a7', '2026-03-10', [['bank', 900000], ['ar', -900000]]),          // customer pays
  j('a8', '2026-03-15', [['bank', 1000000], ['loan', -1000000]]),      // loan drawn
  j('a9', '2026-03-20', [['bank', 200000], ['cash', -200000]]),        // internal transfer
  j('a10', '2026-03-25', [['rent', 50000], ['bank', -50000]]),
  j('d1', '2026-04-01', [['rent', 9999900], ['bank', -9999900]], JOURNAL_STATUS.DRAFT),
];

describe('cashflow — net movement', () => {
  it('sums only the cash accounts', () => {
    // 2026 bank+cash: +50,000 −30,000 +40,000 −12,000 +9,000 +10,000
    //                 +2,000 −2,000 (transfer nets to zero) −500
    expect(netCashMovement(BOOKS, BY_ID, RANGE)).toBe(6650000);
  });

  it('excludes drafts', () => {
    expect(netCashMovement(BOOKS, BY_ID, RANGE)).toBe(6650000);
  });

  it('reports cash held at a date, since inception', () => {
    // 20,000 prior year + 66,500 in 2026
    expect(cashAt(BOOKS, BY_ID, '2026-12-31')).toBe(8650000);
    expect(cashAt(BOOKS, BY_ID, '2025-12-31')).toBe(2000000);
  });
});

describe('cashflow — direct method', () => {
  const report = directCashFlow(BOOKS, BY_ID, RANGE);

  it('reconciles to the actual cash movement', () => {
    expect(report.reconciles).toBeTruthy();
    expect(report.difference).toBe(0);
    expect(report.total).toBe(6650000);
  });

  it('reports cash received from sales, excluding the credit sale', () => {
    const operating = report.sections.find((s) => s.activity === ACTIVITY.OPERATING);
    const sales = operating.accounts.find((a) => a.account.id === 'sales');
    // Only the 40,000 cash sale — the 15,000 credit sale brought in no cash.
    expect(sales.amount).toBe(4000000);
  });

  it('reports cash collected from receivables separately', () => {
    const operating = report.sections.find((s) => s.activity === ACTIVITY.OPERATING);
    const ar = operating.accounts.find((a) => a.account.id === 'ar');
    expect(ar.amount).toBe(900000);
  });

  it('reports cash paid for rent, excluding the accrued portion', () => {
    const operating = report.sections.find((s) => s.activity === ACTIVITY.OPERATING);
    const rent = operating.accounts.find((a) => a.account.id === 'rent');
    // 12,000 + 500 paid in cash; the 3,000 accrual is not a cash payment.
    expect(rent.amount).toBe(-1250000);
  });

  it('classifies equipment as investing', () => {
    const investing = report.sections.find((s) => s.activity === ACTIVITY.INVESTING);
    expect(investing.total).toBe(-3000000);
  });

  it('classifies capital and the loan as financing', () => {
    const financing = report.sections.find((s) => s.activity === ACTIVITY.FINANCING);
    expect(financing.total).toBe(6000000);
  });

  it('ignores an internal transfer between two cash accounts', () => {
    // Bank up 2,000, petty cash down 2,000 — no line should appear anywhere.
    const all = report.sections.flatMap((s) => s.accounts.map((a) => a.account.id));
    expect(all).toContain('sales');
    expect(all.filter((id) => id === 'bank' || id === 'cash').length).toBe(0);
  });

  it('ignores journals that move no cash at all', () => {
    // The accrual (a6) contributes only its cash-paying portion via a10.
    const onlyAccrual = directCashFlow([j('x', '2026-05-01', [['rent', 100000], ['ap', -100000]])], BY_ID, RANGE);
    expect(onlyAccrual.total).toBe(0);
    expect(onlyAccrual.sections.length).toBe(0);
  });
});

describe('cashflow — indirect method', () => {
  const report = indirectCashFlow(BOOKS, BY_ID, RANGE);

  it('reconciles to the actual cash movement', () => {
    expect(report.reconciles).toBeTruthy();
    expect(report.difference).toBe(0);
    expect(report.total).toBe(6650000);
  });

  it('starts from accrual net profit, not cash profit', () => {
    // Revenue 40,000 + 15,000 = 55,000; expenses 12,000 + 3,000 + 500 = 15,500
    expect(report.profit).toBe(5500000 - 1550000);
  });

  it('shows receivables consuming cash as they grow', () => {
    const ar = report.workingCapital.find((a) => a.account.id === 'ar');
    // AR rose 15,000 then fell 9,000 = net +6,000, so cash is 6,000 lower.
    expect(ar.amount).toBe(-600000);
  });

  it('shows payables providing cash as they grow', () => {
    const ap = report.workingCapital.find((a) => a.account.id === 'ap');
    expect(ap.amount).toBe(300000);
  });

  it('separates investing from operating', () => {
    expect(report.investingTotal).toBe(-3000000);
  });

  it('separates financing from operating', () => {
    expect(report.financingTotal).toBe(6000000);
  });

  it('derives operating cash as profit plus working capital movements', () => {
    expect(report.operatingTotal).toBe(report.profit + report.workingCapitalTotal);
  });
});

describe('cashflow — the two methods must agree', () => {
  it('produces an identical net change in cash', () => {
    // Different groupings of the same underlying sum. If these ever diverge,
    // one of the two has a categorisation gap.
    const direct = directCashFlow(BOOKS, BY_ID, RANGE);
    const indirect = indirectCashFlow(BOOKS, BY_ID, RANGE);
    expect(direct.total).toBe(indirect.total);
  });

  it('agrees on each activity subtotal', () => {
    const direct = directCashFlow(BOOKS, BY_ID, RANGE);
    const indirect = indirectCashFlow(BOOKS, BY_ID, RANGE);
    const directOperating = direct.sections.find((s) => s.activity === ACTIVITY.OPERATING).total;
    expect(directOperating).toBe(indirect.operatingTotal);
    expect(direct.sections.find((s) => s.activity === ACTIVITY.INVESTING).total).toBe(indirect.investingTotal);
    expect(direct.sections.find((s) => s.activity === ACTIVITY.FINANCING).total).toBe(indirect.financingTotal);
  });

  it('agrees across many random sets of books', () => {
    // Property test: whatever the books, the two methods must land on the
    // same number, and that number must equal the real cash movement.
    for (let run = 0; run < 60; run++) {
      const ids = ['sales', 'rent', 'ar', 'ap', 'stock', 'equip', 'loan', 'capital'];
      const journals = [];
      const count = 1 + Math.floor(Math.random() * 8);
      for (let i = 0; i < count; i++) {
        const other = ids[Math.floor(Math.random() * ids.length)];
        const cashSide = Math.random() < 0.75;
        const amount = (1 + Math.floor(Math.random() * 5000)) * 100;
        const sign = Math.random() < 0.5 ? 1 : -1;
        journals.push(cashSide
          ? j(`r${run}-${i}`, '2026-06-15', [['bank', sign * amount], [other, -sign * amount]])
          : j(`r${run}-${i}`, '2026-06-15', [['ar', sign * amount], [other, -sign * amount]]));
      }
      const direct = directCashFlow(journals, BY_ID, RANGE);
      const indirect = indirectCashFlow(journals, BY_ID, RANGE);
      const actual = netCashMovement(journals, BY_ID, RANGE);

      if (direct.total !== actual) throw new Error(`run ${run}: direct ${direct.total} != actual ${actual}`);
      if (indirect.total !== actual) throw new Error(`run ${run}: indirect ${indirect.total} != actual ${actual}`);
    }
    expect(true).toBeTruthy();
  });
});

describe('cashflow — opening and closing cash', () => {
  const report = buildCashFlow(BOOKS, BY_ID, RANGE);

  it('opens with the cash held the day before the period', () => {
    expect(report.opening).toBe(2000000);
  });

  it('closes with the cash held at the end date', () => {
    expect(report.closing).toBe(8650000);
  });

  it('movement equals closing less opening', () => {
    expect(report.movement).toBe(report.closing - report.opening);
  });

  it('movement equals what both methods report', () => {
    expect(report.movement).toBe(report.direct.total);
    expect(report.movement).toBe(report.indirect.total);
  });

  it('handles a period with no transactions at all', () => {
    const quiet = buildCashFlow(BOOKS, BY_ID, { from: '2027-01-01', to: '2027-12-31' });
    expect(quiet.movement).toBe(0);
    expect(quiet.direct.reconciles).toBeTruthy();
    expect(quiet.indirect.reconciles).toBeTruthy();
  });
});
