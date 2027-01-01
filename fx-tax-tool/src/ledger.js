/*
 * Turns raw client sheets into one normalised ledger.
 * Every ledger line keeps src + row + col of the cells it came from, so that
 * each later figure can be traced (and formula-linked) to the original file.
 */
import { txt, norm, cents, isoDate, sum } from './util.js';

const FIELD_NAMES = {
  date: ['date', 'txn date', 'transaction date', 'trans date', 'posting date', 'doc date', 'document date', 'gl date', 'journal date', 'value date'],
  account: ['account', 'account name', 'gl account', 'ledger', 'ledger account', 'account description', 'g l account', 'distribution account', 'nominal account', 'acc name', 'gl account name', 'account title'],
  code: ['account code', 'acc code', 'account no', 'account number', 'acc no', 'a c no', 'a c code', 'gl code', 'nominal code', 'code', 'gl account no', 'account id'],
  journal: ['journal no', 'journal number', 'journal', 'journal id', 'jnl no', 'je no', 'trans no', 'trans', 'transaction no', 'transaction id', 'txn no', 'voucher no', 'voucher', 'entry no', 'batch no', 'id', 'document no', 'doc no', 'doc number', 'document number'],
  ref: ['reference', 'ref', 'ref no', 'reference no', 'num', 'no', 'cheque no', 'invoice no', 'invoice number'],
  type: ['source', 'type', 'transaction type', 'txn type', 'doc type', 'source type', 'jnl type', 'journal type', 'src'],
  desc: ['description', 'memo', 'memo description', 'narration', 'particulars', 'details', 'remarks', 'text', 'line description', 'transaction description'],
  contact: ['contact', 'name', 'contact name', 'customer', 'supplier', 'vendor', 'customer vendor', 'business partner'],
  split: ['split', 'split account', 'contra', 'contra account', 'against', 'offset account', 'related account'],
  debit: ['debit', 'dr', 'debit amount', 'debits', 'local debit', 'base debit', 'debit local', 'debit base'],
  credit: ['credit', 'cr', 'credit amount', 'credits', 'local credit', 'base credit', 'credit local', 'credit base'],
  amount: ['amount', 'net amount', 'net', 'local amount', 'base amount', 'amount local', 'net movement', 'amount lc'],
  balance: ['balance', 'running balance', 'closing balance', 'cumulative balance'],
  currency: ['currency', 'curr', 'ccy', 'currency code', 'cur'],
  famount: ['foreign amount', 'fc amount', 'source amount', 'original amount', 'amount fc', 'foreign currency amount', 'transaction amount', 'amount in foreign currency'],
  rate: ['exchange rate', 'rate', 'fx rate', 'ex rate', 'exch rate'],
};
export const FIELDS = Object.keys(FIELD_NAMES);
export const FIELD_LABEL = { date: 'Date', account: 'Account name', code: 'Account code', journal: 'Journal / voucher no.', ref: 'Reference', type: 'Source / type', desc: 'Description', contact: 'Contact', split: 'Split / contra account', debit: 'Debit (base currency)', credit: 'Credit (base currency)', amount: 'Signed amount (debit +)', balance: 'Running balance', currency: 'Currency', famount: 'Foreign amount', rate: 'Exchange rate' };

/** Match one header row to fields. Base-currency columns win over foreign ones. */
function mapRow(row, base) {
  const map = {}; const weight = {};
  row.forEach((cell, c) => {
    const raw = txt(cell); if (!raw || raw.length > 40) return;
    const par = /\(([^)]*)\)/.exec(raw);
    const inBase = new RegExp(`\\b${base}\\b|s\\$`, 'i').test(raw);
    const other = /\b(usd|eur|gbp|jpy|aud|hkd|cny|rmb|myr|idr|thb|inr|sgd|foreign|source|fc)\b/i.test(raw) && !inBase;
    const keys = [norm(raw), norm(raw.replace(/\([^)]*\)/g, '')), norm(raw.replace(new RegExp(`\\b${base}\\b|s?\\$`, 'ig'), ''))];
    for (const f of FIELDS) {
      const hit = keys.some((k) => k && FIELD_NAMES[f].includes(k));
      if (!hit) continue;
      if (other && ['debit', 'credit', 'amount', 'balance'].includes(f)) continue;
      const w = inBase ? 3 : par ? 1 : 2;
      if (map[f] === undefined || w > weight[f]) { map[f] = c; weight[f] = w; }
      break;
    }
  });
  return map;
}
const usable = (m) => m.date !== undefined && (m.amount !== undefined || (m.debit !== undefined && m.credit !== undefined));

