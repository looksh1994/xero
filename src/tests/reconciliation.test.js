/**
 * reconciliation.test.js — statement parsing, matching and bank rules.
 *
 * The property that matters most in the parser: a row it cannot read is
 * REPORTED, never silently dropped and never defaulted to zero. A statement
 * importer that quietly skips rows produces a reconciliation that can never be
 * made to balance, and the user has no way to find out why.
 */

import { describe, it, expect } from './harness.js';
import {
  splitCsv, detectColumns, inferDateOrder, parseDate, parseCsvStatement,
  parseOfxStatement, parseStatement, dedupeHash, splitDuplicates,
  statementTemplateRows, STATEMENT_TEMPLATE_COLUMNS,
} from '../domain/reconciliation/parse.js';
import { toCsv } from '../app/export-csv.js';
import {
  daysApart, normalizeDescription, describeSimilarity, scoreCandidate,
  suggestMatches, isAutoSelectable, findTransferCounterparts,
  reconciliationStatus, CONFIDENCE,
} from '../domain/reconciliation/matching.js';
import {
  testCondition, testRule, firstMatchingRule, applyRules, previewRule,
  validateRule, describeRule, RULE_FIELD, RULE_OP, blankRule,
} from '../domain/reconciliation/rules.js';
import {
  buildMemory, memoryKey, proposeForLine, planAutoReconcile, summarizePlan, AUTO_METHOD,
} from '../domain/reconciliation/autopilot.js';
import { JOURNAL_STATUS, JOURNAL_TYPE } from '../data/schema.js';

/* ================================================================== *
 * CSV parsing
 * ================================================================== */

describe('parse — CSV splitting', () => {
  it('splits plain rows', () => {
    expect(splitCsv('a,b,c\n1,2,3')).toEqual([['a', 'b', 'c'], ['1', '2', '3']]);
  });

  it('honours quoted fields containing commas', () => {
    expect(splitCsv('a,"b,c",d')).toEqual([['a', 'b,c', 'd']]);
  });

  it('handles escaped quotes', () => {
    expect(splitCsv('a,"say ""hi""",c')).toEqual([['a', 'say "hi"', 'c']]);
  });

  it('handles CRLF line endings', () => {
    expect(splitCsv('a,b\r\n1,2')).toEqual([['a', 'b'], ['1', '2']]);
  });

  it('strips a UTF-8 BOM so the first header is still recognised', () => {
    expect(splitCsv('﻿Date,Amount\n2026-01-01,5')[0][0]).toBe('Date');
  });

  it('drops entirely blank rows', () => {
    expect(splitCsv('a,b\n\n1,2').length).toBe(2);
  });
});

describe('parse — column detection', () => {
  it('finds standard headings', () => {
    const cols = detectColumns(['Date', 'Description', 'Amount']);
    expect(cols.date).toBe(0);
    expect(cols.description).toBe(1);
    expect(cols.amount).toBe(2);
  });

  it('finds debit/credit pairs', () => {
    const cols = detectColumns(['Date', 'Narrative', 'Debit', 'Credit']);
    expect(cols.debit).toBe(2);
    expect(cols.credit).toBe(3);
  });

  it('copes with bank-specific wording', () => {
    const cols = detectColumns(['Transaction Date', 'Particulars', 'Money Out', 'Money In']);
    expect(cols.date).toBe(0);
    expect(cols.debit).toBe(2);
    expect(cols.credit).toBe(3);
  });

  it('does not assign the same column twice', () => {
    const cols = detectColumns(['Date', 'Description', 'Amount', 'Balance']);
    const used = [cols.date, cols.description, cols.amount, cols.balance].filter((i) => i >= 0);
    expect(new Set(used).size).toBe(used.length);
  });
});

describe('parse — date handling', () => {
  it('reads ISO dates', () => {
    expect(parseDate('2026-03-15', 'ISO')).toBe('2026-03-15');
  });

  it('reads day-first dates', () => {
    expect(parseDate('15/03/2026', 'DMY')).toBe('2026-03-15');
  });

  it('reads month-first dates', () => {
    expect(parseDate('03/15/2026', 'MDY')).toBe('2026-03-15');
  });

  it('lets an out-of-range component override the assumed order', () => {
    // 25 cannot be a month, so this is day-first whatever the file suggested.
    expect(parseDate('25/03/2026', 'MDY')).toBe('2026-03-25');
  });

  it('reads named months in both orders', () => {
    expect(parseDate('15 Mar 2026', 'DMY')).toBe('2026-03-15');
    expect(parseDate('Mar 15, 2026', 'MDY')).toBe('2026-03-15');
  });

  it('expands two-digit years sensibly', () => {
    expect(parseDate('15/03/26', 'DMY')).toBe('2026-03-15');
    expect(parseDate('15/03/98', 'DMY')).toBe('1998-03-15');
  });

  it('rejects dates that do not exist', () => {
    expect(parseDate('31/02/2026', 'DMY')).toBeNull();
    expect(parseDate('not a date', 'DMY')).toBeNull();
    expect(parseDate('', 'DMY')).toBeNull();
  });

  it('infers day-first when a day exceeds 12', () => {
    expect(inferDateOrder(['01/02/2026', '25/03/2026'])).toEqual({ order: 'DMY', certain: true });
  });

  it('infers month-first when a month position exceeds 12', () => {
    expect(inferDateOrder(['01/25/2026', '02/03/2026'])).toEqual({ order: 'MDY', certain: true });
  });

  it('admits uncertainty when every date is ambiguous', () => {
    // This is the case that silently corrupts dates in most importers.
    expect(inferDateOrder(['01/02/2026', '03/04/2026'])).toEqual({ order: 'DMY', certain: false });
  });

  it('recognises ISO files as certain', () => {
    expect(inferDateOrder(['2026-01-02', '2026-03-04']).certain).toBeTruthy();
  });
});

