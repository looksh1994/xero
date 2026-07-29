/**
 * indexeddb-store.js — the Phase 1 implementation of the DataStore contract.
 *
 * This is the ONLY file in the project allowed to mention IndexedDB. Phase 2
 * adds a sibling `sheets-store.js` implementing the same class; nothing above
 * this layer changes.
 *
 * IndexedDB's API predates promises and has two sharp edges this wrapper
 * exists to hide:
 *
 *   1. Transactions auto-commit as soon as the event loop goes idle. `await`
 *      anything unrelated in the middle of one and it dies with a confusing
 *      InactiveTransactionError. So `transact()` below builds every request
 *      synchronously inside the transaction and only awaits its completion.
 *
 *   2. A request that succeeds does not mean the transaction committed. The
 *      promises here resolve on the TRANSACTION's `complete` event, never on
 *      individual request success — otherwise a caller could be told a journal
 *      saved when the commit was still to fail on quota.
 */

import { DataStore, applyJournalFilter } from './datastore.js';
import { TABLES } from './schema.js';

const DB_NAME = 'ledger';
const DB_VERSION = 1;

/**
 * Object store definitions. `indexes` are the query paths the app actually
 * uses — deliberately few, because every index costs write throughput and
 * Phase 2 has no equivalent concept anyway.
 */
const STORES = [
  { name: TABLES.SETTINGS, keyPath: 'key', indexes: [] },
  { name: TABLES.USERS, keyPath: 'id', indexes: [] },
  { name: TABLES.ACCOUNTS, keyPath: 'id', indexes: ['code', 'type', 'systemRole'] },
  { name: TABLES.CONTACTS, keyPath: 'id', indexes: ['name', 'type'] },
  { name: TABLES.JOURNALS, keyPath: 'id', indexes: ['date', 'status', 'contactId', 'type', 'sourceBankLineId'] },
  { name: TABLES.JOURNAL_LINES, keyPath: 'id', indexes: ['journalId', 'accountId', 'contactId'] },
  { name: TABLES.TAGS, keyPath: 'id', indexes: ['name'] },
  { name: TABLES.JOURNAL_TAGS, keyPath: 'id', indexes: ['journalId', 'tagId'] },
  { name: TABLES.ALLOCATIONS, keyPath: 'id', indexes: ['paymentJournalId', 'targetJournalId'] },
  { name: TABLES.BANK_STATEMENT_LINES, keyPath: 'id', indexes: ['accountId', 'status', 'date', 'importBatchId', 'dedupeHash'] },
  { name: TABLES.BANK_RULES, keyPath: 'id', indexes: ['accountId'] },
  { name: TABLES.RECONCILIATIONS, keyPath: 'id', indexes: ['accountId'] },
  { name: TABLES.RECURRING_TEMPLATES, keyPath: 'id', indexes: ['nextRunDate', 'isActive'] },
  { name: TABLES.EXCHANGE_RATES, keyPath: 'id', indexes: ['date', 'fromCurrency', 'toCurrency'] },
  { name: TABLES.ATTACHMENTS, keyPath: 'id', indexes: ['journalId'] },
  { name: TABLES.AUDIT_LOG, keyPath: 'id', indexes: ['entityId', 'timestamp', 'userId'] },
];

/** Wrap an IDBRequest as a promise. @param {IDBRequest} req */
function reqAsPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB request failed'));
  });
}

/** Resolve when the transaction COMMITS, not when its requests succeed. */
function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
  });
}

export class IndexedDbStore extends DataStore {
  constructor(dbName = DB_NAME) {
    super();
    this.dbName = dbName;
    /** @type {IDBDatabase|null} */
    this.db = null;
  }

  async open() {
    if (this.db) return;
    this.db = await new Promise((resolve, reject) => {
      const req = indexedDB.open(this.dbName, DB_VERSION);

      req.onupgradeneeded = () => {
        const db = req.result;
        for (const def of STORES) {
          const store = db.objectStoreNames.contains(def.name)
            ? req.transaction.objectStore(def.name)
            : db.createObjectStore(def.name, { keyPath: def.keyPath });
          for (const index of def.indexes) {
            if (!store.indexNames.contains(index)) store.createIndex(index, index, { unique: false });
          }
        }
      };

      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('Could not open the database'));
      req.onblocked = () => reject(new Error(
        'The database is open in another tab running an older version. Close other tabs and reload.',
      ));
    });

