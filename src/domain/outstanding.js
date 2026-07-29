/**
 * outstanding.js — simple AR/AP tracking.
 *
 * DELIBERATELY NOT AN INVOICING SYSTEM. There is no document numbering, no
 * PDF, no line-item pricing — those were explicit non-requirements. What this
 * provides is the one thing you actually need without them: knowing who owes
 * you money, who you owe, and how much of each item is still unsettled.
 *
 * THE MODEL: a journal flagged `isOutstanding` is a claim (a customer owes you,
 * or you owe a supplier). Payments are linked to it through ALLOCATIONS rows.
 * The settlement status is DERIVED from the sum of those allocations rather
 * than stored on the journal — a stored status is a second source of truth that
 * drifts the moment a payment is edited or reversed.
 *
 * SIGNS: an outstanding amount is always reported as a POSITIVE magnitude. The
 * direction is carried by whether the contact is a customer (they owe you) or a
 * supplier (you owe them), which is far easier to reason about in a UI than a
 * signed number whose meaning flips per contact type.
 */

import { SETTLEMENT_STATUS, JOURNAL_STATUS, CONTACT_TYPE } from '../data/schema.js';

/**
 * The gross base-currency value of an outstanding journal.
 *
 * Uses the total of the DEBITS, which equals the total of the credits, and is
 * what a reader means by "how much is this transaction for". Any FX rounding
 * line the engine appended is included, which is correct — it is part of the
 * booked value.
 *
 * @param {import('../data/schema.js').JournalWithLines} journal
 * @returns {number} positive minor units in base currency
 */
export function journalGrossMinor(journal) {
  return (journal.lines || [])
    .filter((l) => l.baseAmountMinor > 0)
    .reduce((sum, l) => sum + l.baseAmountMinor, 0);
}

/**
 * How much of a journal has been settled, and what that makes its status.
 *
 * @param {import('../data/schema.js').JournalWithLines} journal
 * @param {import('../data/schema.js').Allocation[]} allocations all allocations
 * @returns {{gross: number, allocated: number, outstanding: number, status: string}}
 */
export function settlementFor(journal, allocations) {
  if (!journal.isOutstanding || journal.status !== JOURNAL_STATUS.POSTED) {
    return {
      gross: 0, allocated: 0, outstanding: 0, status: SETTLEMENT_STATUS.NOT_APPLICABLE,
    };
  }

  const gross = journalGrossMinor(journal);
  const allocated = allocations
    .filter((a) => a.targetJournalId === journal.id)
    .reduce((sum, a) => sum + a.amountMinor, 0);

  const outstanding = gross - allocated;

  let status;
  // `<= 0` rather than `=== 0`: an overpayment (allocated > gross) still means
  // nothing further is owed, and should read as PAID rather than as a negative
  // outstanding balance the user cannot act on.
  if (outstanding <= 0) status = SETTLEMENT_STATUS.PAID;
  else if (allocated > 0) status = SETTLEMENT_STATUS.PARTIAL;
  else status = SETTLEMENT_STATUS.UNPAID;

  return { gross, allocated, outstanding: Math.max(0, outstanding), status };
}

/**
 * Every unsettled item for a contact.
 *
 * @param {string} contactId
 * @param {import('../data/schema.js').JournalWithLines[]} journals
 * @param {import('../data/schema.js').Allocation[]} allocations
 * @returns {{journal: object, gross: number, allocated: number, outstanding: number, status: string}[]}
 */
export function openItemsFor(contactId, journals, allocations) {
  return journals
    .filter((j) => j.contactId === contactId && j.isOutstanding && j.status === JOURNAL_STATUS.POSTED)
    .map((journal) => ({ journal, ...settlementFor(journal, allocations) }))
    .filter((item) => item.status !== SETTLEMENT_STATUS.PAID)
    .sort((a, b) => a.journal.date.localeCompare(b.journal.date));
}

/**
 * A contact's total outstanding balance, split by direction.
 *
 * `receivable` and `payable` are reported separately rather than netted,
 * because a contact who is both a customer and a supplier genuinely owes and
 * is owed at the same time — netting them hides two real obligations behind
 * one misleading number.
 *
 * @param {import('../data/schema.js').Contact} contact
 * @param {import('../data/schema.js').JournalWithLines[]} journals
 * @param {import('../data/schema.js').Allocation[]} allocations
 * @returns {{receivable: number, payable: number, net: number, openCount: number}}
 */