describe('parse — CSV statements', () => {
  const csv = [
    'Date,Description,Amount',
    '15/03/2026,STARBUCKS #4821 LONDON,-4.50',
    '16/03/2026,SALARY ACME LTD,"2,500.00"',
    '25/03/2026,TESCO STORES 3241,-38.20',
  ].join('\n');

  const result = parseCsvStatement(csv, { currency: 'GBP' });

  it('reads every valid row', () => {
    expect(result.lines.length).toBe(3);
    expect(result.rejected.length).toBe(0);
  });

  it('preserves the sign — negatives are money out', () => {
    expect(result.lines[0].amountMinor).toBe(-450);
    expect(result.lines[1].amountMinor).toBe(250000);
  });

  it('handles quoted thousands separators', () => {
    expect(result.lines[1].amountMinor).toBe(250000);
  });

  it('resolves the date order from the whole file', () => {
    expect(result.lines[0].date).toBe('2026-03-15');
    expect(result.dateFormat).toBe('DMY');
  });

  it('records the source row number for troubleshooting', () => {
    expect(result.lines[0].rowNumber).toBe(2);
  });

  it('reports unreadable rows instead of dropping them', () => {
    const bad = parseCsvStatement([
      'Date,Description,Amount',
      '15/03/2026,Good row,-4.50',
      'not-a-date,Bad date,-1.00',
      '17/03/2026,Bad amount,N/A',
    ].join('\n'), { currency: 'GBP' });

    expect(bad.lines.length).toBe(1);
    expect(bad.rejected.length).toBe(2);
    expect(bad.rejected[0].reason.includes('date')).toBeTruthy();
    expect(bad.rejected[1].reason.includes('amount')).toBeTruthy();
  });

  it('never reads an unparseable amount as zero', () => {
    const bad = parseCsvStatement('Date,Description,Amount\n15/03/2026,Junk,abc', { currency: 'GBP' });
    expect(bad.lines.length).toBe(0);
    expect(bad.rejected.length).toBe(1);
  });

  it('handles separate debit and credit columns', () => {
    const split = parseCsvStatement([
      'Date,Narrative,Debit,Credit',
      '15/03/2026,Rent,1200.00,',
      '16/03/2026,Sale,,450.00',
    ].join('\n'), { currency: 'GBP' });

    expect(split.lines[0].amountMinor).toBe(-120000);
    expect(split.lines[1].amountMinor).toBe(45000);
  });

  it('skips preamble rows above the real headings', () => {
    const messy = parseCsvStatement([
      'Account Statement',
      'Account: 12345678',
      '',
      'Date,Description,Amount',
      '15/03/2026,Coffee,-4.50',
    ].join('\n'), { currency: 'GBP' });

    expect(messy.lines.length).toBe(1);
    expect(messy.warnings.some((w) => w.includes('above the column headings'))).toBeTruthy();
  });

  it('warns when the date order had to be assumed', () => {
    const ambiguous = parseCsvStatement([
      'Date,Description,Amount',
      '01/02/2026,A,-1.00',
      '03/04/2026,B,-2.00',
    ].join('\n'), { currency: 'GBP' });
    expect(ambiguous.warnings.some((w) => w.includes('ambiguous'))).toBeTruthy();
  });

  it('honours an explicit date order override', () => {
    const forced = parseCsvStatement('Date,Description,Amount\n03/04/2026,A,-1.00',
      { currency: 'GBP', dateOrder: 'MDY' });
    expect(forced.lines[0].date).toBe('2026-03-04');
  });

  it('can invert amounts for banks that export outflows as positive', () => {
    const inverted = parseCsvStatement('Date,Description,Amount\n15/03/2026,Rent,1200.00',
      { currency: 'GBP', invertAmounts: true });
    expect(inverted.lines[0].amountMinor).toBe(-120000);
  });

  it('reports a file with no recognisable header', () => {
    const junk = parseCsvStatement('some,random\ntext,here', { currency: 'GBP' });
    expect(junk.lines.length).toBe(0);
    expect(junk.warnings.length > 0).toBeTruthy();
  });

  it('reports an empty file', () => {
    expect(parseCsvStatement('', {}).warnings.length > 0).toBeTruthy();
  });
});

