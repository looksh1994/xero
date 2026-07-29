/**
 * posting.js — the double-entry posting engine.
 *
 * This module is pure: no storage, no UI, no I/O, no clock reads except where
 * a timestamp is explicitly passed in. Everything here is a function from data
 * to data, so it can be tested exhaustively and reasoned about in isolation.
 * Every other transaction type in the app (Spend Money, Receive Money,
 * Transfer, recurring, bank-rule postings) is a thin wrapper that builds a
 * draft and hands it to `validateJournal` / `prepareJournal` below.
 *
 *
 * ── DESIGN DECISION 1: SIGNED AMOUNTS, NOT SEPARATE DEBIT/CREDIT COLUMNS ──
 *
 * A line carries one signed number: positive = DEBIT, negative = CREDIT.
 * The alternative (a `debit` column and a `credit` column) is the classic
 * textbook layout, but in a database it permits states that are meaningless:
 * both columns populated, both zero, or one negative. Every consumer then has
 * to defensively normalise `(debit || 0) - (credit || 0)` anyway.
 *
 * With a single signed field:
 *   - the balance rule collapses to `sum === 0`, which cannot be fudged;
 *   - there is exactly one representation of any given posting;
 *   - summing an account's ledger is a plain sum, with no branching.
 * The debit/credit presentation is reconstructed at the UI edge by
 * `toDebitCredit()` at the bottom of this file, so users still see two columns.
 *
 *
 * ── DESIGN DECISION 2: THE BALANCE RULE APPLIES TO BASE CURRENCY ──
 *
 * In a multi-currency entry the foreign amounts cannot balance against each
 * other — 100 USD and 780 HKD are not "equal and opposite" in any arithmetic
 * sense. The books are kept in ONE functional currency, so the invariant is:
 *
 *       sum(line.baseAmountMinor) === 0
 *
 * Each line additionally stores its own original `amountMinor` + `currency` +
 * `fxRate`, so the original-currency reality is never lost and reports can be
 * run either way. `baseAmountMinor` is always derived, never typed by a user.
 *
 *
 * ── DESIGN DECISION 3: FX ROUNDING RESIDUE IS POSTED, NOT SWALLOWED ──
 *
 * Converting each line independently and rounding to whole minor units can
 * leave the base amounts off by a unit or two. Example, base HKD:
 *      credit 100.00 USD @ 7.7654  ->  -776.54 HKD
 *      debit   40.00 USD @ 7.7654  ->   310.62 HKD  (310.616 rounded)
 *      debit   60.00 USD @ 7.7654  ->   465.92 HKD  (465.924 rounded)
 *      sum = 0.00? -> 310.62 + 465.92 - 776.54 = 0.00 here, but with other
 *      rates the residue is ±1 minor unit and the entry will not save.
 *
 * Refusing to save is wrong (the user did nothing incorrect) and silently
 * nudging a line is worse (it corrupts a real figure). The correct accounting
 * treatment is to post the residue to an FX gain/loss account. `prepareJournal`
 * does exactly that, but ONLY when the residue is within a tolerance
 * proportional to the number of converted lines — a genuine rounding artefact
 * is at most 1 minor unit per converted line. Anything larger is a real error
 * in the input and is rejected loudly.
 */

import {
  assertMinor,
  convert,
  normalizeZero,
  roundMinor,
  sumMinor,
} from './money.js';
import {
  JOURNAL_STATUS,
  JOURNAL_TYPE,
  MULTI_CURRENCY,
  NORMAL_BALANCE,
} from '../data/schema.js';

/** Matches a strict 'YYYY-MM-DD' calendar date. */
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * @typedef {object} ValidationIssue
 * @property {'error'|'warning'} severity  errors block the save; warnings do not
 * @property {string} code                 stable machine-readable identifier
 * @property {string} message              plain-language text shown to the user
 * @property {number} [lineNo]             the offending line, when line-specific
 * @property {string} [field]              the offending field, for form focus
 */

/**
 * @typedef {object} PostingContext
 * @property {string} baseCurrency
 * @property {Map<string, import('../data/schema.js').Account>} accountsById
 * @property {string} [lockDate]        'YYYY-MM-DD'; entries on/before are frozen
 * @property {string} [fxGainLossAccountId]  target for rounding residue
 */

/* ================================================================== *
 * Validation
 * ================================================================== */

/**
 * Check a journal for everything that would make it invalid to post.
 *
 * Returns ALL issues rather than throwing on the first, so the entry form can
 * highlight every problem at once instead of making the user fix them one
 * round-trip at a time.
 *
 * @param {import('../data/schema.js').JournalWithLines} journal
 * @param {PostingContext} ctx
 * @returns {ValidationIssue[]}
 */