/** Find the ledger header in a sheet, if it has one. */
export function findHeader(rows, base = 'SGD') {
  for (let r = 0; r < Math.min(rows.length, 40); r++) {
    const map = mapRow(rows[r] || [], base);
    // A journal report may have Account/Debit/Credit with the date on a heading row.
    if (usable(map) || (map.account !== undefined && map.debit !== undefined && map.credit !== undefined && /journal/i.test(rows.slice(0, r + 1).flat().map(txt).join(' ')))) {
      if (map.debit !== undefined && map.credit !== undefined) delete map.amount;
      return { headerRow: r, map };
    }
  }
  return null;
}

/** GL | PL | BS | TB | OTHER */
export function detectKind(rows, hint = '', base = 'SGD') {
  const head = rows.slice(0, 14).flat().map(txt).join(' | ').toLowerCase();
  const h = ` ${hint.toLowerCase().replace(/[_.]/g, ' ')} `;
  const title = (s) => {
    if (/trial balance|\btb\b/.test(s)) return 'TB';
    if (/balance sheet|financial position|\bbs\b/.test(s)) return 'BS';
    if (/profit\s*(and|&|or)\s*loss|income statement|comprehensive income|\bp\s*(&|n|and)\s*l\b|\bpl\b/.test(s)) return 'PL';
    return '';
  };
  if (findHeader(rows, base)) return 'GL';
  return title(head) || title(h) || (/general ledger|\bgl\b|journal/.test(head + h) ? 'GL' : 'OTHER');
}

/** Decide day/month order from the data. ambiguous = no date proves the order. */
export function dateOrder(rows, col) {
  let dmy = 0; let mdy = 0; let any = 0;
  for (const row of rows) for (const v of col === undefined ? row : [row[col]]) {
    const m = /^(\d{1,2})[-/.](\d{1,2})[-/.]\d{2,4}$/.exec(txt(v)); if (!m) continue;
    any++; if (+m[1] > 12) dmy++; else if (+m[2] > 12) mdy++;
  }
  return { order: mdy > dmy ? 'MDY' : 'DMY', ambiguous: any > 0 && dmy + mdy === 0, mixed: dmy > 0 && mdy > 0 };
}

const SKIP = /^(opening balance|balance b\/?[fd]|brought forward|balance brought|beginning balance|closing balance|balance c\/?[fd]|carried forward|balance carried|ending balance)/i;
const TOTAL = /^(sub ?-?total|total|grand total|net movement|net change)\b/i;
const CODE = /^([A-Z]{0,4}\d[\w./-]*)\s*(?:[-–:·]\s*|\s+)(\D.*)$/;
export function splitAccount(s) {
  const t = txt(s).replace(/^account\s*(?:no\.?|code|name)?\s*:\s*/i, '');
  const m = CODE.exec(t); if (m) return { code: m[1], name: txt(m[2]) };
  const e = /^(.*\D)\s*\(([A-Z]{0,4}\d[\w.-]*)\)$/.exec(t); // Xero: "Trade debtors (610)"
  return e ? { code: e[2], name: txt(e[1]) } : { code: '', name: t };
}
export const accountKey = (code, name) => (code ? `${code} ${name}` : name).trim();

/**
 * Read one GL sheet. Handles:
 *  - flat ledgers (account on every line, or on the first line of a block);
 *  - sectioned ledgers (account heading, lines, total) as Xero and QuickBooks export;
 *  - journal reports (journal heading, then account / debit / credit).
 * Rows holding an amount that cannot be used are returned in `skipped`, never dropped silently.
 */
