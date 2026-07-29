/**
 * balances.js — the shared foundation under every report.
 *
 * All four reports are built from one primitive: the sum of base-currency
 * postings to each account, over some date range. P&L is that sum for revenue
 * and expense accounts over a period; the Balance Sheet is the same sum for
 * asset/liability/equity accounts from the beginning of time to a date. Doing
 * this once means the reports cannot disagree with each other.
 *
 * TWO KINDS OF QUESTION, and conflating them is the classic reporting bug:
 *
 *   MOVEMENT  — how much flowed through this account between two dates.
 *               Correct for P&L accounts, which measure a period.
 *   POSITION  — what this account totals from the start of the ledger up to a
 *               date. Correct for Balance Sheet accounts, which measure a
 *               moment.
 *
 * A Balance Sheet built from movement figures shows only the change in cash
 * during the period instead of the cash you hold, and will not balance.
 *
 * ONLY POSTED JOURNALS COUNT. Drafts are excluded everywhere — a draft is not
 * yet part of the record — and voided entries likewise.
 */

import { ACCOUNT_TYPE, JOURNAL_STATUS, NORMAL_BALANCE, PROFIT_LOSS_TYPES } from '../../data/schema.js';
import { normalizeZero } from '../money.js';

/**
 * @typedef {object} ReportFilter
 * @property {string} [dateFrom]  'YYYY-MM-DD' inclusive; omit for "since the beginning"
 * @property {string} [dateTo]    'YYYY-MM-DD' inclusive
 * @property {string[]} [accountIds]
 * @property {string[]} [contactIds]
 * @property {string[]} [tagIds]
 * @property {string} [currency]  restrict to lines originally in this currency
 */

/**
 * Should this journal be included in a report at all?
 * @param {import('../../data/schema.js').JournalWithLines} journal
 * @returns {boolean}
 */
export function isReportable(journal) {
  return journal.status === JOURNAL_STATUS.POSTED;
}

/**
 * Sum base-currency postings per account.
 *
 * Returns raw ledger sums: DEBIT-POSITIVE. A revenue account will come back
 * negative. Presentation flipping is `toNaturalBalance`'s job, deliberately
 * kept separate so the arithmetic here stays sign-honest and auditable.
 *
 * @param {import('../../data/schema.js').JournalWithLines[]} journals
 * @param {ReportFilter} [filter]
 * @param {Map<string, string[]>} [tagsByJournalId]
 * @returns {Map<string, number>} accountId -> signed minor units
 */
export function accountTotals(journals, filter = {}, tagsByJournalId) {
  /** @type {Map<string, number>} */
  const totals = new Map();
  const wantTags = filter.tagIds && filter.tagIds.length ? new Set(filter.tagIds) : null;
  const wantContacts = filter.contactIds && filter.contactIds.length ? new Set(filter.contactIds) : null;
  const wantAccounts = filter.accountIds && filter.accountIds.length ? new Set(filter.accountIds) : null;

  for (const journal of journals) {
    if (!isReportable(journal)) continue;
    if (filter.dateFrom && journal.date < filter.dateFrom) continue;
    if (filter.dateTo && journal.date > filter.dateTo) continue;

    if (wantTags) {
      const tags = (tagsByJournalId && tagsByJournalId.get(journal.id)) || [];
      if (!tags.some((t) => wantTags.has(t))) continue;
    }

    for (const line of journal.lines || []) {
      if (wantAccounts && !wantAccounts.has(line.accountId)) continue;
      if (filter.currency && line.currency !== filter.currency) continue;
      // A contact may sit on the journal header or on the individual line.
      if (wantContacts && !wantContacts.has(line.contactId) && !wantContacts.has(journal.contactId)) continue;

      totals.set(line.accountId, (totals.get(line.accountId) || 0) + line.baseAmountMinor);
    }
  }
  return totals;
}

/**
 * MOVEMENT: postings within a date range. For P&L accounts.
 * @param {import('../../data/schema.js').JournalWithLines[]} journals
 * @param {ReportFilter} filter
 * @param {Map<string, string[]>} [tagsByJournalId]
 * @returns {Map<string, number>}
 */
export function movementTotals(journals, filter, tagsByJournalId) {
  return accountTotals(journals, filter, tagsByJournalId);
}

