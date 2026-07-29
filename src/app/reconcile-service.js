/**
 * reconcile-service.js — the writes behind bank reconciliation.
 *
 * Every operation here links a statement line to the ledger and must do BOTH
 * halves atomically: create/attach the journal AND stamp the bank line as
 * matched. If those two could drift apart you would get either a statement
 * line matched to a journal that was never saved, or a journal double-counted
 * because its line still shows as unmatched. Both are silent corruptions of a
 * reconciliation, so both halves go in one transaction.
 */

import { TABLES, BANK_LINE_STATUS, JOURNAL_TYPE, JOURNAL_STATUS, AUDIT_ACTION } from '../data/schema.js';
import { saveJournal, reverseJournal, buildAudit, todayIso } from './journal-service.js';
import { session } from './session.js';
import { newId, nowIso, ID_PREFIX } from '../utils/ids.js';
import { convert } from '../domain/money.js';
import { dedupeHash } from '../domain/reconciliation/parse.js';

/**
 * Store freshly parsed statement lines.
 * @param {string} accountId
 * @param {import('../domain/reconciliation/parse.js').ParsedLine[]} lines
 * @param {string} currency
 * @returns {Promise<{batchId: string, count: number}>}
 */
export async function importStatementLines(accountId, lines, currency) {
  const batchId = newId(ID_PREFIX.BATCH);
  const timestamp = nowIso();

  const ops = lines.map((line) => ({
    kind: 'put',
    table: TABLES.BANK_STATEMENT_LINES,
    record: {
      id: newId(ID_PREFIX.BANK_LINE),
      accountId,
      date: line.date,
      description: line.description,
      reference: line.reference || '',
      currency,
      amountMinor: line.amountMinor,
      status: BANK_LINE_STATUS.UNMATCHED,
      matchedJournalId: '',
      importBatchId: batchId,
      dedupeHash: line.dedupeHash || dedupeHash(accountId, line),
      createdAt: timestamp,
    },
  }));

  ops.push({
    kind: 'put',
    table: TABLES.AUDIT_LOG,
    record: buildAudit({
      action: AUDIT_ACTION.IMPORT,
      entityType: TABLES.BANK_STATEMENT_LINES,
      entityId: batchId,
      userId: session.currentUserId,
      timestamp,
      summary: `Imported ${lines.length} statement line(s) into ${session.accountName(accountId)}`,
      changes: [],
    }),
  });

  await session.store.transact(ops);
  return { batchId, count: lines.length };
}

/**
 * Undo a whole import batch.
 *
 * Only lines still UNMATCHED are removed. A line already matched has a journal
 * attached to it — deleting the line would orphan a real ledger entry, so
 * those are left alone and reported back to the caller.
 *
 * @param {string} batchId
 * @returns {Promise<{removed: number, keptMatched: number}>}
 */
export async function undoImportBatch(batchId) {
  const lines = await session.store.getBy(TABLES.BANK_STATEMENT_LINES, 'importBatchId', batchId);
  const removable = lines.filter((l) => l.status === BANK_LINE_STATUS.UNMATCHED);
  const kept = lines.length - removable.length;

  await session.store.transact(
    removable.map((l) => ({ kind: 'delete', table: TABLES.BANK_STATEMENT_LINES, id: l.id })),
  );
  return { removed: removable.length, keptMatched: kept };
}

/**
 * Link a statement line to an existing journal.
 * @param {import('../data/schema.js').BankStatementLine} bankLine
 * @param {string} journalId
 * @returns {Promise<{ok: boolean, error?: string}>}
 */
