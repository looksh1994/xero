import { readFile } from './sources.js';
import { newState, addSource, setHeader, compute } from './model.js';
import { FIELDS, FIELD_LABEL } from './ledger.js';
import { CATEGORIES, NATURES, STATUSES, REV, CAP, REVIEW, EXCL } from './classify.js';
import { buildWorkbook, drcr, treatment } from './excel.js';
import { buildPdf, reportModel, needsPrint } from './pdf.js';
import { money, colLetter, cents, txt } from './util.js';
import { demoFiles } from './demo.js';

let st = newState(); let m = compute(st); let tab = 'files'; let busy = ''; let errors = []; let preview = null; let flt = { q: '', nature: '', page: 0, acct: '', jid: '' };
const $ = (s) => document.querySelector(s);
/** DOM builder. Client text always goes through textContent, never innerHTML. */
function h(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) { if (v === null || v === undefined || v === false) continue; if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else if (k === 'class') e.className = v; else if (k in e && k !== 'list') e[k] = v; else e.setAttribute(k, v); }
  kids.flat(Infinity).forEach((c) => { if (c !== null && c !== undefined && c !== false) e.append(c.nodeType ? c : String(c)); }); return e;
}
const sel = (val, opts, on, a = {}) => { const s = h('select', { onchange: (e) => on(e.target.value), ...a }, opts.map(([v, l]) => h('option', { value: v }, l))); s.value = val; return s; };
const amt = (c, on) => h(on ? 'button' : 'span', { class: `amt ${c < 0 ? 'neg' : ''} ${on ? 'link' : ''}`, onclick: on }, money(c));
const update = () => { m = compute(st); render(); };
const where = (l) => { const s = st.sources.find((x) => x.id === l.src); return `${s.file}${s.sheet === 'data' ? '' : ` / ${s.sheet}`}, cell ${colLetter(l.d ? l.dCol : l.cCol)}${l.row + 1}`; };

async function load(files) {
  errors = [];
  for (const f of files) {
    busy = `Reading ${f.name}`; render();
    try {
      const r = await readFile(f, (p) => { busy = `Reading ${f.name}: ${p}`; const b = $('#busy'); if (b) b.textContent = busy; });
      if (r.session) { if (!r.session.session || !Array.isArray(r.session.session.sources)) throw new Error('This JSON was not saved by this tool.'); st = { ...newState(), ...r.session.session }; } else if (!r.sheets.length) throw new Error('No readable content found.'); else r.sheets.forEach((s) => addSource(st, f.name, s));
    } catch (e) { errors.push(`${f.name}: ${/password/i.test(e.name + e.message) ? 'password-protected. Remove the password and load it again.' : e.message || e}`); }
  }
  busy = ''; update();
}
function save(blob, ext) {
  const n = [st.meta.client || 'FX analysis', st.meta.ya && `YA${st.meta.ya}`].filter(Boolean).join(' ').replace(/[^\w .-]+/g, '_');
  const a = h('a', { href: URL.createObjectURL(blob), download: `${n}.${ext}` }); document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}
