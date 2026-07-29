/**
 * cashflow.js — the cash flow statement, both methods.
 *
 * ── WHAT "CASH" MEANS HERE ──
 *
 * Cash = accounts flagged `isBank` AND of type ASSET. The type check matters:
 * a credit card is flagged `isBank` so it can be reconciled against a
 * statement, but it is a LIABILITY — short-term borrowing, not cash. Counting
 * it as cash would make paying down a card look like cash leaving the
 * business twice.
 *
 * ── THE IDENTITY BOTH METHODS EXPLOIT ──
 *
 * Every journal sums to zero. Split any journal's lines into cash and non-cash
 * and it follows that:
 *
 *       sum(cash lines) = −sum(non-cash lines)
 *
 * So the change in cash can be derived entirely from the NON-cash side. That
 * single fact drives both methods below, and is why they reconcile to the same
 * number by construction rather than by luck:
 *
 *   DIRECT   attributes −(each non-cash line) to that line's own category.
 *            "Cash received from customers, cash paid to suppliers."
 *
 *   INDIRECT starts from net profit and adjusts for the non-cash balance-sheet
 *            movements. "Profit was X, but receivables grew, so cash grew less."
 *
 * Both are −(sum of the same non-cash lines), grouped differently. If they ever
 * disagree, the grouping has a gap — which is exactly what the reconciliation
 * check at the bottom of each result is there to catch.
 *
 * ── TRANSFERS BETWEEN YOUR OWN ACCOUNTS ──
 *
 * A journal whose lines are ALL cash (bank → bank) moves nothing in or out of
 * the business. It has no non-cash lines, so it contributes zero automatically.
 * Journals with NO cash lines (accruals, depreciation) are skipped outright,
 * since including them would show gross category flows that cancel to nothing.
 */

import { ACCOUNT_TYPE, JOURNAL_STATUS, SUBTYPE_INDEX } from '../../data/schema.js';
import { normalizeZero } from '../money.js';

/** Cash flow activity classes, in statement order. */
export const ACTIVITY = {
  OPERATING: 'OPERATING',
  INVESTING: 'INVESTING',
  FINANCING: 'FINANCING',
};

export const ACTIVITY_LABEL = {
  OPERATING: 'Operating activities',
  INVESTING: 'Investing activities',
  FINANCING: 'Financing activities',
};

/**
 * Is this account cash for cash-flow purposes?
 * @param {import('../../data/schema.js').Account} account
 * @returns {boolean}
 */
export function isCashAccount(account) {
  return Boolean(account && account.isBank && account.type === ACCOUNT_TYPE.ASSET);
}

/**
 * Which activity does a non-cash account belong to?
 *
 * The classification follows the current/non-current split already recorded on
 * each sub-type, so it stays consistent with the Balance Sheet rather than
 * being a second, independently-drifting opinion.
 *
 *   OPERATING  trading: revenue, expenses, and the working-capital accounts
 *              that finance them (receivables, payables, inventory, accruals).
 *   INVESTING  buying and selling long-term assets.
 *   FINANCING  capital and long-term borrowing — funding the business itself.
 *
 * @param {import('../../data/schema.js').Account} account
 * @returns {string} an ACTIVITY value
 */
export function activityFor(account) {
  if (!account) return ACTIVITY.OPERATING;

  if (account.type === ACCOUNT_TYPE.REVENUE || account.type === ACCOUNT_TYPE.EXPENSE) {
    return ACTIVITY.OPERATING;
  }
  if (account.type === ACCOUNT_TYPE.EQUITY) return ACTIVITY.FINANCING;

  const meta = SUBTYPE_INDEX[account.subType];
  // `current === true` marks the working-capital sub-types on both sides of the
  // balance sheet; anything long-term is investing (assets) or financing
  // (liabilities).
  if (meta && meta.current === true) return ACTIVITY.OPERATING;

  return account.type === ACCOUNT_TYPE.ASSET ? ACTIVITY.INVESTING : ACTIVITY.FINANCING;
}

/**
 * Net cash movement over a period, taken from the cash accounts themselves.
 * Used as the independent figure both methods must reconcile against.
 *
 * @param {import('../../data/schema.js').JournalWithLines[]} journals
 * @param {Map<string, import('../../data/schema.js').Account>} accountsById
 * @param {{from: string, to: string}} range
 * @returns {number} signed base minor units; positive means cash increased
 */
