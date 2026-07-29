/**
 * datastore.js — the storage contract.
 *
 * THIS IS THE PHASE 2 SEAM. Every read and write in the application goes
 * through this interface. IndexedDbStore implements it today; a
 * SheetsApiStore will implement it in Phase 2 against Google Apps Script.
 * Nothing above this layer — not the domain logic, not a single view — may
 * import IndexedDB, `indexedDB`, or anything else storage-specific. If that
 * rule holds, migrating storage is writing one new file.
 *
 * Two properties of the interface exist specifically to keep a remote,
 * high-latency backend viable:
 *
 *   1. EVERYTHING IS ASYNC, including operations IndexedDB could answer
 *      synchronously. An Apps Script call is a network round-trip. If callers
 *      are written against promises from day one, latency changes nothing.
 *
 *   2. READS ARE COARSE, WRITES ARE BATCHED. There is no `getJournalLine(id)`,
 *      because fetching lines one at a time over a network is unusable. Reads
 *      pull whole filtered sets; writes take a transaction of several
 *      operations. Google Sheets also has hard per-minute API quotas, which
 *      chatty access would exhaust.
 *
 * ATOMICITY. `transact()` must apply all of its operations or none. IndexedDB
 * gives this natively. Apps Script will need a read-modify-write with a
 * LockService mutex — hence the explicit transaction boundary here rather than
 * a set of independent put() calls that could half-apply and leave a journal
 * whose lines do not balance.
 */

/**
 * @typedef {object} QueryFilter
 * @property {string} [dateFrom]   'YYYY-MM-DD' inclusive
 * @property {string} [dateTo]     'YYYY-MM-DD' inclusive
 * @property {string[]} [accountIds]
 * @property {string[]} [contactIds]
 * @property {string[]} [tagIds]
 * @property {string[]} [statuses]
 * @property {string[]} [types]
 * @property {string} [currency]
 * @property {string} [search]     free text over narration / reference
 * @property {number} [limit]
 * @property {number} [offset]
 */

/**
 * One unit of work inside a transaction.
 * @typedef {object} WriteOp
 * @property {'put'|'delete'} kind
 * @property {string} table        a TABLES value
 * @property {object} [record]     required for 'put'
 * @property {string} [id]         required for 'delete'
 */

/**
 * The storage interface. Documented as a class so editors give completions and
 * so an implementation can `extends DataStore` to inherit the doc comments —
 * but it is a contract, not a base with behaviour. Every method throws here.
 *
 * @abstract
 */
export class DataStore {
  /** Open/connect. Must be idempotent. @returns {Promise<void>} */
  async open() { throw new Error('not implemented'); }

  /** Close the connection. @returns {Promise<void>} */
  async close() { throw new Error('not implemented'); }

  /**
   * Has this instance been set up (base currency chosen, chart seeded)?
   * Drives whether the app shows the setup wizard.
   * @returns {Promise<boolean>}
   */
  async isInitialised() { throw new Error('not implemented'); }

  /* ---- generic record access ---- */

  /**
   * Every record in a table.
   * @param {string} table a TABLES value
   * @returns {Promise<object[]>}
   */
  async all(table) { throw new Error('not implemented'); }

  /**
   * One record by primary key.
   * @param {string} table
   * @param {string} id
   * @returns {Promise<object|undefined>}
   */
  async get(table, id) { throw new Error('not implemented'); }

  /**
   * Records matching an exact value on an indexed field.
   * @param {string} table
   * @param {string} indexName
   * @param {unknown} value
   * @returns {Promise<object[]>}
   */
  async getBy(table, indexName, value) { throw new Error('not implemented'); }

  /**
   * Insert or replace a single record. Convenience wrapper over transact() —
   * use transact() directly whenever two or more writes must succeed together.
   * @param {string} table
   * @param {object} record
   * @returns {Promise<object>} the stored record
   */
  async put(table, record) { throw new Error('not implemented'); }

  /**
   * Delete by primary key. Note that the application layer rarely calls this:
   * accounts and contacts are archived, and posted journals are reversed.
   * @param {string} table
   * @param {string} id
   * @returns {Promise<void>}
   */
  async remove(table, id) { throw new Error('not implemented'); }

  /**
   * Apply a batch of writes atomically — all of them, or none.
   * @param {WriteOp[]} ops
   * @returns {Promise<void>}
   */
  async transact(ops) { throw new Error('not implemented'); }

  /* ---- journals: the one place worth a purpose-built API ---- */

  /**
   * A journal with its lines attached.
   * @param {string} journalId
   * @returns {Promise<import('./schema.js').JournalWithLines|undefined>}
   */
  async getJournal(journalId) { throw new Error('not implemented'); }

  /**
   * Query journals with their lines attached.
   *
   * Filtering happens inside the store rather than in the caller because a
   * remote backend must not ship the whole ledger over the wire to find one
   * month of transactions.
   *
   * @param {QueryFilter} filter
   * @returns {Promise<import('./schema.js').JournalWithLines[]>}
   */
  async queryJournals(filter) { throw new Error('not implemented'); }

