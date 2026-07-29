/**
 * transactions.test.js — the transaction builders.
 *
 * These tests are about ONE thing above all: that money moves in the direction
 * the user meant. A Spend Money entry that credits the expense and debits the
 * bank is perfectly balanced, passes every check in posting.js, and is
 * completely wrong. Only a direction test catches it.
 */

import { describe, it, expect } from './harness.js';
import {
  buildMoneyJournal, buildTransferJournal, buildManualJournal,
  blankMoneyForm, blankManualForm, moneyFormFromJournal,
} from '../domain/transactions.js';
import { assertBalanced, validateJournal, prepareJournal } from '../domain/posting.js';
import { JOURNAL_TYPE, MULTI_CURRENCY } from '../data/schema.js';
import { lookupRate, rateId } from '../domain/fx.js';

const BASE = 'HKD';

const ACCOUNTS = [
  { id: 'bank', code: '1000', name: 'Bank', type: 'ASSET', subType: 'BANK', currency: 'HKD', isBank: true, isArchived: false },
  { id: 'usdbank', code: '1001', name: 'Bank USD', type: 'ASSET', subType: 'BANK', currency: 'USD', isBank: true, isArchived: false },
  { id: 'rent', code: '6050', name: 'Rent', type: 'EXPENSE', subType: 'EXPENSE', currency: MULTI_CURRENCY, isArchived: false },
  { id: 'power', code: '6100', name: 'Utilities', type: 'EXPENSE', subType: 'EXPENSE', currency: MULTI_CURRENCY, isArchived: false },
  { id: 'sales', code: '4000', name: 'Sales', type: 'REVENUE', subType: 'REVENUE', currency: MULTI_CURRENCY, isArchived: false },
  { id: 'fx', code: '7500', name: 'FX', type: 'EXPENSE', subType: 'OTHER_EXPENSE', currency: MULTI_CURRENCY, isArchived: false },
];

const CTX = { baseCurrency: BASE, userId: 'u1', timestamp: '2026-03-15T00:00:00Z' };
const POSTING_CTX = {
  baseCurrency: BASE,
  accountsById: new Map(ACCOUNTS.map((a) => [a.id, a])),
  lockDate: '',
  fxGainLossAccountId: 'fx',
};

/** Find the line posting to a given account. */
const lineFor = (journal, accountId) => journal.lines.find((l) => l.accountId === accountId);

/* ------------------------------------------------------------------ */

describe('builders — Spend Money direction', () => {
  const form = {
    ...blankMoneyForm('2026-03-15', BASE, 'bank'),
    narration: 'March rent',
    rows: [{ accountId: 'rent', description: '', amountMinor: 1200000, contactId: '' }],
  };
  const journal = buildMoneyJournal(form, JOURNAL_TYPE.SPEND, CTX);

  it('debits the expense — value flows INTO the expense account', () => {
    expect(lineFor(journal, 'rent').amountMinor).toBe(1200000);
  });

  it('credits the bank — money LEAVES the bank', () => {
    // If this ever flips, every payment would increase the bank balance.
    expect(lineFor(journal, 'bank').amountMinor).toBe(-1200000);
  });

  it('balances', () => {
    expect(() => assertBalanced(journal)).notToThrow();
  });

  it('passes validation', () => {
    expect(validateJournal(journal, POSTING_CTX).filter((i) => i.severity === 'error')).toEqual([]);
  });

  it('records the user-typed amount as positive on the form', () => {
    // The form must never require the user to type a minus sign.
    expect(form.rows[0].amountMinor > 0).toBeTruthy();
  });
});

describe('builders — Receive Money direction', () => {
  const form = {
    ...blankMoneyForm('2026-03-15', BASE, 'bank'),
    narration: 'Consulting fee',
    rows: [{ accountId: 'sales', description: '', amountMinor: 500000, contactId: '' }],
  };
  const journal = buildMoneyJournal(form, JOURNAL_TYPE.RECEIVE, CTX);

  it('credits revenue — revenue has a credit normal balance', () => {
    expect(lineFor(journal, 'sales').amountMinor).toBe(-500000);
  });

  it('debits the bank — money ARRIVES in the bank', () => {
    expect(lineFor(journal, 'bank').amountMinor).toBe(500000);
  });

  it('balances', () => {
    expect(() => assertBalanced(journal)).notToThrow();
  });

  it('is the exact mirror of an equivalent Spend', () => {
    const spend = buildMoneyJournal(
      { ...form, rows: [{ accountId: 'sales', description: '', amountMinor: 500000, contactId: '' }] },
      JOURNAL_TYPE.SPEND, CTX,
    );
    expect(lineFor(spend, 'bank').amountMinor).toBe(-lineFor(journal, 'bank').amountMinor);
  });
});