/**
 * POSITION: cumulative postings from the beginning of the ledger up to a date.
 * For Balance Sheet accounts.
 * @param {import('../../data/schema.js').JournalWithLines[]} journals
 * @param {string} asAtDate 'YYYY-MM-DD'
 * @param {ReportFilter} [filter]
 * @param {Map<string, string[]>} [tagsByJournalId]
 * @returns {Map<string, number>}
 */
export function positionTotals(journals, asAtDate, filter = {}, tagsByJournalId) {
  // dateFrom is deliberately dropped — a position is always "since inception".
  return accountTotals(journals, { ...filter, dateFrom: undefined, dateTo: asAtDate }, tagsByJournalId);
}

/**
 * Net profit for a period: revenue less expenses, in base currency.
 *
 * Returned as a NATURAL figure — positive means profit — rather than as a raw
 * ledger sum, because every caller wants it that way and flipping it at each
 * call site would eventually be forgotten somewhere.
 *
 * @param {Map<string, number>} totals from movementTotals
 * @param {Map<string, import('../../data/schema.js').Account>} accountsById
 * @returns {number}
 */
export function netProfit(totals, accountsById) {
  let sum = 0;
  for (const [accountId, amount] of totals) {
    const account = accountsById.get(accountId);
    if (!account || !PROFIT_LOSS_TYPES.includes(account.type)) continue;
    // Raw sums are debit-positive: expenses positive, revenue negative.
    // Revenue minus expenses is therefore -(sum of both).
    sum += amount;
  }
  // normalizeZero because `-0` is what `-sum` gives for a break-even period,
  // and a -0 profit fails every equality check it meets.
  return normalizeZero(-sum);
}

/**
 * Accumulated profit from every period up to (but NOT including) a start date.
 *
 * This is what closes the P&L into equity on the Balance Sheet. Without it the
 * Balance Sheet cannot balance: assets reflect every transaction ever made,
 * while equity would only reflect capital contributions.
 *
 * @param {import('../../data/schema.js').JournalWithLines[]} journals
 * @param {Map<string, import('../../data/schema.js').Account>} accountsById
 * @param {string} beforeDate 'YYYY-MM-DD'
 * @returns {number} natural figure; positive means accumulated profit
 */
export function retainedEarningsBefore(journals, accountsById, beforeDate) {
  const priorPeriod = journals.filter((j) => j.date < beforeDate);
  return netProfit(accountTotals(priorPeriod, {}), accountsById);
}

/**
 * Group accounts under their sub-type, with totals — the shape both the P&L
 * and the Balance Sheet render.
 *
 * Accounts with a zero balance AND no activity are dropped: a 40-line chart
 * would otherwise produce a report mostly made of zeroes, burying the figures
 * that matter. An account that moved and landed back at zero IS kept, because
 * that is information.
 *
 * @param {Map<string, number>} totals raw debit-positive sums
 * @param {import('../../data/schema.js').Account[]} accounts
 * @param {string[]} types which ACCOUNT_TYPEs to include
 * @param {object} [opts]
 * @param {boolean} [opts.includeZero=false]
 * @returns {{type: string, subType: string, label: string, accounts: {account: object, amount: number}[], total: number}[]}
 */
export function groupBySubType(totals, accounts, types, opts = {}) {
  const { includeZero = false } = opts;
  /** @type {Map<string, {type: string, subType: string, accounts: any[], total: number}>} */
  const groups = new Map();

  for (const account of accounts) {
    if (!types.includes(account.type)) continue;
    const raw = totals.get(account.id);
    if (raw === undefined && !includeZero) continue;
    const amount = toNatural(raw || 0, account.type);
    if (amount === 0 && raw === undefined && !includeZero) continue;

    const key = `${account.type}|${account.subType}`;
    if (!groups.has(key)) {
      groups.set(key, { type: account.type, subType: account.subType, accounts: [], total: 0 });
    }
    const group = groups.get(key);
    group.accounts.push({ account, amount });
    group.total += amount;
  }

  return [...groups.values()];
}

/**
 * Present a raw ledger sum in the direction a reader expects.
 * @param {number} rawMinor debit-positive
 * @param {string} accountType
 * @returns {number}
 */
