/**
 * export-report.js — report export as a real .xlsx workbook.
 *
 * WHY NOT CSV: a report is read in Excel, and CSV mangles exactly the data a
 * financial report is made of. Amounts arrive as text unless the locale
 * happens to agree, account codes like "007" become 7, and dates become
 * whatever Excel guesses. None of that is fixable from the CSV side.
 *
 * Here every figure is written as a REAL NUMBER, so the recipient can sum a
 * column, and every date as a real date, so they can sort by it.
 */

import { downloadXlsx, headerRow, moneyCell, dateCell, safeSheetName } from './xlsx.js';
import { session } from './session.js';
import { today, formatRange } from '../utils/dates.js';

/**
 * A provenance block, so a printed or forwarded copy can be traced back to
 * what produced it and when.
 * @param {string} title
 * @param {{from: string, to: string}} range
 * @returns {any[][]}
 */
function provenance(title, range) {
  return [
    [{ v: session.orgName, t: 's', bold: true }],
    [{ v: title, t: 's', bold: true }],
    [range.from ? `${formatRange(range.from, range.to)}` : `As at ${range.to}`],
    [`All figures in ${session.baseCurrency}`],
    [`Exported ${today()}`],
    [],
  ];
}

/**
 * Export one report as a single-sheet workbook.
 *
 * @param {string} name       file-name slug, e.g. 'profit-and-loss'
 * @param {string} title      human title for the header block
 * @param {any[][]} rows      body rows; use moneyCell()/dateCell() for typed cells
 * @param {{from: string, to: string}} range
 */
export function exportReport(name, title, rows, range) {
  const safeOrg = session.orgName.replace(/[^a-z0-9]+/gi, '-').toLowerCase();
  downloadXlsx(`${safeOrg}-${name}-${range.to}`, [{
    name: safeSheetName(title),
    rows: [...provenance(title, range), ...rows],
  }]);
}

/**
 * Export several sheets in one workbook — used by Cash Flow, which ships both
 * methods so the reader can see they reconcile.
 * @param {string} name
 * @param {string} title
 * @param {{name: string, rows: any[][]}[]} sheets
 * @param {{from: string, to: string}} range
 */
export function exportReportSheets(name, title, sheets, range) {
  const safeOrg = session.orgName.replace(/[^a-z0-9]+/gi, '-').toLowerCase();
  downloadXlsx(`${safeOrg}-${name}-${range.to}`, sheets.map((sheet, i) => ({
    name: safeSheetName(sheet.name),
    // The provenance block goes on the first sheet only; repeating it on every
    // sheet would just push the figures down the page.
    rows: i === 0 ? [...provenance(title, range), ...sheet.rows] : sheet.rows,
  })));
}

export { headerRow, moneyCell, dateCell };
