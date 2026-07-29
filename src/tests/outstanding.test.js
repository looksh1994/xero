/**
 * outstanding.test.js — AR/AP settlement tracking.
 *
 * The property that matters: settlement status is DERIVED from allocations,
 * never stored. These tests pin that, because a stored status is a second
 * source of truth that drifts the moment a payment is edited or reversed.
 */

import { describe, it, expect } from './harness.js';
import {
  settlementFor, openItemsFor, contactBalance, contactLedger,
  suggestAllocation, daysOverdue, ageingBuckets, journalGrossMinor,
} from '../domain/outstanding.js';
import { SETTLEMENT_STATUS, JOURNAL_STATUS } from '../data/schema.js';

/** A posted outstanding journal worth `gross`, in the given direction. */
function claim(id, date, gross, type = 'RECEIVE', extra = {}) {
  return {
    id,
    date,
    type,
    status: JOURNAL_STATUS.POSTED,
    contactId: 'c1',
    isOutstanding: true,
    dueDate: '',
    narration: `Item ${id}`,
    reference: '',
    lines: [
      { id: `${id}-a`, accountId: 'ar', amountMinor: gross, baseAmountMinor: gross, currency: 'HKD', fxRate: 1 },
      { id: `${id}-b`, accountId: 'sales', amountMinor: -gross, baseAmountMinor: -gross, currency: 'HKD', fxRate: 1 },
    ],
    ...extra,
  };
}

const alloc = (target, amount) => ({
  id: `al-${target}-${amount}`, paymentJournalId: 'pay', targetJournalId: target,
  amountMinor: amount, date: '2026-04-01', createdAt: '',
});

/* ------------------------------------------------------------------ */

describe('outstanding — gross value', () => {
  it('totals the debits, which equals the credits', () => {
    expect(journalGrossMinor(claim('j1', '2026-03-01', 100000))).toBe(100000);
  });
});

describe('outstanding — settlement status', () => {
  const j = claim('j1', '2026-03-01', 100000);

  it('is UNPAID with no allocations', () => {
    const s = settlementFor(j, []);
    expect(s.status).toBe(SETTLEMENT_STATUS.UNPAID);
    expect(s.outstanding).toBe(100000);
  });

  it('is PARTIAL when some has been allocated', () => {
    const s = settlementFor(j, [alloc('j1', 40000)]);
    expect(s.status).toBe(SETTLEMENT_STATUS.PARTIAL);
    expect(s.outstanding).toBe(60000);
  });

  it('is PAID when fully allocated', () => {
    const s = settlementFor(j, [alloc('j1', 100000)]);
    expect(s.status).toBe(SETTLEMENT_STATUS.PAID);
    expect(s.outstanding).toBe(0);
  });

  it('sums multiple part payments', () => {
    const s = settlementFor(j, [alloc('j1', 30000), alloc('j1', 70000)]);
    expect(s.status).toBe(SETTLEMENT_STATUS.PAID);
  });

  it('treats an overpayment as PAID, never as a negative balance', () => {
    // A negative outstanding balance is not something the user can act on.
    const s = settlementFor(j, [alloc('j1', 150000)]);
    expect(s.status).toBe(SETTLEMENT_STATUS.PAID);
    expect(s.outstanding).toBe(0);
  });

  it('ignores allocations belonging to other items', () => {
    const s = settlementFor(j, [alloc('other', 100000)]);
    expect(s.status).toBe(SETTLEMENT_STATUS.UNPAID);
  });

  it('is NOT_APPLICABLE when the journal is not flagged outstanding', () => {
    const s = settlementFor({ ...j, isOutstanding: false }, []);
    expect(s.status).toBe(SETTLEMENT_STATUS.NOT_APPLICABLE);
  });

  it('is NOT_APPLICABLE for a draft — an unposted claim is not owed yet', () => {
    const s = settlementFor({ ...j, status: JOURNAL_STATUS.DRAFT }, []);
    expect(s.status).toBe(SETTLEMENT_STATUS.NOT_APPLICABLE);
  });

  it('reflects a removed allocation immediately, because status is derived', () => {
    const withPayment = settlementFor(j, [alloc('j1', 100000)]);
    expect(withPayment.status).toBe(SETTLEMENT_STATUS.PAID);
    // Reversing the payment deletes the allocation — status must revert with
    // no separate "unmark as paid" step to forget.
    const afterReversal = settlementFor(j, []);
    expect(afterReversal.status).toBe(SETTLEMENT_STATUS.UNPAID);
  });
});

describe('outstanding — open items', () => {
  const journals = [
    claim('j1', '2026-01-15', 100000),
    claim('j2', '2026-02-15', 50000),
    claim('j3', '2026-03-15', 25000),
  ];

  it('excludes fully settled items', () => {
    const items = openItemsFor('c1', journals, [alloc('j2', 50000)]);
    expect(items.map((i) => i.journal.id)).toEqual(['j1', 'j3']);
  });

  it('returns oldest first, which is the order payments are applied in', () => {
    expect(openItemsFor('c1', journals, []).map((i) => i.journal.id)).toEqual(['j1', 'j2', 'j3']);
  });

  it('ignores other contacts', () => {
    const mixed = [...journals, claim('j9', '2026-01-01', 999, 'RECEIVE', { contactId: 'other' })];
    expect(openItemsFor('c1', mixed, []).length).toBe(3);
  });
});

