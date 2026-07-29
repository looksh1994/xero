/**
 * autopilot.js — deciding which statement lines can be reconciled without
 * being read one at a time.
 *
 * ── WHAT THIS IS, AND WHAT IT IS NOT ──
 *
 * There is no model here and nothing is sent anywhere. Every decision is
 * derived from this ledger's own data by rules you can read in this file, and
 * every proposal carries the reasons that produced it. That is a deliberate
 * choice, not a limitation: a bookkeeping decision that cannot be explained to
 * an auditor is worthless, and "the assistant thought so" is not an audit
 * trail. The trade is that it will never make an inspired guess — it only
 * automates the cases that are genuinely mechanical, which in a real statement
 * is most of them.
 *
 * ── FOUR SOURCES OF EVIDENCE, IN STRICT ORDER ──
 *
 *   1. LEDGER MATCH  the entry is already in the books (an invoice, a bill you
 *                    posted, a payment recorded from a receipt). Linking is
 *                    right; posting a second entry would double-count it.
 *   2. TRANSFER      the mirror image sits on another of your own accounts.
 *   3. RULE          you wrote a rule saying exactly what to do with this.
 *   4. MEMORY        you have coded this same payee this same way before.
 *
 * The order is not cosmetic. It runs from "the answer is already recorded" to
 * "we are inferring from habit", and an earlier source always wins. The
 * dangerous inversion is a rule or a memory creating a NEW transaction for a
 * line that a real invoice was waiting to be matched against — the books would
 * then show the expense twice, and the account would still not reconcile.
 *
 * ── THE GUARDRAIL THAT MATTERS MOST ──
 *
 * If any existing ledger entry has the same amount but the match is not a
 * single unambiguous one, this module proposes NOTHING for that line and says
 * why. Choosing between two same-amount candidates is exactly the judgement a
 * human is for, and creating a fresh entry alongside them is the one outcome
 * that silently corrupts a reconciliation.
 *
 * ── AND NOTHING HERE WRITES ──
 *
 * planAutoReconcile() returns a plan. The user sees every proposal with its
 * reasons and can strike out any of them before a single record is touched.
 * The same principle rules.js already states: propose, do not post.
 */

import { JOURNAL_TYPE } from '../../data/schema.js';
import {
  suggestMatches, isAutoSelectable, findTransferCounterparts, normalizeDescription,
} from './matching.js';
import { applyRules } from './rules.js';

/** Where a proposal came from. Shown to the user, never inferred silently. */
export const AUTO_METHOD = {
  LEDGER_MATCH: 'LEDGER_MATCH',
  TRANSFER: 'TRANSFER',
  RULE: 'RULE',
  MEMORY: 'MEMORY',
};

export const METHOD_LABEL = {
  LEDGER_MATCH: 'Already in the books',
  TRANSFER: 'Transfer',
  RULE: 'Bank rule',
  MEMORY: 'Coded this way before',
};

/**
 * How many past codings of the same payee before habit counts as evidence.
 *
 * Two, not one. A single past coding is as likely to have been a one-off or a
 * mistake as a pattern, and repeating a mistake across a whole statement is
 * precisely the failure this feature could otherwise introduce at scale.
 */
export const MIN_MEMORY_USES = 2;

/**
 * The key a memory is filed under: the payee, stripped of everything that
 * varies between visits.
 *
 * normalizeDescription already removes card numbers, terminal ids, embedded
 * dates and filler words, so "TESCO STORES 3241 04MAR" and "TESCO STORES 8891
 * 12APR" both reduce to "tesco stores" — the same memory, as they should be.
 *
 * Returns '' for text too thin to identify anything. A key of "payment" would
 * match half a statement, and a memory that broad is a liability.
 *
 * @param {string} description
 * @returns {string}
 */
export function memoryKey(description) {
  const normalized = normalizeDescription(description);
  const tokens = normalized.split(' ').filter((t) => t.length >= 3);
  if (!tokens.length) return '';
  // A single very short token ("bp", "eon") survives normalisation but is not
  // distinctive enough to code a transaction from on its own.
  if (tokens.length === 1 && tokens[0].length < 4) return '';
  return tokens.join(' ');
}

/**
 * Learn how this ledger has coded each payee in the past.
 *
 * Built fresh from the statement lines already reconciled and the journals
 * they produced — there is no separate "memory" table to fall out of step with
 * the ledger, and correcting a past coding corrects the memory by construction.
 *
 * Three things disqualify a past coding from becoming a memory:
 *   - it was split across several accounts (too specific to replay blindly);
 *   - it was a transfer (that is the transfer detector's job, not habit);
 *   - the same payee has been coded to DIFFERENT accounts before, which means
 *     the coding depends on something this function cannot see.
 *
 * @param {import('../../data/schema.js').BankStatementLine[]} bankLines
 * @param {import('../../data/schema.js').JournalWithLines[]} journals
 * @returns {Map<string, {key: string, accountId: string, contactId: string,
 *                        uses: number, lastDate: string, sample: string}>}
 */
