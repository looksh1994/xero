/**
 * import-data.js — bulk import of accounts, contacts and journals from CSV.
 *
 * ── THE GOVERNING RULE ──
 *
 * FORGIVING TO READ, STRICT TO COMMIT. Column names, header case, date
 * formats, currency symbols and thousands separators are all absorbed
 * without complaint. But nothing is written until the ENTIRE file has been
 * validated, and any error anywhere blocks the whole import.
 *
 * That combination is deliberate. Partial imports are the worst outcome
 * available: you end up with a ledger that is neither the old one nor the new
 * one, half your historical data missing, and no way to tell which rows made
 * it. Refusing the file costs the user a correction; a half-import can cost
 * them the books.
 *
 * Journals are validated through the SAME posting engine as hand-typed
 * entries, so an imported transaction cannot bypass the balance rule.
 */

import { splitCsv, parseDate, inferDateOrder } from '../domain/reconciliation/parse.js';
import { parseAmount } from '../domain/money.js';
import { validateJournal, prepareJournal, assertBalanced } from '../domain/posting.js';
import { ACCOUNT_TYPE, ACCOUNT_SUBTYPES, SUBTYPE_INDEX, CONTACT_TYPE, MULTI_CURRENCY, JOURNAL_STATUS, JOURNAL_TYPE } from '../data/schema.js';
import { newId, nowIso, ID_PREFIX } from '../utils/ids.js';
import { session } from './session.js';

/**
 * @typedef {object} ImportReport
 * @property {boolean} ok            false if anything blocks the import
 * @property {object[]} records      what would be written
 * @property {{row: number, message: string}[]} errors
 * @property {{row: number, message: string}[]} warnings
 * @property {number} newCount
 * @property {number} updateCount
 */

/** Find a column by any of several accepted header names. */
function findColumn(header, names) {
  const normalised = header.map((h) => String(h).trim().toLowerCase().replace(/[^a-z0-9]/g, ''));
  for (const name of names) {
    const target = name.toLowerCase().replace(/[^a-z0-9]/g, '');
    const index = normalised.indexOf(target);
    if (index >= 0) return index;
  }
  return -1;
}

const cell = (row, index) => (index >= 0 && row[index] !== undefined ? String(row[index]).trim() : '');

/* ================================================================== *
 * Chart of accounts
 * ================================================================== */

/**
 * Parse and validate a chart-of-accounts CSV.
 * Accepted columns: Code, Name, Type, Sub-type, Currency, Description, Bank.
 *
 * @param {string} text
 * @returns {ImportReport}
 */