export function netCashMovement(journals, accountsById, range) {
  let total = 0;
  for (const journal of journals) {
    if (journal.status !== JOURNAL_STATUS.POSTED) continue;
    if (journal.date < range.from || journal.date > range.to) continue;
    for (const line of journal.lines || []) {
      if (isCashAccount(accountsById.get(line.accountId))) total += line.baseAmountMinor;
    }
  }
  return normalizeZero(total);
}

/**
 * Cash held at a date, from the beginning of the ledger.
 * @param {import('../../data/schema.js').JournalWithLines[]} journals
 * @param {Map<string, import('../../data/schema.js').Account>} accountsById
 * @param {string} asAt 'YYYY-MM-DD'
 * @returns {number}
 */
export function cashAt(journals, accountsById, asAt) {
  let total = 0;
  for (const journal of journals) {
    if (journal.status !== JOURNAL_STATUS.POSTED || journal.date > asAt) continue;
    for (const line of journal.lines || []) {
      if (isCashAccount(accountsById.get(line.accountId))) total += line.baseAmountMinor;
    }
  }
  return normalizeZero(total);
}

/**
 * DIRECT METHOD — actual cash receipts and payments, grouped by the account
 * they were for.
 *
 * For every journal that touches cash, each NON-cash line contributes
 * −(its base amount) to cash, categorised under its own account. A sale
 * credited 1,000 to Revenue contributes +1,000 cash received; rent debited 500
 * contributes −500 cash paid.
 *
 * @param {import('../../data/schema.js').JournalWithLines[]} journals
 * @param {Map<string, import('../../data/schema.js').Account>} accountsById
 * @param {{from: string, to: string}} range
 * @returns {{sections: object[], total: number, reconciles: boolean, difference: number}}
 */
export function directCashFlow(journals, accountsById, range) {
  /** @type {Map<string, {activity: string, accounts: Map<string, {account: object, amount: number}>, total: number}>} */
  const sections = new Map();
  for (const activity of Object.values(ACTIVITY)) {
    sections.set(activity, { activity, accounts: new Map(), total: 0 });
  }

  for (const journal of journals) {
    if (journal.status !== JOURNAL_STATUS.POSTED) continue;
    if (journal.date < range.from || journal.date > range.to) continue;

    const lines = journal.lines || [];
    const touchesCash = lines.some((l) => isCashAccount(accountsById.get(l.accountId)));
    // No cash moved, so there is nothing to report. Skipping is important:
    // including such a journal would post equal and opposite amounts into two
    // categories, inflating both while netting to nothing.
    if (!touchesCash) continue;

    for (const line of lines) {
      const account = accountsById.get(line.accountId);
      if (isCashAccount(account)) continue;

      // −(non-cash line) is the cash that moved because of it.
      const cashEffect = -line.baseAmountMinor;
      if (cashEffect === 0) continue;

      const activity = activityFor(account);
      const section = sections.get(activity);
      const key = line.accountId;
      if (!section.accounts.has(key)) {
        section.accounts.set(key, { account: account || { id: key, code: '?', name: '(unknown account)' }, amount: 0 });
      }
      section.accounts.get(key).amount += cashEffect;
      section.total += cashEffect;
    }
  }

  const built = [...sections.values()]
    .map((s) => ({
      activity: s.activity,
      label: ACTIVITY_LABEL[s.activity],
      accounts: [...s.accounts.values()]
        .filter((a) => a.amount !== 0)
        .sort((a, b) => String(a.account.code).localeCompare(String(b.account.code), undefined, { numeric: true })),
      total: normalizeZero(s.total),
    }))
    .filter((s) => s.accounts.length > 0);

  const total = normalizeZero(built.reduce((sum, s) => sum + s.total, 0));
  const actual = netCashMovement(journals, accountsById, range);

  return {
    sections: built,
    total,
    // Must be exactly zero. A non-zero difference means a line escaped
    // categorisation, and the statement is not telling the truth.
    difference: normalizeZero(total - actual),
    reconciles: total === actual,
    actual,
  };
}

/**
 * INDIRECT METHOD — start from net profit, then back out the effects that did
 * not move cash.
 *
 *   Net profit                     (accruals-based)
 *   ± movements in working capital (receivables grew ⇒ cash grew less)
 *   = cash from operating activities
 *   ± investing
 *   ± financing
 *   = net change in cash
 *
 * The working-capital adjustments are the whole point of the method, and they
 * answer the question a profitable business most often asks: "we made money,
 * so where did it go?"
 *
 * @param {import('../../data/schema.js').JournalWithLines[]} journals
 * @param {Map<string, import('../../data/schema.js').Account>} accountsById
 * @param {{from: string, to: string}} range
 * @returns {object}
 */
