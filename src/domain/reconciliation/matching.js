/**
 * matching.js — proposing matches between statement lines and the ledger.
 *
 * ── THE GOVERNING PRINCIPLE ──
 *
 * A suggestion is a SUGGESTION. Nothing here writes anything; every proposal
 * is confirmed by a human before it touches the ledger. That freedom is what
 * lets the scoring be generous — a wrong suggestion costs one click to
 * dismiss, whereas a missed one costs the user a manual search.
 *
 * But confidence is reported honestly, and the UI auto-selects only what
 * scores as EXACT. The failure mode to avoid is a plausible-looking wrong
 * match being confirmed without being read.
 *
 * ── HOW SCORING WORKS ──
 *
 * Amount is a gate, not a score: if the amount differs at all, it is not the
 * same transaction, full stop. Everything else (date proximity, description
 * similarity, contact, reference) only ranks the candidates that already
 * agree on amount.
 *
 * Date is a soft signal because a statement line is dated when the BANK
 * processed it, while the ledger entry is dated when the transaction
 * HAPPENED. A few days' drift is normal, not suspicious.
 */

import { JOURNAL_STATUS } from '../../data/schema.js';

/** Confidence bands, in descending order of trust. */
export const CONFIDENCE = {
  EXACT: 'EXACT',     // same amount, same or near date, corroborating text
  LIKELY: 'LIKELY',   // same amount, plausible date
  POSSIBLE: 'POSSIBLE', // same amount but distant date or nothing else agreeing
};

/** Beyond this many days apart, a same-amount pair is not proposed at all. */
const MAX_DATE_DISTANCE_DAYS = 45;

/**
 * Days between two 'YYYY-MM-DD' dates, absolute.
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
export function daysApart(a, b) {
  const ta = Date.parse(`${a}T00:00:00Z`);
  const tb = Date.parse(`${b}T00:00:00Z`);
  if (!Number.isFinite(ta) || !Number.isFinite(tb)) return Infinity;
  return Math.abs(Math.round((ta - tb) / 86400000));
}

/**
 * Normalise bank description text for comparison.
 *
 * Bank descriptions are full of noise that is never part of the payee name:
 * card numbers, dates, terminal ids, "POS", "PAYMENT", trailing reference
 * digits. Stripping it makes "TESCO STORES 3241 04MAR" and "Tesco" comparable.
 *
 * @param {string} text
 * @returns {string}
 */