/* ================================================================== *
 * The import template
 *
 * The template is a promise: fill this in and the import will work. That
 * promise only holds if the template feeds back through the very parser the
 * import uses, so it is exercised here rather than eyeballed.
 * ================================================================== */

describe('parse — statement template', () => {
  const csv = toCsv(statementTemplateRows('2026-03-15'));
  const result = parseStatement(csv, { currency: 'GBP' });

  it('round-trips through the importer with nothing rejected', () => {
    expect(result.rejected.length).toBe(0);
    expect(result.lines.length).toBe(3);
  });

  it('produces no warnings — the user should see a clean import', () => {
    expect(result.warnings.length).toBe(0);
  });

  it('uses ISO dates, so no day-first guess is ever made', () => {
    expect(result.dateFormat).toBe('ISO');
    expect(result.lines[0].date).toBe('2026-03-13');
  });

  it('maps Money In to positive and Money Out to negative', () => {
    // The sign convention is the whole reason the template has two columns.
    expect(result.lines[0].amountMinor).toBe(120000);
    expect(result.lines[1].amountMinor).toBe(-85000);
    expect(result.lines[2].amountMinor).toBe(-6240);
  });

  it('keeps the description and reference columns', () => {
    expect(result.lines[0].description).toBe('ACME TRADING LTD');
    expect(result.lines[0].reference).toBe('INV-1042');
    expect(result.lines[2].reference).toBe('');
  });

  it('anchors the examples to the date it is given', () => {
    const rows = statementTemplateRows('2026-01-01');
    expect(rows[1][0]).toBe('2025-12-30');
    expect(rows[3][0]).toBe('2026-01-01');
  });

  it('leads with the headings the parser detects', () => {
    const columns = detectColumns(STATEMENT_TEMPLATE_COLUMNS);
    expect(columns.date).toBe(0);
    expect(columns.description).toBe(1);
    expect(columns.reference).toBe(2);
    expect(columns.credit).toBe(3);
    expect(columns.debit).toBe(4);
  });
});

describe('parse — OFX statements', () => {
  const ofx = `
    <OFX><BANKTRANLIST>
    <STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20260315120000<TRNAMT>-4.50
    <FITID>ABC123<NAME>STARBUCKS<MEMO>LONDON</STMTTRN>
    <STMTTRN><TRNTYPE>CREDIT<DTPOSTED>20260316<TRNAMT>2500.00
    <FITID>ABC124<NAME>SALARY</STMTTRN>
    </BANKTRANLIST></OFX>`;

  const result = parseOfxStatement(ofx, { currency: 'GBP' });

  it('reads transactions from unclosed SGML tags', () => {
    expect(result.lines.length).toBe(2);
  });

  it('reads OFX dates', () => {
    expect(result.lines[0].date).toBe('2026-03-15');
  });

  it('preserves signs', () => {
    expect(result.lines[0].amountMinor).toBe(-450);
    expect(result.lines[1].amountMinor).toBe(250000);
  });

  it('combines NAME and MEMO, since banks disagree which carries the detail', () => {
    expect(result.lines[0].description).toBe('STARBUCKS — LONDON');
  });

  it('keeps the bank transaction id as the reference', () => {
    expect(result.lines[0].reference).toBe('ABC123');
  });

  it('is chosen by content, not by file extension', () => {
    expect(parseStatement(ofx, { currency: 'GBP' }).lines.length).toBe(2);
    expect(parseStatement('Date,Description,Amount\n15/03/2026,A,-1.00', { currency: 'GBP' }).lines.length).toBe(1);
  });

  it('reports a file with no transactions', () => {
    expect(parseOfxStatement('<OFX></OFX>', {}).warnings.length > 0).toBeTruthy();
  });
});

describe('parse — duplicate detection', () => {
  const line = { date: '2026-03-15', description: 'STARBUCKS', amountMinor: -450 };

  it('produces a stable hash regardless of row position', () => {
    expect(dedupeHash('acc1', { ...line, rowNumber: 2 }))
      .toBe(dedupeHash('acc1', { ...line, rowNumber: 99 }));
  });

  it('distinguishes different accounts', () => {
    expect(dedupeHash('acc1', line) === dedupeHash('acc2', line)).toBeFalsy();
  });

  it('flags a line already in storage', () => {
    const existing = new Set([dedupeHash('acc1', line)]);
    const { fresh, duplicates } = splitDuplicates([line], 'acc1', existing);
    expect(duplicates.length).toBe(1);
    expect(fresh.length).toBe(0);
  });

  it('allows two genuinely identical transactions on the same day', () => {
    // Two identical coffees is normal; only a re-import is a duplicate.
    const existing = new Set([dedupeHash('acc1', line)]);
    const { fresh, duplicates } = splitDuplicates([line, line], 'acc1', existing);
    expect(duplicates.length).toBe(1);
    expect(fresh.length).toBe(1);
  });

  it('treats an untouched file as entirely fresh', () => {
    const { fresh, duplicates } = splitDuplicates([line], 'acc1', new Set());
    expect(fresh.length).toBe(1);
    expect(duplicates.length).toBe(0);
  });
});