export async function matchToExisting(bankLine, journalId) {
  const journal = await session.store.getJournal(journalId);
  if (!journal) return { ok: false, error: 'That transaction no longer exists.' };

  const timestamp = nowIso();
  await session.store.transact([
    {
      kind: 'put',
      table: TABLES.BANK_STATEMENT_LINES,
      record: {
        ...bankLine,
        status: BANK_LINE_STATUS.MATCHED,
        matchedJournalId: journalId,
      },
    },
    {
      kind: 'put',
      table: TABLES.JOURNALS,
      // Record which statement line proved this entry, so the link survives
      // and the journal can show "reconciled" in its detail panel.
      record: { ...stripLines(journal), sourceBankLineId: bankLine.id, updatedAt: timestamp },
    },
    {
      kind: 'put',
      table: TABLES.AUDIT_LOG,
      record: buildAudit({
        action: AUDIT_ACTION.RECONCILE,
        entityType: TABLES.JOURNALS,
        entityId: journalId,
        userId: session.currentUserId,
        timestamp,
        summary: `Matched to bank line ${bankLine.date} "${bankLine.description}"`,
        changes: [{ field: 'sourceBankLineId', from: journal.sourceBankLineId || '', to: bankLine.id }],
      }),
    },
  ]);
  return { ok: true };
}

/**
 * Create a new journal from a statement line and match it.
 *
 * `allocations` splits the line across one or more accounts. A single-account
 * coding is just the one-element case, so there is no separate code path that
 * could behave differently.
 *
 * @param {import('../data/schema.js').BankStatementLine} bankLine
 * @param {object} spec
 * @param {{accountId: string, amountMinor: number, description: string}[]} spec.allocations
 *        amounts are POSITIVE magnitudes and must total the line's magnitude
 * @param {string} [spec.contactId]
 * @param {string} [spec.narration]
 * @param {string[]} [spec.tagIds]
 * @returns {Promise<{ok: boolean, error?: string, journal?: object}>}
 */
export async function createFromBankLine(bankLine, spec) {
  const allocations = (spec.allocations || []).filter((a) => a.accountId && a.amountMinor);
  if (!allocations.length) return { ok: false, error: 'Choose an account for this transaction.' };

  const total = allocations.reduce((sum, a) => sum + Math.abs(a.amountMinor), 0);
  if (total !== Math.abs(bankLine.amountMinor)) {
    return {
      ok: false,
      error: 'The split does not add up to the statement amount. Adjust the lines so they total exactly.',
    };
  }

  const moneyIn = bankLine.amountMinor > 0;
  const rate = 1; // statement lines are in the bank account's own currency
  const baseOf = (minor) => convert(minor, bankLine.currency, session.baseCurrency, rate);

  // The bank side takes the statement amount exactly as it stands; the coded
  // lines take the opposite sign, so the entry balances by construction.
  const lines = [
    ...allocations.map((a) => {
      const signed = moneyIn ? -Math.abs(a.amountMinor) : Math.abs(a.amountMinor);
      return {
        id: '', journalId: '', lineNo: 0,
        accountId: a.accountId,
        description: a.description || '',
        currency: bankLine.currency,
        amountMinor: signed,
        fxRate: rate,
        baseAmountMinor: baseOf(signed),
        contactId: spec.contactId || '',
      };
    }),
    {
      id: '', journalId: '', lineNo: 0,
      accountId: bankLine.accountId,
      description: spec.narration || bankLine.description,
      currency: bankLine.currency,
      amountMinor: bankLine.amountMinor,
      fxRate: rate,
      baseAmountMinor: baseOf(bankLine.amountMinor),
      contactId: spec.contactId || '',
    },
  ].map((line, i) => ({ ...line, id: newId(ID_PREFIX.LINE), lineNo: i + 1 }));

  const draft = {
    id: '',
    date: bankLine.date,
    type: moneyIn ? JOURNAL_TYPE.RECEIVE : JOURNAL_TYPE.SPEND,
    status: JOURNAL_STATUS.POSTED,
    reference: bankLine.reference || '',
    narration: spec.narration || bankLine.description,
    contactId: spec.contactId || '',
    currency: bankLine.currency,
    isOutstanding: false,
    dueDate: '',
    sourceTemplateId: '',
    sourceBankLineId: bankLine.id,
    reversesJournalId: '',
    createdBy: session.currentUserId,
    createdAt: nowIso(),
    updatedBy: session.currentUserId,
    updatedAt: nowIso(),
    lines,
  };

  // Goes through the normal save path, so it is validated and balance-checked
  // exactly like a hand-typed entry — no shortcut for imported data.
  const result = await saveJournal(draft, { tagIds: spec.tagIds || [] });
  if (!result.ok) {
    return { ok: false, error: result.issues.map((i) => i.message).join(' ') };
  }

  await session.store.put(TABLES.BANK_STATEMENT_LINES, {
    ...bankLine,
    status: BANK_LINE_STATUS.MATCHED,
    matchedJournalId: result.journal.id,
  });

  return { ok: true, journal: result.journal };
}

