/**
 * transactions.js — the convenience wrappers over the posting engine.
 *
 * Spend Money, Receive Money and Transfer are not separate kinds of thing in
 * the ledger. They are all journals; these builders simply construct the right
 * lines so the user never has to think in debits and credits for the common
 * cases. Everything here returns a draft journal that still has to go through
 * validateJournal / prepareJournal — no builder writes to storage, and no
 * builder can bypass the balance rule.
 *
 * SIGN REMINDER (see posting.js): positive = debit, negative = credit.
 *
 *   Spend Money    debit  the expense/asset lines      (money's destination)
 *                  credit the bank account             (money leaves it)
 *
 *   Receive Money  credit the revenue/liability lines  (money's source)
 *                  debit  the bank account             (money arrives in it)
 *
 *   Transfer       credit the source account
 *                  debit  the destination account
 *
 * The user always types POSITIVE amounts. Which side each one lands on is
 * decided here by the transaction type, not by the user remembering to type a
 * minus sign — getting that wrong is the single easiest way to corrupt a set
 * of books.
 */

import { convert, normalizeZero } from './money.js';
import { JOURNAL_STATUS, JOURNAL_TYPE } from '../data/schema.js';
import { newId, nowIso, ID_PREFIX } from '../utils/ids.js';

/**
 * A single row as typed into a Spend/Receive form.
 * @typedef {object} EntryRow
 * @property {string} accountId
 * @property {string} description
 * @property {number} amountMinor  POSITIVE as typed by the user
 * @property {string} contactId
 */

/**
 * The shape the Spend/Receive forms hold in state.
 * @typedef {object} MoneyFormModel
 * @property {string} id                 '' for a new transaction
 * @property {string} date               'YYYY-MM-DD'
 * @property {string} bankAccountId      the account money moves in or out of
 * @property {string} contactId
 * @property {string} reference
 * @property {string} narration
 * @property {string} currency           the transaction currency
 * @property {number} fxRate             currency -> base
 * @property {EntryRow[]} rows
 * @property {boolean} isOutstanding     track as unpaid AR/AP
 * @property {string} dueDate
 * @property {string} status
 */

/**
 * Build the journal for a Spend Money or Receive Money transaction.
 *
 * @param {MoneyFormModel} form
 * @param {'SPEND'|'RECEIVE'} kind
 * @param {object} ctx
 * @param {string} ctx.baseCurrency
 * @param {string} ctx.userId
 * @param {string} [ctx.timestamp]
 * @returns {import('../data/schema.js').JournalWithLines}
 */
export function buildMoneyJournal(form, kind, ctx) {
  const timestamp = ctx.timestamp || nowIso();
  const isSpend = kind === JOURNAL_TYPE.SPEND;

  // Category rows are debits when spending, credits when receiving.
  const rowSign = isSpend ? 1 : -1;

  const rows = form.rows.filter((r) => r.accountId && Number.isInteger(r.amountMinor) && r.amountMinor !== 0);
  const total = rows.reduce((sum, r) => sum + r.amountMinor, 0);

  const line = (accountId, amountMinor, description, contactId) => ({
    id: '',
    journalId: '',
    lineNo: 0,
    accountId,
    description: description || '',
    currency: form.currency,
    // normalizeZero: `rowSign * 0` and `-rowSign * 0` both yield -0 when the
    // sign is negative. See normalizeZero in money.js.
    amountMinor: normalizeZero(amountMinor),
    fxRate: form.fxRate,
    baseAmountMinor: normalizeZero(convert(amountMinor, form.currency, ctx.baseCurrency, form.fxRate)),
    contactId: contactId || '',
  });

  const lines = [
    // The category lines, exactly as the user typed them.
    ...rows.map((r) => line(r.accountId, rowSign * r.amountMinor, r.description, r.contactId || form.contactId)),
    // The bank side: one line for the whole total, on the opposite side.
    line(form.bankAccountId, -rowSign * total, form.narration, form.contactId),
  ];

  return withLineNumbers({
    id: form.id || '',
    date: form.date,
    type: kind,
    status: form.status || JOURNAL_STATUS.POSTED,
    reference: form.reference || '',
    narration: form.narration || '',
    contactId: form.contactId || '',
    currency: form.currency,
    isOutstanding: Boolean(form.isOutstanding),
    dueDate: form.dueDate || '',
    sourceTemplateId: '',
    sourceBankLineId: form.sourceBankLineId || '',
    reversesJournalId: '',
    createdBy: ctx.userId,
    createdAt: timestamp,
    updatedBy: ctx.userId,
    updatedAt: timestamp,
    lines,
  });
}

/**
 * The shape the Transfer form holds.
 * @typedef {object} TransferFormModel
 * @property {string} id
 * @property {string} date
 * @property {string} fromAccountId
 * @property {string} toAccountId
 * @property {string} reference
 * @property {string} narration
 * @property {string} fromCurrency
 * @property {number} fromAmountMinor   positive
 * @property {number} fromFxRate
 * @property {string} toCurrency
 * @property {number} toAmountMinor     positive
 * @property {number} toFxRate
 * @property {string} status
 */

