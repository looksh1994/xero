import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import { money, colLetter } from './util.js';
import { REV, CAP, REVIEW, STATUSES } from './classify.js';
import { drcr, treatment } from './excel.js';

/** Report content shared by the PDF and the print view. */
export function reportModel(m) {
  const S = m.summary; const g = (n, s) => S.grid[`${n}|${s}`].gain + S.grid[`${n}|${s}`].loss;
  const names = Object.fromEntries(m.sources.map((s) => [s.id, `${s.file}${s.sheet && s.sheet !== 'data' ? ` / ${s.sheet}` : ''}`]));
  const seen = new Set(); const entries = [];
  m.items.forEach((it) => { const id = it.jid || it.fx.id; if (seen.has(id)) return; seen.add(id); const ls = it.jid ? m.built.byId.get(it.jid).lines : [it.fx, ...it.legs]; [...ls].sort((a, b) => (b.d - b.c) - (a.d - a.c)).forEach((l, i) => entries.push([i ? '' : it.jid || 'Unmatched', i ? '' : l.date, l.key, l.desc || l.head, l.d ? money(l.d) : '', l.c ? money(l.c) : '', `${names[l.src]} ${colLetter(l.d ? l.dCol : l.cCol)}${l.row + 1}`])); });
  return {
    title: `FX tax analysis${m.meta.client ? `: ${m.meta.client}` : ''}`, sub: `${m.meta.ya ? `Year of Assessment ${m.meta.ya}. ` : ''}Basis period ${m.meta.from} to ${m.meta.to}. Amounts in ${m.meta.base}.`,
    status: S.unresolved ? `INCOMPLETE: ${S.unresolved} item(s), net ${money(S.unresolvedAmt)}, need a decision` : 'All items have a concluded nature',
    sections: [
      { h: 'FX gain / (loss) by nature', head: ['Nature', ...STATUSES, 'Total'], num: [1, 2, 3, 4], rows: [[REV, 'Revenue (trade)'], [CAP, 'Capital'], [REVIEW, 'Needs review']].map(([n, l]) => [l, ...STATUSES.map((s) => money(g(n, s))), money(STATUSES.reduce((t, s) => t + g(n, s), 0))]).concat([['Total', ...STATUSES.map((s) => money([REV, CAP, REVIEW].reduce((t, n) => t + g(n, s), 0))), money(S.total)]]) },
      { h: 'Tax computation adjustment', head: ['', 'Amount'], num: [1], rows: [['Less: capital exchange gains (not taxable)', money(S.capGain)], ['Add: capital exchange losses (not deductible)', money(S.capLoss)], ...(m.cfg.optOut ? [['Unrealised revenue differences (opted out)', money(S.opt)], ['Prior-year unrealised now realised', money(S.bf)]] : []), ['Net adjustment to accounting profit', money(S.net)]] },
      { h: 'FX per ledger compared with the P&L', head: ['FX account', 'Per GL', 'Per P&L', 'Difference'], num: [1, 2, 3], rows: m.tie.rows.map((t) => [t.key || t.name, money(t.gl), t.pl ? money(t.pl.v) : 'Not found', money(t.gl - (t.pl ? t.pl.v : 0))]).concat([['Total', money(m.tie.gl), m.tie.pl === null ? 'Not found' : money(m.tie.pl), m.tie.pl === null ? '' : money(m.tie.diff)]]) },
      { h: 'FX analysis', head: ['No.', 'Date', 'Entry', 'Corresponding ledger', 'Gain / (loss)', 'Status', 'Nature', 'Treatment', 'Basis / remark'], num: [4], rows: m.items.map((it, i) => [i + 1, it.fx.date, drcr(it, m.cfg), it.drivers.join('; ') || 'Not identified', money(it.amount), it.status, it.nature, treatment(it, m.cfg), it.remark || it.why]) },
      { h: 'Original double entries', head: ['Entry', 'Date', 'Ledger', 'Description', 'Debit', 'Credit', 'Source cell'], num: [4, 5], rows: entries },
      { h: 'Basis and points to confirm', head: [''], num: [], rows: m.basis.map((b) => [b]) },
    ],
  };
}
export const needsPrint = (r) => /[^\u0000-\u00ff\u2013\u2014\u2018\u2019\u201c\u201d]/.test(JSON.stringify(r).replace(/\\u[0-9a-f]{4}/g, ''));
export function buildPdf(r) {
  const fix = (s) => String(s).replace(/[\u2013\u2014]/g, '-').replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"');
  const d = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' }); d.setFont('helvetica', 'bold'); d.setFontSize(16); d.text(fix(r.title), 40, 46); d.setFont('helvetica', 'normal'); d.setFontSize(10); d.text(fix(r.sub), 40, 64); d.setFont('helvetica', 'bold'); d.text(fix(r.status), 40, 82);
  let y = 104;
  for (const s of r.sections) {
    if (y > 500) { d.addPage(); y = 46; }
    d.setFont('helvetica', 'bold'); d.setFontSize(12); d.text(s.h, 40, y);
    autoTable(d, { startY: y + 8, head: s.head.some(Boolean) ? [s.head] : undefined, body: s.rows.map((x) => x.map(fix)), margin: { left: 40, right: 40, bottom: 36 }, styles: { fontSize: 7.5, cellPadding: 3, overflow: 'linebreak' }, headStyles: { fillColor: [31, 58, 77] }, columnStyles: Object.fromEntries(s.num.map((n) => [n, { halign: 'right' }])) });
    y = d.lastAutoTable.finalY + 26;
  }
  const n = d.getNumberOfPages(); for (let i = 1; i <= n; i++) { d.setPage(i); d.setFont('helvetica', 'normal'); d.setFontSize(8); d.text(`Page ${i} of ${n}`, 802, 578, { align: 'right' }); }
  return d.output('blob');
}