export function toNatural(rawMinor, accountType) {
  const multiplier = NORMAL_BALANCE[accountType];
  if (multiplier === undefined) throw new Error(`toNatural: unknown account type "${accountType}"`);
  return normalizeZero(rawMinor * multiplier);
}

/**
 * Cash and bank position at a date — the opening/closing figures the Cash Flow
 * statement is reconciled against.
 * @param {Map<string, number>} totals from positionTotals
 * @param {import('../../data/schema.js').Account[]} accounts
 * @returns {number} natural figure in base currency
 */
export function cashPosition(totals, accounts) {
  let sum = 0;
  for (const account of accounts) {
    if (!account.isBank) continue;
    sum += toNatural(totals.get(account.id) || 0, account.type);
  }
  return sum;
}

/**
 * Every posting to a set of accounts, oldest first, with a running balance.
 * Backs the Account Transactions (general ledger) report.
 *
 * The opening balance is computed separately from everything before dateFrom,
 * so the running balance is a true continuation of the account's history
 * rather than restarting from zero at the top of the page.
 *
 * @param {import('../../data/schema.js').JournalWithLines[]} journals
 * @param {string} accountId
 * @param {ReportFilter} filter
 * @returns {{opening: number, rows: object[], closing: number}}
 */
export function accountLedger(journals, accountId, filter = {}) {
  const posted = journals.filter(isReportable);

  let opening = 0;
  if (filter.dateFrom) {
    for (const journal of posted) {
      if (journal.date >= filter.dateFrom) continue;
      for (const line of journal.lines || []) {
        if (line.accountId === accountId) opening += line.baseAmountMinor;
      }
    }
  }

  const inRange = posted
    .filter((j) => (!filter.dateFrom || j.date >= filter.dateFrom)
                && (!filter.dateTo || j.date <= filter.dateTo))
    .sort((a, b) => (a.date === b.date ? a.id.localeCompare(b.id) : a.date.localeCompare(b.date)));

  let balance = opening;
  const rows = [];
  for (const journal of inRange) {
    for (const line of journal.lines || []) {
      if (line.accountId !== accountId) continue;
      balance += line.baseAmountMinor;
      rows.push({
        journal,
        line,
        // The other side of the entry, so the user can see what this posting
        // was against without opening it — the single most useful column in a
        // general ledger.
        contra: contraAccounts(journal, accountId),
        balance,
      });
    }
  }

  return { opening, rows, closing: balance };
}

/**
 * The account ids on the opposite side of a journal from `accountId`.
 * @param {import('../../data/schema.js').JournalWithLines} journal
 * @param {string} accountId
 * @returns {string[]}
 */
export function contraAccounts(journal, accountId) {
  const self = (journal.lines || []).find((l) => l.accountId === accountId);
  if (!self) return [];
  const wantOpposite = self.baseAmountMinor > 0;
  const others = (journal.lines || []).filter((l) => (
    l.accountId !== accountId && (wantOpposite ? l.baseAmountMinor < 0 : l.baseAmountMinor > 0)
  ));
  return [...new Set(others.map((l) => l.accountId))];
}

/**
 * Balance per account per period bucket — backs the trend charts.
 * @param {import('../../data/schema.js').JournalWithLines[]} journals
 * @param {string[]} months 'YYYY-MM' buckets, chronological
 * @param {Map<string, import('../../data/schema.js').Account>} accountsById
 * @returns {{month: string, revenue: number, expenses: number, profit: number}[]}
 */
export function monthlyProfitSeries(journals, months, accountsById) {
  return months.map((month) => {
    let revenue = 0;
    let expenses = 0;
    for (const journal of journals) {
      if (!isReportable(journal) || !journal.date.startsWith(month)) continue;
      for (const line of journal.lines || []) {
        const account = accountsById.get(line.accountId);
        if (!account) continue;
        if (account.type === ACCOUNT_TYPE.REVENUE) revenue += -line.baseAmountMinor;
        else if (account.type === ACCOUNT_TYPE.EXPENSE) expenses += line.baseAmountMinor;
      }
    }
    return { month, revenue, expenses, profit: revenue - expenses };
  });
}