    // If another tab triggers an upgrade, drop our handle rather than let
    // requests start failing mid-transaction.
    this.db.onversionchange = () => { this.db && this.db.close(); this.db = null; };
  }

  async close() {
    if (this.db) { this.db.close(); this.db = null; }
  }

  /** @returns {IDBDatabase} */
  requireDb() {
    if (!this.db) throw new Error('DataStore.open() must be awaited before use.');
    return this.db;
  }

  async isInitialised() {
    const settings = await this.getSettings();
    return Boolean(settings.baseCurrency && settings.instanceProfile);
  }

  /* ---- generic access ---- */

  async all(table) {
    const tx = this.requireDb().transaction(table, 'readonly');
    return reqAsPromise(tx.objectStore(table).getAll());
  }

  async get(table, id) {
    const tx = this.requireDb().transaction(table, 'readonly');
    return reqAsPromise(tx.objectStore(table).get(id));
  }

  async getBy(table, indexName, value) {
    const tx = this.requireDb().transaction(table, 'readonly');
    const store = tx.objectStore(table);
    if (!store.indexNames.contains(indexName)) {
      throw new Error(`No index "${indexName}" on table "${table}".`);
    }
    return reqAsPromise(store.index(indexName).getAll(value));
  }

  async put(table, record) {
    await this.transact([{ kind: 'put', table, record }]);
    return record;
  }

  async remove(table, id) {
    await this.transact([{ kind: 'delete', table, id }]);
  }

  async transact(ops) {
    if (!ops.length) return;
    const tables = [...new Set(ops.map((o) => o.table))];
    const tx = this.requireDb().transaction(tables, 'readwrite');

    // Build every request synchronously — awaiting inside would let the
    // transaction auto-commit out from under us. See the header comment.
    for (const op of ops) {
      const store = tx.objectStore(op.table);
      if (op.kind === 'put') {
        if (!op.record) throw new Error(`transact: 'put' on ${op.table} needs a record.`);
        store.put(op.record);
      } else if (op.kind === 'delete') {
        if (op.id === undefined) throw new Error(`transact: 'delete' on ${op.table} needs an id.`);
        store.delete(op.id);
      } else {
        throw new Error(`transact: unknown op kind "${op.kind}".`);
      }
    }
    await txDone(tx);
  }

  /* ---- journals ---- */

  async getJournal(journalId) {
    const journal = await this.get(TABLES.JOURNALS, journalId);
    if (!journal) return undefined;
    const lines = await this.getBy(TABLES.JOURNAL_LINES, 'journalId', journalId);
    lines.sort((a, b) => a.lineNo - b.lineNo);
    return { ...journal, lines };
  }

  async queryJournals(filter = {}) {
    // One read of each table beats N indexed lookups: at this data scale the
    // whole ledger is a few MB, and it keeps the code identical in shape to
    // what the Phase 2 store will do (fetch a range, filter in memory).
    const db = this.requireDb();
    const tx = db.transaction([TABLES.JOURNALS, TABLES.JOURNAL_LINES, TABLES.JOURNAL_TAGS], 'readonly');
    const [journals, lines, journalTags] = await Promise.all([
      reqAsPromise(tx.objectStore(TABLES.JOURNALS).getAll()),
      reqAsPromise(tx.objectStore(TABLES.JOURNAL_LINES).getAll()),
      reqAsPromise(tx.objectStore(TABLES.JOURNAL_TAGS).getAll()),
    ]);

    /** @type {Map<string, object[]>} */
    const linesByJournal = new Map();
    for (const line of lines) {
      const bucket = linesByJournal.get(line.journalId);
      if (bucket) bucket.push(line);
      else linesByJournal.set(line.journalId, [line]);
    }
    for (const bucket of linesByJournal.values()) bucket.sort((a, b) => a.lineNo - b.lineNo);

    /** @type {Map<string, string[]>} */
    const tagsByJournal = new Map();
    for (const jt of journalTags) {
      const bucket = tagsByJournal.get(jt.journalId);
      if (bucket) bucket.push(jt.tagId);
      else tagsByJournal.set(jt.journalId, [jt.tagId]);
    }

    const withLines = journals.map((j) => ({ ...j, lines: linesByJournal.get(j.id) || [] }));
    return applyJournalFilter(withLines, filter, tagsByJournal);
  }

  async saveJournal(journal, opts = {}) {
    const db = this.requireDb();
    const tables = [TABLES.JOURNALS, TABLES.JOURNAL_LINES];
    if (opts.audit) tables.push(TABLES.AUDIT_LOG);

    // Existing line IDs must be read BEFORE opening the write transaction, so
    // the write transaction itself contains no awaits. Replacing lines rather
    // than merging them is what makes a re-save that removes a line correct.
    const existing = await this.getBy(TABLES.JOURNAL_LINES, 'journalId', journal.id);

    const tx = db.transaction(tables, 'readwrite');
    const journalStore = tx.objectStore(TABLES.JOURNALS);
    const lineStore = tx.objectStore(TABLES.JOURNAL_LINES);

    const keepIds = new Set(journal.lines.map((l) => l.id).filter(Boolean));
    for (const old of existing) {
      if (!keepIds.has(old.id)) lineStore.delete(old.id);
    }

    const { lines, ...header } = journal;
    journalStore.put(header);
    for (const line of lines) lineStore.put({ ...line, journalId: journal.id });
    if (opts.audit) tx.objectStore(TABLES.AUDIT_LOG).put(opts.audit);

    await txDone(tx);
    return journal;
  }

  async deleteJournal(journalId, opts = {}) {
    const lines = await this.getBy(TABLES.JOURNAL_LINES, 'journalId', journalId);
    const tags = await this.getBy(TABLES.JOURNAL_TAGS, 'journalId', journalId);

    /** @type {import('./datastore.js').WriteOp[]} */
    const ops = [
      ...lines.map((l) => ({ kind: 'delete', table: TABLES.JOURNAL_LINES, id: l.id })),
      ...tags.map((t) => ({ kind: 'delete', table: TABLES.JOURNAL_TAGS, id: t.id })),
      { kind: 'delete', table: TABLES.JOURNALS, id: journalId },
    ];
    if (opts.audit) ops.push({ kind: 'put', table: TABLES.AUDIT_LOG, record: opts.audit });
    await this.transact(ops);
  }

  /* ---- settings ---- */

  async getSettings() {
    const rows = await this.all(TABLES.SETTINGS);
    /** @type {Record<string, string>} */
    const out = {};
    for (const row of rows) out[row.key] = row.value;
    return out;
  }

  async updateSettings(patch) {
    const ops = Object.entries(patch).map(([key, value]) => ({
      kind: 'put',
      table: TABLES.SETTINGS,
      record: { key, value: String(value) },
    }));
    await this.transact(ops);
  }

  /* ---- attachments ---- */

  async getAttachmentBlob(attachmentId) {
    const record = await this.get(TABLES.ATTACHMENTS, attachmentId);
    return record && record.blob ? record.blob : null;
  }

  async putAttachment(meta, blob) {
    const record = { ...meta, blob, sizeBytes: blob.size };
    await this.put(TABLES.ATTACHMENTS, record);
    // Hand back metadata without the blob — callers keep these in UI state and
    // holding blobs in memory across a long session exhausts the tab.
    const { blob: _omit, ...withoutBlob } = record;
    return withoutBlob;
  }

  /* ---- import / export ---- */

  async exportAll() {
    /** @type {Record<string, object[]>} */
    const out = {};
    for (const def of STORES) {
      const rows = await this.all(def.name);
      // Blobs cannot be JSON-serialised. Attachment BYTES are exported
      // separately (as base64, by the export module) so a backup file stays
      // readable text; here we emit metadata only.
      out[def.name] = def.name === TABLES.ATTACHMENTS
        ? rows.map(({ blob, ...meta }) => meta)
        : rows;
    }
    return out;
  }

  async importAll(data) {
    const db = this.requireDb();
    const names = STORES.map((s) => s.name);
    const tx = db.transaction(names, 'readwrite');
    // Whole-database replace: clear then repopulate, atomically. A partial
    // import that left half the old ledger mixed with half the new one would
    // be far worse than a failed import.
    for (const name of names) {
      const store = tx.objectStore(name);
      store.clear();
      for (const record of data[name] || []) store.put(record);
    }
    await txDone(tx);
  }

  async estimateUsage() {
    if (navigator.storage && navigator.storage.estimate) {
      const { usage = 0, quota = 0 } = await navigator.storage.estimate();
      return { usedBytes: usage, quotaBytes: quota };
    }
    return { usedBytes: 0, quotaBytes: 0 };
  }

  /**
   * Drop the whole database. Used by the "reset instance" action in Settings
   * and by the test suite between runs. Not part of the DataStore contract,
   * because Phase 2 has no equivalent — a Sheets backend cannot delete its own
   * spreadsheet, and should not try.
   * @returns {Promise<void>}
   */
  async destroy() {
    await this.close();
    await new Promise((resolve, reject) => {
      const req = indexedDB.deleteDatabase(this.dbName);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
      req.onblocked = () => resolve(); // another tab holds it; it will drop on close
    });
  }
}
