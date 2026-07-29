/**
 * ids.js — identifier generation.
 *
 * IDs are strings everywhere, never auto-increment integers. Phase 2 moves
 * this data into Google Sheets, where rows get reordered, deleted and
 * re-inserted by hand; a row-position-derived key would silently repoint a
 * journal line at the wrong journal the first time someone sorts a tab.
 * A string ID generated at creation time survives all of that.
 *
 * Format: `<prefix>_<time><random>` — e.g. "jrn_m8x2k1p9qz3f".
 * The time component sorts roughly chronologically, which makes raw data
 * dumps readable and gives IndexedDB a mostly-append-only insert pattern.
 */

const ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyz';

/** Short prefixes, so an ID is self-describing when seen in isolation. */
export const ID_PREFIX = {
  ACCOUNT: 'acc',
  CONTACT: 'con',
  JOURNAL: 'jrn',
  LINE: 'lin',
  TAG: 'tag',
  JOURNAL_TAG: 'jtg',
  ALLOCATION: 'alo',
  BANK_LINE: 'bnk',
  BANK_RULE: 'rul',
  RECONCILIATION: 'rec',
  TEMPLATE: 'tpl',
  RATE: 'fxr',
  ATTACHMENT: 'att',
  AUDIT: 'aud',
  USER: 'usr',
  BATCH: 'bat',
};

/**
 * Cryptographically-random suffix when available, falling back to Math.random
 * for very old browsers. Collision risk is irrelevant at this data scale
 * either way; crypto is used simply because it is there.
 * @param {number} length
 * @returns {string}
 */
function randomSuffix(length) {
  let out = '';
  const cryptoObj = globalThis.crypto;
  if (cryptoObj && typeof cryptoObj.getRandomValues === 'function') {
    const bytes = new Uint8Array(length);
    cryptoObj.getRandomValues(bytes);
    for (let i = 0; i < length; i++) out += ALPHABET[bytes[i] % ALPHABET.length];
  } else {
    for (let i = 0; i < length; i++) out += ALPHABET[Math.floor(Math.random() * ALPHABET.length)];
  }
  return out;
}

/**
 * Generate an ID.
 * @param {string} prefix one of ID_PREFIX
 * @returns {string}
 */
export function newId(prefix) {
  return `${prefix}_${Date.now().toString(36)}${randomSuffix(6)}`;
}

/**
 * Current time as an ISO-8601 UTC string — the timestamp format used by every
 * `createdAt` / `updatedAt` field in the schema.
 * @returns {string}
 */
export function nowIso() {
  return new Date().toISOString();
}