export function parseAccountsCsv(text) {
  const rows = splitCsv(text);
  const errors = [];
  const warnings = [];
  const records = [];

  if (rows.length < 2) {
    return { ok: false, records, errors: [{ row: 0, message: 'The file has no data rows.' }], warnings, newCount: 0, updateCount: 0 };
  }

  const header = rows[0];
  const col = {
    code: findColumn(header, ['code', 'account code', 'accountcode', 'number']),
    name: findColumn(header, ['name', 'account name', 'accountname', 'description']),
    type: findColumn(header, ['type', 'account type', 'accounttype', 'class']),
    subType: findColumn(header, ['subtype', 'sub type', 'sub-type', 'category']),
    currency: findColumn(header, ['currency', 'ccy']),
    description: findColumn(header, ['notes', 'detail', 'details', 'accountdescription']),
    isBank: findColumn(header, ['bank', 'isbank', 'bankaccount']),
  };

  if (col.code < 0) errors.push({ row: 1, message: 'No "Code" column found.' });
  if (col.name < 0) errors.push({ row: 1, message: 'No "Name" column found.' });
  if (col.type < 0) errors.push({ row: 1, message: 'No "Type" column found.' });
  if (errors.length) return { ok: false, records, errors, warnings, newCount: 0, updateCount: 0 };

  const existingByCode = new Map(session.accounts.map((a) => [a.code.toLowerCase(), a]));
  const seenCodes = new Set();
  let newCount = 0;
  let updateCount = 0;

  rows.slice(1).forEach((row, i) => {
    const rowNo = i + 2;
    const code = cell(row, col.code);
    const name = cell(row, col.name);
    if (!code && !name) return; // blank spacer row

    if (!code) { errors.push({ row: rowNo, message: 'Missing account code.' }); return; }
    if (!name) { errors.push({ row: rowNo, message: `Account ${code} has no name.` }); return; }

    if (seenCodes.has(code.toLowerCase())) {
      errors.push({ row: rowNo, message: `Code ${code} appears more than once in this file.` });
      return;
    }
    seenCodes.add(code.toLowerCase());

    const typeText = cell(row, col.type).toUpperCase().replace(/[^A-Z]/g, '');
    const type = Object.keys(ACCOUNT_TYPE).find((t) => t === typeText || t.startsWith(typeText.slice(0, 5)))
      || guessType(typeText);
    if (!type) {
      errors.push({
        row: rowNo,
        message: `"${cell(row, col.type)}" is not a recognised type. Use Asset, Liability, Equity, Revenue or Expense.`,
      });
      return;
    }

    let subType = cell(row, col.subType).toUpperCase().replace(/[^A-Z]/g, '_');
    if (!subType || !SUBTYPE_INDEX[subType] || SUBTYPE_INDEX[subType].type !== type) {
      const fallback = ACCOUNT_SUBTYPES[type][0].code;
      if (subType) {
        warnings.push({ row: rowNo, message: `Sub-type "${cell(row, col.subType)}" not recognised for ${type}; using ${fallback}.` });
      }
      subType = fallback;
    }

    const currencyText = cell(row, col.currency).toUpperCase();
    const currency = /^[A-Z]{3}$/.test(currencyText) ? currencyText : MULTI_CURRENCY;
    const bankText = cell(row, col.isBank).toLowerCase();
    const isBank = ['yes', 'y', 'true', '1', 'bank'].includes(bankText) || subType === 'BANK';

    const existing = existingByCode.get(code.toLowerCase());
    if (existing) updateCount++; else newCount++;

    records.push({
      ...(existing || {}),
      id: existing ? existing.id : newId(ID_PREFIX.ACCOUNT),
      code,
      name,
      type,
      subType,
      currency,
      description: cell(row, col.description),
      isBank,
      systemRole: existing ? existing.systemRole : '',
      isArchived: existing ? existing.isArchived : false,
      createdAt: existing ? existing.createdAt : nowIso(),
      updatedAt: nowIso(),
    });
  });

  return { ok: errors.length === 0, records, errors, warnings, newCount, updateCount };
}

function guessType(text) {
  if (/ASSET|BANK|CASH|RECEIV/.test(text)) return ACCOUNT_TYPE.ASSET;
  if (/LIAB|PAYAB|CREDITOR|LOAN/.test(text)) return ACCOUNT_TYPE.LIABILITY;
  if (/EQUIT|CAPITAL|RETAIN/.test(text)) return ACCOUNT_TYPE.EQUITY;
  if (/REVEN|INCOME|SALE|TURNOVER/.test(text)) return ACCOUNT_TYPE.REVENUE;
  if (/EXPEN|COST|OVERHEAD/.test(text)) return ACCOUNT_TYPE.EXPENSE;
  return null;
}

/* ================================================================== *
 * Contacts
 * ================================================================== */

/**
 * @param {string} text
 * @returns {ImportReport}
 */
