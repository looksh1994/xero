/**
 * parse.js — bank statement import (CSV and OFX/QFX).
 *
 * Real bank exports are inconsistent in every way that matters: column names,
 * column order, date format, whether debits are negative or in a separate
 * column, thousands separators, and stray header/footer junk. This module's
 * job is to absorb that variety WITHOUT EVER GUESSING AT AN AMOUNT.
 *
 * The governing rule: a row we cannot read with confidence is REPORTED, never
 * silently dropped and never defaulted to zero. A statement importer that
 * quietly skips three rows produces a reconciliation that can never be made to
 * balance, and the user has no way to discover why.
 *
 * Dates are the other trap. "03/04/2026" is 3 April in most of the world and
 * 4 March in the US. Rather than guess, the parser INFERS the format from the
 * whole file (if any day-part exceeds 12, the ambiguity resolves) and reports
 * which convention it used, so the user can correct it before importing.
 */

import { parseAmount } from '../money.js';

/**
 * @typedef {object} ParsedLine
 * @property {number} rowNumber      1-based row in the source file
 * @property {string} date           'YYYY-MM-DD'
 * @property {string} description
 * @property {string} reference
 * @property {number} amountMinor    signed: positive = money in
 * @property {string} raw            the original row, for troubleshooting
 */

/**
 * @typedef {object} ParseResult
 * @property {ParsedLine[]} lines
 * @property {{rowNumber: number, reason: string, raw: string}[]} rejected
 * @property {string[]} warnings
 * @property {string} dateFormat     which convention was applied
 * @property {object} mapping        which column was used for what
 */

/* ================================================================== *
 * CSV
 * ================================================================== */

/**
 * Split CSV text into rows of fields, honouring quotes and embedded newlines.
 * Hand-written because the alternative is vendoring a parser for 60 lines of
 * well-understood logic.
 * @param {string} text
 * @returns {string[][]}
 */
export function splitCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  // Strip a UTF-8 BOM, which Excel writes and which would otherwise become
  // part of the first header name and break column detection.
  const src = text.replace(/^﻿/, '');

  for (let i = 0; i < src.length; i++) {
    const char = src[i];

    if (inQuotes) {
      if (char === '"') {
        if (src[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else field += char;
      continue;
    }

    if (char === '"') { inQuotes = true; continue; }
    if (char === ',') { row.push(field); field = ''; continue; }
    if (char === '\r') continue;
    if (char === '\n') { row.push(field); rows.push(row); row = []; field = ''; continue; }
    field += char;
  }

  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((f) => f.trim() !== ''));
}

/** Header names we recognise, most specific first. */
const HEADER_PATTERNS = {
  date: [/^(transaction\s*)?date$/i, /^date\b/i, /posted/i, /^value\s*date$/i],
  description: [/^(description|narrative|details?|particulars|memo|payee|transaction)$/i, /description/i, /narrat/i, /details/i],
  reference: [/^(reference|ref|cheque|check|transaction\s*id)$/i, /reference/i, /^ref/i],
  amount: [/^amount$/i, /^value$/i, /^transaction\s*amount$/i, /amount/i],
  debit: [/^(debit|withdrawal|paid\s*out|money\s*out|dr)$/i, /debit/i, /withdraw/i, /out$/i],
  credit: [/^(credit|deposit|paid\s*in|money\s*in|cr)$/i, /credit/i, /deposit/i, /in$/i],
  balance: [/^(balance|running\s*balance)$/i, /balance/i],
};

/**
 * Work out which column holds what.
 * @param {string[]} header
 * @returns {Record<string, number>} field -> column index (-1 if absent)
 */
export function detectColumns(header) {
  const found = {};
  for (const [field, patterns] of Object.entries(HEADER_PATTERNS)) {
    found[field] = -1;
    for (const pattern of patterns) {
      const index = header.findIndex((h, i) => (
        pattern.test(String(h).trim()) && !Object.values(found).includes(i)
      ));
      if (index >= 0) { found[field] = index; break; }
    }
  }
  return found;
}

/**
 * Does this row look like a header rather than data?
 * @param {string[]} row
 */
export function looksLikeHeader(row) {
  const columns = detectColumns(row);
  const hasDate = columns.date >= 0;
  const hasMoney = columns.amount >= 0 || columns.debit >= 0 || columns.credit >= 0;
  return hasDate && hasMoney;
}

/**
 * Infer whether ambiguous d/m dates are day-first or month-first.
 *
 * If any first component exceeds 12 the file must be day-first; if any second
 * component exceeds 12 it must be month-first. When every row is ambiguous
 * (all parts ≤ 12) we fall back to day-first — the majority convention
 * worldwide — and SAY SO, so the user can correct it.
 *
 * @param {string[]} samples raw date strings
 * @returns {{order: 'DMY'|'MDY'|'ISO', certain: boolean}}
 */
export function inferDateOrder(samples) {
  let sawIso = 0;
  let firstOver12 = 0;
  let secondOver12 = 0;

  for (const sample of samples) {
    const text = String(sample).trim();
    if (/^\d{4}[-/]\d{1,2}[-/]\d{1,2}/.test(text)) { sawIso++; continue; }
    const m = text.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})/);
    if (!m) continue;
    if (Number(m[1]) > 12) firstOver12++;
    if (Number(m[2]) > 12) secondOver12++;
  }

  if (sawIso > 0 && firstOver12 === 0 && secondOver12 === 0) return { order: 'ISO', certain: true };
  if (firstOver12 > 0) return { order: 'DMY', certain: true };
  if (secondOver12 > 0) return { order: 'MDY', certain: true };
  return { order: 'DMY', certain: false };
}