describe('builders — multi-line splits', () => {
  const form = {
    ...blankMoneyForm('2026-03-15', BASE, 'bank'),
    rows: [
      { accountId: 'rent', description: 'Office', amountMinor: 800000, contactId: '' },
      { accountId: 'power', description: 'Electricity', amountMinor: 150000, contactId: '' },
    ],
  };
  const journal = buildMoneyJournal(form, JOURNAL_TYPE.SPEND, CTX);

  it('creates one bank line for the combined total, not one per row', () => {
    const bankLines = journal.lines.filter((l) => l.accountId === 'bank');
    expect(bankLines.length).toBe(1);
    expect(bankLines[0].amountMinor).toBe(-950000);
  });

  it('keeps each category line separate', () => {
    expect(lineFor(journal, 'rent').amountMinor).toBe(800000);
    expect(lineFor(journal, 'power').amountMinor).toBe(150000);
  });

  it('balances', () => {
    expect(() => assertBalanced(journal)).notToThrow();
  });

  it('numbers the lines sequentially from 1', () => {
    expect(journal.lines.map((l) => l.lineNo)).toEqual([1, 2, 3]);
  });

  it('gives every line an id', () => {
    expect(journal.lines.every((l) => Boolean(l.id))).toBeTruthy();
  });

  it('ignores rows with no account or no amount', () => {
    const withJunk = buildMoneyJournal({
      ...form,
      rows: [...form.rows, { accountId: '', description: '', amountMinor: 0, contactId: '' }],
    }, JOURNAL_TYPE.SPEND, CTX);
    expect(withJunk.lines.length).toBe(3);
  });
});

describe('builders — foreign currency spend', () => {
  const form = {
    ...blankMoneyForm('2026-03-15', BASE, 'usdbank'),
    currency: 'USD',
    fxRate: 7.8,
    rows: [{ accountId: 'rent', description: '', amountMinor: 100000, contactId: '' }],
  };
  const journal = buildMoneyJournal(form, JOURNAL_TYPE.SPEND, CTX);

  it('keeps the original currency amount on each line', () => {
    expect(lineFor(journal, 'rent').amountMinor).toBe(100000);
    expect(lineFor(journal, 'rent').currency).toBe('USD');
  });

  it('stores the converted base amount alongside it', () => {
    // 1,000.00 USD at 7.8 -> 7,800.00 HKD
    expect(lineFor(journal, 'rent').baseAmountMinor).toBe(780000);
    expect(lineFor(journal, 'usdbank').baseAmountMinor).toBe(-780000);
  });

  it('stores the rate used', () => {
    expect(lineFor(journal, 'rent').fxRate).toBe(7.8);
  });

  it('balances in base currency', () => {
    expect(() => assertBalanced(journal)).notToThrow();
  });

  it('passes validation — a USD line into a USD bank account is allowed', () => {
    expect(validateJournal(journal, POSTING_CTX).filter((i) => i.severity === 'error')).toEqual([]);
  });
});

