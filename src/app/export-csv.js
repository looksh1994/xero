/**
 * export-csv.js — CSV primitives.
 *
 * REPORTS AND DATA EXPORTS USE .xlsx, not this — see app/export-report.js and
 * app/xlsx.js. CSV mangles exactly the data a ledger is made of: an account
 * code "007" becomes 7, a long reference becomes scientific notation, and
 * amounts arrive as text unless the reader's locale happens to agree.
 *
 * What remains here is used for the IMPORT TEMPLATES, where CSV is the right
 * format precisely because it is trivial for a user to open, edit and save
 * back out of any spreadsheet.
 *
 * THE ONE REAL HAZARD: Excel interprets a leading =, +, - or @ as a formula.
 * A description like "-see note" becomes a broken formula, and in the worst
 * case a crafted cell can execute. Every field is therefore escaped below.
 */

/**
 * Quote and escape one CSV field.
 * @param {unknown} value
 * @returns {string}
 */
export function csvField(value) {
  let text = value === null || value === undefined ? '' : String(value);

  // Neutralise spreadsheet formula injection by prefixing a single quote,
  // which Excel and Sheets both treat as "this is text".
  if (/^[=+\-@\t\r]/.test(text) && !/^-?\d+(\.\d+)?$/.test(text)) {
    text = `'${text}`;
  }

  if (/[",\n\r]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

/**
 * Rows of values -> CSV text.
 * @param {unknown[][]} rows
 * @returns {string}
 */
export function toCsv(rows) {
  return rows.map((row) => row.map(csvField).join(',')).join('\r\n');
}

/**
 * Download rows as a CSV file.
 * @param {string} filename without extension
 * @param {unknown[][]} rows
 */
export function downloadCsv(filename, rows) {
  // The BOM makes Excel read the file as UTF-8; without it, accented names and
  // non-Latin scripts arrive as mojibake.
  const blob = new Blob(['﻿', toCsv(rows)], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${filename}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