export function indirectCashFlow(journals, accountsById, range) {
  let profit = 0;
  /** @type {Map<string, {account: object, amount: number, activity: string}>} */
  const adjustments = new Map();

  for (const journal of journals) {
    if (journal.status !== JOURNAL_STATUS.POSTED) continue;
    if (journal.date < range.from || journal.date > range.to) continue;

    const lines = journal.lines || [];
    const touchesCash = lines.some((l) => isCashAccount(accountsById.get(l.accountId)));

    for (const line of lines) {
      const account = accountsById.get(line.accountId);
      if (!account) continue;

      if (account.type === ACCOUNT_TYPE.REVENUE || account.type === ACCOUNT_TYPE.EXPENSE) {
        // Raw sums are debit-positive, so profit is the negation.
        profit += -line.baseAmountMinor;
        continue;
      }
      if (isCashAccount(account)) continue;

      // A non-cash balance-sheet movement. Its effect on cash is −(movement):
      // an asset increasing consumes cash, a liability increasing provides it.
      // Journals that touch no cash at all still belong here, because they
      // change the working-capital position that explains the cash gap.
      const effect = -line.baseAmountMinor;
      if (effect === 0) continue;

      const key = account.id;
      if (!adjustments.has(key)) {
        adjustments.set(key, { account, amount: 0, activity: activityFor(account) });
      }
      adjustments.get(key).amount += effect;
    }
    void touchesCash;
  }

  profit = normalizeZero(profit);

  const byActivity = (activity) => [...adjustments.values()]
    .filter((a) => a.activity === activity && a.amount !== 0)
    .sort((a, b) => String(a.account.code).localeCompare(String(b.account.code), undefined, { numeric: true }));

  const workingCapital = byActivity(ACTIVITY.OPERATING);
  const investing = byActivity(ACTIVITY.INVESTING);
  const financing = byActivity(ACTIVITY.FINANCING);

  const sum = (list) => normalizeZero(list.reduce((s, a) => s + a.amount, 0));

  const workingCapitalTotal = sum(workingCapital);
  const investingTotal = sum(investing);
  const financingTotal = sum(financing);

  const operatingTotal = normalizeZero(profit + workingCapitalTotal);
  const total = normalizeZero(operatingTotal + investingTotal + financingTotal);
  const actual = netCashMovement(journals, accountsById, range);

  return {
    profit,
    workingCapital,
    workingCapitalTotal,
    operatingTotal,
    investing,
    investingTotal,
    financing,
    financingTotal,
    total,
    actual,
    difference: normalizeZero(total - actual),
    reconciles: total === actual,
  };
}

/**
 * Both methods plus the opening/closing cash reconciliation.
 * @param {import('../../data/schema.js').JournalWithLines[]} journals
 * @param {Map<string, import('../../data/schema.js').Account>} accountsById
 * @param {{from: string, to: string}} range
 */
export function buildCashFlow(journals, accountsById, range) {
  const opening = cashAt(journals, accountsById, previousDay(range.from));
  const closing = cashAt(journals, accountsById, range.to);
  return {
    direct: directCashFlow(journals, accountsById, range),
    indirect: indirectCashFlow(journals, accountsById, range),
    opening,
    closing,
    movement: normalizeZero(closing - opening),
  };
}

/** @param {string} date 'YYYY-MM-DD' */
function previousDay(date) {
  const [y, m, d] = date.split('-').map(Number);
  const prev = new Date(Date.UTC(y, m - 1, d - 1));
  const pad = (n) => String(n).padStart(2, '0');
  return `${prev.getUTCFullYear()}-${pad(prev.getUTCMonth() + 1)}-${pad(prev.getUTCDate())}`;
}

/**
 * Describe a working-capital movement in words, because "Receivables 8,000"
 * is ambiguous but "Receivables increased, using cash" is not.
 * @param {import('../../data/schema.js').Account} account
 * @param {number} effect the cash effect, already negated
 * @returns {string}
 */
export function describeAdjustment(account, effect) {
  const isAsset = account.type === ACCOUNT_TYPE.ASSET;
  // effect < 0 means cash was consumed.
  if (isAsset) return effect < 0 ? 'increased, using cash' : 'decreased, releasing cash';
  return effect > 0 ? 'increased, providing cash' : 'decreased, using cash';
}