/**
 * Build a transfer between two of the user's own accounts.
 *
 * CROSS-CURRENCY TRANSFERS are the interesting case. Moving 1,000 USD out of a
 * USD account and 7,800 HKD into a HKD account is ONE economic event with two
 * different currency amounts. Each side is recorded in its own currency at its
 * own rate, and the entry balances in the base currency. Any difference
 * between the two base amounts is a genuine realised FX gain or loss — not a
 * rounding artefact — and prepareJournal will refuse to absorb it if it is
 * larger than the rounding tolerance. That refusal is correct: it means the
 * two rates disagree and the user needs to fix one of them.
 *
 * @param {TransferFormModel} form
 * @param {object} ctx
 * @param {string} ctx.baseCurrency
 * @param {string} ctx.userId
 * @param {string} [ctx.timestamp]
 * @returns {import('../data/schema.js').JournalWithLines}
 */
export function buildTransferJournal(form, ctx) {
  const timestamp = ctx.timestamp || nowIso();

  const lines = [
    {
      id: '', journalId: '', lineNo: 0,
      accountId: form.fromAccountId,
      description: form.narration || 'Transfer out',
      currency: form.fromCurrency,
      amountMinor: -Math.abs(form.fromAmountMinor), // credit the source
      fxRate: form.fromFxRate,
      baseAmountMinor: convert(-Math.abs(form.fromAmountMinor), form.fromCurrency, ctx.baseCurrency, form.fromFxRate),
      contactId: '',
    },
    {
      id: '', journalId: '', lineNo: 0,
      accountId: form.toAccountId,
      description: form.narration || 'Transfer in',
      currency: form.toCurrency,
      amountMinor: Math.abs(form.toAmountMinor), // debit the destination
      fxRate: form.toFxRate,
      baseAmountMinor: convert(Math.abs(form.toAmountMinor), form.toCurrency, ctx.baseCurrency, form.toFxRate),
      contactId: '',
    },
  ];

  return withLineNumbers({
    id: form.id || '',
    date: form.date,
    type: JOURNAL_TYPE.TRANSFER,
    status: form.status || JOURNAL_STATUS.POSTED,
    reference: form.reference || '',
    narration: form.narration || '',
    contactId: '',
    currency: form.fromCurrency,
    isOutstanding: false,
    dueDate: '',
    sourceTemplateId: '',
    sourceBankLineId: form.sourceBankLineId || '',
    reversesJournalId: '',
    createdBy: ctx.userId,
    createdAt: timestamp,
    updatedBy: ctx.userId,
    updatedAt: timestamp,
    lines,
  });
}

/**
 * The manual journal form: raw debit/credit rows, for accruals and corrections.
 * @typedef {object} ManualFormModel
 * @property {string} id
 * @property {string} date
 * @property {string} reference
 * @property {string} narration
 * @property {string} contactId
 * @property {string} status
 * @property {{accountId: string, description: string, debitMinor: number,
 *             creditMinor: number, currency: string, fxRate: number, contactId: string}[]} rows
 */

/**
 * Build a manual journal from explicit debit/credit columns.
 * @param {ManualFormModel} form
 * @param {object} ctx
 * @param {string} ctx.baseCurrency
 * @param {string} ctx.userId
 * @param {string} [ctx.timestamp]
 * @returns {import('../data/schema.js').JournalWithLines}
 */
export function buildManualJournal(form, ctx) {
  const timestamp = ctx.timestamp || nowIso();

  const lines = form.rows
    .filter((r) => r.accountId && ((r.debitMinor || 0) !== 0 || (r.creditMinor || 0) !== 0))
    .map((r) => {
      // Collapse the two columns into one signed amount. A row with both
      // filled is rejected by the form before it reaches here.
      const amountMinor = (r.debitMinor || 0) !== 0 ? r.debitMinor : -(r.creditMinor || 0);
      const currency = r.currency || ctx.baseCurrency;
      const fxRate = currency === ctx.baseCurrency ? 1 : r.fxRate;
      return {
        id: '', journalId: '', lineNo: 0,
        accountId: r.accountId,
        description: r.description || '',
        currency,
        amountMinor,
        fxRate,
        baseAmountMinor: convert(amountMinor, currency, ctx.baseCurrency, fxRate),
        contactId: r.contactId || '',
      };
    });

  return withLineNumbers({
    id: form.id || '',
    date: form.date,
    type: JOURNAL_TYPE.MANUAL,
    status: form.status || JOURNAL_STATUS.POSTED,
    reference: form.reference || '',
    narration: form.narration || '',
    contactId: form.contactId || '',
    currency: ctx.baseCurrency,
    isOutstanding: false,
    dueDate: '',
    sourceTemplateId: '',
    sourceBankLineId: '',
    reversesJournalId: '',
    createdBy: ctx.userId,
    createdAt: timestamp,
    updatedBy: ctx.userId,
    updatedAt: timestamp,
    lines,
  });
}