describe('builders — transfers', () => {
  it('credits the source and debits the destination', () => {
    const journal = buildTransferJournal({
      id: '', date: '2026-03-15', fromAccountId: 'bank', toAccountId: 'usdbank',
      reference: '', narration: 'Top up USD',
      fromCurrency: 'HKD', fromAmountMinor: 780000, fromFxRate: 1,
      toCurrency: 'HKD', toAmountMinor: 780000, toFxRate: 1,
      status: 'POSTED',
    }, CTX);
    expect(lineFor(journal, 'bank').amountMinor).toBe(-780000);
    expect(lineFor(journal, 'usdbank').amountMinor).toBe(780000);
    expect(() => assertBalanced(journal)).notToThrow();
  });

  it('treats the amount as positive however the user typed it', () => {
    const journal = buildTransferJournal({
      id: '', date: '2026-03-15', fromAccountId: 'bank', toAccountId: 'usdbank',
      reference: '', narration: '',
      fromCurrency: 'HKD', fromAmountMinor: -780000, fromFxRate: 1,
      toCurrency: 'HKD', toAmountMinor: -780000, toFxRate: 1,
      status: 'POSTED',
    }, CTX);
    expect(lineFor(journal, 'bank').amountMinor).toBe(-780000);
    expect(lineFor(journal, 'usdbank').amountMinor).toBe(780000);
  });

  it('handles a cross-currency transfer where both rates agree', () => {
    // 7,800 HKD out, 1,000 USD in, at 7.8 — the same 7,800 HKD both sides.
    const journal = buildTransferJournal({
      id: '', date: '2026-03-15', fromAccountId: 'bank', toAccountId: 'usdbank',
      reference: '', narration: '',
      fromCurrency: 'HKD', fromAmountMinor: 780000, fromFxRate: 1,
      toCurrency: 'USD', toAmountMinor: 100000, toFxRate: 7.8,
      status: 'POSTED',
    }, CTX);
    expect(() => assertBalanced(journal)).notToThrow();
  });

  it('rejects a cross-currency transfer whose rates contradict each other', () => {
    // 7,800 HKD out but only 500 USD in at 7.8 = 3,900 HKD. That 3,900 gap is
    // not rounding — one of the two figures is wrong, and the engine must say
    // so rather than quietly inventing an FX loss.
    const journal = buildTransferJournal({
      id: '', date: '2026-03-15', fromAccountId: 'bank', toAccountId: 'usdbank',
      reference: '', narration: '',
      fromCurrency: 'HKD', fromAmountMinor: 780000, fromFxRate: 1,
      toCurrency: 'USD', toAmountMinor: 50000, toFxRate: 7.8,
      status: 'POSTED',
    }, CTX);
    const errors = validateJournal(journal, POSTING_CTX).filter((i) => i.severity === 'error');
    expect(errors.map((e) => e.code)).toContain('OUT_OF_BALANCE');
  });
});

describe('builders — manual journals', () => {
  it('collapses debit and credit columns into signed amounts', () => {
    const journal = buildManualJournal({
      ...blankManualForm('2026-03-15', BASE),
      rows: [
        { accountId: 'rent', description: 'Accrual', debitMinor: 50000, creditMinor: 0, currency: BASE, fxRate: 1, contactId: '' },
        { accountId: 'bank', description: '', debitMinor: 0, creditMinor: 50000, currency: BASE, fxRate: 1, contactId: '' },
      ],
    }, CTX);
    expect(lineFor(journal, 'rent').amountMinor).toBe(50000);
    expect(lineFor(journal, 'bank').amountMinor).toBe(-50000);
    expect(() => assertBalanced(journal)).notToThrow();
  });

  it('drops rows with neither a debit nor a credit', () => {
    const journal = buildManualJournal({
      ...blankManualForm('2026-03-15', BASE),
      rows: [
        { accountId: 'rent', description: '', debitMinor: 50000, creditMinor: 0, currency: BASE, fxRate: 1, contactId: '' },
        { accountId: 'bank', description: '', debitMinor: 0, creditMinor: 50000, currency: BASE, fxRate: 1, contactId: '' },
        { accountId: 'power', description: '', debitMinor: 0, creditMinor: 0, currency: BASE, fxRate: 1, contactId: '' },
      ],
    }, CTX);
    expect(journal.lines.length).toBe(2);
  });

  it('forces rate 1 on base-currency rows', () => {
    const journal = buildManualJournal({
      ...blankManualForm('2026-03-15', BASE),
      rows: [
        { accountId: 'rent', description: '', debitMinor: 50000, creditMinor: 0, currency: BASE, fxRate: 99, contactId: '' },
        { accountId: 'bank', description: '', debitMinor: 0, creditMinor: 50000, currency: BASE, fxRate: 99, contactId: '' },
      ],
    }, CTX);
    expect(lineFor(journal, 'rent').fxRate).toBe(1);
  });
});