export function normalizeDescription(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\b\d{4,}\b/g, ' ')            // card numbers, long reference digits
    .replace(/\b(pos|eftpos|atm|payment|purchase|card|visa|mastercard|debit|credit|transaction|ref|txn)\b/g, ' ')
    .replace(/\b\d{1,2}(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Similarity of two descriptions, 0–1, by shared significant words.
 *
 * Token overlap rather than edit distance: bank text reorders and truncates
 * freely, so "AMAZON MKTPLACE" vs "Amazon Marketplace Ltd" should score well,
 * while character-level distance would penalise both the reordering and the
 * missing letters.
 *
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
export function describeSimilarity(a, b) {
  const tokensA = new Set(normalizeDescription(a).split(' ').filter((t) => t.length > 2));
  const tokensB = new Set(normalizeDescription(b).split(' ').filter((t) => t.length > 2));
  if (!tokensA.size || !tokensB.size) return 0;

  let shared = 0;
  for (const token of tokensA) {
    if (tokensB.has(token)) { shared++; continue; }
    // Credit a prefix match, since banks truncate aggressively.
    for (const other of tokensB) {
      if (other.length >= 4 && token.length >= 4
          && (other.startsWith(token) || token.startsWith(other))) { shared++; break; }
    }
  }
  // Divide by the SMALLER set: a truncated bank description that is entirely
  // contained in a longer ledger narration is a strong signal, and dividing by
  // the union would penalise it for being short.
  return shared / Math.min(tokensA.size, tokensB.size);
}

/**
 * Score one candidate journal against a statement line.
 * Returns null when the amounts differ — that is a hard gate.
 *
 * @param {import('../../data/schema.js').BankStatementLine} bankLine
 * @param {import('../../data/schema.js').JournalWithLines} journal
 * @param {string} bankAccountId the account being reconciled
 * @param {Map<string, import('../../data/schema.js').Contact>} contactsById
 * @returns {{journal: object, score: number, confidence: string, reasons: string[]}|null}
 */
export function scoreCandidate(bankLine, journal, bankAccountId, contactsById) {
  // The journal's own movement on THIS bank account is what must match — a
  // journal touching several accounts is only comparable on the relevant one.
  const ownLines = (journal.lines || []).filter((l) => l.accountId === bankAccountId);
  if (!ownLines.length) return null;

  const journalAmount = ownLines.reduce((sum, l) => sum + l.baseAmountMinor, 0);
  if (journalAmount !== bankLine.amountMinor) return null;

  const distance = daysApart(bankLine.date, journal.date);
  if (distance > MAX_DATE_DISTANCE_DAYS) return null;

  const reasons = ['Amount matches exactly'];
  let score = 50;

  if (distance === 0) { score += 30; reasons.push('Same date'); }
  else if (distance <= 3) { score += 22; reasons.push(`${distance} day${distance === 1 ? '' : 's'} apart`); }
  else if (distance <= 10) { score += 12; reasons.push(`${distance} days apart`); }
  else { score += 2; reasons.push(`${distance} days apart`); }

  const similarity = describeSimilarity(
    bankLine.description,
    `${journal.narration} ${journal.reference} ${(journal.lines || []).map((l) => l.description).join(' ')}`,
  );
  if (similarity >= 0.6) { score += 25; reasons.push('Description matches'); }
  else if (similarity >= 0.3) { score += 12; reasons.push('Description partly matches'); }

  if (journal.contactId) {
    const contact = contactsById.get(journal.contactId);
    if (contact && describeSimilarity(bankLine.description, contact.name) >= 0.5) {
      score += 20;
      reasons.push(`Contact "${contact.name}" appears in the bank description`);
    }
  }

  if (bankLine.reference && journal.reference
      && bankLine.reference.trim().toLowerCase() === journal.reference.trim().toLowerCase()) {
    score += 25;
    reasons.push('Reference matches');
  }

  let confidence;
  if (score >= 95) confidence = CONFIDENCE.EXACT;
  else if (score >= 70) confidence = CONFIDENCE.LIKELY;
  else confidence = CONFIDENCE.POSSIBLE;

  return { journal, score, confidence, reasons };
}

/**
 * Rank the ledger entries that could be this statement line.
 *
 * Only POSTED journals that are not already matched to another statement line
 * are considered — reusing an already-reconciled entry would double-count it.
 *
 * @param {import('../../data/schema.js').BankStatementLine} bankLine
 * @param {import('../../data/schema.js').JournalWithLines[]} journals
 * @param {object} ctx
 * @param {Set<string>} ctx.alreadyMatchedJournalIds
 * @param {Map<string, import('../../data/schema.js').Contact>} ctx.contactsById
 * @param {number} [ctx.limit=5]
 * @returns {{journal: object, score: number, confidence: string, reasons: string[]}[]}
 */
export function suggestMatches(bankLine, journals, ctx) {
  const limit = ctx.limit || 5;
  const out = [];

  for (const journal of journals) {
    if (journal.status !== JOURNAL_STATUS.POSTED) continue;
    if (ctx.alreadyMatchedJournalIds.has(journal.id)) continue;
    const scored = scoreCandidate(bankLine, journal, bankLine.accountId, ctx.contactsById);
    if (scored) out.push(scored);
  }

  return out
    .sort((a, b) => (b.score === a.score
      ? daysApart(bankLine.date, a.journal.date) - daysApart(bankLine.date, b.journal.date)
      : b.score - a.score))
    .slice(0, limit);
}

/**
 * Should the UI pre-select this suggestion?
 *
 * Only when there is exactly ONE candidate and it scores EXACT. Two candidates
 * at the same amount means a genuine choice, and pre-selecting either would
 * invite confirming the wrong one without reading it.
 *
 * @param {{score: number, confidence: string}[]} suggestions
 * @returns {boolean}
 */
export function isAutoSelectable(suggestions) {
  if (suggestions.length !== 1) return false;
  return suggestions[0].confidence === CONFIDENCE.EXACT;
}

/**
 * Detect a transfer: a statement line on one account whose mirror image
 * appears on another of the user's own accounts.
 *
 * Both sides of a transfer land in two statements, and naively matching each
 * to a separate journal would double-count the movement. Recognising the pair
 * lets the UI offer a single Transfer entry instead.
 *
 * @param {import('../../data/schema.js').BankStatementLine} bankLine
 * @param {import('../../data/schema.js').BankStatementLine[]} allLines
 * @returns {import('../../data/schema.js').BankStatementLine[]} candidate counterparts
 */
export function findTransferCounterparts(bankLine, allLines) {
  return allLines.filter((other) => (
    other.id !== bankLine.id
    && other.accountId !== bankLine.accountId
    && other.amountMinor === -bankLine.amountMinor
    && other.status !== 'MATCHED'
    && daysApart(other.date, bankLine.date) <= 5
  ));
}

/**
 * Reconciliation position for one bank account.
 *
 * `reconciledBalance` counts only what the user has confirmed against the
 * statement; `ledgerBalance` is everything posted. The gap between them is
 * precisely the work still to do, which is far more useful than a single
 * "balance" figure that hides it.
 *
 * @param {import('../../data/schema.js').JournalWithLines[]} journals
 * @param {import('../../data/schema.js').BankStatementLine[]} bankLines
 * @param {string} accountId
 * @param {string} [asAt] 'YYYY-MM-DD'
 * @returns {{ledgerBalance: number, reconciledBalance: number, unreconciled: number,
 *            statementBalance: number, unmatchedCount: number, difference: number}}
 */
export function reconciliationStatus(journals, bankLines, accountId, asAt) {
  let ledgerBalance = 0;
  let reconciledBalance = 0;
  const matchedIds = new Set(
    bankLines.filter((l) => l.accountId === accountId && l.status === 'MATCHED' && l.matchedJournalId)
      .map((l) => l.matchedJournalId),
  );

  for (const journal of journals) {
    if (journal.status !== JOURNAL_STATUS.POSTED) continue;
    if (asAt && journal.date > asAt) continue;
    for (const line of journal.lines || []) {
      if (line.accountId !== accountId) continue;
      ledgerBalance += line.baseAmountMinor;
      if (matchedIds.has(journal.id)) reconciledBalance += line.baseAmountMinor;
    }
  }

  const own = bankLines.filter((l) => l.accountId === accountId
    && l.status !== 'IGNORED' && (!asAt || l.date <= asAt));
  const statementBalance = own.reduce((sum, l) => sum + l.amountMinor, 0);
  const unmatchedCount = own.filter((l) => l.status === 'UNMATCHED').length;

  return {
    ledgerBalance,
    reconciledBalance,
    unreconciled: ledgerBalance - reconciledBalance,
    statementBalance,
    unmatchedCount,
    // Zero means the ledger and the statement agree on everything confirmed.
    difference: statementBalance - reconciledBalance,
  };
}