export function readGL(src) {
  const { rows } = src; const { headerRow, map, order } = src;
  const out = { lines: [], skipped: [], controls: [], opening: {} };
  if (!map || headerRow === undefined || headerRow === null) return out;
  const get = (row, f) => (map[f] === undefined ? '' : row[map[f]]);
  const hasAcct = map.account !== undefined || map.code !== undefined;
  let acct = null; let carry = {}; let tot = {};
  const nums = (row) => {
    if (map.debit !== undefined) { const d = cents(get(row, 'debit')); const c = cents(get(row, 'credit')); return { d, c, has: d !== null || c !== null }; }
    const a = cents(get(row, 'amount')); return { d: a !== null && a >= 0 ? a : null, c: a !== null && a < 0 ? -a : null, has: a !== null };
  };
  for (let r = headerRow + 1; r < rows.length; r++) {
    const row = rows[r] || []; const filled = row.map((v, c) => [txt(v), c]).filter(([v]) => v);
    if (!filled.length) { if (hasAcct) carry = {}; continue; }
    const again = mapRow(row, src.base || 'SGD'); // repeated header on each printed page
    if (again.date === map.date && again.debit === map.debit && again.amount === map.amount && Object.keys(again).length >= 3) continue;
    const n = nums(row); const first = filled[0][0];
    const textCells = filled.filter(([v]) => cents(v) === null && !isoDate(v, order));
    const lead = textCells.length ? textCells[0][0] : '';
    const date = isoDate(get(row, 'date'), order);
    const label = textCells.map(([v]) => v).find((v) => SKIP.test(v));
    if (label) {
      if (/^(opening|balance b|brought|balance brought|beginning)/i.test(label) && (acct || hasAcct)) {
        const key = hasAcct && (txt(get(row, 'account')) || txt(get(row, 'code'))) && !SKIP.test(txt(get(row, 'account'))) ? acctOf(row).key : acct && acct.key;
        const bal = cents(get(row, 'balance'));
        const o = n.has && ((n.d || 0) !== 0 || (n.c || 0) !== 0) ? (n.d || 0) - (n.c || 0) : bal;
        if (key && o !== null) out.opening[key] = (out.opening[key] || 0) + o;
      }
      continue;
    }
    if (TOTAL.test(lead) && !date) {
      if (n.has && acct && !hasAcct && /^total/i.test(lead)) {
        const t = tot[acct.key] || { d: 0, c: 0 };
        if (map.debit !== undefined) out.controls.push({ src: src.id, row: r, account: acct.key, expD: n.d || 0, expC: n.c || 0, d: t.d, c: t.c, ok: (t.d === (n.d || 0) && t.c === (n.c || 0)) || t.d - t.c === (n.d || 0) - (n.c || 0) });
        else { const e = (n.d || 0) - (n.c || 0); out.controls.push({ src: src.id, row: r, account: acct.key, expD: Math.max(e, 0), expC: Math.max(-e, 0), d: t.d, c: t.c, ok: e === t.d - t.c }); }
      }
      carry = {}; continue;
    }
    function acctOf(rw) {
      const code = txt(get(rw, 'code')); const nm = txt(get(rw, 'account'));
      const s = splitAccount(nm || code); const a = { code: code && nm ? code : s.code, name: s.name || code };
      a.key = accountKey(a.code, a.name); return a;
    }
    if (!n.has) {
      // Heading row. In a sectioned ledger it names the account; in a journal report it names the journal.
      const joined = textCells.map(([v]) => v).join(' ');
      const jm = /\b(?:journal|jnl|id|entry|voucher)\s*(?:no\.?|id|#|:)?\s*[:#]?\s*([A-Z]{0,4}-?\d[\w-]*)/i.exec(filled.map(([v]) => v).join(' '));
      const dm = filled.map(([v]) => isoDate(v, order)).find(Boolean) || [...joined.matchAll(/(?=\b(\d{1,2}[ /-](?:[A-Za-z]{3,9}|\d{1,2})[ /-]\d{2,4})\b)/g)].map((x) => isoDate(x[1], order)).find(Boolean) || '';
      if (hasAcct && (dm || jm) && !(txt(get(row, 'account')) && date)) { carry = { date: dm || carry.date || '', journal: jm ? jm[1] : '', desc: joined, head: true }; continue; }
      if (!hasAcct && !date && textCells.length <= 3 && !/^(page|printed|for the|as at|period|from|user|report)\b/i.test(first)) {
        const hasCode = filled.length >= 2 && cents(filled[0][0]) !== null && filled[0][0].length <= 10;
        const a = hasCode ? { code: filled[0][0], name: textCells[0] ? textCells[0][0] : '' } : splitAccount(textCells.map(([v]) => v).join(' '));
        const bal = cents(get(row, 'balance'));
        if (a.name) { acct = { ...a, key: accountKey(a.code, a.name) }; if (bal !== null && map.balance !== undefined && bal) out.opening[acct.key] = bal; }
      }
      if (date && hasAcct) carry = { date, journal: txt(get(row, 'journal')), ref: txt(get(row, 'ref')), type: txt(get(row, 'type')), desc: txt(get(row, 'desc')) };
      continue;
    }
    if ((n.d || 0) === 0 && (n.c || 0) === 0) continue;
    let a = acct;
    if (hasAcct && (txt(get(row, 'account')) || txt(get(row, 'code')))) a = acctOf(row);
    else if (hasAcct && src.fillAccount === false) a = null;
    const useDate = date || (hasAcct && !txt(get(row, 'date')) ? carry.date : '') || '';
    const noText = !lead && hasAcct; // bare amounts under a journal are its totals
    if (!a || !useDate || noText) {
      if (!noText && !/^(page|printed)/i.test(first)) out.skipped.push({ src: src.id, row: r, reason: !useDate ? 'No readable date' : 'No account found', text: filled.map(([v]) => v).join(' | ').slice(0, 200), net: (n.d || 0) - (n.c || 0) });
      continue;
    }
    if (hasAcct) acct = a;
    // Journal exports print date / number once per entry; inherit only when this row has no date of its own.
    const pick = (f) => txt(get(row, f)) || (!date && carry[f]) || '';
    const line = {
      id: `${src.id}:${r}`, src: src.id, row: r, date: useDate, code: a.code, account: a.name, key: a.key,
      journal: pick('journal'), ref: pick('ref'), type: pick('type'), desc: txt(get(row, 'desc')) || (carry.desc && !carry.head ? carry.desc : ''), head: carry.head ? carry.desc : '',
      contact: txt(get(row, 'contact')), split: txt(get(row, 'split')), d: n.d || 0, c: n.c || 0,
      currency: txt(get(row, 'currency')), famount: txt(get(row, 'famount')), rate: txt(get(row, 'rate')),
      dCol: map.debit ?? map.amount, cCol: map.credit ?? map.amount, signed: map.debit === undefined,
    };
    if (hasAcct && !carry.head) carry = { date: useDate, journal: line.journal, ref: line.ref, type: line.type, desc: '' };
    const t = (tot[a.key] = tot[a.key] || { d: 0, c: 0 }); t.d += line.d; t.c += line.c;
    out.lines.push(line);
  }
  return out;
}

/** Read a P&L or balance sheet: label, amounts per column, section and the chosen period column. */
export function readStatement(src) {
  const out = []; let section = '';
  const counts = {};
  src.rows.forEach((row, r) => {
    const labelCells = row.map((v, c) => [txt(v), c]).filter(([v]) => v && cents(v) === null);
    if (!labelCells.length) return;
    const nums = row.map((v, c) => [cents(v), c]).filter(([v, c]) => v !== null && c > labelCells[0][1]);
    const codeCell = row.map((v, c) => [txt(v), c]).find(([v, c]) => v && c < labelCells[0][1]);
    const label = labelCells[0][0];
    if (!nums.length) { if (label.length < 60) section = label; return; }
    nums.forEach(([, c]) => { counts[c] = (counts[c] || 0) + 1; });
    const s = splitAccount(label);
    out.push({ row: r, label, name: s.name, code: codeCell ? codeCell[0] : s.code, section, nums, total: TOTAL.test(label) || /^(gross|net|operating) (profit|loss|income|assets)|profit before|loss before/i.test(label) });
  });
  const cols = Object.keys(counts).map(Number).sort((a, b) => a - b);
  // First well-populated numeric column is the current period unless the user picks another.
  const max = Math.max(0, ...Object.values(counts));
  const col = src.valueCol ?? cols.find((c) => counts[c] >= Math.max(1, max * 0.5) && !/note/i.test(src.rows.slice(0, 15).map((x) => txt(x[c])).join(' ')));
  return { items: out.map((i) => ({ ...i, value: (i.nums.find(([, c]) => c === col) || [null])[0], col })).filter((i) => i.value !== null), col, cols };
}

/** Likely double-loading, e.g. a GL and a journal report for the same period. */
export function duplicateLines(lines) {
  const seen = new Map(); let n = 0;
  for (const l of lines) {
    const k = [l.date, norm(l.account), l.d, l.c].join('|');
    const s = seen.get(k); if (s && s !== l.src) n++; else if (!s) seen.set(k, l.src);
  }
  return n;
}

/**
 * Rebuild double entries. Tries the strongest evidence first and records which
 * method worked. A group only counts when debits equal credits.
 */
export function buildJournals(lines) {
  const journals = []; const open = new Set(lines);
  const METHODS = [
    ['Journal / voucher no.', 'High', (l) => l.journal && `${l.journal}|${l.date}`],
    ['Reference, date and type', 'High', (l) => l.ref && `${l.date}|${norm(l.ref)}|${norm(l.type)}`],
    ['Reference and date', 'High', (l) => l.ref && `${l.date}|${norm(l.ref)}`],
    ['Description, date and type', 'Medium', (l) => l.desc && `${l.date}|${norm(l.desc)}|${norm(l.type)}`],
    ['Contact, date and type', 'Medium', (l) => l.contact && `${l.date}|${norm(l.contact)}|${norm(l.type)}`],
    ['Type and date', 'Medium', (l) => l.type && `${l.date}|${norm(l.type)}`],
    ['Same date', 'Low', (l) => l.date],
  ];
  const add = (ls, method, strength) => {
    const j = { id: `J${journals.length + 1}`, date: ls[0].date, method, strength, lines: ls };
    ls.forEach((l) => { l.jid = j.id; open.delete(l); }); journals.push(j);
  };
  METHODS.forEach(([name, strength, key], mi) => {
    const g = new Map();
    for (const l of open) { const k = key(l); if (k) { if (!g.has(k)) g.set(k, []); g.get(k).push(l); } }
    for (const ls of g.values()) {
      if (ls.length < 2 || sum(ls, (l) => l.d - l.c) !== 0) continue;
      if (mi === METHODS.length - 1 && ls.length > 6) continue; // a whole day's postings is not evidence of one entry
      add(ls, name, strength);
    }
  });
  return { journals, open, byId: new Map(journals.map((j) => [j.id, j])) };
}

/** For an FX line with no balanced group: a unique set of 1-2 same-date lines that offsets it. */
export function findOffset(line, open) {
  const want = -(line.d - line.c); const pool = [...open].filter((l) => l !== line && l.date === line.date).slice(0, 200);
  const hits = [];
  pool.forEach((a, i) => {
    const av = a.d - a.c; if (av === want) hits.push([a]);
    else for (let k = i + 1; k < pool.length && hits.length < 3; k++) if (av + pool[k].d - pool[k].c === want) hits.push([a, pool[k]]);
  });
  const single = hits.filter((h) => h.length === 1);
  const best = single.length ? single : hits;
  return { legs: best.length === 1 ? best[0] : null, ambiguous: best.length > 1 };
}