async function exportAs(kind) {
  try {
    if (kind === 'xlsx') { busy = 'Building Excel'; render(); await new Promise((r) => setTimeout(r, 30)); save(new Blob([await buildWorkbook(m)], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), 'xlsx'); }
    if (kind === 'pdf') { const r = reportModel(m); if (needsPrint(r)) printReport(r); else save(buildPdf(r), 'pdf'); }
    if (kind === 'json') {
      const line = (l) => ({ id: l.id, date: l.date, account: l.key, description: l.desc || l.head, reference: l.ref, debit: l.d / 100, credit: l.c / 100, source: where(l) });
      save(new Blob([JSON.stringify({ tool: 'fx-tax-analyser', version: 1, exportedAt: new Date().toISOString(), meta: m.meta,
        summary: { unresolvedItems: m.summary.unresolved, unresolvedAmount: m.summary.unresolvedAmt / 100, totalFx: m.summary.total / 100, capitalGains: m.summary.capGain / 100, capitalLosses: m.summary.capLoss / 100, netTaxAdjustment: m.summary.net / 100 },
        tieOut: m.tie.rows.map((t) => ({ account: t.key || t.name, gl: t.gl / 100, pl: t.pl ? t.pl.v / 100 : null })),
        fxAnalysis: m.items.map((i) => ({ date: i.fx.date, fxAccount: i.fx.key, correspondingLedgers: i.drivers, entry: drcr(i, m.cfg), gainLoss: i.amount / 100, nature: i.nature, status: i.status, taxAdjustment: i.adjustment / 100, treatment: treatment(i, m.cfg), basis: i.why, remark: i.remark, doubleEntry: (i.jid ? m.built.byId.get(i.jid).lines : [i.fx, ...i.legs]).map(line) })),
        generalLedger: m.lines.map(line), session: st }, null, 1)], { type: 'application/json' }), 'json');
    }
  } catch (e) { errors.push(`Export failed: ${e.message}`); }
  busy = ''; render();
}
function printReport(r) {
  const p = $('#print'); p.replaceChildren(h('h1', {}, r.title), h('p', {}, r.sub), h('p', {}, h('b', {}, r.status)), ...r.sections.map((s) => h('section', {}, h('h2', {}, s.h), h('table', {}, h('thead', {}, h('tr', {}, s.head.map((x) => h('th', {}, x)))), h('tbody', {}, s.rows.map((x) => h('tr', {}, x.map((c, i) => h('td', { class: s.num.includes(i) ? 'num' : '' }, c))))))))); window.print();
}

/* ---------- trace panel: how a figure was derived ---------- */
function trace(it) {
  const ls = it.jid ? m.built.byId.get(it.jid).lines : [it.fx, ...it.legs]; const d = $('#panel');
  const ov = (patch) => { st.overrides[it.id] = { ...st.overrides[it.id], ...patch }; update(); const n = m.items.find((x) => x.id === it.id); if (n) trace(n); };
  const used = it.mode === 'legs' ? it.legs : [it.fx];
  d.replaceChildren(h('div', { class: 'panel-head' }, h('h2', {}, `FX ${it.amount >= 0 ? 'gain' : 'loss'} `, amt(it.amount)), h('button', { onclick: () => d.close(), 'aria-label': 'Close' }, 'Close')),
    h('p', { class: 'entry' }, drcr(it, m.cfg)),
    h('h3', {}, 'Original double entry'), table(['Date', 'Ledger', 'Description', '#Debit', '#Credit', 'Source'], ls.slice().sort((a, b) => (b.d - b.c) - (a.d - a.c)).map((l) => [l.date, l.key, l.desc || l.head, l.d ? money(l.d) : '', l.c ? money(l.c) : '', h('button', { class: 'link', onclick: () => { d.close(); openSource(l.src, l.row); } }, where(l))])),
    h('p', { class: 'muted' }, `Matched by: ${it.method}. ${ls.reduce((t, l) => t + l.d - l.c, 0) === 0 ? 'Debits equal credits.' : 'The full entry was not found.'}`),
    h('h3', {}, 'Calculation'), h('p', { class: 'calc' }, used.map((l, i) => `${i ? ' + ' : ''}${it.mode === 'legs' ? `${money(l.d)} Dr - ${money(l.c)} Cr` : `${money(l.c)} Cr - ${money(l.d)} Dr`}`).join(''), ` = ${money(it.amount)}`),
    h('h3', {}, 'Conclusion'),
    h('div', { class: 'grid2' }, h('label', {}, 'Nature', sel(it.nature, NATURES.map((n) => [n, n]), (v) => ov({ nature: v }))), h('label', {}, 'Status', sel(it.status, STATUSES.map((n) => [n, n]), (v) => ov({ status: v })))),
    h('label', {}, 'Remark', h('textarea', { value: it.remark, rows: 2, onchange: (e) => ov({ remark: e.target.value }) })),
    h('p', {}, h('b', {}, treatment(it, m.cfg)), `. Tax adjustment ${money(it.adjustment)}.`), h('p', { class: 'muted' }, `${it.why}. Status: ${it.statusWhy}. Proposed nature: ${it.auto}.`),
    it.overridden ? h('button', { onclick: () => { delete st.overrides[it.id]; update(); trace(m.items.find((x) => x.id === it.id)); } }, 'Restore proposed conclusion') : '');
  if (!d.open) d.showModal();
}
function openSource(id, row) { tab = 'files'; preview = { id, row }; render(); setTimeout(() => $('.hl')?.scrollIntoView({ block: 'center' }), 30); }
/** Column heading starting with # is right-aligned. */
function table(head, rows, cls = '') {
  const num = head.map((x) => typeof x === 'string' && x.startsWith('#'));
  return h('div', { class: 'scroll' }, h('table', { class: cls }, h('thead', {}, h('tr', {}, head.map((x, i) => h('th', { class: num[i] ? 'num' : '' }, num[i] ? x.slice(1) : x)))), h('tbody', {}, rows.map((r) => (r.nodeType ? r : h('tr', {}, r.map((c, i) => h('td', { class: num[i] ? 'num' : /^\d{4}-\d\d-\d\d$/.test(c) ? 'date' : '' }, c))))))));
}