const MONTH_NAMES = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
  jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
};

/**
 * Parse one date cell into 'YYYY-MM-DD'.
 * @param {string} text
 * @param {'DMY'|'MDY'|'ISO'} order
 * @returns {string|null}
 */
export function parseDate(text, order) {
  const value = String(text || '').trim();
  if (!value) return null;

  const pad = (n) => String(n).padStart(2, '0');

  // ISO, unambiguous.
  const isoMatch = value.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (isoMatch) {
    return validDate(Number(isoMatch[1]), Number(isoMatch[2]), Number(isoMatch[3]))
      ? `${isoMatch[1]}-${pad(Number(isoMatch[2]))}-${pad(Number(isoMatch[3]))}` : null;
  }

  // Named month: "15 Mar 2026", "Mar 15, 2026".
  const named = value.match(/^(\d{1,2})[\s-]*([A-Za-z]{3,})[\s-]*(\d{2,4})$/)
    || value.match(/^([A-Za-z]{3,})[\s-]*(\d{1,2}),?[\s-]*(\d{2,4})$/);
  if (named) {
    const isDayFirst = /^\d/.test(value);
    const day = Number(isDayFirst ? named[1] : named[2]);
    const monthText = String(isDayFirst ? named[2] : named[1]).slice(0, 3).toLowerCase();
    const month = MONTH_NAMES[monthText];
    const year = expandYear(Number(named[3]));
    if (month && validDate(year, month, day)) return `${year}-${pad(month)}-${pad(day)}`;
    return null;
  }

  const numeric = value.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})/);
  if (!numeric) return null;

  const a = Number(numeric[1]);
  const b = Number(numeric[2]);
  const year = expandYear(Number(numeric[3]));

  // Let an out-of-range component override the inferred order — a row saying
  // 25/03 is day-first no matter what the rest of the file suggested.
  let day;
  let month;
  if (a > 12) { day = a; month = b; }
  else if (b > 12) { day = b; month = a; }
  else if (order === 'MDY') { month = a; day = b; }
  else { day = a; month = b; }

  return validDate(year, month, day) ? `${year}-${pad(month)}-${pad(day)}` : null;
}

function expandYear(year) {
  if (year >= 1000) return year;
  // Two-digit years: 70–99 are 1900s, 00–69 are 2000s. Bank statements are
  // never old enough for this to matter, but guessing wrong by a century in a
  // ledger is worth avoiding.
  return year >= 70 ? 1900 + year : 2000 + year;
}