export function validateJournal(journal, ctx) {
  /** @type {ValidationIssue[]} */
  const issues = [];
  const err = (code, message, extra = {}) =>
    issues.push({ severity: 'error', code, message, ...extra });
  const warn = (code, message, extra = {}) =>
    issues.push({ severity: 'warning', code, message, ...extra });

  /* ---- header ---- */

  if (!journal || typeof journal !== 'object') {
    return [{ severity: 'error', code: 'NO_JOURNAL', message: 'No transaction data supplied.' }];
  }

  if (!ISO_DATE.test(journal.date || '') || !isRealCalendarDate(journal.date)) {
    err('BAD_DATE', 'Enter a valid date.', { field: 'date' });
  } else if (ctx.lockDate && journal.date <= ctx.lockDate) {
    // Period lock: the date itself is fine, but the period is closed.
    err(
      'PERIOD_LOCKED',
      `The period up to ${ctx.lockDate} is locked. Unlock it or use a later date to record this transaction.`,
      { field: 'date' },
    );
  }

  if (!Object.values(JOURNAL_TYPE).includes(journal.type)) {
    err('BAD_TYPE', `Unknown transaction type "${journal.type}".`, { field: 'type' });
  }

  if (journal.status && !Object.values(JOURNAL_STATUS).includes(journal.status)) {
    err('BAD_STATUS', `Unknown status "${journal.status}".`, { field: 'status' });
  }

  /* ---- lines ---- */

  const lines = Array.isArray(journal.lines) ? journal.lines : [];
  // Untouched spare rows never count toward "does this entry have two sides".
  const activeLines = lines.filter((l) => !isBlankLine(l));

  if (activeLines.length < 2) {
    // Double entry has no meaning with fewer than two postings. This is the
    // rule that makes single-entry shortcuts impossible by construction.
    err('TOO_FEW_LINES', 'A transaction needs at least two lines — one debit and one credit.');
  }

  let sawNonZero = false;

  lines.forEach((line, idx) => {
    const lineNo = line.lineNo ?? idx + 1;
    const at = { lineNo };

    // An entry grid always keeps one spare row on the end. A row the user has
    // not touched at all — no account AND no amount — is that spare row, not a
    // mistake. prepareJournal drops it silently, so validation must ignore it
    // too; flagging it would make every well-formed entry look invalid.
    if (isBlankLine(line)) return;

    const account = ctx.accountsById.get(line.accountId);
    if (!line.accountId) {
      err('NO_ACCOUNT', `Line ${lineNo}: choose an account.`, { ...at, field: 'accountId' });
    } else if (!account) {
      err('UNKNOWN_ACCOUNT', `Line ${lineNo}: account no longer exists.`, { ...at, field: 'accountId' });
    } else if (account.isArchived) {
      // Archived accounts keep their history but must not receive new postings,
      // otherwise archiving would be meaningless.
      err(
        'ARCHIVED_ACCOUNT',
        `Line ${lineNo}: "${account.name}" is archived and cannot take new transactions.`,
        { ...at, field: 'accountId' },
      );
    }

    if (!Number.isInteger(line.amountMinor)) {
      err('BAD_AMOUNT', `Line ${lineNo}: enter a valid amount.`, { ...at, field: 'amountMinor' });
    } else if (line.amountMinor === 0) {
      // Zero lines are noise, not errors — they are usually an unfilled row.
      warn('ZERO_LINE', `Line ${lineNo} has no amount and will be dropped.`, at);
    } else {
      sawNonZero = true;
    }

    if (!line.currency) {
      err('NO_CURRENCY', `Line ${lineNo}: choose a currency.`, { ...at, field: 'currency' });
    } else if (account && account.currency !== MULTI_CURRENCY && account.currency !== line.currency) {
      // A single-currency account must not accumulate postings in other
      // currencies, or its balance becomes an uninterpretable mixture.
      err(
        'CURRENCY_MISMATCH',
        `Line ${lineNo}: "${account.name}" is a ${account.currency} account and cannot take ${line.currency}.`,
        { ...at, field: 'currency' },
      );
    }

    const isBase = line.currency === ctx.baseCurrency;
    if (typeof line.fxRate !== 'number' || !Number.isFinite(line.fxRate) || line.fxRate <= 0) {
      err('BAD_RATE', `Line ${lineNo}: exchange rate must be greater than zero.`, { ...at, field: 'fxRate' });
    } else if (isBase && Math.abs(line.fxRate - 1) > 1e-9) {
      err(
        'BASE_RATE_NOT_ONE',
        `Line ${lineNo}: a ${ctx.baseCurrency} line must use a rate of 1.`,
        { ...at, field: 'fxRate' },
      );
    }

    // baseAmountMinor is derived, so verify it matches rather than trusting it.
    // A mismatch means either a stale form value or a corrupted import.
    //
    // `convert` throws on inputs it considers impossible (a non-1 rate on a
    // same-currency pair, for instance). Those cases are already reported by
    // the checks above, so swallow the throw rather than let it escape:
    // validateJournal is called on every keystroke in the entry form and must
    // return a list of problems, never blow up the form.
    if (Number.isInteger(line.amountMinor) && Number.isInteger(line.baseAmountMinor)
        && typeof line.fxRate === 'number' && line.fxRate > 0 && line.currency) {
      try {
        const expected = convert(line.amountMinor, line.currency, ctx.baseCurrency, line.fxRate);
        if (Math.abs(expected - line.baseAmountMinor) > 1) {
          err(
            'BASE_AMOUNT_INCONSISTENT',
            `Line ${lineNo}: the converted ${ctx.baseCurrency} amount does not match the rate applied.`,
            { ...at, field: 'baseAmountMinor' },
          );
        }
      } catch {
        // Already surfaced as BAD_RATE / BASE_RATE_NOT_ONE / CURRENCY_MISMATCH.
      }
    }
  });

  if (activeLines.length >= 2 && !sawNonZero) {
    err('ALL_ZERO', 'Every line is zero — there is nothing to record.');
  }

  /* ---- the balance rule ---- */

  // activeLines excludes blank spare rows: they contribute nothing and would
  // otherwise suppress the balance check whenever their fields were undefined.
  const allBaseAmountsUsable = activeLines.every((l) => Number.isInteger(l.baseAmountMinor));
  if (activeLines.length >= 2 && allBaseAmountsUsable) {
    const residue = sumMinor(activeLines.map((l) => l.baseAmountMinor));
    if (residue !== 0) {
      const tolerance = fxRoundingTolerance(activeLines, ctx.baseCurrency);
      if (Math.abs(residue) > tolerance) {
        err(
          'OUT_OF_BALANCE',
          `Debits and credits do not balance — the difference is ${formatResidue(residue)} ${ctx.baseCurrency}.`,
        );
      } else if (!ctx.fxGainLossAccountId) {
        // Within tolerance, but nowhere to put the residue.
        err(
          'NO_FX_ROUNDING_ACCOUNT',
          'This entry needs a rounding adjustment, but no FX gain/loss account is configured in Settings.',
        );
      } else {
        warn(
          'FX_ROUNDING',
          `A rounding difference of ${formatResidue(residue)} ${ctx.baseCurrency} will be posted to FX gain/loss.`,
        );
      }
    }
  }

  return issues;
}

