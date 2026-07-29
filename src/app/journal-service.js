/**
 * journal-service.js — the ONLY sanctioned path for a journal to reach storage.
 *
 * Views never call store.saveJournal directly. Everything funnels through here
 * so that four rules cannot be forgotten at any call site:
 *
 *   1. VALIDATE, then PREPARE, then ASSERT. A journal is checked, normalised
 *      (base amounts recomputed, FX residue balanced), and finally re-asserted
 *      to sum to zero immediately before the write.
 *   2. PERIOD LOCK IS ENFORCED ON THE SERVER SIDE OF THE UI. The form also
 *      checks it for a nice message, but a stale form or a second tab must not
 *      be able to slip an entry into a closed period.
 *   3. POSTED ENTRIES ARE NEVER DELETED, only reversed or voided.
 *   4. EVERY MUTATION WRITES AN AUDIT ENTRY, in the same transaction as the
 *      change itself — so the log can never disagree with the ledger.
 */

import { TABLES, JOURNAL_STATUS, AUDIT_ACTION } from '../data/schema.js';
import {
  validateJournal, prepareJournal, assertBalanced, buildReversal,
} from '../domain/posting.js';
import { formatAmount } from '../domain/money.js';
import { newId, nowIso, ID_PREFIX } from '../utils/ids.js';
import { session } from './session.js';

/**
 * @typedef {object} SaveResult
 * @property {boolean} ok
 * @property {import('../domain/posting.js').ValidationIssue[]} issues
 * @property {import('../data/schema.js').JournalWithLines} [journal] the stored entry
 */

/**
 * Validate and save a journal (new or existing).
 *
 * @param {import('../data/schema.js').JournalWithLines} draft
 * @param {object} [opts]
 * @param {string[]} [opts.tagIds] replaces the journal's tags entirely
 * @returns {Promise<SaveResult>}
 */
export async function saveJournal(draft, opts = {}) {
  const ctx = session.postingContext();

  const issues = validateJournal(draft, ctx);
  if (issues.some((i) => i.severity === 'error')) {
    return { ok: false, issues };
  }

  // Editing an existing entry must also respect the lock at its ORIGINAL date.
  // Moving a transaction out of a locked period is still an edit to that
  // period, and would change a report someone has already relied on.
  const existing = draft.id ? await session.store.getJournal(draft.id) : null;
  if (existing && session.isLocked(existing.date)) {
    return {
      ok: false,
      issues: [{
        severity: 'error',
        code: 'PERIOD_LOCKED_ORIGINAL',
        message: `This transaction is dated ${existing.date}, inside the locked period ending ${session.lockDate}. Unlock that period to change it.`,
      }],
    };
  }

  const prepared = prepareJournal(draft, ctx);
  assertBalanced(prepared); // last line of defence before the write

  const timestamp = nowIso();
  const userId = session.currentUserId;

  const journal = {
    ...prepared,
    id: prepared.id || newId(ID_PREFIX.JOURNAL),
    createdBy: existing ? existing.createdBy : userId,
    createdAt: existing ? existing.createdAt : timestamp,
    updatedBy: userId,
    updatedAt: timestamp,
  };
  journal.lines = journal.lines.map((l) => ({
    ...l,
    id: l.id || newId(ID_PREFIX.LINE),
    journalId: journal.id,
  }));

  const audit = buildAudit({
    action: existing ? AUDIT_ACTION.UPDATE : AUDIT_ACTION.CREATE,
    entityType: TABLES.JOURNALS,
    entityId: journal.id,
    userId,
    timestamp,
    summary: `${existing ? 'Edited' : 'Recorded'} ${describeJournal(journal)}`,
    changes: existing ? diffJournals(existing, journal) : [],
  });

  await session.store.saveJournal(journal, { audit });

  if (opts.tagIds) await replaceTags(journal.id, opts.tagIds);

  return { ok: true, issues, journal };
}

/**
 * Reverse a posted journal by creating its mirror image.
 *
 * The reversal is dated TODAY by default rather than on the original's date,
 * because the usual reason to reverse is that the original sits in a closed
 * period. Dating the correction into that same closed period would either be
 * blocked or would rewrite a period someone has already reported on.
 *
 * @param {string} journalId
 * @param {object} [opts]
 * @param {string} [opts.date] 'YYYY-MM-DD' for the reversing entry
 * @param {string} [opts.reason]
 * @returns {Promise<SaveResult>}
 */
export async function reverseJournal(journalId, opts = {}) {
  const original = await session.store.getJournal(journalId);
  if (!original) return { ok: false, issues: [{ severity: 'error', code: 'NOT_FOUND', message: 'Transaction not found.' }] };

  if (original.status !== JOURNAL_STATUS.POSTED) {
    return { ok: false, issues: [{ severity: 'error', code: 'NOT_POSTED', message: 'Only posted transactions can be reversed.' }] };
  }

  const timestamp = nowIso();
  const userId = session.currentUserId;
  const date = opts.date || todayIso();

  const reversal = buildReversal(original, {
    date,
    userId,
    timestamp,
    narration: opts.reason || `Reversal of: ${original.narration || original.reference || original.id}`,
  });

  const ctx = session.postingContext();
  const issues = validateJournal(reversal, ctx);
  if (issues.some((i) => i.severity === 'error')) return { ok: false, issues };

  const prepared = prepareJournal(reversal, ctx);
  assertBalanced(prepared);

  const journal = {
    ...prepared,
    id: newId(ID_PREFIX.JOURNAL),
  };
  journal.lines = journal.lines.map((l) => ({
    ...l, id: newId(ID_PREFIX.LINE), journalId: journal.id,
  }));

  await session.store.saveJournal(journal, {
    audit: buildAudit({
      action: AUDIT_ACTION.CREATE,
      entityType: TABLES.JOURNALS,
      entityId: journal.id,
      userId,
      timestamp,
      summary: `Reversed ${describeJournal(original)} (original dated ${original.date})`,
      changes: [{ field: 'reversesJournalId', from: '', to: original.id }],
    }),
  });

  return { ok: true, issues, journal };
}