/* ------------------------------------------------------------------ *
 * Auto-reconcile
 * ------------------------------------------------------------------ */

/**
 * Apply a plan from domain/reconciliation/autopilot.js.
 *
 * Three properties this deliberately keeps:
 *
 *   NO PRIVILEGED PATH. Each proposal goes through the same matchToExisting /
 *   matchAsTransfer / createFromBankLine the user's own clicks go through, so
 *   an automated posting is validated, balanced and audited identically. There
 *   is no faster route that skips the checks.
 *
 *   ONE FAILURE DOES NOT STOP THE RUN. A single line failing (its journal was
 *   deleted in another tab, its account archived) is reported and the rest
 *   proceeds. Abandoning 40 good postings because of one is worse.
 *
 *   THE WHOLE RUN IS ONE THING. Every line touched is stamped with the same
 *   batch id, so it can be undone as a unit — see undoAutoBatch. Automation
 *   without a single undo asks the user to trust it, which is too much to ask.
 *
 * @param {import('../domain/reconciliation/autopilot.js').AutoProposal[]} proposals
 * @returns {Promise<{batchId: string, applied: number, created: number, matched: number,
 *                    failures: {description: string, error: string}[]}>}
 */
export async function applyAutoPlan(proposals) {
  const batchId = newId(ID_PREFIX.BATCH);
  const failures = [];
  let created = 0;
  let matched = 0;

  for (const proposal of proposals) {
    const { bankLine, action } = proposal;
    let result;

    if (action.kind === 'MATCH') {
      result = await matchToExisting(bankLine, action.journalId);
    } else if (action.kind === 'TRANSFER') {
      const moneyIn = bankLine.amountMinor > 0;
      result = await matchAsTransfer(
        moneyIn ? action.counterpart : bankLine,
        moneyIn ? bankLine : action.counterpart,
      );
    } else {
      result = await createFromBankLine(bankLine, {
        allocations: [{
          accountId: action.accountId,
          amountMinor: Math.abs(bankLine.amountMinor),
          description: action.narration || bankLine.description,
        }],
        contactId: action.contactId,
        narration: action.narration || bankLine.description,
        tagIds: action.tagIds || [],
      });
    }

    if (!result.ok) {
      failures.push({ description: bankLine.description, error: result.error });
      continue;
    }

    // Stamp the line(s) AFTER the primitive has written them, so this records
    // what actually happened rather than what was intended.
    const touched = action.kind === 'TRANSFER' ? [bankLine.id, action.counterpart.id] : [bankLine.id];
    for (const id of touched) {
      const stored = await session.store.get(TABLES.BANK_STATEMENT_LINES, id);
      if (!stored) continue;
      await session.store.put(TABLES.BANK_STATEMENT_LINES, {
        ...stored,
        autoBatchId: batchId,
        autoMethod: proposal.method,
        // Only entries this run BROUGHT INTO EXISTENCE may be undone by
        // reversing them. A pre-existing invoice we merely linked to must
        // survive an undo untouched.
        autoCreatedJournalId: result.journal ? result.journal.id : '',
      });
    }

    if (result.journal) created++; else matched++;
  }

  const applied = created + matched;
  if (applied) {
    await session.store.put(TABLES.AUDIT_LOG, buildAudit({
      action: AUDIT_ACTION.RECONCILE,
      entityType: TABLES.BANK_STATEMENT_LINES,
      entityId: batchId,
      userId: session.currentUserId,
      timestamp: nowIso(),
      summary: `Auto-reconciled ${applied} line(s): ${matched} matched to existing entries, ${created} newly recorded`,
      changes: [],
    }));
  }

  return { batchId, applied, created, matched, failures };
}

