/**
 * backup.js — whole-database JSON export and import.
 *
 * FORMAT: one top-level key per table, each holding an array of records —
 * NOT one opaque blob. That is deliberate and matters for three reasons:
 *   - a human can open the file and read their own data;
 *   - a single table can be inspected, diffed or repaired in isolation;
 *   - it is already the shape Phase 2 needs, where each key becomes a Google
 *     Sheets tab and each record becomes a row.
 *
 * IMPORT IS ALL-OR-NOTHING and validates BEFORE it writes. An import that
 * half-applied would be far worse than one that refused: you would be left
 * with a ledger that is neither the old one nor the new one, and no way to
 * tell which entries came from where.
 */

import { TABLES } from '../data/schema.js';
import { assertBalanced } from '../domain/posting.js';
import { nowIso } from '../utils/ids.js';

/** Bumped when the record shapes change in a way an importer must know about. */
export const BACKUP_FORMAT_VERSION = 1;

/**
 * Build the backup object.
 * @param {import('../data/datastore.js').DataStore} store
 * @param {object} meta
 * @returns {Promise<object>}
 */
export async function buildBackup(store, meta = {}) {
  const tables = await store.exportAll();
  return {
    format: 'ledger-backup',
    formatVersion: BACKUP_FORMAT_VERSION,
    exportedAt: nowIso(),
    orgName: meta.orgName || '',
    baseCurrency: meta.baseCurrency || '',
    instanceProfile: meta.instanceProfile || '',
    tables,
  };
}

/**
 * Trigger a file download of the backup.
 * @param {object} backup
 * @param {string} filename
 */
export function downloadBackup(backup, filename) {
  const json = JSON.stringify(backup, null, 2);
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  // Revoking immediately can cancel the download in some browsers; give it a
  // moment before releasing the object URL.
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

/**
 * @typedef {object} BackupCheck
 * @property {boolean} ok
 * @property {string[]} errors    block the import
 * @property {string[]} warnings  do not block
 * @property {Record<string, number>} counts records per table
 */

/**
 * Inspect a parsed backup file WITHOUT importing it, so the user can see
 * exactly what they are about to overwrite.
 *
 * @param {any} data
 * @returns {BackupCheck}
 */
export function inspectBackup(data) {
  /** @type {string[]} */ const errors = [];
  /** @type {string[]} */ const warnings = [];
  /** @type {Record<string, number>} */ const counts = {};

  if (!data || typeof data !== 'object') {
    return { ok: false, errors: ['That file is not valid JSON.'], warnings, counts };
  }
  if (data.format !== 'ledger-backup') {
    errors.push('This does not look like a ledger backup file.');
    return { ok: false, errors, warnings, counts };
  }
  if (data.formatVersion > BACKUP_FORMAT_VERSION) {
    errors.push(
      `This backup was written by a newer version of the app (format ${data.formatVersion}). Update before importing.`,
    );
  }
  if (!data.tables || typeof data.tables !== 'object') {
    errors.push('The backup has no data section.');
    return { ok: false, errors, warnings, counts };
  }

  const known = new Set(Object.values(TABLES));
  for (const [name, rows] of Object.entries(data.tables)) {
    if (!Array.isArray(rows)) { errors.push(`Table "${name}" is not a list of records.`); continue; }
    counts[name] = rows.length;
    if (!known.has(name)) warnings.push(`Unrecognised table "${name}" will be ignored.`);
  }

  for (const table of known) {
    if (!(table in (data.tables || {}))) warnings.push(`Backup contains no "${table}" section; it will be emptied.`);
  }

  /* ---- the check that actually matters: does the ledger still balance? ---- */

  const journals = data.tables[TABLES.JOURNALS] || [];
  const lines = data.tables[TABLES.JOURNAL_LINES] || [];

  /** @type {Map<string, object[]>} */
  const byJournal = new Map();
  for (const line of lines) {
    const bucket = byJournal.get(line.journalId);
    if (bucket) bucket.push(line);
    else byJournal.set(line.journalId, [line]);
  }

  let unbalanced = 0;
  let orphanLines = 0;
  const journalIds = new Set(journals.map((j) => j.id));

  for (const line of lines) {
    if (!journalIds.has(line.journalId)) orphanLines++;
  }

  for (const journal of journals) {
    const own = byJournal.get(journal.id) || [];
    try {
      assertBalanced({ ...journal, lines: own });
    } catch {
      unbalanced++;
    }
  }

  if (unbalanced > 0) {
    errors.push(
      `${unbalanced} transaction${unbalanced === 1 ? ' does' : 's do'} not balance. `
      + 'Importing would put an unbalanced entry in the ledger, so this file is refused.',
    );
  }
  if (orphanLines > 0) {
    errors.push(`${orphanLines} journal line${orphanLines === 1 ? '' : 's'} reference a transaction that is not in the file.`);
  }

  const accountIds = new Set((data.tables[TABLES.ACCOUNTS] || []).map((a) => a.id));
  const missingAccounts = new Set(
    lines.map((l) => l.accountId).filter((id) => id && !accountIds.has(id)),
  );
  if (missingAccounts.size) {
    warnings.push(`${missingAccounts.size} account(s) referenced by transactions are not in the backup.`);
  }

  return { ok: errors.length === 0, errors, warnings, counts };
}

/**
 * Replace the whole database with a backup's contents.
 * Refuses outright if inspectBackup found errors.
 *
 * @param {import('../data/datastore.js').DataStore} store
 * @param {any} data
 * @returns {Promise<{ok: boolean, error?: string}>}
 */
export async function restoreBackup(store, data) {
  const check = inspectBackup(data);
  if (!check.ok) return { ok: false, error: check.errors.join(' ') };

  const clean = {};
  for (const table of Object.values(TABLES)) clean[table] = data.tables[table] || [];
  await store.importAll(clean);
  return { ok: true };
}

/**
 * Read a File as parsed JSON.
 * @param {File} file
 * @returns {Promise<any>}
 */
export function readJsonFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      try { resolve(JSON.parse(String(reader.result))); }
      catch (e) { reject(new Error('That file is not valid JSON.')); }
    };
    reader.onerror = () => reject(new Error('Could not read the file.'));
    reader.readAsText(file);
  });
}

/** Human-readable byte size. @param {number} bytes */
export function formatBytes(bytes) {
  if (!bytes) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  return `${(bytes / Math.pow(1024, i)).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}
