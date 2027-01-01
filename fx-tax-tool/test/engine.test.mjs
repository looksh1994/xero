import test from 'node:test';
import assert from 'node:assert/strict';
import { newState, addSource, compute } from '../src/model.js';
import { demoFiles } from '../src/demo.js';
import { cents, isoDate } from '../src/util.js';
import { guessCategory, isFxName } from '../src/classify.js';
import { splitAccount } from '../src/ledger.js';

const run = (files, tweak = () => {}) => { const st = newState(); files.forEach((f) => addSource(st, f.file, f)); tweak(st); return compute(st); };
const by = (m, re) => m.items.filter((i) => re.test(i.drivers.join(';')));

test('amount and date parsing', () => {
  assert.equal(cents('(1,234.50)'), -123450); assert.equal(cents('1,234.50 CR'), -123450); assert.equal(cents('S$ 12.3'), 1230); assert.equal(cents('INV-12'), null); assert.equal(cents('12/03'), null); assert.equal(cents(1.005), 101);
  assert.equal(isoDate('31/12/2025'), '2025-12-31'); assert.equal(isoDate('12/31/2025'), ''); assert.equal(isoDate('12/31/2025', 'MDY'), '2025-12-31'); assert.equal(isoDate('31-Dec-25'), '2025-12-31'); assert.equal(isoDate('1,234.00'), '');
});
test('ledger names map to the right category', () => {
  for (const [n, c] of [['Trade Receivables', 'AR'], ['Trade creditors', 'AP'], ['DBS USD', 'BANK'], ['Bank charges', 'PNL'], ['Amount due from Holding Co - Trade', 'IC_T'], ['Amount due to Director - Non-trade', 'IC_N'], ['Amount due to subsidiary (non trade)', 'IC_N'], ['Amount due to Related Company', 'IC_U'], ['USD Term Loan', 'LOAN'], ['Motor Vehicles', 'FA'], ['Other receivables', 'OTH'], ['GST payable to IRAS', 'TAX'], ['Unrealised Currency Gains', 'FX'], ['Foreign exchange (gain)/loss', 'FX'], ['Exchange difference', 'FX'], ['Bank Revaluations', 'FX']]) assert.equal(guessCategory(n), c, n);
  assert.equal(isFxName('Foreign currency translation reserve'), false); assert.equal(isFxName('Gain on disposal of plant'), false);
  assert.deepEqual(splitAccount('1000 - Cash at bank'), { code: '1000', name: 'Cash at bank' }); assert.deepEqual(splitAccount('Sales (200)'), { code: '200', name: 'Sales' });
});
test('sample: split revaluation, settlements, totals, P&L tie', () => {
  const m = run(demoFiles());
  assert.equal(m.summary.total, 125000); assert.equal(m.summary.net, -271000); assert.equal(m.summary.unresolved, 1); assert.equal(m.tie.diff, 0); assert.equal(m.tie.analysedDiff, 0); assert.ok(m.controls.length && m.controls.every((c) => c.ok)); assert.deepEqual(m.skipped, []);
  const ar = by(m, /^Trade|^610/); assert.ok(ar.some((i) => i.amount === -75000 && i.status === 'Realised' && i.nature === 'Revenue')); assert.ok(ar.some((i) => i.amount === -90000 && i.status === 'Unrealised'));
  const bank = by(m, /DBS USD/); assert.equal(bank.length, 1); assert.equal(bank[0].nature, 'Capital'); assert.equal(bank[0].adjustment, 319000);
  assert.equal(by(m, /Related Company/)[0].nature, 'Review');
});
test('settings drive the tax result', () => {
  const key = (m, re) => m.lines.find((l) => re.test(l.key)).key; const m0 = run(demoFiles());
  const m = run(demoFiles(), (s) => { s.cat[key(m0, /Related Company/)] = 'IC_N'; s.cat[key(m0, /DBS USD/)] = 'BANK_DES'; });
  assert.equal(m.summary.unresolved, 0); assert.equal(m.summary.net, -(550000 + 40000 + 10000));
  const o = run(demoFiles(), (s) => { s.optOut = true; }); assert.equal(o.summary.opt, 105000);
});
test('QuickBooks style: split column and flat journal', () => {
  const qb = [['Co'], ['General Ledger'], [], ['', 'Date', 'Transaction Type', 'Num', 'Name', 'Memo/Description', 'Split', 'Amount', 'Balance'], ['Exchange Gain or Loss'], ['', '12/31/2025', 'Journal Entry', '77', '', 'revaluation', 'DBS USD', '-120.00', '-120.00'], ['', '11/15/2025', 'Payment', '', '', '', 'Accounts Receivable (A/R)', '45.00', '-75.00'], ['Total for Exchange Gain or Loss', '', '', '', '', '', '', '-75.00'], ['Accounts Receivable (A/R)'], ['', '01/05/2025', 'Invoice', '9', 'X', '', 'Sales', '500.00', '500.00'], ['Total for Accounts Receivable (A/R)', '', '', '', '', '', '', '500.00'], ['DBS USD'], ['', '02/05/2025', 'Deposit', '10', 'X', '', 'Sales', '5.00', '5.00']];
  const m = run([{ file: 'qb.csv', sheet: 'data', rows: qb }]); assert.equal(m.items.length, 2);
  const [a, b] = m.items; assert.equal(a.fx.date, '2025-12-31'); assert.equal(a.amount, 12000); assert.equal(a.nature, 'Capital'); assert.equal(a.status, 'Unrealised'); assert.equal(b.amount, -4500); assert.equal(b.nature, 'Revenue'); assert.ok(m.controls.every((c) => c.ok));
});
test('ERP flat ledger with codes, voucher numbers and foreign columns', () => {
  const rows = [['Doc Date', 'Voucher No', 'Account Code', 'Account Name', 'Description', 'Debit (USD)', 'Credit (USD)', 'Debit (SGD)', 'Credit (SGD)'], ['05/03/2025', 'PV1', '2000', 'Trade Payables', 'Settle', '100', '', '135.00', ''], ['05/03/2025', 'PV1', '1000', 'UOB USD', 'Settle', '', '100', '', '130.00'], ['05/03/2025', 'PV1', '7500', 'Forex gain/loss', 'Settle', '', '', '', '5.00'], ['25/03/2025', 'PV2', '7500', 'Forex gain/loss', 'x', '', '', '9.00', ''], ['bad date', 'PV3', '7500', 'Forex gain/loss', 'x', '', '', '1.00', '']];
  const m = run([{ file: 'erp.xlsx', sheet: 'S', rows }]); const [a, b] = m.items;
  assert.equal(a.amount, 500); assert.equal(a.nature, 'Revenue'); assert.equal(a.status, 'Realised'); assert.equal(b.nature, 'Review'); assert.equal(m.skipped.length, 1); assert.ok(m.warnings.some((w) => /does not balance/.test(w)));
});
test('journal report with heading rows', () => {
  const rows = [['Journal Report'], ['Account', 'Debit', 'Credit'], ['ID 55 Posted 31 Dec 2025 revaluation'], ['DBS USD (091)', '10.00', ''], ['Unrealised Currency Gains (498)', '', '10.00'], ['Total', '10.00', '10.00'], ['ID 56 Posted 31 Dec 2025 other'], ['Sales (200)', '', '7.00'], ['Trade Receivables (610)', '7.00', ''], ['', '7.00', '7.00']];
  const m = run([{ file: 'j.xlsx', sheet: 'Journal', rows }]); assert.equal(m.lines.length, 4); assert.equal(m.items.length, 1); assert.equal(m.items[0].nature, 'Capital'); assert.equal(m.items[0].fx.journal, '55');
});
test('conversion between own bank accounts defaults to capital', () => {
  const rows = [['Date', 'Journal No', 'Account Name', 'Description', 'Debit', 'Credit'], ['10/05/2025', 'T1', 'DBS SGD', 'Convert USD', '1300', ''], ['10/05/2025', 'T1', 'DBS USD', 'Convert USD', '', '1320'], ['10/05/2025', 'T1', 'Exchange gain/loss', 'Convert USD', '20', '']];
  const go = (cat) => run([{ file: 'b.csv', sheet: 'data', rows }], (s) => { s.cat = cat; }).items[0];
  const d = go({}); assert.equal(d.status, 'Realised'); assert.equal(d.nature, 'Capital'); assert.equal(d.adjustment, 2000);
  assert.equal(go({ 'DBS USD': 'BANK_DES' }).nature, 'Capital'); assert.equal(go({ 'DBS USD': 'BANK_DES', 'DBS SGD': 'BANK_DES' }).nature, 'Revenue');
});
