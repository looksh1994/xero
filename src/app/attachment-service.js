/**
 * attachment-service.js — receipts and invoices attached to transactions.
 *
 * ── THE STORAGE PROBLEM, STATED PLAINLY ──
 *
 * IndexedDB is not unlimited. Browsers grant a share of free disk and will
 * evict the whole database under pressure. A few hundred phone photos at 4 MB
 * each will exhaust that quota, and the failure arrives as a save that stops
 * working — with the ledger, not just the photos, at risk.
 *
 * So this module does three things the naive version would not:
 *
 *   1. COMPRESSES images before storing. A phone photo of a receipt is
 *      typically 3–5 MB; re-encoded at a sane resolution it is 100–300 KB, and
 *      still perfectly legible. That is a 10–30x reduction for no practical
 *      loss on the only thing that matters — being able to read the receipt.
 *   2. REFUSES oversized files rather than silently failing later.
 *   3. REPORTS quota use, so the warning arrives before the wall.
 *
 * PDFs are stored as-is: they are usually small, and re-encoding one would
 * risk destroying the very document being kept for evidence.
 *
 * PHASE 2: attachments become Google Drive files. `driveFileId` already exists
 * on the record for exactly that, and the DataStore interface hides the
 * difference behind putAttachment / getAttachmentBlob.
 */

import { TABLES } from '../data/schema.js';
import { newId, nowIso, ID_PREFIX } from '../utils/ids.js';
import { session } from './session.js';

/** Hard ceiling per file, after compression. */
export const MAX_ATTACHMENT_BYTES = 8 * 1024 * 1024;

/** Longest edge an image is resized to. Comfortably legible for a receipt. */
const MAX_IMAGE_EDGE = 1600;

/** JPEG quality used when re-encoding. */
const JPEG_QUALITY = 0.82;

export const ACCEPTED_TYPES = 'image/*,application/pdf';

/**
 * Is this a file we can store?
 * @param {File} file
 * @returns {{ok: boolean, error?: string}}
 */
export function checkFile(file) {
  const isImage = file.type.startsWith('image/');
  const isPdf = file.type === 'application/pdf';
  if (!isImage && !isPdf) {
    return { ok: false, error: `${file.name}: only images and PDFs can be attached.` };
  }
  // PDFs are not compressed, so the raw size is the stored size.
  if (isPdf && file.size > MAX_ATTACHMENT_BYTES) {
    return { ok: false, error: `${file.name} is ${formatSize(file.size)} — too large. The limit is ${formatSize(MAX_ATTACHMENT_BYTES)}.` };
  }
  // An image far beyond the limit will not survive compression either.
  if (isImage && file.size > MAX_ATTACHMENT_BYTES * 6) {
    return { ok: false, error: `${file.name} is ${formatSize(file.size)} — too large even to compress.` };
  }
  return { ok: true };
}

/**
 * Shrink an image to something a browser database can hold a lot of.
 *
 * Returns the ORIGINAL blob unchanged if re-encoding would not actually help —
 * a small PNG screenshot of a receipt should not be forced through JPEG and
 * come out larger and blurrier.
 *
 * @param {File} file
 * @returns {Promise<{blob: Blob, originalBytes: number, compressed: boolean}>}
 */
export async function compressImage(file) {
  if (!file.type.startsWith('image/')) {
    return { blob: file, originalBytes: file.size, compressed: false };
  }

  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, MAX_IMAGE_EDGE / Math.max(bitmap.width, bitmap.height));
    const width = Math.round(bitmap.width * scale);
    const height = Math.round(bitmap.height * scale);

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    // White backing: a transparent PNG flattened onto JPEG would otherwise
    // come out with black wherever the receipt was transparent.
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(bitmap, 0, 0, width, height);
    bitmap.close();

    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', JPEG_QUALITY));
    if (!blob) return { blob: file, originalBytes: file.size, compressed: false };

    // Only keep the re-encode if it genuinely helped.
    if (blob.size >= file.size) return { blob: file, originalBytes: file.size, compressed: false };

    return { blob, originalBytes: file.size, compressed: true };
  } catch {
    // Unsupported format, or a decode failure. Store the original rather than
    // refusing — the user's evidence matters more than our size preference.
    return { blob: file, originalBytes: file.size, compressed: false };
  }
}