/* ================================================================== *
 * Matching
 * ================================================================== */

const CONTACTS = new Map([['c1', { id: 'c1', name: 'Acme Trading' }]]);

function journal(id, date, amountOnBank, over = {}) {
  return {
    id, date, type: 'SPEND', status: JOURNAL_STATUS.POSTED,
    narration: '', reference: '', contactId: '', currency: 'GBP', isOutstanding: false,
    lines: [
      { id: `${id}-1`, accountId: 'bank', amountMinor: amountOnBank, baseAmountMinor: amountOnBank, currency: 'GBP', fxRate: 1, description: '' },
      { id: `${id}-2`, accountId: 'exp', amountMinor: -amountOnBank, baseAmountMinor: -amountOnBank, currency: 'GBP', fxRate: 1, description: '' },
    ],
    ...over,
  };
}

const bankLine = (over = {}) => ({
  id: 'b1', accountId: 'bank', date: '2026-03-15', description: 'STARBUCKS #4821',
  reference: '', currency: 'GBP', amountMinor: -450, status: 'UNMATCHED',
  matchedJournalId: '', importBatchId: '', dedupeHash: '', createdAt: '',
  ...over,
});

/* ================================================================== *
 * Auto-reconcile
 *
 * The feature that can do the most damage fastest: it posts to the ledger in
 * bulk. Every test here is about what it must REFUSE to do unattended — the
 * cases it handles well are the easy half.
 * ================================================================== */

const BANK = 'acc_bank';
const OTHER_BANK = 'acc_savings';
const GROCERIES = 'acc_groceries';
const REPAIRS = 'acc_repairs';

function autoLine(over = {}) {
  return {
    id: 'bnk_1', accountId: BANK, date: '2026-03-15', description: 'TESCO STORES 3241 04MAR',
    reference: '', currency: 'GBP', amountMinor: -4500,
    status: 'UNMATCHED', matchedJournalId: '', ...over,
  };
}

/** A posted spend: money leaves the bank, an expense account takes it. */
function autoSpend(over = {}) {
  const { bankAmount = -4500, codedAccount = GROCERIES, bankAccount = BANK, ...rest } = over;
  return {
    id: 'jrn_1', date: '2026-03-15', type: JOURNAL_TYPE.SPEND, status: JOURNAL_STATUS.POSTED,
    reference: '', narration: 'Tesco', contactId: '',
    lines: [
      { accountId: bankAccount, amountMinor: bankAmount, baseAmountMinor: bankAmount, description: '' },
      { accountId: codedAccount, amountMinor: -bankAmount, baseAmountMinor: -bankAmount, description: '' },
    ],
    ...rest,
  };
}

function autoRule(over = {}) {
  return {
    id: 'rul_1', name: 'Groceries', accountId: '', priority: 10, isActive: true,
    conditionsJson: JSON.stringify({ all: [{ field: 'description', op: 'contains', value: 'TESCO' }] }),
    actionsJson: JSON.stringify({ accountId: GROCERIES, contactId: '', tagIds: [], narration: '' }),
    ...over,
  };
}

function autoCtx(over = {}) {
  return {
    journals: [], allBankLines: [], matchedJournalIds: new Set(),
    contactsById: new Map(), rules: [], memory: new Map(), ...over,
  };
}

describe('autopilot — memory of past codings', () => {
  // The same shop on two visits, printed differently by the bank both times.
  const lines = [
    autoLine({ id: 'bnk_a', description: 'TESCO STORES 3241 04MAR', status: 'MATCHED', matchedJournalId: 'jrn_a' }),
    autoLine({ id: 'bnk_b', description: 'TESCO STORES 9988 12APR', status: 'MATCHED', matchedJournalId: 'jrn_b' }),
  ];
  const journals = [autoSpend({ id: 'jrn_a' }), autoSpend({ id: 'jrn_b', date: '2026-04-12' })];

  it('files both visits under one payee despite the varying junk', () => {
    const memory = buildMemory(lines, journals);
    expect(memory.size).toBe(1);
    expect(memory.get('tesco stores').accountId).toBe(GROCERIES);
    expect(memory.get('tesco stores').uses).toBe(2);
  });

  it('needs more than one past coding — once is not a habit', () => {
    expect(buildMemory([lines[0]], [journals[0]]).size).toBe(0);
  });

  it('refuses to learn a payee coded inconsistently', () => {
    // Sometimes groceries, sometimes repairs: the coding depends on something
    // the automation cannot see, so it must not choose.
    const mixed = buildMemory(lines, [journals[0], autoSpend({ id: 'jrn_b', codedAccount: REPAIRS })]);
    expect(mixed.size).toBe(0);
  });

  it('does not learn from split codings, which are too specific to replay', () => {
    const split = autoSpend({ id: 'jrn_b' });
    split.lines = [
      { accountId: BANK, amountMinor: -4500, baseAmountMinor: -4500, description: '' },
      { accountId: GROCERIES, amountMinor: 2000, baseAmountMinor: 2000, description: '' },
      { accountId: REPAIRS, amountMinor: 2500, baseAmountMinor: 2500, description: '' },
    ];
    expect(buildMemory(lines, [journals[0], split]).size).toBe(0);
  });

  it('does not learn from transfers — those have their own detector', () => {
    const transfer = autoSpend({ id: 'jrn_b', type: JOURNAL_TYPE.TRANSFER, codedAccount: OTHER_BANK });
    expect(buildMemory(lines, [journals[0], transfer]).size).toBe(0);
  });

  it('ignores descriptions too thin to identify a payee', () => {
    expect(memoryKey('PAYMENT 12345678')).toBe('');
    expect(memoryKey('BP')).toBe('');
    expect(memoryKey('TESCO STORES 3241')).toBe('tesco stores');
  });
});