export function parseContactsCsv(text) {
  const rows = splitCsv(text);
  const errors = [];
  const warnings = [];
  const records = [];

  if (rows.length < 2) {
    return { ok: false, records, errors: [{ row: 0, message: 'The file has no data rows.' }], warnings, newCount: 0, updateCount: 0 };
  }

  const header = rows[0];
  const col = {
    name: findColumn(header, ['name', 'contact', 'contactname', 'company']),
    type: findColumn(header, ['type', 'contacttype', 'kind']),
    email: findColumn(header, ['email', 'emailaddress']),
    phone: findColumn(header, ['phone', 'telephone', 'mobile', 'tel']),
    address: findColumn(header, ['address', 'postaladdress']),
    currency: findColumn(header, ['currency', 'ccy', 'defaultcurrency']),
    notes: findColumn(header, ['notes', 'note', 'comment']),
  };

  if (col.name < 0) {
    return { ok: false, records, errors: [{ row: 1, message: 'No "Name" column found.' }], warnings, newCount: 0, updateCount: 0 };
  }

  const existingByName = new Map(session.contacts.map((c) => [c.name.toLowerCase(), c]));
  const seen = new Set();
  let newCount = 0;
  let updateCount = 0;

  rows.slice(1).forEach((row, i) => {
    const rowNo = i + 2;
    const name = cell(row, col.name);
    if (!name) return;

    if (seen.has(name.toLowerCase())) {
      warnings.push({ row: rowNo, message: `"${name}" appears more than once; only the last will be kept.` });
    }
    seen.add(name.toLowerCase());

    const typeText = cell(row, col.type).toUpperCase();
    let type = CONTACT_TYPE.SUPPLIER;
    if (/BOTH/.test(typeText)) type = CONTACT_TYPE.BOTH;
    else if (/CUST|CLIENT|DEBTOR/.test(typeText)) type = CONTACT_TYPE.CUSTOMER;
    else if (/SUPP|VENDOR|CREDITOR/.test(typeText)) type = CONTACT_TYPE.SUPPLIER;
    else if (typeText) warnings.push({ row: rowNo, message: `Type "${typeText}" not recognised; treated as Supplier.` });

    const email = cell(row, col.email);
    if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
      warnings.push({ row: rowNo, message: `"${email}" does not look like an email address; imported as-is.` });
    }

    const currencyText = cell(row, col.currency).toUpperCase();
    const existing = existingByName.get(name.toLowerCase());
    if (existing) updateCount++; else newCount++;

    records.push({
      ...(existing || {}),
      id: existing ? existing.id : newId(ID_PREFIX.CONTACT),
      name,
      type,
      email,
      phone: cell(row, col.phone),
      address: cell(row, col.address),
      defaultCurrency: /^[A-Z]{3}$/.test(currencyText) ? currencyText : '',
      notes: cell(row, col.notes),
      isArchived: existing ? existing.isArchived : false,
      createdAt: existing ? existing.createdAt : nowIso(),
      updatedAt: nowIso(),
    });
  });

  return { ok: errors.length === 0, records, errors, warnings, newCount, updateCount };
}

/* ================================================================== *
 * Journals
 * ================================================================== */

/**
 * Parse a journal CSV.
 *
 * Expected shape: one row per LINE, with rows sharing a Reference (or a
 * Journal column) grouped into one transaction. That is how accounting data
 * comes out of every other system, and it is the only shape that can express
 * a multi-line entry in a flat file.
 *
 * Columns: Date, Reference, Description, Account Code, Debit, Credit
 *          (or a single signed Amount), Currency, Rate, Contact.
 *
 * @param {string} text
 * @returns {ImportReport}
 */