export function contactBalance(contact, journals, allocations) {
  const items = openItemsFor(contact.id, journals, allocations);
  let receivable = 0;
  let payable = 0;

  for (const item of items) {
    // RECEIVE-type journals with a contact are money owed TO us; SPEND-type
    // ones are money we owe. The journal type, not the contact type, decides —
    // a customer can still send you a bill.
    if (item.journal.type === 'RECEIVE') receivable += item.outstanding;
    else payable += item.outstanding;
  }

  return { receivable, payable, net: receivable - payable, openCount: items.length };
}

/**
 * Full transaction history for a contact with a running balance.
 *
 * The running balance is computed oldest-first (that is the only order in
 * which a running total means anything) and the result is returned in the same
 * order, so the caller can reverse it for display without recomputing.
 *
 * @param {string} contactId
 * @param {import('../data/schema.js').JournalWithLines[]} journals
 * @returns {{journal: object, delta: number, balance: number}[]}
 */
export function contactLedger(contactId, journals) {
  const relevant = journals
    .filter((j) => j.contactId === contactId && j.status === JOURNAL_STATUS.POSTED)
    .sort((a, b) => (a.date === b.date ? a.id.localeCompare(b.id) : a.date.localeCompare(b.date)));

  let balance = 0;
  return relevant.map((journal) => {
    const gross = journalGrossMinor(journal);
    // Money in from a contact increases what they have paid us; money out
    // decreases it. The sign convention here is "positive = they owe us more".
    const delta = journal.type === 'RECEIVE' ? gross : -gross;
    balance += delta;
    return { journal, delta, balance };
  });
}

/**
 * Is this contact usable as a customer / supplier?
 * @param {import('../data/schema.js').Contact} contact
 * @param {'CUSTOMER'|'SUPPLIER'} role
 * @returns {boolean}
 */
export function actsAs(contact, role) {
  return contact.type === role || contact.type === CONTACT_TYPE.BOTH;
}

/**
 * Suggest how to spread a payment across a contact's open items.
 *
 * OLDEST FIRST is the near-universal default in accounts receivable, and it is
 * what a customer paying "off their balance" almost always intends. The result
 * is only a suggestion — the UI lets the user re-allocate before committing,
 * because a payment against a specific invoice is common enough to matter.
 *
 * @param {number} paymentMinor positive
 * @param {{journal: object, outstanding: number}[]} openItems oldest first
 * @returns {{targetJournalId: string, amountMinor: number}[]}
 */
export function suggestAllocation(paymentMinor, openItems) {
  let remaining = paymentMinor;
  const out = [];
  for (const item of openItems) {
    if (remaining <= 0) break;
    const amount = Math.min(remaining, item.outstanding);
    if (amount > 0) {
      out.push({ targetJournalId: item.journal.id, amountMinor: amount });
      remaining -= amount;
    }
  }
  return out;
}

/**
 * How overdue is an item, in days? Negative means not yet due.
 * @param {string} dueDate 'YYYY-MM-DD', '' if none
 * @param {string} today 'YYYY-MM-DD'
 * @returns {number|null} null when there is no due date
 */
export function daysOverdue(dueDate, today) {
  if (!dueDate) return null;
  const due = Date.parse(`${dueDate}T00:00:00Z`);
  const now = Date.parse(`${today}T00:00:00Z`);
  if (!Number.isFinite(due) || !Number.isFinite(now)) return null;
  return Math.round((now - due) / 86400000);
}

/**
 * Bucket open items into an ageing summary (current / 30 / 60 / 90+).
 * @param {{journal: object, outstanding: number}[]} openItems
 * @param {string} today 'YYYY-MM-DD'
 * @returns {{current: number, d30: number, d60: number, d90: number, total: number}}
 */
export function ageingBuckets(openItems, today) {
  const buckets = { current: 0, d30: 0, d60: 0, d90: 0, total: 0 };
  for (const item of openItems) {
    const overdue = daysOverdue(item.journal.dueDate, today);
    const amount = item.outstanding;
    buckets.total += amount;
    if (overdue === null || overdue <= 0) buckets.current += amount;
    else if (overdue <= 30) buckets.d30 += amount;
    else if (overdue <= 60) buckets.d60 += amount;
    else buckets.d90 += amount;
  }
  return buckets;
}