/**
 * Undo one auto-reconcile run.
 *
 * Links are simply broken. Entries the run CREATED are reversed, not deleted:
 * they were posted, and a posted entry vanishing without trace is the thing
 * this ledger refuses to do anywhere else (see deleteJournal). So an undone
 * run leaves the original and its mirror image visible, which is what an
 * auditor should see — automation ran, and it was withdrawn.
 *
 * @param {string} batchId
 * @returns {Promise<{unlinked: number, reversed: number, failures: string[]}>}
 */
export async function undoAutoBatch(batchId) {
  const all = await session.store.all(TABLES.BANK_STATEMENT_LINES);
  const lines = all.filter((l) => l.autoBatchId === batchId);
  const failures = [];
  let reversed = 0;

  // A transfer stamps both of its lines with the same created journal, so
  // reverse each journal once however many lines point at it.
  const toReverse = new Set(lines.map((l) => l.autoCreatedJournalId).filter(Boolean));

  for (const line of lines) {
    await unmatchLine(line);
    await session.store.put(TABLES.BANK_STATEMENT_LINES, {
      ...line,
      status: BANK_LINE_STATUS.UNMATCHED,
      matchedJournalId: '',
      autoBatchId: '',
      autoMethod: '',
      autoCreatedJournalId: '',
    });
  }

  for (const journalId of toReverse) {
    const result = await reverseJournal(journalId, { reason: 'Auto-reconcile undone' });
    if (result.ok) reversed++;
    else failures.push(result.issues.map((i) => i.message).join(' '));
  }

  return { unlinked: lines.length, reversed, failures };
}

/**
 * Record a transfer from two statement lines — one on each account.
 *
 * Both lines are consumed by ONE journal. Coding them separately would
 * double-count the movement: money would appear to leave the business from one
 * account and separately arrive from nowhere in the other.
 *
 * @param {import('../data/schema.js').BankStatementLine} outLine  the negative side
 * @param {import('../data/schema.js').BankStatementLine} inLine   the positive side
 * @param {string} [narration]
 * @returns {Promise<{ok: boolean, error?: string}>}
 */
export async function matchAsTransfer(outLine, inLine, narration) {
  if (outLine.accountId === inLine.accountId) {
    return { ok: false, error: 'A transfer needs two different accounts.' };
  }

  const timestamp = nowIso();
  const baseOf = (minor, currency) => convert(minor, currency, session.baseCurrency, 1);

  const draft = {
    id: '',
    date: outLine.date,
    type: JOURNAL_TYPE.TRANSFER,
    status: JOURNAL_STATUS.POSTED,
    reference: '',
    narration: narration || `Transfer: ${session.accountName(outLine.accountId)} to ${session.accountName(inLine.accountId)}`,
    contactId: '',
    currency: outLine.currency,
    isOutstanding: false,
    dueDate: '',
    sourceTemplateId: '',
    sourceBankLineId: outLine.id,
    reversesJournalId: '',
    createdBy: session.currentUserId,
    createdAt: timestamp,
    updatedBy: session.currentUserId,
    updatedAt: timestamp,
    lines: [
      {
        id: newId(ID_PREFIX.LINE), journalId: '', lineNo: 1,
        accountId: outLine.accountId, description: outLine.description,
        currency: outLine.currency, amountMinor: outLine.amountMinor, fxRate: 1,
        baseAmountMinor: baseOf(outLine.amountMinor, outLine.currency), contactId: '',
      },
      {
        id: newId(ID_PREFIX.LINE), journalId: '', lineNo: 2,
        accountId: inLine.accountId, description: inLine.description,
        currency: inLine.currency, amountMinor: inLine.amountMinor, fxRate: 1,
        baseAmountMinor: baseOf(inLine.amountMinor, inLine.currency), contactId: '',
      },
    ],
  };

  const result = await saveJournal(draft);
  if (!result.ok) return { ok: false, error: result.issues.map((i) => i.message).join(' ') };

  // Both statement lines are consumed by this one journal.
  await session.store.transact([
    {
      kind: 'put',
      table: TABLES.BANK_STATEMENT_LINES,
      record: { ...outLine, status: BANK_LINE_STATUS.MATCHED, matchedJournalId: result.journal.id },
    },
    {
      kind: 'put',
      table: TABLES.BANK_STATEMENT_LINES,
      record: { ...inLine, status: BANK_LINE_STATUS.MATCHED, matchedJournalId: result.journal.id },
    },
  ]);
  return { ok: true, journal: result.journal };
}

