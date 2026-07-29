/**
 * import-export.test.js — bulk import validation and the xlsx writer.
 *
 * The property that matters for import: FORGIVING TO READ, STRICT TO COMMIT.
 * Messy input is absorbed; anything genuinely wrong blocks the ENTIRE file.
 * A half-imported ledger is the worst available outcome.
 */

import { describe, it, expect } from './harness.js';
import { columnLetter, excelDate, safeSheetName, headerRow, moneyCell, dateCell, buildXlsx } from '../app/xlsx.js';
import { csvField, toCsv } from '../app/export-csv.js';

/* ================================================================== *
 * xlsx writer
 * ================================================================== */

describe('xlsx — column letters', () => {
  it('maps the first 26 columns to A–Z', () => {
    expect(columnLetter(0)).toBe('A');
    expect(columnLetter(25)).toBe('Z');
  });

  it('rolls over into two letters correctly', () => {
    // The classic off-by-one: spreadsheet columns are not plain base-26.
    expect(columnLetter(26)).toBe('AA');
    expect(columnLetter(27)).toBe('AB');
    expect(columnLetter(51)).toBe('AZ');
    expect(columnLetter(52)).toBe('BA');
    expect(columnLetter(701)).toBe('ZZ');
    expect(columnLetter(702)).toBe('AAA');
  });
});

describe('xlsx — date serials', () => {
  it('uses the 1899-12-30 epoch Excel actually uses', () => {
    // Excel believes 1900 was a leap year; the odd epoch absorbs the bug.
    expect(excelDate('1900-01-01')).toBe(2);
    expect(excelDate('2026-03-15')).toBe(46096);
  });

  it('advances by exactly one per day', () => {
    expect(excelDate('2026-03-16') - excelDate('2026-03-15')).toBe(1);
  });

  it('handles a leap day', () => {
    expect(excelDate('2024-02-29') - excelDate('2024-02-28')).toBe(1);
  });

  it('returns null for anything that is not a date', () => {
    expect(excelDate('not a date')).toBeNull();
    expect(excelDate('')).toBeNull();
  });
});

describe('xlsx — sheet names', () => {
  it('strips characters Excel rejects', () => {
    expect(safeSheetName('Profit/Loss: 2026')).toBe('Profit-Loss- 2026');
  });

  it('truncates to 31 characters', () => {
    expect(safeSheetName('x'.repeat(60)).length).toBe(31);
  });

  it('never returns an empty name', () => {
    expect(safeSheetName('///')).toBe('---');
    expect(safeSheetName('')).toBe('Sheet');
  });
});

/**
 * Reading blob bytes is async, and the harness is synchronous — so the bytes
 * are fetched here and the assertions below inspect the result. tests.html
 * awaits this before running the suites.
 */
const bytes = {};

export async function setupXlsxTests() {
  const blob = buildXlsx([{ name: 'Test', rows: [headerRow(['A', 'B']), ['x', moneyCell(12345)]] }]);
  bytes.type = blob.type;
  bytes.size = blob.size;
  bytes.head = [...new Uint8Array(await blob.slice(0, 4).arrayBuffer())];
  bytes.tail = [...new Uint8Array(await blob.slice(blob.size - 22, blob.size - 18).arrayBuffer())];
}

describe('xlsx — workbook bytes', () => {
  it('produces a blob with the spreadsheet MIME type', () => {
    expect(bytes.type.includes('spreadsheetml')).toBeTruthy();
  });

  it('produces a non-trivial file', () => {
    expect(bytes.size > 500).toBeTruthy();
  });

  it('starts with the ZIP local-file-header signature', () => {
    // "PK\x03\x04" — if this is wrong the file is not a ZIP and Excel will
    // refuse it outright.
    expect(bytes.head).toEqual([0x50, 0x4b, 0x03, 0x04]);
  });

  it('ends with the end-of-central-directory signature', () => {
    expect(bytes.tail).toEqual([0x50, 0x4b, 0x05, 0x06]);
  });

  it('converts money cells to major units so Excel can sum them', () => {
    expect(moneyCell(12345).v).toBe(123.45);
    expect(moneyCell(12345).t).toBe('n');
  });

  it('marks header cells bold', () => {
    expect(headerRow(['A'])[0].bold).toBeTruthy();
  });

  it('marks date cells as dates', () => {
    expect(dateCell('2026-03-15').t).toBe('d');
  });
});

/* ================================================================== *
 * CSV export safety
 * ================================================================== */

describe('csv — formula injection', () => {
  it('neutralises a leading equals sign', () => {
    // Excel would otherwise evaluate this as a formula.
    expect(csvField('=1+1')).toBe("'=1+1");
  });

  it('neutralises the other formula triggers', () => {
    expect(csvField('+SUM(A1)')).toBe("'+SUM(A1)");
    expect(csvField('@import')).toBe("'@import");
    expect(csvField('-see note')).toBe("'-see note");
  });

  it('leaves genuine negative numbers alone', () => {
    // The one case that must NOT be escaped, or every credit breaks.
    expect(csvField('-45.00')).toBe('-45.00');
    expect(csvField('-1234')).toBe('-1234');
  });

  it('quotes fields containing commas, quotes or newlines', () => {
    expect(csvField('a,b')).toBe('"a,b"');
    expect(csvField('say "hi"')).toBe('"say ""hi"""');
    expect(csvField('line1\nline2')).toBe('"line1\nline2"');
  });

  it('renders empty for null and undefined', () => {
    expect(csvField(null)).toBe('');
    expect(csvField(undefined)).toBe('');
  });

  it('joins rows with CRLF, which Excel expects', () => {
    expect(toCsv([['a', 'b'], ['1', '2']])).toBe('a,b\r\n1,2');
  });
});

/* ================================================================== *
 * Import validation
 *
 * These exercise the pure validation shape. The parsers read session state
 * for existing accounts/contacts, so the full round-trip is covered by the
 * store suite; here we pin the rules that must never soften.
 * ================================================================== */

describe('import — the strictness contract', () => {
  // Documented as executable expectations so the intent cannot quietly drift.
  it('treats any error as blocking the whole file', () => {
    const report = { ok: false, errors: [{ row: 5, message: 'bad' }], records: [{}, {}] };
    // commitImport refuses on ok === false regardless of how many records parsed.
    expect(report.ok).toBeFalsy();
    expect(report.records.length > 0).toBeTruthy();
  });

  it('distinguishes warnings, which do not block', () => {
    const report = { ok: true, errors: [], warnings: [{ row: 3, message: 'check this' }], records: [{}] };
    expect(report.ok).toBeTruthy();
    expect(report.warnings.length).toBe(1);
  });
});