export function buildMemory(bankLines, journals) {
  const journalsById = new Map(journals.map((j) => [j.id, j]));
  /** key -> {accounts: Map, contacts: Map, uses, lastDate, sample} */
  const tally = new Map();

  for (const line of bankLines) {
    if (line.status !== 'MATCHED' || !line.matchedJournalId) continue;

    const journal = journalsById.get(line.matchedJournalId);
    if (!journal || journal.type === JOURNAL_TYPE.TRANSFER) continue;

    // The coded side is everything that is not the bank account itself.
    const coded = (journal.lines || []).filter((l) => l.accountId !== line.accountId);
    const accounts = new Set(coded.map((l) => l.accountId));
    if (accounts.size !== 1) continue;

    const key = memoryKey(line.description);
    if (!key) continue;

    const entry = tally.get(key) || {
      accounts: new Map(), contacts: new Map(), uses: 0, lastDate: '', sample: line.description,
    };
    const accountId = coded[0].accountId;
    entry.accounts.set(accountId, (entry.accounts.get(accountId) || 0) + 1);
    const contactId = journal.contactId || '';
    entry.contacts.set(contactId, (entry.contacts.get(contactId) || 0) + 1);
    entry.uses++;
    if (line.date > entry.lastDate) entry.lastDate = line.date;
    tally.set(key, entry);
  }

  const memory = new Map();
  for (const [key, entry] of tally) {
    if (entry.uses < MIN_MEMORY_USES) continue;
    // Unanimity, not a majority. "Usually rent, sometimes repairs" is a
    // judgement call, and a majority vote would silently make it every month.
    if (entry.accounts.size !== 1) continue;

    const [accountId] = [...entry.accounts.keys()];
    const [contactId] = entry.contacts.size === 1 ? [...entry.contacts.keys()] : [''];
    memory.set(key, {
      key, accountId, contactId, uses: entry.uses, lastDate: entry.lastDate, sample: entry.sample,
    });
  }
  return memory;
}

/**
 * @typedef {object} AutoProposal
 * @property {import('../../data/schema.js').BankStatementLine} bankLine
 * @property {string} method              one of AUTO_METHOD
 * @property {string[]} reasons           why, in the user's words
 * @property {object} action              what will be done, see below
 *   {kind:'MATCH', journalId} | {kind:'TRANSFER', counterpart} |
 *   {kind:'CODE', accountId, contactId, tagIds, narration}
 */

/**
 * @typedef {object} AutoSkip
 * @property {import('../../data/schema.js').BankStatementLine} bankLine
 * @property {string} reason  stated positively: what a human needs to decide
 */

/**
 * Decide what, if anything, can be done with one line without a human reading it.
 *
 * @param {import('../../data/schema.js').BankStatementLine} bankLine
 * @param {object} ctx
 * @param {import('../../data/schema.js').JournalWithLines[]} ctx.journals
 * @param {import('../../data/schema.js').BankStatementLine[]} ctx.allBankLines
 * @param {Set<string>} ctx.matchedJournalIds
 * @param {Map<string, object>} ctx.contactsById
 * @param {import('../../data/schema.js').BankRule[]} ctx.rules
 * @param {Map<string, object>} ctx.memory
 * @returns {{proposal: AutoProposal|null, skip: AutoSkip|null}}
 */