describe('outstanding — contact balances', () => {
  it('separates receivable from payable rather than netting them', () => {
    // A counterparty who is both customer and supplier genuinely owes and is
    // owed at the same time; netting hides two real obligations behind one
    // misleading number.
    const journals = [
      claim('j1', '2026-01-01', 100000, 'RECEIVE'),
      claim('j2', '2026-01-02', 30000, 'SPEND'),
    ];
    const bal = contactBalance({ id: 'c1', type: 'BOTH' }, journals, []);
    expect(bal.receivable).toBe(100000);
    expect(bal.payable).toBe(30000);
    expect(bal.net).toBe(70000);
    expect(bal.openCount).toBe(2);
  });

  it('reduces the balance as payments are allocated', () => {
    const journals = [claim('j1', '2026-01-01', 100000, 'RECEIVE')];
    const bal = contactBalance({ id: 'c1', type: 'CUSTOMER' }, journals, [alloc('j1', 60000)]);
    expect(bal.receivable).toBe(40000);
  });

  it('is zero when everything is settled', () => {
    const journals = [claim('j1', '2026-01-01', 100000, 'RECEIVE')];
    const bal = contactBalance({ id: 'c1', type: 'CUSTOMER' }, journals, [alloc('j1', 100000)]);
    expect(bal.receivable).toBe(0);
    expect(bal.openCount).toBe(0);
  });
});

describe('outstanding — contact ledger', () => {
  const journals = [
    claim('j2', '2026-02-01', 50000, 'RECEIVE'),
    claim('j1', '2026-01-01', 100000, 'RECEIVE'),
    claim('j3', '2026-03-01', 30000, 'SPEND'),
  ];

  it('runs the balance oldest first regardless of input order', () => {
    const rows = contactLedger('c1', journals);
    expect(rows.map((r) => r.journal.id)).toEqual(['j1', 'j2', 'j3']);
    expect(rows.map((r) => r.balance)).toEqual([100000, 150000, 120000]);
  });

  it('treats money received as positive and money paid as negative', () => {
    const rows = contactLedger('c1', journals);
    expect(rows[0].delta).toBe(100000);
    expect(rows[2].delta).toBe(-30000);
  });

  it('excludes drafts from the running balance', () => {
    const withDraft = [...journals, claim('j4', '2026-04-01', 999999, 'RECEIVE', { status: JOURNAL_STATUS.DRAFT })];
    const rows = contactLedger('c1', withDraft);
    expect(rows.length).toBe(3);
  });
});

describe('outstanding — payment allocation suggestion', () => {
  const items = [
    { journal: { id: 'j1' }, outstanding: 100000 },
    { journal: { id: 'j2' }, outstanding: 50000 },
    { journal: { id: 'j3' }, outstanding: 25000 },
  ];

  it('applies a payment to the oldest item first', () => {
    expect(suggestAllocation(60000, items)).toEqual([{ targetJournalId: 'j1', amountMinor: 60000 }]);
  });

  it('spills over into the next item once the first is covered', () => {
    expect(suggestAllocation(130000, items)).toEqual([
      { targetJournalId: 'j1', amountMinor: 100000 },
      { targetJournalId: 'j2', amountMinor: 30000 },
    ]);
  });

  it('never allocates more than the payment', () => {
    const out = suggestAllocation(1000, items);
    expect(out.reduce((s, a) => s + a.amountMinor, 0)).toBe(1000);
  });

  it('stops when the payment exceeds everything owed', () => {
    const out = suggestAllocation(999999, items);
    expect(out.reduce((s, a) => s + a.amountMinor, 0)).toBe(175000);
  });
});

describe('outstanding — ageing', () => {
  it('reports days overdue, negative when not yet due', () => {
    expect(daysOverdue('2026-03-01', '2026-03-15')).toBe(14);
    expect(daysOverdue('2026-03-20', '2026-03-15')).toBe(-5);
    expect(daysOverdue('', '2026-03-15')).toBeNull();
  });

  it('buckets items by how overdue they are', () => {
    const today = '2026-06-01';
    const items = [
      { journal: { dueDate: '2026-07-01' }, outstanding: 1000 }, // not due
      { journal: { dueDate: '2026-05-20' }, outstanding: 2000 }, // 12 days
      { journal: { dueDate: '2026-04-20' }, outstanding: 3000 }, // 42 days
      { journal: { dueDate: '2026-01-01' }, outstanding: 4000 }, // 151 days
    ];
    const b = ageingBuckets(items, today);
    expect(b.current).toBe(1000);
    expect(b.d30).toBe(2000);
    expect(b.d60).toBe(3000);
    expect(b.d90).toBe(4000);
    expect(b.total).toBe(10000);
  });

  it('treats an item with no due date as not yet due', () => {
    const b = ageingBuckets([{ journal: { dueDate: '' }, outstanding: 5000 }], '2026-06-01');
    expect(b.current).toBe(5000);
  });
});