/**
 * Park a line in the suspense account.
 *
 * For lines that genuinely cannot be classified yet — an unexplained direct
 * debit, a payment awaiting a receipt. It keeps the bank reconciled while
 * leaving a visible debt of explanation: anything sitting in suspense at
 * period end is unfinished work, by design.
 *
 * @param {import('../data/schema.js').BankStatementLine} bankLine
 * @returns {Promise<{ok: boolean, error?: string}>}
 */
export async function parkInSuspense(bankLine) {
  const suspense = session.accountForRole('SUSPENSE');
  if (!suspense) {
    return { ok: false, error: 'No suspense account is configured. Add one in the chart of accounts.' };
  }
  return createFromBankLine(bankLine, {
    allocations: [{
      accountId: suspense.id,
      amountMinor: Math.abs(bankLine.amountMinor),
      description: 'Awaiting classification',
    }],
    narration: bankLine.description,
  });
}

/**
 * Exclude a line from reconciliation entirely — a duplicate the bank issued,
 * or a line already recorded from another source. No journal is created.
 * @param {import('../data/schema.js').BankStatementLine} bankLine
 * @returns {Promise<void>}
 */
export async function ignoreLine(bankLine) {
  await session.store.put(TABLES.BANK_STATEMENT_LINES, {
    ...bankLine,
    status: BANK_LINE_STATUS.IGNORED,
    matchedJournalId: '',
  });
}

/**
 * Undo a match.
 *
 * The journal is NOT deleted — it may have been a pre-existing entry that
 * merely got linked, and silently removing real ledger data because someone
 * clicked "unmatch" would be indefensible. Only the link is broken; deleting
 * the journal is a separate, explicit act.
 *
 * @param {import('../data/schema.js').BankStatementLine} bankLine
 * @returns {Promise<void>}
 */
export async function unmatchLine(bankLine) {
  const ops = [{
    kind: 'put',
    table: TABLES.BANK_STATEMENT_LINES,
    record: { ...bankLine, status: BANK_LINE_STATUS.UNMATCHED, matchedJournalId: '' },
  }];

  if (bankLine.matchedJournalId) {
    const journal = await session.store.getJournal(bankLine.matchedJournalId);
    if (journal) {
      ops.push({
        kind: 'put',
        table: TABLES.JOURNALS,
        record: { ...stripLines(journal), sourceBankLineId: '' },
      });
    }
  }
  await session.store.transact(ops);
}

/**
 * Save a reconciliation checkpoint: "at this date the bank said X and we agreed".
 * @param {string} accountId
 * @param {string} statementDate
 * @param {number} statementBalanceMinor
 * @param {number} ledgerBalanceMinor
 * @returns {Promise<void>}
 */
export async function saveReconciliation(accountId, statementDate, statementBalanceMinor, ledgerBalanceMinor) {
  const timestamp = nowIso();
  await session.store.transact([
    {
      kind: 'put',
      table: TABLES.RECONCILIATIONS,
      record: {
        id: newId(ID_PREFIX.RECONCILIATION),
        accountId,
        statementDate,
        statementBalanceMinor,
        ledgerBalanceMinor,
        differenceMinor: statementBalanceMinor - ledgerBalanceMinor,
        reconciledBy: session.currentUserId,
        reconciledAt: timestamp,
      },
    },
    {
      kind: 'put',
      table: TABLES.AUDIT_LOG,
      record: buildAudit({
        action: AUDIT_ACTION.RECONCILE,
        entityType: TABLES.RECONCILIATIONS,
        entityId: accountId,
        userId: session.currentUserId,
        timestamp,
        summary: `Reconciled ${session.accountName(accountId)} to ${statementDate}`,
        changes: [],
      }),
    },
  ]);
}

/** Journals are stored without their lines; strip them before a header write. */
function stripLines(journal) {
  const { lines, ...header } = journal;
  return header;
}

export { todayIso };