export function proposeForLine(bankLine, ctx) {
  const suggestions = suggestMatches(bankLine, ctx.journals, {
    alreadyMatchedJournalIds: ctx.matchedJournalIds,
    contactsById: ctx.contactsById,
  });

  /* 1. Already in the books. */
  if (isAutoSelectable(suggestions)) {
    return {
      proposal: {
        bankLine,
        method: AUTO_METHOD.LEDGER_MATCH,
        reasons: suggestions[0].reasons,
        action: { kind: 'MATCH', journalId: suggestions[0].journal.id, journal: suggestions[0].journal },
      },
      skip: null,
    };
  }

  /* The guardrail. Anything else that already carries this exact amount is a
   * candidate for the same money, and creating a second entry beside it is the
   * one mistake that cannot be spotted later from the reconciliation itself. */
  if (suggestions.length) {
    return {
      proposal: null,
      skip: {
        bankLine,
        reason: suggestions.length === 1
          ? 'An existing transaction has the same amount but does not corroborate — confirm it is the same one.'
          : `${suggestions.length} existing transactions have this exact amount — only you can say which.`,
      },
    };
  }

  /* 2. Two accounts of your own, one movement. */
  const counterparts = findTransferCounterparts(bankLine, ctx.allBankLines);
  if (counterparts.length === 1) {
    // Mutual and exclusive, or it is not obvious enough to do unattended: if
    // the counterpart could equally pair with a third line, a human picks.
    const back = findTransferCounterparts(counterparts[0], ctx.allBankLines);
    if (back.length === 1 && back[0].id === bankLine.id) {
      return {
        proposal: {
          bankLine,
          method: AUTO_METHOD.TRANSFER,
          reasons: ['The opposite amount appears on another of your accounts within a few days'],
          action: { kind: 'TRANSFER', counterpart: counterparts[0] },
        },
        skip: null,
      };
    }
    return { proposal: null, skip: { bankLine, reason: 'Looks like a transfer, but more than one line could be its other half.' } };
  }
  if (counterparts.length > 1) {
    return { proposal: null, skip: { bankLine, reason: 'Several accounts show an opposite line — choose which is the transfer.' } };
  }

  /* 3. A rule you wrote. */
  const ruleHit = applyRules(ctx.rules, bankLine);
  if (ruleHit && ruleHit.actions.accountId) {
    return {
      proposal: {
        bankLine,
        method: AUTO_METHOD.RULE,
        reasons: [`Rule "${ruleHit.rule.name}" matches this line`],
        action: {
          kind: 'CODE',
          accountId: ruleHit.actions.accountId,
          contactId: ruleHit.actions.contactId,
          tagIds: ruleHit.actions.tagIds,
          narration: ruleHit.actions.narration || bankLine.description,
        },
      },
      skip: null,
    };
  }

  /* 4. How you coded this payee before. */
  const remembered = ctx.memory.get(memoryKey(bankLine.description));
  if (remembered) {
    return {
      proposal: {
        bankLine,
        method: AUTO_METHOD.MEMORY,
        reasons: [`Coded the same way ${remembered.uses} time${remembered.uses === 1 ? '' : 's'} before, most recently ${remembered.lastDate}`],
        action: {
          kind: 'CODE',
          accountId: remembered.accountId,
          contactId: remembered.contactId,
          tagIds: [],
          narration: bankLine.description,
        },
      },
      skip: null,
    };
  }

  return {
    proposal: null,
    skip: { bankLine, reason: 'Nothing in the ledger, your rules or your history says what this is.' },
  };
}

/**
 * Build the whole plan for a set of statement lines.
 *
 * Deciding line by line is not enough, because two lines can propose the same
 * thing. Those collisions are resolved here, always by REFUSING BOTH rather
 * than picking a winner: if two statement lines each look like the payment of
 * one invoice, the automation cannot know which, and guessing leaves the other
 * one silently unpaid in the books.
 *
 * @param {import('../../data/schema.js').BankStatementLine[]} lines the unmatched lines to consider
 * @param {object} ctx as for proposeForLine
 * @returns {{proposals: AutoProposal[], skipped: AutoSkip[]}}
 */
export function planAutoReconcile(lines, ctx) {
  const candidates = lines.filter((l) => l.status === 'UNMATCHED');
  const raw = [];
  const skipped = [];

  for (const line of candidates) {
    const { proposal, skip } = proposeForLine(line, ctx);
    if (proposal) raw.push(proposal);
    if (skip) skipped.push(skip);
  }

  /* Two lines claiming one ledger entry: neither may proceed. */
  const claims = new Map();
  for (const proposal of raw) {
    if (proposal.action.kind !== 'MATCH') continue;
    const id = proposal.action.journalId;
    claims.set(id, (claims.get(id) || 0) + 1);
  }

  const proposals = [];
  const consumed = new Set();

  for (const proposal of raw) {
    if (consumed.has(proposal.bankLine.id)) continue;

    if (proposal.action.kind === 'MATCH' && claims.get(proposal.action.journalId) > 1) {
      skipped.push({
        bankLine: proposal.bankLine,
        reason: 'Another statement line matches the same transaction just as well — say which is which.',
      });
      continue;
    }

    if (proposal.action.kind === 'TRANSFER') {
      // One journal covers both sides, so the counterpart is spoken for and
      // must not also be proposed in its own right.
      consumed.add(proposal.action.counterpart.id);
    }

    proposals.push(proposal);
  }

  return {
    proposals,
    skipped: skipped.filter((s) => !consumed.has(s.bankLine.id)),
  };
}

/**
 * Group a plan by method, for a summary the user can take in at a glance.
 * @param {AutoProposal[]} proposals
 * @returns {{method: string, label: string, count: number}[]}
 */
export function summarizePlan(proposals) {
  const counts = new Map();
  for (const p of proposals) counts.set(p.method, (counts.get(p.method) || 0) + 1);
  return Object.keys(AUTO_METHOD)
    .filter((method) => counts.has(method))
    .map((method) => ({ method, label: METHOD_LABEL[method], count: counts.get(method) }));
}