export function parseJournalsCsv(text) {
  const rows = splitCsv(text);
  const errors = [];
  const warnings = [];

  if (rows.length < 2) {
    return { ok: false, records: [], errors: [{ row: 0, message: 'The file has no data rows.' }], warnings, newCount: 0, updateCount: 0 };
  }

  const header = rows[0];
  const col = {
    date: findColumn(header, ['date', 'transactiondate', 'journaldate']),
    reference: findColumn(header, ['reference', 'ref', 'journal', 'journalno', 'transactionid']),
    narration: findColumn(header, ['narration', 'description', 'details', 'memo']),
    accountCode: findColumn(header, ['accountcode', 'account', 'code']),
    debit: findColumn(header, ['debit', 'dr']),
    credit: findColumn(header, ['credit', 'cr']),
    amount: findColumn(header, ['amount', 'value']),
    currency: findColumn(header, ['currency', 'ccy']),
    rate: findColumn(header, ['rate', 'fxrate', 'exchangerate']),
    contact: findColumn(header, ['contact', 'payee', 'customer', 'supplier']),
    lineDescription: findColumn(header, ['linedescription', 'lineitem', 'item']),
  };

  if (col.date < 0) errors.push({ row: 1, message: 'No "Date" column found.' });
  if (col.accountCode < 0) errors.push({ row: 1, message: 'No "Account Code" column found.' });
  if (col.debit < 0 && col.credit < 0 && col.amount < 0) {
    errors.push({ row: 1, message: 'No amount column found. Expected Debit/Credit, or a single signed Amount.' });
  }
  if (errors.length) return { ok: false, records: [], errors, warnings, newCount: 0, updateCount: 0 };

  const dataRows = rows.slice(1).filter((r) => r.some((f) => String(f).trim() !== ''));
  const dateOrder = inferDateOrder(dataRows.map((r) => cell(r, col.date)));
  if (!dateOrder.certain) {
    warnings.push({ row: 1, message: 'Dates in this file are ambiguous; day-first has been assumed. Check the preview.' });
  }

  const accountsByCode = new Map(session.accounts.map((a) => [a.code.toLowerCase(), a]));
  const contactsByName = new Map(session.contacts.map((c) => [c.name.toLowerCase(), c]));
  const base = session.baseCurrency;

  /** @type {Map<string, {date: string, reference: string, narration: string, contactId: string, lines: any[], firstRow: number}>} */
  const groups = new Map();

  dataRows.forEach((row, i) => {
    const rowNo = i + 2;

    const date = parseDate(cell(row, col.date), dateOrder.order);
    if (!date) { errors.push({ row: rowNo, message: `Could not read the date "${cell(row, col.date)}".` }); return; }

    const code = cell(row, col.accountCode);
    const account = accountsByCode.get(code.toLowerCase());
    if (!account) { errors.push({ row: rowNo, message: `No account with code "${code}".` }); return; }
    if (account.isArchived) { errors.push({ row: rowNo, message: `Account ${code} is archived and cannot take new postings.` }); return; }

    const currencyText = cell(row, col.currency).toUpperCase();
    const currency = /^[A-Z]{3}$/.test(currencyText) ? currencyText : base;

    if (account.currency !== MULTI_CURRENCY && account.currency !== currency) {
      errors.push({ row: rowNo, message: `Account ${code} is ${account.currency} but this line is ${currency}.` });
      return;
    }

    let amountMinor = null;
    if (col.debit >= 0 || col.credit >= 0) {
      const debit = col.debit >= 0 && cell(row, col.debit) ? parseAmount(cell(row, col.debit), currency) : null;
      const credit = col.credit >= 0 && cell(row, col.credit) ? parseAmount(cell(row, col.credit), currency) : null;
      if (debit !== null && credit !== null && debit !== 0 && credit !== 0) {
        errors.push({ row: rowNo, message: 'This line has both a debit and a credit; it can only have one.' });
        return;
      }
      if (debit !== null && debit !== 0) amountMinor = debit;
      else if (credit !== null && credit !== 0) amountMinor = -credit;
    }
    if (amountMinor === null && col.amount >= 0) {
      amountMinor = parseAmount(cell(row, col.amount), currency);
    }
    if (amountMinor === null) {
      errors.push({ row: rowNo, message: 'Could not read an amount on this line.' });
      return;
    }
    if (amountMinor === 0) { warnings.push({ row: rowNo, message: 'Zero amount; line skipped.' }); return; }

    const rateText = cell(row, col.rate);
    let fxRate = currency === base ? 1 : Number(rateText);
    if (currency !== base && (!Number.isFinite(fxRate) || fxRate <= 0)) {
      errors.push({ row: rowNo, message: `Line is in ${currency} but has no usable exchange rate.` });
      return;
    }
    if (currency === base) fxRate = 1;

    const contactName = cell(row, col.contact);
    const contact = contactName ? contactsByName.get(contactName.toLowerCase()) : null;
    if (contactName && !contact) {
      warnings.push({ row: rowNo, message: `Contact "${contactName}" does not exist; the line is imported without one.` });
    }

    const reference = cell(row, col.reference);
    // Rows without a reference cannot be grouped with anything, so each
    // becomes its own transaction keyed by row — which will then fail the
    // balance check unless it happens to be self-balancing. That is correct:
    // a single unpaired line is not a transaction.
    const key = reference ? `ref:${reference}` : `row:${rowNo}`;

    if (!groups.has(key)) {
      groups.set(key, {
        date,
        reference,
        narration: cell(row, col.narration),
        contactId: contact ? contact.id : '',
        lines: [],
        firstRow: rowNo,
      });
    }
    const group = groups.get(key);
    if (group.date !== date) {
      warnings.push({ row: rowNo, message: `Reference "${reference}" spans more than one date; ${group.date} is used.` });
    }

    group.lines.push({
      id: newId(ID_PREFIX.LINE),
      journalId: '',
      lineNo: group.lines.length + 1,
      accountId: account.id,
      description: cell(row, col.lineDescription) || cell(row, col.narration),
      currency,
      amountMinor,
      fxRate,
      baseAmountMinor: 0, // derived by prepareJournal
      contactId: contact ? contact.id : '',
    });
  });

  /* ---- validate each assembled transaction through the real engine ---- */

  const ctx = session.postingContext();
  const records = [];

  for (const [key, group] of groups) {
    const draft = {
      id: newId(ID_PREFIX.JOURNAL),
      date: group.date,
      type: JOURNAL_TYPE.MANUAL,
      status: JOURNAL_STATUS.POSTED,
      reference: group.reference,
      narration: group.narration || group.reference || 'Imported transaction',
      contactId: group.contactId,
      currency: base,
      isOutstanding: false,
      dueDate: '',
      sourceTemplateId: '',
      sourceBankLineId: '',
      reversesJournalId: '',
      createdBy: session.currentUserId,
      createdAt: nowIso(),
      updatedBy: session.currentUserId,
      updatedAt: nowIso(),
      lines: group.lines,
    };

    // Base amounts must exist before the balance rule can be checked.
    let prepared;
    try {
      prepared = prepareJournal(draft, ctx);
    } catch (e) {
      errors.push({
        row: group.firstRow,
        message: `${group.reference || 'Transaction'}: ${e.message}`,
      });
      continue;
    }

    const issues = validateJournal(prepared, ctx);
    const blocking = issues.filter((i) => i.severity === 'error');
    if (blocking.length) {
      for (const issue of blocking) {
        errors.push({ row: group.firstRow, message: `${group.reference || 'Transaction'}: ${issue.message}` });
      }
      continue;
    }
    for (const issue of issues.filter((i) => i.severity === 'warning')) {
      warnings.push({ row: group.firstRow, message: `${group.reference || 'Transaction'}: ${issue.message}` });
    }

    try {
      assertBalanced(prepared);
    } catch (e) {
      errors.push({ row: group.firstRow, message: `${group.reference || 'Transaction'}: ${e.message}` });
      continue;
    }

    prepared.lines = prepared.lines.map((l) => ({ ...l, journalId: prepared.id }));
    records.push(prepared);
  }

  return {
    ok: errors.length === 0,
    records,
    errors,
    warnings,
    newCount: records.length,
    updateCount: 0,
  };
}

/* ================================================================== *
 * Commit
 * ================================================================== */

/**
 * Write validated records. Refuses outright if the report has errors.
 * @param {string} kind 'accounts' | 'contacts' | 'journals'
 * @param {ImportReport} report
 * @returns {Promise<{ok: boolean, error?: string, written?: number}>}
 */
export async function commitImport(kind, report) {
  if (!report.ok) return { ok: false, error: 'This file has errors and cannot be imported.' };
  if (!report.records.length) return { ok: false, error: 'There is nothing to import.' };

  if (kind === 'journals') {
    // Journals go through the store one at a time because each is a header
    // plus lines; the store makes each of those atomic on its own.
    for (const journal of report.records) {
      await session.store.saveJournal(journal);
    }
    await session.reload();
    return { ok: true, written: report.records.length };
  }

  const table = kind === 'accounts' ? 'accounts' : 'contacts';
  await session.store.transact(report.records.map((record) => ({ kind: 'put', table, record })));
  await session.reload();
  return { ok: true, written: report.records.length };
}