/**
 * Assign ids and sequential line numbers. Lines that already have an id keep
 * it, so editing an existing transaction updates rows in place rather than
 * deleting and recreating them — which keeps the audit diff readable.
 * @param {import('../data/schema.js').JournalWithLines} journal
 * @returns {import('../data/schema.js').JournalWithLines}
 */
export function withLineNumbers(journal) {
  return {
    ...journal,
    lines: journal.lines.map((line, i) => ({
      ...line,
      id: line.id || newId(ID_PREFIX.LINE),
      lineNo: i + 1,
    })),
  };
}

/* ================================================================== *
 * Reading a stored journal back into a form model
 * ================================================================== */

/**
 * Turn a stored Spend/Receive journal back into the form shape, so the user
 * can reopen it in the same form they created it with rather than being
 * dumped into the raw journal grid.
 *
 * Identifying the bank line: it is the line whose account is the one the money
 * moved through. We find it by sign — for a Spend, the bank line is the single
 * credit; for a Receive, the single debit — falling back to the flagged bank
 * account if the shape is unusual (e.g. a split imported from a statement).
 *
 * @param {import('../data/schema.js').JournalWithLines} journal
 * @param {Map<string, import('../data/schema.js').Account>} accountsById
 * @returns {MoneyFormModel}
 */
export function moneyFormFromJournal(journal, accountsById) {
  const isSpend = journal.type === JOURNAL_TYPE.SPEND;
  const bankSideIsNegative = isSpend;

  const candidates = journal.lines.filter((l) => (
    bankSideIsNegative ? l.amountMinor < 0 : l.amountMinor > 0
  ));
  const bankLine = candidates.find((l) => {
    const acc = accountsById.get(l.accountId);
    return acc && acc.isBank;
  }) || candidates[0] || journal.lines[0];

  const rows = journal.lines
    .filter((l) => l.id !== bankLine.id)
    .map((l) => ({
      accountId: l.accountId,
      description: l.description,
      // Rows are always shown positive; the sign is the transaction type's job.
      amountMinor: Math.abs(l.amountMinor),
      contactId: l.contactId,
    }));

  return {
    id: journal.id,
    date: journal.date,
    bankAccountId: bankLine.accountId,
    contactId: journal.contactId,
    reference: journal.reference,
    narration: journal.narration,
    currency: journal.currency || bankLine.currency,
    fxRate: bankLine.fxRate,
    rows,
    isOutstanding: Boolean(journal.isOutstanding),
    dueDate: journal.dueDate || '',
    status: journal.status,
  };
}

/**
 * Turn a stored journal into the manual-entry grid shape.
 * @param {import('../data/schema.js').JournalWithLines} journal
 * @returns {ManualFormModel}
 */
export function manualFormFromJournal(journal) {
  return {
    id: journal.id,
    date: journal.date,
    reference: journal.reference,
    narration: journal.narration,
    contactId: journal.contactId,
    status: journal.status,
    rows: journal.lines.map((l) => ({
      accountId: l.accountId,
      description: l.description,
      debitMinor: l.amountMinor > 0 ? l.amountMinor : 0,
      creditMinor: l.amountMinor < 0 ? -l.amountMinor : 0,
      currency: l.currency,
      fxRate: l.fxRate,
      contactId: l.contactId,
    })),
  };
}

/**
 * Blank form models for a new transaction.
 * @param {string} today 'YYYY-MM-DD'
 * @param {string} baseCurrency
 */
export function blankMoneyForm(today, baseCurrency, bankAccountId = '') {
  return {
    id: '',
    date: today,
    bankAccountId,
    contactId: '',
    reference: '',
    narration: '',
    currency: baseCurrency,
    fxRate: 1,
    rows: [
      { accountId: '', description: '', amountMinor: 0, contactId: '' },
      { accountId: '', description: '', amountMinor: 0, contactId: '' },
    ],
    isOutstanding: false,
    dueDate: '',
    status: JOURNAL_STATUS.POSTED,
  };
}

/** @param {string} today @param {string} baseCurrency */
export function blankManualForm(today, baseCurrency) {
  const row = () => ({
    accountId: '', description: '', debitMinor: 0, creditMinor: 0,
    currency: baseCurrency, fxRate: 1, contactId: '',
  });
  return {
    id: '', date: today, reference: '', narration: '', contactId: '',
    status: JOURNAL_STATUS.POSTED,
    rows: [row(), row()],
  };
}

/** @param {string} today @param {string} baseCurrency */
export function blankTransferForm(today, baseCurrency) {
  return {
    id: '', date: today, fromAccountId: '', toAccountId: '',
    reference: '', narration: '',
    fromCurrency: baseCurrency, fromAmountMinor: 0, fromFxRate: 1,
    toCurrency: baseCurrency, toAmountMinor: 0, toFxRate: 1,
    status: JOURNAL_STATUS.POSTED,
  };
}