function validDate(year, month, day) {
  if (!Number.isFinite(year) || !Number.isFinite(month) || !Number.isFinite(day)) return false;
  if (month < 1 || month > 12 || day < 1) return false;
  return day <= new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/**
 * Parse CSV statement text.
 *
 * @param {string} text
 * @param {object} [opts]
 * @param {string} [opts.currency] for amount scale; defaults to 2dp
 * @param {'DMY'|'MDY'|'ISO'} [opts.dateOrder] override the inference
 * @param {boolean} [opts.invertAmounts] flip the sign of every amount
 * @returns {ParseResult}
 */
export function parseCsvStatement(text, opts = {}) {
  const currency = opts.currency || 'USD';
  const rows = splitCsv(text);
  /** @type {ParsedLine[]} */
  const lines = [];
  /** @type {{rowNumber: number, reason: string, raw: string}[]} */
  const rejected = [];
  const warnings = [];

  if (!rows.length) {
    return { lines, rejected, warnings: ['The file is empty.'], dateFormat: '', mapping: {} };
  }

  // Banks often prepend account-summary junk, so scan for the real header
  // rather than assuming row 0.
  let headerIndex = rows.findIndex(looksLikeHeader);
  if (headerIndex < 0) {
    return {
      lines, rejected,
      warnings: ['Could not find a header row with a date column and an amount column. '
        + 'Check the file has column headings.'],
      dateFormat: '', mapping: {},
    };
  }
  if (headerIndex > 0) warnings.push(`Skipped ${headerIndex} row(s) above the column headings.`);

  const header = rows[headerIndex];
  const columns = detectColumns(header);
  const dataRows = rows.slice(headerIndex + 1);

  if (columns.amount < 0 && columns.debit < 0 && columns.credit < 0) {
    return {
      lines, rejected,
      warnings: ['No amount column found. Expected a column named Amount, or a Debit/Credit pair.'],
      dateFormat: '', mapping: columns,
    };
  }

  const dateOrder = opts.dateOrder
    ? { order: opts.dateOrder, certain: true }
    : inferDateOrder(dataRows.map((r) => r[columns.date]));

  if (!dateOrder.certain) {
    warnings.push('Every date in this file is ambiguous (for example 03/04/2026). '
      + 'Day-first has been assumed — check the dates below and switch the setting if they look wrong.');
  }

  dataRows.forEach((row, i) => {
    const rowNumber = headerIndex + 2 + i;
    const raw = row.join(',');

    const date = parseDate(row[columns.date], dateOrder.order);
    if (!date) {
      rejected.push({ rowNumber, reason: `Could not read the date "${row[columns.date] || ''}"`, raw });
      return;
    }

    let amountMinor = null;
    if (columns.amount >= 0 && String(row[columns.amount] || '').trim() !== '') {
      amountMinor = parseAmount(row[columns.amount], currency);
    } else if (columns.debit >= 0 || columns.credit >= 0) {
      const debit = columns.debit >= 0 ? parseAmount(row[columns.debit], currency) : null;
      const credit = columns.credit >= 0 ? parseAmount(row[columns.credit], currency) : null;
      // Separate columns: a debit takes money out, a credit puts it in.
      if (debit !== null && debit !== 0) amountMinor = -Math.abs(debit);
      else if (credit !== null && credit !== 0) amountMinor = Math.abs(credit);
      else if (debit === 0 || credit === 0) amountMinor = 0;
    }

    if (amountMinor === null) {
      rejected.push({ rowNumber, reason: 'Could not read the amount', raw });
      return;
    }
    if (amountMinor === 0) {
      rejected.push({ rowNumber, reason: 'Amount is zero', raw });
      return;
    }

    lines.push({
      rowNumber,
      date,
      description: String(row[columns.description] || '').trim(),
      reference: columns.reference >= 0 ? String(row[columns.reference] || '').trim() : '',
      amountMinor: opts.invertAmounts ? -amountMinor : amountMinor,
      raw,
    });
  });

  if (!lines.length && !rejected.length) warnings.push('No transaction rows were found below the headings.');

  return {
    lines,
    rejected,
    warnings,
    dateFormat: dateOrder.order + (dateOrder.certain ? '' : ' (assumed)'),
    mapping: columns,
  };
}

/* ================================================================== *
 * Template
 * ================================================================== */

/**
 * The columns the template uses, in order.
 *
 * Money In / Money Out rather than one signed Amount: the single most common
 * import mistake is a whole statement loaded with every sign flipped, and a
 * signed column asks the user to know their bank's convention. Two columns
 * make the direction impossible to get wrong, and detectColumns already reads
 * "Money In"/"Money Out" as the credit/debit pair.
 *
 * Dates are written ISO (YYYY-MM-DD) so inferDateOrder resolves with
 * certainty and no "day-first assumed" warning appears.
 */
export const STATEMENT_TEMPLATE_COLUMNS = ['Date', 'Description', 'Reference', 'Money In', 'Money Out'];

/**
 * A starter statement file: the expected headings plus example rows showing
 * one payment out and one receipt in.
 *
 * @param {string} [sampleDate] anchor date for the examples, 'YYYY-MM-DD'
 * @returns {unknown[][]} rows, ready for downloadCsv
 */
export function statementTemplateRows(sampleDate = '2026-03-15') {
  const day = (offset) => {
    const d = new Date(`${sampleDate}T00:00:00Z`);
    if (Number.isNaN(d.getTime())) return sampleDate;
    d.setUTCDate(d.getUTCDate() + offset);
    return d.toISOString().slice(0, 10);
  };

  return [
    STATEMENT_TEMPLATE_COLUMNS,
    [day(-2), 'ACME TRADING LTD', 'INV-1042', '1200.00', ''],
    [day(-1), 'CITY PROPERTIES RENT', 'DD-0034', '', '850.00'],
    [day(0), 'CARD PAYMENT — FUEL', '', '', '62.40'],
  ];
}

/* ================================================================== *
 * OFX / QFX
 * ================================================================== */

/**
 * Parse an OFX or QFX statement.
 *
 * OFX is SGML-ish: tags are frequently unclosed, so a real XML parser refuses
 * it. Since the structure we need is trivially regular, we extract the
 * <STMTTRN> blocks directly rather than pulling in a parser that would then
 * have to be taught to tolerate malformed markup.
 *
 * @param {string} text
 * @param {object} [opts]
 * @param {string} [opts.currency]
 * @returns {ParseResult}
 */
export function parseOfxStatement(text, opts = {}) {
  const currency = opts.currency || 'USD';
  /** @type {ParsedLine[]} */
  const lines = [];
  const rejected = [];
  const warnings = [];

  const blocks = text.match(/<STMTTRN>[\s\S]*?<\/STMTTRN>/gi)
    || text.match(/<STMTTRN>[\s\S]*?(?=<STMTTRN>|<\/BANKTRANLIST>)/gi)
    || [];

  if (!blocks.length) {
    return {
      lines, rejected,
      warnings: ['No transactions found. The file does not appear to contain OFX statement data.'],
      dateFormat: 'OFX', mapping: {},
    };
  }

  const tag = (block, name) => {
    const match = block.match(new RegExp(`<${name}>([^<\\r\\n]*)`, 'i'));
    return match ? match[1].trim() : '';
  };

  blocks.forEach((block, i) => {
    const rowNumber = i + 1;
    // OFX dates are YYYYMMDD, optionally followed by a time and timezone.
    const rawDate = tag(block, 'DTPOSTED');
    const dateMatch = rawDate.match(/^(\d{4})(\d{2})(\d{2})/);
    if (!dateMatch) {
      rejected.push({ rowNumber, reason: `Could not read the date "${rawDate}"`, raw: block.slice(0, 120) });
      return;
    }
    const date = `${dateMatch[1]}-${dateMatch[2]}-${dateMatch[3]}`;

    const amountMinor = parseAmount(tag(block, 'TRNAMT'), currency);
    if (amountMinor === null) {
      rejected.push({ rowNumber, reason: 'Could not read the amount', raw: block.slice(0, 120) });
      return;
    }
    if (amountMinor === 0) {
      rejected.push({ rowNumber, reason: 'Amount is zero', raw: block.slice(0, 120) });
      return;
    }

    const name = tag(block, 'NAME');
    const memo = tag(block, 'MEMO');

    lines.push({
      rowNumber,
      date,
      // OFX splits the description across NAME and MEMO; keep both, since
      // banks disagree about which one carries the useful text.
      description: [name, memo].filter(Boolean).join(' — '),
      reference: tag(block, 'FITID') || tag(block, 'CHECKNUM'),
      amountMinor,
      raw: block.slice(0, 200),
    });
  });

  return { lines, rejected, warnings, dateFormat: 'OFX', mapping: {} };
}

/**
 * Parse either format, chosen by content rather than by file extension —
 * plenty of banks serve an OFX file named .qfx, .txt or even .csv.
 * @param {string} text
 * @param {object} [opts]
 * @returns {ParseResult}
 */
export function parseStatement(text, opts = {}) {
  return /<STMTTRN>|<OFX>/i.test(text)
    ? parseOfxStatement(text, opts)
    : parseCsvStatement(text, opts);
}

/**
 * A stable fingerprint for a statement line, used to spot a file being
 * imported twice.
 *
 * Deliberately does NOT include the row number or import batch: the same
 * transaction re-exported from the bank will sit at a different row, but must
 * still be recognised as the same line.
 *
 * @param {string} accountId
 * @param {ParsedLine} line
 * @returns {string}
 */
export function dedupeHash(accountId, line) {
  const description = line.description.toLowerCase().replace(/\s+/g, ' ').trim();
  return `${accountId}|${line.date}|${line.amountMinor}|${description}`;
}

/**
 * Two genuinely identical transactions on the same day (two £5 coffees) are
 * legitimate, so a repeated hash within ONE file is not a duplicate. Only a
 * hash already present in storage indicates a re-import.
 *
 * @param {ParsedLine[]} lines
 * @param {string} accountId
 * @param {Set<string>} existingHashes
 * @returns {{fresh: ParsedLine[], duplicates: ParsedLine[]}}
 */
export function splitDuplicates(lines, accountId, existingHashes) {
  const fresh = [];
  const duplicates = [];
  // Count occurrences within this file so a legitimately repeated transaction
  // is not flagged twice over.
  const seenInFile = new Map();

  for (const line of lines) {
    const hash = dedupeHash(accountId, line);
    const seen = seenInFile.get(hash) || 0;
    seenInFile.set(hash, seen + 1);

    if (existingHashes.has(hash) && seen === 0) duplicates.push({ ...line, dedupeHash: hash });
    else fresh.push({ ...line, dedupeHash: hash });
  }
  return { fresh, duplicates };
}