describe('builders — round-tripping a journal back into its form', () => {
  const accountsById = new Map(ACCOUNTS.map((a) => [a.id, a]));

  it('recovers the bank account, rows and positive amounts from a Spend', () => {
    const original = {
      ...blankMoneyForm('2026-03-15', BASE, 'bank'),
      narration: 'Rent', reference: 'CHQ-1',
      rows: [{ accountId: 'rent', description: 'Office', amountMinor: 1200000, contactId: '' }],
    };
    const journal = buildMoneyJournal(original, JOURNAL_TYPE.SPEND, CTX);
    const recovered = moneyFormFromJournal({ ...journal, id: 'j1' }, accountsById);

    expect(recovered.bankAccountId).toBe('bank');
    expect(recovered.rows.length).toBe(1);
    expect(recovered.rows[0].accountId).toBe('rent');
    // Shown positive again — the form never displays a minus sign.
    expect(recovered.rows[0].amountMinor).toBe(1200000);
    expect(recovered.narration).toBe('Rent');
  });

  it('recovers a Receive without flipping its direction', () => {
    const original = {
      ...blankMoneyForm('2026-03-15', BASE, 'bank'),
      rows: [{ accountId: 'sales', description: '', amountMinor: 500000, contactId: '' }],
    };
    const journal = buildMoneyJournal(original, JOURNAL_TYPE.RECEIVE, CTX);
    const recovered = moneyFormFromJournal({ ...journal, id: 'j2' }, accountsById);

    expect(recovered.bankAccountId).toBe('bank');
    expect(recovered.rows[0].amountMinor).toBe(500000);

    // Rebuilding from the recovered form must give the identical journal.
    const rebuilt = buildMoneyJournal(recovered, JOURNAL_TYPE.RECEIVE, CTX);
    expect(lineFor(rebuilt, 'bank').amountMinor).toBe(lineFor(journal, 'bank').amountMinor);
    expect(lineFor(rebuilt, 'sales').amountMinor).toBe(lineFor(journal, 'sales').amountMinor);
  });

  it('survives a full edit round-trip through prepareJournal', () => {
    const original = {
      ...blankMoneyForm('2026-03-15', BASE, 'usdbank'),
      currency: 'USD', fxRate: 7.8,
      rows: [{ accountId: 'rent', description: '', amountMinor: 100000, contactId: '' }],
    };
    const journal = prepareJournal(buildMoneyJournal(original, JOURNAL_TYPE.SPEND, CTX), POSTING_CTX);
    const recovered = moneyFormFromJournal({ ...journal, id: 'j3' }, accountsById);
    const rebuilt = prepareJournal(buildMoneyJournal(recovered, JOURNAL_TYPE.SPEND, CTX), POSTING_CTX);

    expect(() => assertBalanced(rebuilt)).notToThrow();
    expect(rebuilt.lines.length).toBe(journal.lines.length);
    expect(lineFor(rebuilt, 'rent').baseAmountMinor).toBe(lineFor(journal, 'rent').baseAmountMinor);
  });
});

/* ------------------------------------------------------------------ */

describe('fx — rate lookup', () => {
  const rates = [
    { id: rateId('2026-03-01', 'USD', 'HKD'), date: '2026-03-01', fromCurrency: 'USD', toCurrency: 'HKD', rate: 7.80, source: 'api' },
    { id: rateId('2026-03-10', 'USD', 'HKD'), date: '2026-03-10', fromCurrency: 'USD', toCurrency: 'HKD', rate: 7.82, source: 'api' },
    { id: rateId('2026-03-20', 'USD', 'HKD'), date: '2026-03-20', fromCurrency: 'USD', toCurrency: 'HKD', rate: 7.85, source: 'api' },
  ];

  it('returns 1 for an identical pair', () => {
    expect(lookupRate(rates, 'HKD', 'HKD', '2026-03-15').rate).toBe(1);
  });

  it('uses the most recent rate on or before the date', () => {
    expect(lookupRate(rates, 'USD', 'HKD', '2026-03-15').rate).toBe(7.82);
  });

  it('never uses a future rate — that would be hindsight', () => {
    // 2026-03-20 exists but must not be used to value a 15 March transaction,
    // or the report would change retrospectively as new rates arrive.
    expect(lookupRate(rates, 'USD', 'HKD', '2026-03-15').date).toBe('2026-03-10');
  });

  it('matches the exact date when one exists', () => {
    expect(lookupRate(rates, 'USD', 'HKD', '2026-03-10').rate).toBe(7.82);
  });

  it('inverts a stored pair to answer the reverse question', () => {
    const result = lookupRate(rates, 'HKD', 'USD', '2026-03-15');
    expect(result.rate).toBeCloseTo(1 / 7.82, 1e-9);
  });

  it('returns null when nothing is known yet', () => {
    expect(lookupRate(rates, 'USD', 'HKD', '2026-02-01')).toBeNull();
    expect(lookupRate(rates, 'EUR', 'HKD', '2026-03-15')).toBeNull();
  });

  it('builds a deterministic id so re-syncing overwrites rather than duplicates', () => {
    expect(rateId('2026-03-01', 'usd', 'hkd')).toBe(rateId('2026-03-01', 'USD', 'HKD'));
  });
});