describe('autopilot — what it refuses to decide', () => {
  it('links an entry already in the books rather than posting a second one', () => {
    const journal = autoSpend();
    const { proposal } = proposeForLine(autoLine(), autoCtx({ journals: [journal] }));
    expect(proposal.method).toBe(AUTO_METHOD.LEDGER_MATCH);
    expect(proposal.action.kind).toBe('MATCH');
  });

  it('prefers the existing entry over a rule that would create a new one', () => {
    // The whole point: a rule firing here would record the expense twice and
    // the account would never reconcile.
    const journal = autoSpend();
    const { proposal } = proposeForLine(autoLine(), autoCtx({ journals: [journal], rules: [autoRule()] }));
    expect(proposal.method).toBe(AUTO_METHOD.LEDGER_MATCH);
  });

  it('proposes nothing when two existing entries share the amount', () => {
    const journals = [
      autoSpend({ id: 'jrn_1' }),
      autoSpend({ id: 'jrn_2' }),
    ];
    const { proposal, skip } = proposeForLine(autoLine(), autoCtx({ journals, rules: [autoRule()] }));
    expect(proposal).toBeNull();
    expect(skip.reason.includes('only you can say')).toBeTruthy();
  });

  it('proposes nothing when a same-amount entry exists but nothing corroborates', () => {
    // Same amount, six weeks away, unrelated text: not confident enough to
    // link, and far too risky to post alongside.
    const journal = autoSpend({ date: '2026-02-02', narration: 'Screwfix' });
    const { proposal, skip } = proposeForLine(autoLine(), autoCtx({ journals: [journal], rules: [autoRule()] }));
    expect(proposal).toBeNull();
    expect(skip).toBeTruthy();
  });

  it('applies a rule when the ledger holds nothing at this amount', () => {
    const { proposal } = proposeForLine(autoLine(), autoCtx({ rules: [autoRule()] }));
    expect(proposal.method).toBe(AUTO_METHOD.RULE);
    expect(proposal.action.accountId).toBe(GROCERIES);
  });

  it('falls back to memory when there is no rule', () => {
    const memory = buildMemory(
      [
        autoLine({ id: 'bnk_a', status: 'MATCHED', matchedJournalId: 'jrn_a' }),
        autoLine({ id: 'bnk_b', status: 'MATCHED', matchedJournalId: 'jrn_b' }),
      ],
      [autoSpend({ id: 'jrn_a' }), autoSpend({ id: 'jrn_b' })],
    );
    const { proposal } = proposeForLine(autoLine({ id: 'bnk_new' }), autoCtx({ memory }));
    expect(proposal.method).toBe(AUTO_METHOD.MEMORY);
    expect(proposal.action.accountId).toBe(GROCERIES);
  });

  it('says plainly when it has nothing to go on', () => {
    const { proposal, skip } = proposeForLine(autoLine({ description: 'UNKNOWN DD 88213' }), autoCtx());
    expect(proposal).toBeNull();
    expect(skip.reason.includes('Nothing in the ledger')).toBeTruthy();
  });
});