/* ---------- pages ---------- */
function filesPage() {
  const drop = h('label', { class: 'drop', ondragover: (e) => { e.preventDefault(); drop.classList.add('over'); }, ondragleave: () => drop.classList.remove('over'), ondrop: (e) => { e.preventDefault(); load([...e.dataTransfer.files]); } },
    h('b', {}, 'Drop or choose the GL, P&L and balance sheet'), h('span', {}, 'Excel, CSV, PDF, scanned PDF or image. A saved JSON reopens earlier work.'), h('input', { type: 'file', id: 'file', multiple: true, accept: '.xlsx,.xls,.xlsm,.xlsb,.ods,.csv,.tsv,.txt,.pdf,.png,.jpg,.jpeg,.webp,.bmp,.json', onchange: (e) => load([...e.target.files]) }));
  const meta = (k, l, t = 'text') => h('label', {}, l, h('input', { type: t, value: st.meta[k] || '', placeholder: k === 'from' || k === 'to' ? '' : undefined, onchange: (e) => { st.meta[k] = k === 'base' ? e.target.value.trim().toUpperCase() : e.target.value; if (k === 'base') st.sources.forEach((s) => { s.base = st.meta.base; }); update(); } }));
  return [drop, h('div', { class: 'row' }, h('button', { onclick: () => { st = newState(); st.meta.client = 'Sample Trading Pte Ltd'; st.meta.ya = '2026'; demoFiles().forEach((f) => addSource(st, f.file, f)); tab = 'analysis'; update(); } }, 'Try with sample data'), st.sources.length ? h('button', { onclick: () => { if (confirm('Clear all files and conclusions?')) { st = newState(); preview = null; update(); } } }, 'Clear all') : null),
    h('h2', {}, 'Engagement'), h('div', { class: 'grid5' }, meta('client', 'Client'), meta('ya', 'Year of Assessment'), meta('from', 'Basis period from', 'date'), meta('to', 'Basis period to', 'date'), meta('base', 'Accounts currency')),
    st.sources.length ? [h('h2', {}, 'Files'), table(['File', 'Sheet / pages', 'Used as', '#Rows', '#Ledger lines', ''], st.sources.map((s) => [s.file, s.sheet + (s.ocr ? ' (scanned)' : ''), sel(s.kind, [['GL', 'General ledger / journals'], ['PL', 'Profit & loss'], ['BS', 'Balance sheet'], ['TB', 'Trial balance (reference)'], ['OTHER', 'Ignore (kept in export)']], (v) => { s.kind = v; update(); }, { 'aria-label': `Use ${s.file} as` }), s.rows.length, s.kind === 'GL' ? m.allLines.filter((l) => l.src === s.id).length : '', [h('button', { onclick: () => { preview = preview?.id === s.id ? null : { id: s.id }; render(); } }, preview?.id === s.id ? 'Hide' : 'View and map'), ' ', h('button', { onclick: () => { st.sources = st.sources.filter((x) => x !== s); update(); } }, 'Remove')]])), previewBlock()] : null];
}
function previewBlock() {
  const s = preview && st.sources.find((x) => x.id === preview.id); if (!s) return null;
  const width = Math.max(1, ...s.rows.map((r) => r.length)); const cols = [['', 'Not used'], ...Array.from({ length: width }, (_, i) => [String(i), `${colLetter(i)}${s.headerRow !== null && txt(s.rows[s.headerRow]?.[i]) ? `: ${txt(s.rows[s.headerRow][i]).slice(0, 30)}` : ''}`])];
  const start = preview.start ?? Math.max(0, (preview.row ?? 0) - 60); const conf = new Map(s.conf.map(([r, c, v]) => [`${r}:${c}`, v]));
  const edit = (r, c, v) => { const from = s.rows[r][c] ?? ''; if (txt(v) === txt(from)) return; s.edits.push({ r, c, from, to: v }); while (s.rows[r].length <= c) s.rows[r].push(''); s.rows[r][c] = v; s.conf = s.conf.filter(([a, b]) => a !== r || b !== c); update(); };
  const stm = m.statements.find((x) => x.src === s.id);
  return h('section', {}, h('h2', {}, `${s.file} / ${s.sheet}`),
    s.kind === 'GL' ? [h('p', { class: 'muted' }, 'Columns were matched automatically. Change any that are wrong.'), h('div', { class: 'grid5' }, h('label', {}, 'Heading row', h('input', { type: 'number', min: 1, value: s.headerRow === null ? '' : s.headerRow + 1, onchange: (e) => { const r = Number(e.target.value) - 1; s.headerRow = r >= 0 ? r : null; update(); } })), h('label', {}, 'Date order', sel(s.order, [['DMY', 'Day / month / year'], ['MDY', 'Month / day / year']], (v) => { s.order = v; s.orderNote = ''; update(); })), FIELDS.map((f) => h('label', {}, FIELD_LABEL[f], sel(s.map[f] === undefined ? '' : String(s.map[f]), cols, (v) => { if (v === '') delete s.map[f]; else s.map[f] = Number(v); update(); }))))] : null,
    stm ? h('label', { class: 'inline' }, 'Column for the period being analysed ', sel(String(stm.col), stm.cols.map((c) => [String(c), colLetter(c)]), (v) => { s.valueCol = Number(v); update(); })) : null,
    s.ocr ? h('p', { class: 'muted' }, 'Shaded cells were read with low confidence. Click any cell to correct it; corrections are recorded in the exports.') : null,
    h('div', { class: 'scroll tall' }, h('table', { class: 'sheet' }, h('thead', {}, h('tr', {}, h('th', {}), Array.from({ length: width }, (_, i) => h('th', {}, colLetter(i))))), h('tbody', {}, s.rows.slice(start, start + 200).map((row, i) => { const r = start + i; return h('tr', { class: r === preview.row ? 'hl' : r === s.headerRow && s.kind === 'GL' ? 'hd' : '' }, h('th', {}, r + 1), Array.from({ length: width }, (_, c) => { const v = row[c] ?? ''; return h('td', { class: `${(conf.get(`${r}:${c}`) ?? 100) < 80 ? 'low' : ''} ${cents(v) !== null ? 'num' : ''}`, contentEditable: s.ocr ? 'plaintext-only' : undefined, onblur: s.ocr ? (e) => edit(r, c, e.target.textContent) : null }, v); })); })))),
    s.rows.length > 200 ? h('div', { class: 'row' }, h('button', { disabled: start === 0, onclick: () => { preview = { ...preview, start: Math.max(0, start - 200) }; render(); } }, 'Previous rows'), h('span', {}, `Rows ${start + 1} to ${Math.min(start + 200, s.rows.length)} of ${s.rows.length}`), h('button', { disabled: start + 200 >= s.rows.length, onclick: () => { preview = { ...preview, start: start + 200 }; render(); } }, 'Next rows')) : null);
}
function settingsPage() {
  const keys = [...new Set(m.lines.map((l) => l.key))].sort(); const inFx = new Set(m.items.flatMap((i) => i.drivers)); const fxAmt = {}; m.items.forEach((i) => i.drivers.length === 1 && (fxAmt[i.drivers[0]] = (fxAmt[i.drivers[0]] || 0) + i.amount));
  const rank = (k) => (m.cfg.cat[k] === 'FX' ? 0 : inFx.has(k) ? 1 : 2); keys.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  return [h('h2', {}, 'Ledgers'), h('p', { class: 'muted' }, 'Set what each ledger represents. The nature and tax adjustment of its exchange differences follow. Ledgers involved in FX entries are listed first.'),
    keys.length ? table(['Ledger', 'Category', 'Nature', '#FX gain / (loss)', 'Set by'], keys.map((k) => [k, sel(m.cfg.cat[k], Object.entries(CATEGORIES).map(([c, v]) => [c, v[0]]), (v) => { if (v === m.guessed[k]) delete st.cat[k]; else st.cat[k] = v; update(); }, { 'aria-label': `Category for ${k}` }), m.cfg.cat[k] === 'FX' ? 'Analysed' : tag(st.natures[m.cfg.cat[k]]), fxAmt[k] ? money(fxAmt[k]) : '', st.cat[k] ? 'You' : 'Ledger name'])) : h('p', {}, 'Load a general ledger first.'),
    h('h2', {}, 'Default nature by category'), table(['Category', 'Nature', 'Basis'], Object.entries(CATEGORIES).filter(([k]) => k !== 'FX').map(([k, v]) => [v[0], sel(st.natures[k], [REV, CAP, REVIEW].map((n) => [n, n]), (x) => { st.natures[k] = x; update(); }, { 'aria-label': `Nature for ${v[0]}` }), v[2]])),
    h('h2', {}, 'Tax options'), h('div', { class: 'grid2' }, h('label', {}, 'Revenue exchange differences', sel(st.optOut ? 'y' : 'n', [['n', 'Follow the accounts (default)'], ['y', 'Opted out: taxed only when realised']], (v) => { st.optOut = v === 'y'; update(); })), st.optOut ? h('label', {}, 'Prior-year unrealised gain / (loss) now realised', h('input', { value: (st.broughtForward / 100).toFixed(2), onchange: (e) => { const c = cents(e.target.value); if (c === null) { errors = ['Enter a number for the prior-year amount.']; render(); return; } st.broughtForward = c; update(); } })) : null, h('label', {}, 'Tax rate for the indicative effect (%)', h('input', { type: 'number', min: 0, max: 100, step: 0.1, value: st.rate, onchange: (e) => { st.rate = Number(e.target.value) || 0; update(); } })))];
}
const tag = (n) => h('span', { class: `tag ${n}` }, n);
function analysisPage() {
  const list = m.items.filter((i) => (!flt.nature || i.nature === flt.nature) && (!flt.q || [i.fx.key, i.fx.desc, i.drivers.join(' '), i.fx.ref, i.remark].join(' ').toLowerCase().includes(flt.q.toLowerCase()))); const page = list.slice(0, 500);
  return [h('div', { class: 'row' }, h('input', { type: 'search', placeholder: 'Search entries', value: flt.q, onchange: (e) => { flt.q = e.target.value; render(); } }), sel(flt.nature, [['', 'All natures'], ...NATURES.map((n) => [n, n])], (v) => { flt.nature = v; render(); }, { 'aria-label': 'Filter by nature' }), h('span', {}, `${list.length} of ${m.items.length}`)),
    !m.items.length ? h('p', {}, m.lines.length ? 'No FX account was recognised. Set the category of the FX account under Ledger settings.' : 'Load a general ledger first.') : table(['Date', 'Double entry', 'Corresponding ledger', '#Gain / (loss)', 'Status', 'Nature', 'Tax treatment', '#Adjustment'], page.map((i) => [i.fx.date, [h('div', {}, drcr(i, m.cfg)), h('div', { class: 'muted' }, i.fx.desc || i.fx.head)], i.drivers.join('; ') || 'Not identified', amt(i.amount, () => trace(i)), i.status, sel(i.nature, NATURES.map((n) => [n, n]), (v) => { st.overrides[i.id] = { ...st.overrides[i.id], nature: v }; update(); }, { class: `nat ${i.nature}`, 'aria-label': 'Nature' }), treatment(i, m.cfg), money(i.adjustment)])), list.length > 500 ? h('p', {}, 'Showing the first 500. Narrow the search to see others; exports contain all.') : null];
}
function summaryPage() {
  const S = m.summary; const g = (n, s) => S.grid[`${n}|${s}`]; const go = (n) => { flt = { ...flt, nature: n, q: '' }; tab = 'analysis'; render(); };
  return [h('p', { class: `status ${S.unresolved ? 'bad' : 'ok'}` }, S.unresolved ? `Incomplete: ${S.unresolved} item(s), net ${money(S.unresolvedAmt)}, need a decision. No adjustment is included for them.` : m.items.length ? 'Every FX item has a concluded nature.' : 'No FX items analysed yet.'),
    h('h2', {}, 'FX gain / (loss) by nature'), table(['Nature', ...STATUSES.map((s) => `#${s}`), '#Total'], [[REV, 'Revenue (trade)'], [CAP, 'Capital'], [REVIEW, 'Needs review']].map(([n, l]) => [l, ...STATUSES.map((s) => money(g(n, s).gain + g(n, s).loss)), amt(STATUSES.reduce((t, s) => t + g(n, s).gain + g(n, s).loss, 0), () => go(n))]).concat([['Total', ...STATUSES.map((s) => money([REV, CAP, REVIEW].reduce((t, n) => t + g(n, s).gain + g(n, s).loss, 0))), money(S.total)]]), 'total'),
    h('h2', {}, 'Tax computation adjustment'), table(['', '#Amount'], [['Less: capital exchange gains (not taxable)', amt(S.capGain, () => go(CAP))], ['Add: capital exchange losses (not deductible)', amt(S.capLoss, () => go(CAP))], ...(st.optOut ? [['Unrealised revenue differences (opted out)', amt(S.opt, () => go(REV))], ['Prior-year unrealised now realised', money(S.bf)]] : []), ['Net adjustment to accounting profit', money(S.net)]], 'total'), h('p', { class: 'muted' }, `Indicative tax effect at ${st.rate}%: ${money(Math.round(S.net * st.rate / 100))}.`),
    h('h2', {}, 'FX per ledger compared with the P&L'), table(['FX account', '#Per GL', '#Per P&L', '#Difference', ''], m.tie.rows.map((t) => [t.key || `${t.name} (P&L caption only)`, amt(t.gl, t.key ? () => { flt = { ...flt, acct: t.key, q: '', page: 0, jid: '' }; tab = 'gl'; render(); } : null), t.pl ? amt(t.pl.v, () => openSource(t.item.src, t.item.row)) : 'Not found', money(t.gl - (t.pl ? t.pl.v : 0)), t.pl ? h('button', { onclick: () => { const k = `${t.item.src}:${t.item.row}`; st.flips[k] = !st.flips[k]; update(); } }, 'Reverse P&L sign') : '']).concat([['Total', money(m.tie.gl), m.tie.pl === null ? 'Not found' : money(m.tie.pl), m.tie.pl === null ? '' : money(m.tie.diff), '']]), 'total'),
    h('h2', {}, 'Basis and points to confirm'), h('ul', {}, m.basis.map((b) => h('li', {}, b)))];
}
function glPage() {
  const keys = [...new Set(m.lines.map((l) => l.key))].sort(); const list = m.lines.filter((l) => (!flt.acct || l.key === flt.acct) && (!flt.q || [l.key, l.desc, l.ref, l.contact, l.journal].join(' ').toLowerCase().includes(flt.q.toLowerCase()))); const P = 300; const pg = list.slice(flt.page * P, (flt.page + 1) * P); const d = list.reduce((t, l) => t + l.d, 0); const c = list.reduce((t, l) => t + l.c, 0);
  return [h('div', { class: 'row' }, h('input', { type: 'search', placeholder: 'Search the ledger', value: flt.q, onchange: (e) => { flt.q = e.target.value; flt.page = 0; render(); } }), sel(flt.acct, [['', 'All ledgers'], ...keys.map((k) => [k, k])], (v) => { flt.acct = v; flt.page = 0; render(); }, { 'aria-label': 'Ledger' }), h('span', {}, `${list.length} lines. Dr ${money(d)}, Cr ${money(c)}, net ${money(d - c)}`)),
    table(['Date', 'Ledger', 'Journal', 'Type', 'Reference', 'Description', '#Debit', '#Credit', 'Entry', 'Source'], pg.map((l) => [l.date, l.key, l.journal, l.type, l.ref, l.desc || l.head, l.d ? money(l.d) : '', l.c ? money(l.c) : '', l.jid || 'Unmatched', h('button', { class: 'link', onclick: () => openSource(l.src, l.row) }, where(l))])),
    list.length > P ? h('div', { class: 'row' }, h('button', { disabled: !flt.page, onclick: () => { flt.page--; render(); } }, 'Previous'), `Page ${flt.page + 1} of ${Math.ceil(list.length / P)}`, h('button', { disabled: (flt.page + 1) * P >= list.length, onclick: () => { flt.page++; render(); } }, 'Next')) : null,
    m.skipped.length ? [h('h2', {}, 'Rows that could not be used'), table(['Source', 'Reason', '#Dr - Cr', 'Row'], m.skipped.slice(0, 200).map((s) => [h('button', { class: 'link', onclick: () => openSource(s.src, s.row) }, `${st.sources.find((x) => x.id === s.src).file}, row ${s.row + 1}`), s.reason, money(s.net), s.text]))] : null];
}
function render() {
  const pages = { files: ['Files', filesPage], settings: ['Ledger settings', settingsPage], analysis: ['FX analysis', analysisPage], summary: ['Tax summary', summaryPage], gl: ['Original GL', glPage] }; const y = scrollY;
  $('#app').replaceChildren(h('header', {}, h('div', {}, h('h1', {}, 'FX tax analyser'), h('p', {}, 'Files are processed on this computer and are not uploaded.')), h('div', { class: 'row' }, ['xlsx', 'pdf', 'json'].map((k) => h('button', { class: k === 'xlsx' ? 'primary' : '', disabled: !st.sources.length || Boolean(busy), onclick: () => exportAs(k) }, { xlsx: 'Export Excel', pdf: 'Export PDF', json: 'Save JSON' }[k])))),
    h('nav', {}, Object.entries(pages).map(([k, [l]]) => h('button', { class: k === tab ? 'on' : '', 'aria-current': k === tab ? 'page' : null, onclick: () => { tab = k; render(); scrollTo(0, 0); } }, l, k === 'analysis' && m.summary.unresolved ? h('span', { class: 'count' }, m.summary.unresolved) : null))),
    h('main', {}, busy ? h('p', { class: 'status', id: 'busy', role: 'status' }, busy) : null, errors.map((e) => h('p', { class: 'status bad', role: 'alert' }, e)), m.warnings.length ? h('details', { class: 'warn', open: m.warnings.length < 4 }, h('summary', {}, `${m.warnings.length} point(s) to check`), h('ul', {}, m.warnings.map((w) => h('li', {}, w)))) : null, pages[tab][1]()));
  scrollTo(0, y);
}
$('#panel').addEventListener('click', (e) => { if (e.target === $('#panel')) $('#panel').close(); });
render();
globalThis.__fx = { get m() { return m; }, get st() { return st; } };