/**
 * Is this an untouched spare row rather than a real posting?
 *
 * The distinction matters because an entry grid always shows one empty row at
 * the bottom for the next line. That row must be invisible to validation but
 * a row with an amount and NO account is a genuine mistake and must still be
 * caught — so "blank" requires both to be empty, not either.
 *
 * @param {import('../data/schema.js').JournalLine} line
 * @returns {boolean}
 */
export function isBlankLine(line) {
  if (!line) return true;
  const noAccount = !line.accountId;
  const noAmount = !Number.isInteger(line.amountMinor) || line.amountMinor === 0;
  const noText = !(line.description || '').trim();
  return noAccount && noAmount && noText;
}

/**
 * The largest base-currency residue that can legitimately be blamed on
 * per-line rounding. Each converted line can be off by at most half a minor
 * unit, so N converted lines can drift by at most N/2 — we allow N plus a
 * small cushion, and never less than 1.
 *
 * Lines already in the base currency are not converted and cannot contribute
 * rounding error, so they are excluded from the count.
 *
 * @param {import('../data/schema.js').JournalLine[]} lines
 * @param {string} baseCurrency
 * @returns {number}
 */
export function fxRoundingTolerance(lines, baseCurrency) {
  const converted = lines.filter((l) => l.currency && l.currency !== baseCurrency).length;
  return converted === 0 ? 0 : Math.max(1, converted);
}

/** @param {number} residue */
function formatResidue(residue) {
  return String(residue);
}

/**
 * True if the string is a date that actually exists — rejects '2025-02-30',
 * which `new Date()` would silently roll forward to March 2nd.
 * @param {string} iso 'YYYY-MM-DD'
 */
export function isRealCalendarDate(iso) {
  if (!ISO_DATE.test(iso)) return false;
  const [y, m, d] = iso.split('-').map(Number);
  if (m < 1 || m > 12 || d < 1) return false;
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return d <= daysInMonth;
}