describe('autopilot — planning a whole statement', () => {
  it('refuses both lines when they compete for the same entry', () => {
    // Two identical £45 lines and one £45 invoice: matching either is a coin
    // toss, and the loser would sit unpaid in the books forever.
    const lines = [
      autoLine({ id: 'bnk_1' }),
      autoLine({ id: 'bnk_2' }),
    ];
    const plan = planAutoReconcile(lines, autoCtx({
      journals: [autoSpend()],
      allBankLines: lines,
    }));
    expect(plan.proposals.length).toBe(0);
    expect(plan.skipped.length).toBe(2);
  });

  it('pairs a transfer once, not once per side', () => {
    const out = autoLine({ id: 'bnk_out', amountMinor: -20000, description: 'TRANSFER TO SAVINGS' });
    const inbound = autoLine({
      id: 'bnk_in', accountId: OTHER_BANK, amountMinor: 20000, description: 'TRANSFER FROM CURRENT',
    });
    const lines = [out, inbound];
    const plan = planAutoReconcile(lines, autoCtx({ allBankLines: lines }));

    expect(plan.proposals.length).toBe(1);
    expect(plan.proposals[0].method).toBe(AUTO_METHOD.TRANSFER);
    // And the other side is neither proposed again nor listed as unfinished.
    expect(plan.skipped.length).toBe(0);
  });

  it('leaves an ambiguous transfer to the user', () => {
    const out = autoLine({ id: 'bnk_out', amountMinor: -20000 });
    const first = autoLine({ id: 'bnk_in1', accountId: OTHER_BANK, amountMinor: 20000 });
    const second = autoLine({ id: 'bnk_in2', accountId: 'acc_third', amountMinor: 20000 });
    const lines = [out, first, second];
    const plan = planAutoReconcile(lines, autoCtx({ allBankLines: lines }));
    expect(plan.proposals.length).toBe(0);
  });

  it('only ever considers unmatched lines', () => {
    const lines = [autoLine({ status: 'MATCHED', matchedJournalId: 'jrn_x' })];
    const plan = planAutoReconcile(lines, autoCtx({ allBankLines: lines, rules: [autoRule()] }));
    expect(plan.proposals.length).toBe(0);
    expect(plan.skipped.length).toBe(0);
  });

  it('summarises a plan by where each decision came from', () => {
    const summary = summarizePlan([
      { method: AUTO_METHOD.RULE }, { method: AUTO_METHOD.RULE }, { method: AUTO_METHOD.MEMORY },
    ]);
    expect(summary.length).toBe(2);
    expect(summary[0].count).toBe(2);
  });
});

describe('matching — description normalisation', () => {
  it('strips card numbers and noise words', () => {
    expect(normalizeDescription('POS PURCHASE STARBUCKS 48213344 04MAR')).toBe('starbucks');
  });

  it('is case and punctuation insensitive', () => {
    expect(normalizeDescription('Tesco-Stores!')).toBe('tesco stores');
  });

  it('scores identical text as 1', () => {
    expect(describeSimilarity('Acme Trading', 'Acme Trading')).toBe(1);
  });

  it('scores a truncated bank description well against a fuller one', () => {
    // Dividing by the smaller token set is what makes this work.
    expect(describeSimilarity('AMAZON MKTPLACE', 'Amazon Marketplace Ltd') >= 0.5).toBeTruthy();
  });

  it('scores unrelated text as 0', () => {
    expect(describeSimilarity('Starbucks', 'Rent payment')).toBe(0);
  });

  it('ignores empty text', () => {
    expect(describeSimilarity('', 'anything')).toBe(0);
  });
});

describe('matching — scoring', () => {
  it('refuses any candidate whose amount differs', () => {
    // The hard gate. A different amount is a different transaction, always.
    expect(scoreCandidate(bankLine(), journal('j1', '2026-03-15', -451), 'bank', CONTACTS)).toBeNull();
  });

  it('scores a same-day same-amount match as EXACT when the text agrees', () => {
    const result = scoreCandidate(
      bankLine(), journal('j1', '2026-03-15', -450, { narration: 'Starbucks coffee' }), 'bank', CONTACTS,
    );
    expect(result.confidence).toBe(CONFIDENCE.EXACT);
  });

  it('accepts a few days of drift, because banks post late', () => {
    const result = scoreCandidate(bankLine(), journal('j1', '2026-03-13', -450), 'bank', CONTACTS);
    expect(result).toBeTruthy();
    expect(result.reasons.some((r) => r.includes('2 days apart'))).toBeTruthy();
  });

  it('rejects a candidate months away even at the same amount', () => {
    expect(scoreCandidate(bankLine(), journal('j1', '2025-11-01', -450), 'bank', CONTACTS)).toBeNull();
  });

  it('rewards a matching reference', () => {
    const withRef = scoreCandidate(
      bankLine({ reference: 'INV-99' }), journal('j1', '2026-03-15', -450, { reference: 'INV-99' }), 'bank', CONTACTS,
    );
    const without = scoreCandidate(bankLine(), journal('j2', '2026-03-15', -450), 'bank', CONTACTS);
    expect(withRef.score > without.score).toBeTruthy();
  });

  it('rewards a contact name appearing in the bank description', () => {
    const result = scoreCandidate(
      bankLine({ description: 'ACME TRADING LTD PAYMENT' }),
      journal('j1', '2026-03-15', -450, { contactId: 'c1' }), 'bank', CONTACTS,
    );
    expect(result.reasons.some((r) => r.includes('Acme Trading'))).toBeTruthy();
  });

  it('ignores journals that never touch the account being reconciled', () => {
    const elsewhere = journal('j1', '2026-03-15', -450);
    elsewhere.lines = elsewhere.lines.map((l) => ({ ...l, accountId: 'other' }));
    expect(scoreCandidate(bankLine(), elsewhere, 'bank', CONTACTS)).toBeNull();
  });
});

