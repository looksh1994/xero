/**
 * ImportExport.js — Excel export and bulk CSV import.
 *
 * Import always shows a PREVIEW with every error and warning before anything
 * is written, and the confirm button is disabled while any error remains. See
 * import-data.js for why partial imports are the outcome most worth avoiding.
 */

import { html, useState, useEffect } from '../ui/html.js';
import { session } from '../app/session.js';
import { Banner, Modal, Chip, EmptyState } from '../components/primitives.js';
import { downloadXlsx, headerRow, moneyCell, dateCell } from '../app/xlsx.js';
import { parseAccountsCsv, parseContactsCsv, parseJournalsCsv, commitImport } from '../app/import-data.js';
import { downloadCsv } from '../app/export-csv.js';
import { SUBTYPE_INDEX, TABLES, MULTI_CURRENCY } from '../data/schema.js';
import { today } from '../utils/dates.js';

export function ImportExport() {
  const [message, setMessage] = useState(null);
  const [pending, setPending] = useState(null);
  const [busy, setBusy] = useState(false);
  const [journals, setJournals] = useState([]);

  useEffect(() => { session.store.queryJournals({}).then(setJournals); }, [message]);

  const safeName = session.orgName.replace(/[^a-z0-9]+/gi, '-').toLowerCase();

  /* ---- exports ---- */

  function exportWorkbook() {
    downloadXlsx(`${safeName}-ledger-${today()}`, [
      { name: 'Accounts', rows: accountRows() },
      { name: 'Contacts', rows: contactRows() },
      { name: 'Transactions', rows: journalRows(journals) },
    ]);
    setMessage({ tone: 'ok', text: 'Workbook downloaded.' });
  }

  function exportSheet(name, rows) {
    downloadXlsx(`${safeName}-${name}-${today()}`, [{ name, rows }]);
    setMessage({ tone: 'ok', text: `${name} exported.` });
  }

  /* ---- imports ---- */

  async function chooseFile(kind, event) {
    const file = event.target.files && event.target.files[0];
    event.target.value = '';
    if (!file) return;

    const text = await file.text();
    const report = kind === 'accounts' ? parseAccountsCsv(text)
      : kind === 'contacts' ? parseContactsCsv(text)
      : parseJournalsCsv(text);

    setPending({ kind, file: file.name, report });
  }

  async function confirmImport() {
    setBusy(true);
    const result = await commitImport(pending.kind, pending.report);
    setBusy(false);
    setPending(null);
    setMessage(result.ok
      ? { tone: 'ok', text: `Imported ${result.written} record${result.written === 1 ? '' : 's'}.` }
      : { tone: 'danger', text: result.error });
  }

  const sections = [
    {
      key: 'accounts',
      title: 'Chart of accounts',
      count: session.accounts.length,
      rows: () => accountRows(),
      importHint: 'Columns: Code, Name, Type, Sub-type, Currency, Bank. Existing codes are updated.',
    },
    {
      key: 'contacts',
      title: 'Contacts',
      count: session.contacts.length,
      rows: () => contactRows(),
      importHint: 'Columns: Name, Type, Email, Phone, Address, Currency. Existing names are updated.',
    },
    {
      key: 'journals',
      title: 'Transactions',
      count: journals.length,
      rows: () => journalRows(journals),
      importHint: 'One row per line. Rows sharing a Reference become one transaction. '
        + 'Columns: Date, Reference, Description, Account Code, Debit, Credit.',
    },
  ];

  return html`
    <div class="stack--lg stack content--narrow">
      ${message ? html`<${Banner} tone=${message.tone}>${message.text}<//>` : null}

      <div class="card">
        <div class="card__head"><h2>Everything, in one workbook</h2></div>
        <div class="card__body">
          <p class="small muted">
            A single .xlsx with Accounts, Contacts and Transactions on separate
            sheets. Amounts are real numbers and dates are real dates, so Excel
            can sum and sort them without the mangling that CSV causes — an
            account code like "007" stays "007" rather than becoming 7.
          </p>
        </div>
        <div class="card__foot">
          <div class="spacer"></div>
          <button class="btn btn--primary" onClick=${exportWorkbook}>Export workbook</button>
        </div>
      </div>

      ${sections.map((section) => html`
        <div class="card" key=${section.key}>
          <div class="card__head">
            <h2 class="grow">${section.title}</h2>
            <${Chip}>${section.count}<//>
          </div>
          <div class="card__body">
            <p class="small muted">${section.importHint}</p>
          </div>
          <div class="card__foot">
            <label class="btn btn--sm" style="cursor:pointer">
              Import CSV…
              <input type="file" accept=".csv,text/csv" style="display:none"
                onChange=${(e) => chooseFile(section.key, e)} />
            </label>
            <div class="spacer"></div>
            <button class="btn btn--sm" onClick=${() => downloadCsv(`${safeName}-${section.key}-template`, templateFor(section.key))}>
              Download template
            </button>
            <button class="btn btn--sm" onClick=${() => exportSheet(section.title, section.rows())}>
              Export Excel
            </button>
          </div>
        </div>
      `)}

      <${Banner} tone="info" title="Why CSV for import but Excel for export">
        Reading a real .xlsx means unzipping and parsing several XML parts —
        a large dependency this app deliberately avoids. Excel exports CSV in
        one click, so importing via CSV costs you one extra step and keeps the
        app small. Writing .xlsx is far simpler than reading it, so exports get
        the better format.
      <//>

      ${pending ? html`
        <${ImportPreview} pending=${pending} busy=${busy}
          onCancel=${() => setPending(null)} onConfirm=${confirmImport} />
      ` : null}
    </div>
  `;
}

/* ------------------------------------------------------------------ */

function ImportPreview({ pending, busy, onCancel, onConfirm }) {
  const { report, kind, file } = pending;
  const label = kind === 'accounts' ? 'accounts' : kind === 'contacts' ? 'contacts' : 'transactions';

  return html`
    <${Modal} title=${`Import ${label}`} wide=${true} busy=${busy}
      confirmLabel=${report.ok ? `Import ${report.records.length} ${label}` : null}
      onConfirm=${report.ok ? onConfirm : null} onCancel=${onCancel}>

      <p class="small muted" style="margin-bottom:12px">${file}</p>

      ${report.errors.length ? html`
        <${Banner} tone="danger" title=${`${report.errors.length} problem${report.errors.length === 1 ? '' : 's'} — nothing will be imported`}>
          The whole file is refused rather than importing the good rows. A
          half-imported ledger is worse than none: you would not be able to
          tell which rows made it.
          <ul>
            ${report.errors.slice(0, 12).map((e, i) => html`
              <li key=${i}>${e.row ? `Row ${e.row}: ` : ''}${e.message}</li>
            `)}
          </ul>
          ${report.errors.length > 12 ? html`
            <p style="margin-top:6px">…and ${report.errors.length - 12} more.</p>
          ` : null}
        <//>
      ` : html`
        <${Banner} tone="ok" title="Ready to import">
          ${report.newCount} new${report.updateCount ? `, ${report.updateCount} existing record(s) updated` : ''}.
        <//>
      `}

      ${report.warnings.length ? html`
        <${Banner} tone="warn" title=${`${report.warnings.length} warning${report.warnings.length === 1 ? '' : 's'}`}>
          These do not block the import, but check they are what you expect.
          <ul>
            ${report.warnings.slice(0, 8).map((w, i) => html`
              <li key=${i}>${w.row ? `Row ${w.row}: ` : ''}${w.message}</li>
            `)}
          </ul>
        <//>
      ` : null}

      ${report.records.length ? html`
        <h3 style="margin:14px 0 6px">Preview</h3>
        <table class="table">
          <thead>
            <tr>${previewColumns(kind).map((c) => html`<th key=${c}>${c}</th>`)}</tr>
          </thead>
          <tbody>
            ${report.records.slice(0, 25).map((record, i) => html`
              <tr key=${i}>
                ${previewRow(kind, record).map((cell, ci) => html`
                  <td key=${ci} class="small">${cell}</td>
                `)}
              </tr>
            `)}
          </tbody>
        </table>
        ${report.records.length > 25 ? html`
          <p class="tiny muted" style="margin-top:8px">…and ${report.records.length - 25} more.</p>
        ` : null}
      ` : html`
        <${EmptyState} title="Nothing readable in this file" />
      `}
    <//>
  `;
}

function previewColumns(kind) {
  if (kind === 'accounts') return ['Code', 'Name', 'Type', 'Sub-type', 'Currency'];
  if (kind === 'contacts') return ['Name', 'Type', 'Email', 'Currency'];
  return ['Date', 'Reference', 'Description', 'Lines', 'Total'];
}

function previewRow(kind, r) {
  if (kind === 'accounts') {
    return [r.code, r.name, r.type, (SUBTYPE_INDEX[r.subType] || {}).label || r.subType, r.currency];
  }
  if (kind === 'contacts') {
    return [r.name, r.type, r.email || '—', r.defaultCurrency || session.baseCurrency];
  }
  const total = r.lines.filter((l) => l.baseAmountMinor > 0).reduce((s, l) => s + l.baseAmountMinor, 0);
  return [r.date, r.reference || '—', r.narration, r.lines.length, (total / 100).toFixed(2)];
}

/* ------------------------------------------------------------------ *
 * Sheet builders
 * ------------------------------------------------------------------ */

function accountRows() {
  return [
    headerRow(['Code', 'Name', 'Type', 'Sub-type', 'Currency', 'Bank', 'Archived', 'Description']),
    ...session.accounts.map((a) => [
      a.code, a.name, a.type,
      (SUBTYPE_INDEX[a.subType] || {}).label || a.subType,
      a.currency === MULTI_CURRENCY ? 'Any' : a.currency,
      a.isBank ? 'Yes' : 'No',
      a.isArchived ? 'Yes' : 'No',
      a.description || '',
    ]),
  ];
}

function contactRows() {
  return [
    headerRow(['Name', 'Type', 'Email', 'Phone', 'Address', 'Currency', 'Archived', 'Notes']),
    ...session.contacts.map((c) => [
      c.name, c.type, c.email || '', c.phone || '', c.address || '',
      c.defaultCurrency || session.baseCurrency,
      c.isArchived ? 'Yes' : 'No', c.notes || '',
    ]),
  ];
}

/**
 * One row per journal LINE — the only flat shape that can represent a
 * multi-line entry, and the shape the importer reads back.
 */
function journalRows(journals) {
  const rows = [headerRow([
    'Date', 'Reference', 'Description', 'Account Code', 'Account Name',
    'Line Description', 'Debit', 'Credit', 'Currency', 'Rate',
    `Debit ${session.baseCurrency}`, `Credit ${session.baseCurrency}`,
    'Contact', 'Type', 'Status',
  ])];

  for (const journal of journals) {
    for (const line of journal.lines) {
      const account = session.account(line.accountId);
      rows.push([
        dateCell(journal.date),
        journal.reference || '',
        journal.narration || '',
        account ? account.code : '',
        account ? account.name : '(unknown)',
        line.description || '',
        line.amountMinor > 0 ? moneyCell(line.amountMinor) : '',
        line.amountMinor < 0 ? moneyCell(-line.amountMinor) : '',
        line.currency,
        line.fxRate === 1 ? '' : { v: line.fxRate, t: 'n' },
        line.baseAmountMinor > 0 ? moneyCell(line.baseAmountMinor) : '',
        line.baseAmountMinor < 0 ? moneyCell(-line.baseAmountMinor) : '',
        session.contactName(journal.contactId) || '',
        journal.type,
        journal.status,
      ]);
    }
  }
  return rows;
}

/** A starter file showing the expected columns and one example row. */
function templateFor(kind) {
  if (kind === 'accounts') {
    return [
      ['Code', 'Name', 'Type', 'Sub-type', 'Currency', 'Bank', 'Description'],
      ['1000', 'Business Bank Account', 'Asset', 'BANK', session.baseCurrency, 'Yes', ''],
      ['6050', 'Rent', 'Expense', 'EXPENSE', 'Any', 'No', ''],
    ];
  }
  if (kind === 'contacts') {
    return [
      ['Name', 'Type', 'Email', 'Phone', 'Address', 'Currency', 'Notes'],
      ['Acme Trading Ltd', 'Customer', 'ap@acme.example', '', '', session.baseCurrency, ''],
    ];
  }
  return [
    ['Date', 'Reference', 'Description', 'Account Code', 'Debit', 'Credit', 'Currency', 'Rate', 'Contact'],
    ['2026-03-15', 'JNL-001', 'March rent', '6050', '1200.00', '', session.baseCurrency, '', ''],
    ['2026-03-15', 'JNL-001', 'March rent', '1000', '', '1200.00', session.baseCurrency, '', ''],
  ];
}