/* ================================================================== *
 * Preparation (normalise -> derive -> balance)
 * ================================================================== */

/**
 * Turn a draft journal into a canonical, postable one.
 *
 * Steps, in order:
 *   1. drop zero-amount lines (unfilled form rows);
 *   2. renumber lines 1..N;
 *   3. recompute every `baseAmountMinor` from `amountMinor` x `fxRate`, so a
 *      stale or hand-edited value can never reach the ledger;
 *   4. if a rounding residue remains, append an FX gain/loss balancing line.
 *
 * Validation is NOT re-run here — call `validateJournal` first and refuse to
 * prepare anything with errors. Kept separate so the UI can validate on every
 * keystroke without doing the mutation work.
 *
 * @param {import('../data/schema.js').JournalWithLines} journal
 * @param {PostingContext} ctx
 * @returns {import('../data/schema.js').JournalWithLines} a new object; input is not mutated
 */
export function prepareJournal(journal, ctx) {
  const kept = (journal.lines || []).filter((l) => Number.isInteger(l.amountMinor) && l.amountMinor !== 0);

  const lines = kept.map((line, idx) => {
    const fxRate = line.currency === ctx.baseCurrency ? 1 : line.fxRate;
    return {
      ...line,
      lineNo: idx + 1,
      fxRate,
      // Always derived — never trusted from the caller.
      baseAmountMinor: convert(line.amountMinor, line.currency, ctx.baseCurrency, fxRate),
    };
  });

  const residue = lines.length ? sumMinor(lines.map((l) => l.baseAmountMinor)) : 0;

  if (residue !== 0) {
    const tolerance = fxRoundingTolerance(lines, ctx.baseCurrency);
    if (Math.abs(residue) > tolerance) {
      // Should be unreachable if the caller validated first. Throw rather than
      // write an unbalanced entry — an unbalanced ledger is unrecoverable.
      throw new Error(
        `prepareJournal: out of balance by ${residue} ${ctx.baseCurrency} minor units, `
        + `which exceeds the rounding tolerance of ${tolerance}.`,
      );
    }
    if (!ctx.fxGainLossAccountId) {
      throw new Error('prepareJournal: rounding residue needs an FX gain/loss account, none configured.');
    }
    // Post the negation of the residue so the entry sums to exactly zero.
    lines.push({
      id: '',
      journalId: journal.id || '',
      lineNo: lines.length + 1,
      accountId: ctx.fxGainLossAccountId,
      description: 'Exchange rounding',
      currency: ctx.baseCurrency,
      amountMinor: -residue,
      fxRate: 1,
      baseAmountMinor: -residue,
      contactId: '',
    });
  }

  return { ...journal, lines };
}

/**
 * Final gate before anything is written to storage. Belt-and-braces: even if a
 * caller skips validation, nothing unbalanced can reach the ledger.
 * @param {import('../data/schema.js').JournalWithLines} journal
 * @throws {Error} if the entry does not balance to exactly zero
 */
export function assertBalanced(journal) {
  const lines = journal.lines || [];
  if (lines.length < 2) {
    throw new Error(`assertBalanced: journal ${journal.id || '(new)'} has ${lines.length} line(s), needs at least 2.`);
  }
  const total = sumMinor(lines.map((l) => assertMinor(l.baseAmountMinor, 'baseAmountMinor')));
  if (total !== 0) {
    throw new Error(`assertBalanced: journal ${journal.id || '(new)'} is out of balance by ${total} minor units.`);
  }
}

/* ================================================================== *
 * Reversal
 * ================================================================== */

/**
 * Build the mirror image of a posted journal.
 *
 * WHY REVERSE INSTEAD OF DELETE: once a period is closed, or once anyone has
 * relied on a report, deleting an entry rewrites history. A reversal leaves
 * both the original and the correction visible, which is what an audit trail
 * is for. The app deletes only DRAFT entries; POSTED ones are always reversed.
 *
 * The reversal is dated independently of the original, because the original's
 * date often sits inside a locked period — that is usually the whole reason a
 * reversal is needed.
 *
 * @param {import('../data/schema.js').JournalWithLines} journal the posted original
 * @param {object} opts
 * @param {string} opts.date        'YYYY-MM-DD' for the reversing entry
 * @param {string} opts.userId
 * @param {string} opts.timestamp   ISO-8601 UTC
 * @param {string} [opts.narration]
 * @returns {import('../data/schema.js').JournalWithLines} unsaved; caller persists it
 */