  /**
   * Write a journal and its lines as one atomic unit, replacing any existing
   * lines for that journal.
   *
   * ATOMICITY MATTERS MOST HERE: a partial write that saved the header but
   * only some of the lines would leave an unbalanced entry in the ledger —
   * the one state this whole system exists to make impossible.
   *
   * @param {import('./schema.js').JournalWithLines} journal
   * @param {object} [opts]
   * @param {import('./schema.js').AuditEntry} [opts.audit] written in the same transaction
   * @returns {Promise<import('./schema.js').JournalWithLines>}
   */
  async saveJournal(journal, opts) { throw new Error('not implemented'); }

  /**
   * Delete a journal and its lines atomically. Permitted for DRAFT entries
   * only — the caller enforces that; the store just does as it is told.
   * @param {string} journalId
   * @param {object} [opts]
   * @param {import('./schema.js').AuditEntry} [opts.audit]
   * @returns {Promise<void>}
   */
  async deleteJournal(journalId, opts) { throw new Error('not implemented'); }

  /* ---- settings ---- */

  /**
   * All settings as a plain object.
   * @returns {Promise<Record<string, string>>}
   */
  async getSettings() { throw new Error('not implemented'); }

  /**
   * Merge-update settings.
   * @param {Record<string, string|number|boolean>} patch
   * @returns {Promise<void>}
   */
  async updateSettings(patch) { throw new Error('not implemented'); }

  /* ---- attachments (blobs live outside the normal record path) ---- */

  /**
   * @param {string} attachmentId
   * @returns {Promise<Blob|null>}
   */
  async getAttachmentBlob(attachmentId) { throw new Error('not implemented'); }

  /**
   * @param {import('./schema.js').Attachment} meta
   * @param {Blob} blob
   * @returns {Promise<import('./schema.js').Attachment>}
   */
  async putAttachment(meta, blob) { throw new Error('not implemented'); }

  /* ---- whole-database import/export ---- */

  /**
   * Dump every table, keyed by table name — the JSON backup format.
   * @returns {Promise<Record<string, object[]>>}
   */
  async exportAll() { throw new Error('not implemented'); }

  /**
   * Replace the entire database contents atomically.
   * @param {Record<string, object[]>} data
   * @returns {Promise<void>}
   */
  async importAll(data) { throw new Error('not implemented'); }

  /**
   * Rough bytes used, for the storage warning in Settings. Blob attachments
   * can exhaust the browser quota, so the UI surfaces this.
   * @returns {Promise<{usedBytes: number, quotaBytes: number}>}
   */
  async estimateUsage() { throw new Error('not implemented'); }
}

/**
 * Apply a QueryFilter to already-loaded journals. Lives here, next to the
 * contract, so every implementation filters identically — an IndexedDB result
 * and an Apps Script result must never disagree about what "March" means.
 *
 * @param {import('./schema.js').JournalWithLines[]} journals
 * @param {QueryFilter} [filter]
 * @param {Map<string, string[]>} [tagsByJournalId]
 * @returns {import('./schema.js').JournalWithLines[]}
 */
export function applyJournalFilter(journals, filter = {}, tagsByJournalId) {
  let out = journals;

  // Dates are 'YYYY-MM-DD', so lexicographic comparison is also chronological.
  if (filter.dateFrom) out = out.filter((j) => j.date >= filter.dateFrom);
  if (filter.dateTo) out = out.filter((j) => j.date <= filter.dateTo);

  if (filter.statuses && filter.statuses.length) {
    const set = new Set(filter.statuses);
    out = out.filter((j) => set.has(j.status));
  }
  if (filter.types && filter.types.length) {
    const set = new Set(filter.types);
    out = out.filter((j) => set.has(j.type));
  }
  if (filter.contactIds && filter.contactIds.length) {
    const set = new Set(filter.contactIds);
    // A contact can be on the header or on an individual line.
    out = out.filter((j) => set.has(j.contactId) || (j.lines || []).some((l) => set.has(l.contactId)));
  }
  if (filter.accountIds && filter.accountIds.length) {
    const set = new Set(filter.accountIds);
    out = out.filter((j) => (j.lines || []).some((l) => set.has(l.accountId)));
  }
  if (filter.currency) {
    out = out.filter((j) => (j.lines || []).some((l) => l.currency === filter.currency));
  }
  if (filter.tagIds && filter.tagIds.length && tagsByJournalId) {
    const want = new Set(filter.tagIds);
    out = out.filter((j) => (tagsByJournalId.get(j.id) || []).some((t) => want.has(t)));
  }
  if (filter.search) {
    const needle = filter.search.toLowerCase();
    out = out.filter((j) => (
      (j.narration || '').toLowerCase().includes(needle)
      || (j.reference || '').toLowerCase().includes(needle)
      || (j.lines || []).some((l) => (l.description || '').toLowerCase().includes(needle))
    ));
  }

  // Newest first, with id as a stable tiebreak so paging never repeats or
  // skips a row when two transactions share a date.
  out = [...out].sort((a, b) => (a.date === b.date ? b.id.localeCompare(a.id) : b.date.localeCompare(a.date)));

  const offset = filter.offset || 0;
  if (offset) out = out.slice(offset);
  if (filter.limit) out = out.slice(0, filter.limit);
  return out;
}