describe('matching — suggestions', () => {
  const journals = [
    journal('j1', '2026-03-15', -450, { narration: 'Starbucks' }),
    journal('j2', '2026-03-14', -450, { narration: 'Something else' }),
    journal('j3', '2026-03-15', -999, { narration: 'Wrong amount' }),
    journal('j4', '2026-03-15', -450, { status: JOURNAL_STATUS.DRAFT }),
  ];
  const ctx = { alreadyMatchedJournalIds: new Set(), contactsById: CONTACTS };

  it('returns only same-amount posted candidates', () => {
    const out = suggestMatches(bankLine(), journals, ctx);
    expect(out.map((s) => s.journal.id)).toEqual(['j1', 'j2']);
  });

  it('ranks the best candidate first', () => {
    expect(suggestMatches(bankLine(), journals, ctx)[0].journal.id).toBe('j1');
  });

  it('excludes drafts — an unposted entry is not in the ledger', () => {
    expect(suggestMatches(bankLine(), journals, ctx).some((s) => s.journal.id === 'j4')).toBeFalsy();
  });

  it('excludes journals already matched to another statement line', () => {
    const used = { ...ctx, alreadyMatchedJournalIds: new Set(['j1']) };
    expect(suggestMatches(bankLine(), journals, used).map((s) => s.journal.id)).toEqual(['j2']);
  });

  it('auto-selects only a lone exact match', () => {
    const single = suggestMatches(bankLine(), [journals[0]], ctx);
    expect(isAutoSelectable(single)).toBeTruthy();
  });

  it('never auto-selects when two candidates share the amount', () => {
    // Two candidates is a real choice; pre-selecting invites confirming the
    // wrong one without reading it.
    expect(isAutoSelectable(suggestMatches(bankLine(), journals, ctx))).toBeFalsy();
  });

  it('never auto-selects when there are no candidates', () => {
    expect(isAutoSelectable([])).toBeFalsy();
  });
});

describe('matching — transfers', () => {
  it('finds the mirror line on another account', () => {
    const out = bankLine({ id: 'b1', accountId: 'bank', amountMinor: -50000 });
    const inLine = bankLine({ id: 'b2', accountId: 'savings', amountMinor: 50000, date: '2026-03-16' });
    expect(findTransferCounterparts(out, [out, inLine]).map((l) => l.id)).toEqual(['b2']);
  });

  it('ignores a same-account line', () => {
    const out = bankLine({ id: 'b1', amountMinor: -50000 });
    const same = bankLine({ id: 'b2', amountMinor: 50000 });
    expect(findTransferCounterparts(out, [out, same]).length).toBe(0);
  });

  it('ignores counterparts too far apart in time', () => {
    const out = bankLine({ id: 'b1', accountId: 'bank', amountMinor: -50000, date: '2026-03-01' });
    const late = bankLine({ id: 'b2', accountId: 'savings', amountMinor: 50000, date: '2026-04-01' });
    expect(findTransferCounterparts(out, [out, late]).length).toBe(0);
  });
});

describe('matching — reconciliation status', () => {
  const journals = [journal('j1', '2026-03-15', -450), journal('j2', '2026-03-16', -1000)];
  const lines = [
    bankLine({ id: 'b1', amountMinor: -450, status: 'MATCHED', matchedJournalId: 'j1' }),
    bankLine({ id: 'b2', amountMinor: -1000, status: 'UNMATCHED' }),
  ];
  const status = reconciliationStatus(journals, lines, 'bank');

  it('separates the reconciled balance from the full ledger balance', () => {
    expect(status.ledgerBalance).toBe(-1450);
    expect(status.reconciledBalance).toBe(-450);
    expect(status.unreconciled).toBe(-1000);
  });

  it('counts what is still unmatched', () => {
    expect(status.unmatchedCount).toBe(1);
  });

  it('totals the statement independently of the ledger', () => {
    expect(status.statementBalance).toBe(-1450);
  });

  it('reports zero difference once everything is matched', () => {
    const done = lines.map((l) => ({ ...l, status: 'MATCHED', matchedJournalId: l.id === 'b1' ? 'j1' : 'j2' }));
    expect(reconciliationStatus(journals, done, 'bank').difference).toBe(0);
  });

  it('excludes ignored lines from the statement total', () => {
    const withIgnored = [...lines, bankLine({ id: 'b3', amountMinor: -9999, status: 'IGNORED' })];
    expect(reconciliationStatus(journals, withIgnored, 'bank').statementBalance).toBe(-1450);
  });
});

/* ================================================================== *
 * Bank rules
 * ================================================================== */

const rule = (over = {}) => ({
  id: 'r1', name: 'Coffee', accountId: '', priority: 100,
  conditionsJson: JSON.stringify({ all: [{ field: RULE_FIELD.DESCRIPTION, op: RULE_OP.CONTAINS, value: 'starbucks' }] }),
  actionsJson: JSON.stringify({ accountId: 'meals', contactId: '', tagIds: [], narration: 'Coffee' }),
  isActive: true, createdAt: '',
  ...over,
});