/**
 * Delete a journal outright.
 *
 * ONLY DRAFTS. A posted entry is part of the record; removing it would change
 * reports that have already been produced, with no trace that anything was
 * there. Posted entries get reverseJournal() instead.
 *
 * @param {string} journalId
 * @returns {Promise<{ok: boolean, error?: string}>}
 */
export async function deleteJournal(journalId) {
  const journal = await session.store.getJournal(journalId);
  if (!journal) return { ok: false, error: 'Transaction not found.' };

  if (journal.status === JOURNAL_STATUS.POSTED) {
    return {
      ok: false,
      error: 'Posted transactions cannot be deleted — reverse it instead, so the correction stays visible in the record.',
    };
  }
  if (session.isLocked(journal.date)) {
    return { ok: false, error: `This transaction is inside the locked period ending ${session.lockDate}.` };
  }

  const timestamp = nowIso();
  await session.store.deleteJournal(journalId, {
    audit: buildAudit({
      action: AUDIT_ACTION.DELETE,
      entityType: TABLES.JOURNALS,
      entityId: journalId,
      userId: session.currentUserId,
      timestamp,
      summary: `Deleted draft ${describeJournal(journal)}`,
      changes: [],
    }),
  });
  return { ok: true };
}

/* ------------------------------------------------------------------ *
 * Tags
 * ------------------------------------------------------------------ */

/**
 * Replace a journal's tags. Tags live in a junction table (Sheets-friendly),
 * so "replace" means delete the old rows and insert the new ones atomically.
 * @param {string} journalId
 * @param {string[]} tagIds
 * @returns {Promise<void>}
 */
export async function replaceTags(journalId, tagIds) {
  const existing = await session.store.getBy(TABLES.JOURNAL_TAGS, 'journalId', journalId);
  const ops = [
    ...existing.map((row) => ({ kind: 'delete', table: TABLES.JOURNAL_TAGS, id: row.id })),
    ...tagIds.map((tagId) => ({
      kind: 'put',
      table: TABLES.JOURNAL_TAGS,
      record: { id: newId(ID_PREFIX.JOURNAL_TAG), journalId, tagId },
    })),
  ];
  await session.store.transact(ops);
}

/* ------------------------------------------------------------------ *
 * Audit
 * ------------------------------------------------------------------ */

/**
 * @param {object} spec
 * @returns {import('../data/schema.js').AuditEntry}
 */
export function buildAudit({ action, entityType, entityId, userId, timestamp, summary, changes }) {
  return {
    id: newId(ID_PREFIX.AUDIT),
    timestamp: timestamp || nowIso(),
    userId: userId || '',
    entityType,
    entityId,
    action,
    summary: summary || '',
    changesJson: JSON.stringify(changes || []),
  };
}

/**
 * Human-readable one-liner for the audit log.
 * @param {import('../data/schema.js').JournalWithLines} journal
 */
function describeJournal(journal) {
  const total = (journal.lines || [])
    .filter((l) => l.baseAmountMinor > 0)
    .reduce((sum, l) => sum + l.baseAmountMinor, 0);
  const label = journal.narration || journal.reference || 'transaction';
  return `${label} (${formatAmount(total, session.baseCurrency)} ${session.baseCurrency}, ${journal.date})`;
}

/**
 * Field-level diff between two versions of a journal, for the audit history
 * panel. Lines are compared as a whole rather than field-by-field, because
 * "line 2 changed from Rent 1,200.00 to Rent 900.00" reads far better than
 * four separate numeric field diffs.
 *
 * @param {import('../data/schema.js').JournalWithLines} before
 * @param {import('../data/schema.js').JournalWithLines} after
 * @returns {{field: string, from: string, to: string}[]}
 */
export function diffJournals(before, after) {
  const changes = [];
  const headerFields = ['date', 'reference', 'narration', 'contactId', 'status', 'currency', 'isOutstanding', 'dueDate'];

  for (const field of headerFields) {
    const from = before[field];
    const to = after[field];
    if (String(from ?? '') !== String(to ?? '')) {
      changes.push({ field, from: String(from ?? ''), to: String(to ?? '') });
    }
  }

  const describeLine = (l) => `${session.accountName(l.accountId)} ${formatAmount(l.amountMinor, l.currency, { parensForNegative: true })} ${l.currency}${l.description ? ` — ${l.description}` : ''}`;

  const beforeLines = (before.lines || []).map(describeLine);
  const afterLines = (after.lines || []).map(describeLine);

  const maxLines = Math.max(beforeLines.length, afterLines.length);
  for (let i = 0; i < maxLines; i++) {
    const from = beforeLines[i] || '';
    const to = afterLines[i] || '';
    if (from !== to) changes.push({ field: `line ${i + 1}`, from, to });
  }

  return changes;
}

/** Today as 'YYYY-MM-DD' in LOCAL time. @returns {string} */
export function todayIso() {
  const d = new Date();
  // Deliberately not toISOString(): that converts to UTC, so anyone east of
  // Greenwich entering a transaction in the evening would have it dated
  // yesterday. An accounting date is a calendar date, not an instant.
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