export function buildReversal(journal, opts) {
  return {
    ...journal,
    id: '',
    date: opts.date,
    status: JOURNAL_STATUS.POSTED,
    narration: opts.narration || `Reversal of: ${journal.narration || journal.reference || journal.id}`,
    reversesJournalId: journal.id,
    sourceTemplateId: '',
    sourceBankLineId: '',
    createdBy: opts.userId,
    createdAt: opts.timestamp,
    updatedBy: opts.userId,
    updatedAt: opts.timestamp,
    lines: (journal.lines || []).map((line, idx) => ({
      ...line,
      id: '',
      journalId: '',
      lineNo: idx + 1,
      // Negating both the original and base amounts keeps the entry balanced
      // and keeps the stored rate consistent with the pair.
      amountMinor: normalizeZero(-line.amountMinor),
      baseAmountMinor: normalizeZero(-line.baseAmountMinor),
    })),
  };
}

/* ================================================================== *
 * Presentation helpers
 * ================================================================== */

/**
 * Project a signed line back into the two-column debit/credit view that
 * accountants read. Exactly one of the two is non-zero.
 * @param {number} signedMinor
 * @returns {{debit: number, credit: number}}
 */
export function toDebitCredit(signedMinor) {
  return signedMinor >= 0
    ? { debit: normalizeZero(signedMinor), credit: 0 }
    : { debit: 0, credit: normalizeZero(-signedMinor) };
}

/**
 * Collapse a debit/credit pair from a form or an import back into one signed
 * amount. Both populated is contradictory input, so it is rejected.
 * @param {number} debitMinor
 * @param {number} creditMinor
 * @returns {number}
 */
export function fromDebitCredit(debitMinor, creditMinor) {
  const d = debitMinor || 0;
  const c = creditMinor || 0;
  if (d !== 0 && c !== 0) {
    throw new Error('fromDebitCredit: a line may have a debit or a credit, not both.');
  }
  // `-c` where c is 0 yields negative zero — see normalizeZero in money.js.
  return d !== 0 ? d : normalizeZero(-c);
}

/**
 * Present an account balance the way a reader expects, flipping the sign for
 * credit-balance account types.
 *
 * Internally a revenue account carries a negative (credit) balance. Nobody
 * wants to read "Sales: -50,000" on a P&L, so multiply by the account type's
 * normal balance to get the natural presentation. Assets and expenses are
 * unaffected (multiplier +1).
 *
 * @param {number} signedMinor  raw ledger balance (debit-positive)
 * @param {string} accountType  one of ACCOUNT_TYPE
 * @returns {number} balance in the account's natural direction
 */
export function toNaturalBalance(signedMinor, accountType) {
  const multiplier = NORMAL_BALANCE[accountType];
  if (multiplier === undefined) throw new Error(`toNaturalBalance: unknown account type "${accountType}".`);
  return signedMinor * multiplier;
}

/**
 * Totals for the debit/credit footer under an entry form.
 * @param {import('../data/schema.js').JournalLine[]} lines
 * @returns {{debitMinor: number, creditMinor: number, differenceMinor: number, isBalanced: boolean}}
 */
export function journalTotals(lines) {
  let debitMinor = 0;
  let creditMinor = 0;
  for (const line of lines || []) {
    const amount = Number.isInteger(line.baseAmountMinor) ? line.baseAmountMinor : 0;
    if (amount >= 0) debitMinor += amount;
    else creditMinor += -amount;
  }
  return {
    debitMinor,
    creditMinor,
    differenceMinor: debitMinor - creditMinor,
    isBalanced: debitMinor === creditMinor,
  };
}

/**
 * Build a fully-formed, empty line — used when the entry grid adds a row.
 * @param {number} lineNo
 * @param {string} currency
 * @returns {import('../data/schema.js').JournalLine}
 */
export function blankLine(lineNo, currency) {
  return {
    id: '',
    journalId: '',
    lineNo,
    accountId: '',
    description: '',
    currency,
    amountMinor: 0,
    fxRate: 1,
    baseAmountMinor: 0,
    contactId: '',
  };
}

/**
 * Round-trip guard used by the importers: recompute a line's base amount and
 * report whether the stored one agreed. Lets the import preview flag rows that
 * would change on load, instead of silently rewriting the user's figures.
 * @param {import('../data/schema.js').JournalLine} line
 * @param {string} baseCurrency
 * @returns {{ok: boolean, expected: number, actual: number}}
 */
export function checkLineDerivation(line, baseCurrency) {
  const expected = convert(line.amountMinor, line.currency, baseCurrency, line.fxRate);
  const actual = roundMinor(line.baseAmountMinor);
  return { ok: Math.abs(expected - actual) <= 1, expected, actual };
}