describe('rules — conditions', () => {
  const line = bankLine({ description: 'POS STARBUCKS #4821 LONDON', amountMinor: -450 });

  it('matches on normalised description, so noise does not defeat it', () => {
    expect(testCondition({ field: 'description', op: 'contains', value: 'STARBUCKS' }, line)).toBeTruthy();
  });

  it('supports not-contains', () => {
    expect(testCondition({ field: 'description', op: 'not_contains', value: 'tesco' }, line)).toBeTruthy();
  });

  it('supports starts-with and ends-with', () => {
    expect(testCondition({ field: 'description', op: 'starts_with', value: 'starbucks' }, line)).toBeTruthy();
    expect(testCondition({ field: 'description', op: 'ends_with', value: 'london' }, line)).toBeTruthy();
  });

  it('compares amount magnitudes, ignoring direction', () => {
    expect(testCondition({ field: 'amount', op: 'gt', value: 400 }, line)).toBeTruthy();
    expect(testCondition({ field: 'amount', op: 'lt', value: 400 }, line)).toBeFalsy();
  });

  it('tests direction with its own operators', () => {
    expect(testCondition({ op: 'money_out' }, line)).toBeTruthy();
    expect(testCondition({ op: 'money_in' }, line)).toBeFalsy();
  });

  it('never matches on an empty value', () => {
    expect(testCondition({ field: 'description', op: 'contains', value: '' }, line)).toBeFalsy();
  });
});

describe('rules — whole rules', () => {
  const line = bankLine({ description: 'STARBUCKS LONDON', amountMinor: -450 });

  it('matches when all conditions hold', () => {
    expect(testRule(rule(), line)).toBeTruthy();
  });

  it('does not match an inactive rule', () => {
    expect(testRule(rule({ isActive: false }), line)).toBeFalsy();
  });

  it('respects an account restriction', () => {
    expect(testRule(rule({ accountId: 'other' }), line)).toBeFalsy();
    expect(testRule(rule({ accountId: 'bank' }), line)).toBeTruthy();
  });

  it('requires every condition under "all"', () => {
    const strict = rule({
      conditionsJson: JSON.stringify({ all: [
        { field: 'description', op: 'contains', value: 'starbucks' },
        { field: 'amount', op: 'gt', value: 10000 },
      ] }),
    });
    expect(testRule(strict, line)).toBeFalsy();
  });

  it('requires only one condition under "any"', () => {
    const loose = rule({
      conditionsJson: JSON.stringify({ any: [
        { field: 'description', op: 'contains', value: 'nothing' },
        { field: 'description', op: 'contains', value: 'starbucks' },
      ] }),
    });
    expect(testRule(loose, line)).toBeTruthy();
  });

  it('never matches everything when the conditions list is empty', () => {
    // A half-built rule catching every line would be catastrophic.
    expect(testRule(rule({ conditionsJson: JSON.stringify({ all: [] }) }), line)).toBeFalsy();
  });

  it('ignores a corrupt rule rather than throwing', () => {
    expect(testRule(rule({ conditionsJson: '{broken' }), line)).toBeFalsy();
  });
});

describe('rules — priority and application', () => {
  const line = bankLine({ description: 'STARBUCKS LONDON', amountMinor: -450 });

  it('uses the lowest priority number first', () => {
    const rules = [
      rule({ id: 'low', priority: 200, actionsJson: JSON.stringify({ accountId: 'wrong' }) }),
      rule({ id: 'high', priority: 10, actionsJson: JSON.stringify({ accountId: 'right' }) }),
    ];
    expect(firstMatchingRule(rules, line).id).toBe('high');
    expect(applyRules(rules, line).actions.accountId).toBe('right');
  });

  it('returns null when nothing matches', () => {
    expect(applyRules([rule({ conditionsJson: JSON.stringify({ all: [{ field: 'description', op: 'contains', value: 'zzz' }] }) })], line)).toBeNull();
  });

  it('previews how many lines a rule would catch', () => {
    const lines = [
      bankLine({ id: '1', description: 'STARBUCKS A' }),
      bankLine({ id: '2', description: 'STARBUCKS B' }),
      bankLine({ id: '3', description: 'TESCO' }),
    ];
    expect(previewRule(rule(), lines).count).toBe(2);
  });
});

describe('rules — validation', () => {
  it('accepts a complete rule', () => {
    expect(validateRule(rule())).toEqual([]);
  });

  it('requires a name', () => {
    expect(validateRule(rule({ name: '' })).length > 0).toBeTruthy();
  });

  it('requires a target account', () => {
    const noTarget = rule({ actionsJson: JSON.stringify({ accountId: '' }) });
    expect(validateRule(noTarget).some((p) => p.includes('account'))).toBeTruthy();
  });

  it('requires at least one condition', () => {
    const empty = rule({ conditionsJson: JSON.stringify({ all: [] }) });
    expect(validateRule(empty).some((p) => p.includes('condition'))).toBeTruthy();
  });

  it('requires a value on conditions that need one', () => {
    const blank = rule({ conditionsJson: JSON.stringify({ all: [{ field: 'description', op: 'contains', value: '' }] }) });
    expect(validateRule(blank).some((p) => p.includes('value'))).toBeTruthy();
  });

  it('rejects a freshly blank rule until it is filled in', () => {
    expect(validateRule(blankRule()).length > 0).toBeTruthy();
  });

  it('describes conditions readably', () => {
    expect(describeRule(rule())).toBe('description contains "starbucks"');
  });
});