/**
 * Attach a file to a journal.
 * @param {string} journalId
 * @param {File} file
 * @returns {Promise<{ok: boolean, error?: string, attachment?: object, saved?: number}>}
 */
export async function attachFile(journalId, file) {
  const check = checkFile(file);
  if (!check.ok) return { ok: false, error: check.error };

  const { blob, originalBytes, compressed } = await compressImage(file);

  if (blob.size > MAX_ATTACHMENT_BYTES) {
    return { ok: false, error: `${file.name} is still ${formatSize(blob.size)} after compression — too large to store.` };
  }

  const meta = {
    id: newId(ID_PREFIX.ATTACHMENT),
    journalId,
    filename: file.name,
    // Store the type of what was ACTUALLY saved, not what arrived — a
    // compressed PNG is now a JPEG, and a wrong type breaks preview.
    mimeType: compressed ? 'image/jpeg' : (file.type || 'application/octet-stream'),
    sizeBytes: blob.size,
    driveFileId: '',
    uploadedBy: session.currentUserId,
    uploadedAt: nowIso(),
  };

  try {
    const stored = await session.store.putAttachment(meta, blob);
    return {
      ok: true,
      attachment: stored,
      saved: compressed ? originalBytes - blob.size : 0,
    };
  } catch (e) {
    // A quota failure is the likely cause and deserves a message that says
    // what to do about it, not a raw DOMException.
    const message = /quota|storage/i.test(String(e && e.name) + String(e && e.message))
      ? 'Storage is full. Export a backup, then remove some attachments to free space.'
      : `Could not save the file: ${e && e.message ? e.message : String(e)}`;
    return { ok: false, error: message };
  }
}

/**
 * Attachments on a journal, without their blob data.
 * @param {string} journalId
 * @returns {Promise<object[]>}
 */
export async function listAttachments(journalId) {
  const rows = await session.store.getBy(TABLES.ATTACHMENTS, 'journalId', journalId);
  // Never hand blobs to the view layer — holding them across a long session
  // is what exhausts the tab's memory.
  return rows.map(({ blob, ...meta }) => meta).sort((a, b) => a.uploadedAt.localeCompare(b.uploadedAt));
}

/**
 * A temporary object URL for viewing or downloading an attachment.
 * The CALLER must revoke it — see revokeUrl below.
 * @param {string} attachmentId
 * @returns {Promise<string|null>}
 */
export async function attachmentUrl(attachmentId) {
  const blob = await session.store.getAttachmentBlob(attachmentId);
  return blob ? URL.createObjectURL(blob) : null;
}

/** @param {string} url */
export function revokeUrl(url) {
  if (url) URL.revokeObjectURL(url);
}

/**
 * Open an attachment in a new tab.
 * @param {object} attachment
 */
export async function openAttachment(attachment) {
  const url = await attachmentUrl(attachment.id);
  if (!url) return false;
  window.open(url, '_blank', 'noopener');
  // The tab has loaded it by now; holding the URL open leaks the blob.
  setTimeout(() => revokeUrl(url), 60000);
  return true;
}

/**
 * Download an attachment under its original filename.
 * @param {object} attachment
 */
export async function downloadAttachment(attachment) {
  const url = await attachmentUrl(attachment.id);
  if (!url) return false;
  const a = document.createElement('a');
  a.href = url;
  a.download = attachment.filename;
  a.click();
  setTimeout(() => revokeUrl(url), 5000);
  return true;
}

/**
 * @param {string} attachmentId
 * @returns {Promise<void>}
 */
export async function deleteAttachment(attachmentId) {
  await session.store.remove(TABLES.ATTACHMENTS, attachmentId);
}

/**
 * Total bytes held in attachments — the figure that actually explains a
 * storage warning, since everything else in the database is tiny by comparison.
 * @returns {Promise<{count: number, bytes: number}>}
 */
export async function attachmentUsage() {
  const rows = await session.store.all(TABLES.ATTACHMENTS);
  return {
    count: rows.length,
    bytes: rows.reduce((sum, r) => sum + (r.sizeBytes || 0), 0),
  };
}

/** @param {number} bytes */
export function formatSize(bytes) {
  if (!bytes) return '0 B';
  const units = ['B', 'KB', 'MB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  return `${(bytes / Math.pow(1024, i)).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}
