/*
 * Classification: ledger category -> tax nature, realised / unrealised, and the
 * split of a revaluation entry across its corresponding ledgers.
 * Signs: FX amounts are gain-positive (credit less debit on the FX account).
 */
import { norm, sum, isMonthEnd, money } from './util.js';
import { buildJournals, findOffset } from './ledger.js';

export const REV = 'Revenue'; export const CAP = 'Capital'; export const REVIEW = 'Review'; export const EXCL = 'Exclude';
export const NATURES = [REV, CAP, REVIEW, EXCL];
export const REAL = 'Realised'; export const UNREAL = 'Unrealised'; export const UNK = 'Undetermined';
export const STATUSES = [REAL, UNREAL, UNK];

/** label, default nature, explanation printed in the schedule. Defaults are editable on the Ledger settings page. */
export const CATEGORIES = {
  FX: ['FX gain / loss account', EXCL, 'Foreign exchange account being analysed'],
  BANK: ['Bank / cash (not designated)', CAP, 'Foreign currency cash balance, held on capital account unless the bank account is designated'],
  BANK_DES: ['Bank - designated account', REV, 'Designated bank account used for trade receipts and revenue payments'],
  AR: ['Trade receivable', REV, 'Arises from trade receipts, which are on revenue account'],
  AP: ['Trade payable', REV, 'Arises from trade purchases / revenue expenses, which are on revenue account'],
  IC_T: ['Intercompany / related - trade', REV, 'Related-party trading balance, on revenue account'],
  IC_N: ['Intercompany / related - non-trade', CAP, 'Related-party funding balance, on capital account'],
  IC_U: ['Intercompany / related - not labelled', REVIEW, 'Ledger does not show whether the balance is trade or non-trade'],
  LOAN: ['Loan / borrowing / lease', CAP, 'Borrowing or funding, on capital account'],
  FA: ['Fixed asset / capex', CAP, 'Relates to acquisition of capital assets'],
  INV: ['Investment', CAP, 'Relates to an investment, treated as on capital account'],
  ACC: ['Accrual / deferred income / prepayment', REV, 'Accrual of trading income or revenue expenses'],
  STK: ['Inventory', REV, 'Trading stock, on revenue account'],
  PNL: ['Income / expense account', REV, 'Trading income or expense'],
  OTH: ['Other balance (unclassified)', REVIEW, 'Underlying transaction is not clear from the ledger name'],
  TAX: ['Tax / GST', REVIEW, 'Statutory balance; nature follows the underlying transaction'],
  EQ: ['Equity / reserves', REVIEW, 'Equity movement or closing entry; confirm it is an exchange difference'],
};

const FXRE = /(foreign exchange|foreign currency|exchange|forex|\bfx\b|currency|\bexch\b|\bfcy\b|translation).*(gain|loss|diff|reval|varianc|adjust|movement|translation)|(gain|loss|diff\w*|reval\w*|varianc\w*)\b.*(exchange|forex|\bfx\b|currency|\bexch\b|translation)|(un)?reali[sz]ed.*(exchange|currency|\bfx\b|forex)|bank revaluation|^(forex|fx|foreign exchange|foreign currency exchange)$/i;
export const isFxName = (n) => FXRE.test(n) && !/reserve|equity|comprehensive|\boci\b|stock exchange|bank (charge|fee)|commission/i.test(n);

/** Category from the ledger name. Non-trade is tested before trade because it contains that word. */
export function guessCategory(name, stmt = '') {
  const n = ` ${norm(name)} `; const t = (re) => re.test(n);
  if (stmt !== 'BS' && isFxName(name)) return 'FX';
  if (stmt === 'PL') return 'PNL';
  const nonTrade = t(/ non ?trade | nontrade | nt /); const trade = !nonTrade && t(/ trade | trading /);
  if (t(/ gst | income tax | tax payable | withholding tax | vat /)) return 'TAX';
  const related = !t(/ customers? | suppliers? | vendors? /) && t(/ inter ?co(mpany)? | intra ?group | related (part|compan|corp)| holding (co|compan|corp)| ultimate | subsidiar| associate[sd]? (co|compan|corp)| affiliate| director| shareholder| (due|owing|owed) (to|from|by) | amount (due|owing)| fellow | joint venture /);
  const expense = t(/ expenses? | charges? | fees? | interest (expense|income|paid|received) | repairs? | maintenance | rental | depreciation | commission | insurance | written off | bad debt| allowance | impairment /);
  if (related) return nonTrade ? 'IC_N' : trade ? 'IC_T' : t(/ loan | advance| funding /) ? 'IC_N' : 'IC_U';
  if (!expense && t(/ loan| borrowing| mortgage | overdraft | hire purchase | lease liabilit| finance lease | convertible | bonds? payable | notes? payable | term facility | trust receipt /)) return 'LOAN';
  if (!expense && t(/ bank | cash | dbs | posb | ocbc | uob | hsbc | citi(bank)? | standard chartered | scb | maybank | cimb | wise | paypal | stripe | aspire | airwallex | current a c | current account | savings | fixed deposit| time deposit/) && !t(/ cash flow hedge| cash sales /)) return 'BANK';
  if (t(/ (fixed asset|capital|capex|property|plant|equipment|asset) (creditor|payable)s? /)) return 'FA';
  if (nonTrade) return 'OTH';
  if (t(/ (other|sundry) (receivable|debtor|payable|creditor)s? /)) return 'OTH';
  if (t(/ receivables? | debtors? /)) return 'AR';
  if (t(/ payables? | creditors? /) && !t(/ (salary|salaries|cpf|dividend) /)) return 'AP';
  if (t(/ dividend| share capital | retained | reserve| equity | accumulated (profit|loss)| opening balance /)) return 'EQ';
  if (!expense && t(/ property | plant | equipment | machinery | motor vehicle| vehicles | renovation | furniture | fixed assets? | capital work | construction in progress | computers? /)) return 'FA';
  if (!expense && t(/ investments? | quoted shares | unquoted | financial assets? /)) return 'INV';
  if (t(/ accru| deferred (income|revenue)| prepa(id|yment)| advance (from|payment)| contract liabilit| contract asset| unbilled| customer deposit/)) return 'ACC';
  if (t(/ inventor| stocks? | goods in transit | work in progress /)) return 'STK';
  if (expense || t(/ sales | revenue | income | purchases | cost of | wages | salar| travel| marketing | professional | subscription| utilities /)) return 'PNL';
  return 'OTH';
}

const UNRE = /unreali[sz]ed|\bu\/?r\b.*(gain|loss|exch|fx)|revaluat|\breval\b|re-?translat|retranslation|translation (diff|adj)|(month|year|period)[- ]?end (fx|exch|rate|currency)|closing rate/i;
const RERE = /\breali[sz]ed|settle|payment|receipt|\bpaid\b|\breceived\b|remittance|collection|conversion|convert|fx deal|transfer/i;

/**
 * @param lines   every normalised ledger line in the period
 * @param cfg     { cat: {accountKey: CATEGORY}, natures: {CATEGORY: nature}, overrides: {itemId: {...}}, optOut }
 */
export function analyse(lines, cfg, prebuilt) {
  const built = prebuilt || buildJournals(lines);
  const natureOf = (key) => cfg.natures[cfg.cat[key]] || REVIEW;
  const isFx = (l) => cfg.cat[l.key] === 'FX';
  const items = []; const done = new Set();

  const emit = (fx, legs, drivers, amount, mode, info) => {
    // A swing between accounts inside one entry can produce several parts; the id keeps overrides stable.
    const id = `${fx.id}#${mode === 'legs' ? drivers[0] : ''}`;
    const ov = cfg.overrides[id] || {};
    const natures = [...new Set(drivers.map(natureOf))];
    let auto = natures.length === 1 ? natures[0] : REVIEW;
    // Conversion between own bank accounts: capital by default, even when only one side is designated.
    const ownBanks = drivers.length > 1 && drivers.every((k) => /^BANK/.test(cfg.cat[k]));
    const mixedBanks = ownBanks && natures.length > 1 && !natures.includes(REVIEW);
    if (mixedBanks) auto = CAP;
    const why = [];
    if (!drivers.length) why.push(info.noDriver || 'No corresponding ledger could be identified');
    else {
      why.push(drivers.map((k) => `${k}: ${CATEGORIES[cfg.cat[k]][2]}`).join('; '));
      if (mixedBanks) why.push('Conversion between own bank accounts, only some designated: capital by default');
      else if (natures.length > 1) why.push('Corresponding ledgers have different natures, so this needs a decision');
      if (info.note) why.push(info.note);
    }
    const nature = ov.nature || auto; const status = ov.status || info.status;
    const excludedFromTax = nature === CAP || (nature === REV && cfg.optOut && status === UNREAL);
    const undecided = nature === REVIEW || (nature === REV && cfg.optOut && status === UNK);
    items.push({
      id, fx, jid: info.jid || '', ownBanks, legs, drivers, amount, mode, auto, autoStatus: info.status, statusWhy: info.statusWhy,
      nature, status, remark: ov.remark || '', overridden: Boolean(ov.nature || ov.status), why: why.join('. '),
      confidence: ov.nature ? 'User' : auto === REVIEW ? 'Low' : info.strength || 'Low', method: info.method, undecided,
      adjustment: undecided || nature === EXCL ? 0 : excludedFromTax ? -amount || 0 : 0,
    });
  };

  const statusOf = (fxl, legs) => {
    const acc = fxl.account; const text = [fxl.desc, fxl.ref, fxl.type, fxl.head].join(' ');
    if (UNRE.test(acc) && !/bank revaluation/i.test(acc)) return [UNREAL, `Account name: ${acc}`];
    if (/\breali[sz]ed/i.test(acc)) return [REAL, `Account name: ${acc}`];
    if (UNRE.test(text) || UNRE.test(acc)) return [UNREAL, 'Ledger text indicates revaluation'];
    const bank = legs.some((l) => /^BANK/.test(cfg.cat[l.key])); const other = legs.some((l) => !/^BANK|^PNL$|^FX$/.test(cfg.cat[l.key]));
    const big = Math.max(0, ...legs.map((l) => Math.abs(l.d - l.c))); const fxAmt = Math.abs(fxl.d - fxl.c);
    const manyBank = new Set(legs.filter((l) => /^BANK/.test(cfg.cat[l.key])).map((l) => l.key)).size > 1;
    if (legs.length && ((bank && other) || manyBank) && big > fxAmt * 4) return [REAL, 'Entry settles a balance through bank'];
    if (RERE.test(text)) return [REAL, 'Ledger text indicates settlement'];
    if (legs.length && isMonthEnd(fxl.date) && !((bank && other) || manyBank)) return [UNREAL, 'Month-end entry with no cash settlement (inferred)'];
    return [UNK, 'Ledger does not show whether the difference was settled'];
  };

  for (const fxl of lines) {
    if (!isFx(fxl) || done.has(fxl)) continue;
    const amt = fxl.c - fxl.d; const j = fxl.jid && built.byId.get(fxl.jid);
    let legs; let info; let fxs = [fxl];
    if (j) {
      fxs = j.lines.filter((l) => isFx(l)); legs = j.lines.filter((l) => !isFx(l));
      info = { jid: j.id, method: j.method, strength: j.strength };
    } else {
      const o = findOffset(fxl, built.open);
      if (o.legs && !o.legs.some(isFx)) { legs = o.legs; info = { method: 'Equal and opposite amount, same date', strength: 'Low', note: 'Matched by amount only' }; }
      else {
        legs = [];
        info = { method: o.ambiguous ? 'Several possible matches' : 'No match', strength: 'Low', noDriver: o.ambiguous ? 'Several ledgers have an equal and opposite amount on this date' : 'No balancing ledger entry was found in the files loaded' };
      }
      if (!legs.length && fxl.split) {
        // QuickBooks names the other ledger even when the entry cannot be rebuilt.
        const s = norm(fxl.split); const key = Object.keys(cfg.cat).find((k) => norm(k) === s || norm(k).endsWith(` ${s}`) || s.endsWith(` ${norm(k)}`));
        if (key && cfg.cat[key] !== 'FX') {
          const [status, statusWhy] = statusOf(fxl, []);
          emit(fxl, [], [key], amt, 'line', { method: 'Split column', strength: 'Medium', status, statusWhy, note: 'Corresponding ledger taken from the Split column' }); done.add(fxl); continue;
        }
      }
    }
    // One account against itself within the FX group: nothing but a reclassification.
    if (j && !legs.length) info.noDriver = 'Entry only moves amounts between FX accounts (reclassification)';
    const balance = legs.filter((l) => cfg.cat[l.key] !== 'PNL');
    const base = balance.length ? balance : legs;
    const nonBank = base.filter((l) => !/^BANK/.test(cfg.cat[l.key]));
    const [status, statusWhy] = statusOf(fxl, legs);
    const natures = new Set(base.map((l) => natureOf(l.key)));
    const keys = (ls) => [...new Set(ls.map((l) => l.key))];

    if (status === UNREAL && base.length === legs.length && legs.length) {
      // Revaluation: each ledger's own movement IS its exchange difference.
      if (fxs.length === 1) {
        for (const k of keys(legs)) {
          const part = legs.filter((l) => l.key === k);
          const a = sum(part, (l) => l.d - l.c);
          if (a) emit(fxl, part, [k], a, keys(legs).length > 1 ? 'legs' : 'line', { ...info, status, statusWhy });
        }
        done.add(fxl); continue;
      }
      if (natures.size > 1) {
        const used = new Set(); const pairs = fxs.map((f) => { const m = legs.find((l) => !used.has(l) && l.d - l.c === f.c - f.d); if (m) used.add(m); return [f, m]; });
        if (pairs.every(([, m]) => m)) {
          for (const [f, m] of pairs) { const [s, w] = statusOf(f, [m]); emit(f, [m], [m.key], f.c - f.d, 'line', { ...info, status: s, statusWhy: w }); done.add(f); }
          continue;
        }
      }
    }
    // Settlement: the nature follows what was settled, not the bank account used to settle it.
    const settle = nonBank.length ? nonBank : base;
    const both = status !== REAL && nonBank.length && nonBank.length < base.length && natures.size > 1;
    emit(fxl, legs, keys(both ? base : settle), amt, 'line', {
      ...info, status, statusWhy,
      note: [info.note, nonBank.length && nonBank.length < base.length && !both ? 'Bank leg only records the settlement; nature follows the balance settled' : ''].filter(Boolean).join('. '),
    });
    done.add(fxl);
  }
  return { items, built };
}

/** Totals used on screen, in the PDF and as cached results in Excel. */
export function summarise(items, cfg) {
  const live = items.filter((i) => i.nature !== EXCL); const s = (f) => sum(live.filter(f), (i) => i.amount);
  const grid = {};
  for (const n of [REV, CAP, REVIEW]) for (const st of STATUSES) grid[`${n}|${st}`] = {
    gain: s((i) => i.nature === n && i.status === st && i.amount > 0), loss: s((i) => i.nature === n && i.status === st && i.amount < 0),
    n: live.filter((i) => i.nature === n && i.status === st).length,
  };
  const adj = (f) => sum(items.filter(f), (i) => i.adjustment);
  const bf = cfg.optOut ? cfg.broughtForward || 0 : 0;
  const capGain = adj((i) => i.nature === CAP && i.amount > 0); const capLoss = adj((i) => i.nature === CAP && i.amount < 0);
  const opt = adj((i) => i.nature === REV);
  return {
    grid, total: s(() => true), capGain, capLoss, opt, bf, net: capGain + capLoss + opt + bf,
    unresolved: items.filter((i) => i.undecided).length, unresolvedAmt: sum(items.filter((i) => i.undecided), (i) => i.amount),
  };
}

/** Compare GL FX balances with the P&L. Statement sign is inferred from its section, and can be flipped. */
export function tieOut(items, statements, cfg, lines) {
  const fxKeys = Object.keys(cfg.cat).filter((k) => cfg.cat[k] === 'FX' && lines.some((l) => l.key === k));
  const rows = []; const pl = statements.filter((s) => s.kind === 'PL').flatMap((s) => s.items.map((i) => ({ ...i, src: s.src })));
  const used = new Set();
  const nameOf = (k) => { const l = lines.find((x) => x.key === k); return { code: l.code, name: l.account }; };
  const signed = (i) => {
    let v = i.value; const sec = norm(i.section); const lab = i.label.toLowerCase();
    const lossFirst = /\(\s*gain\s*\)|loss(es)?\s*[/(]\s*\(?gain/.test(lab) || (/loss/.test(lab) && !/gain/.test(lab));
    const gainFirst = /\(\s*loss(es)?\s*\)/.test(lab) || (/gain/.test(lab) && !/loss/.test(lab));
    const exp = /expense|cost|overhead|less/.test(sec); const inc = /income|revenue|other gains/.test(sec) && !exp;
    const neg = lossFirst || (!gainFirst && !inc && exp) || (!gainFirst && !lossFirst && !inc && exp);
    if (neg) v = -v;
    const flip = cfg.flips && cfg.flips[`${i.src}:${i.row}`];
    return { v: flip ? -v : v, sign: (neg ? -1 : 1) * (flip ? -1 : 1) };
  };
  for (const k of fxKeys) {
    const { code, name } = nameOf(k); const gl = sum(lines.filter((l) => l.key === k), (l) => l.c - l.d);
    const hit = pl.find((i) => !i.total && !used.has(i) && ((code && i.code === code) || norm(i.name) === norm(name) || norm(i.label) === norm(k)));
    if (hit) used.add(hit);
    let pv = hit ? signed(hit) : null;
    // Presentation of gains / losses varies by system. Equal magnitude means the same balance, so use the ledger's direction.
    if (pv && Math.abs(pv.v) === Math.abs(gl) && !(cfg.flips && cfg.flips[`${hit.src}:${hit.row}`])) pv = { v: gl, sign: hit.value === gl ? 1 : -1 };
    rows.push({ key: k, name, gl, pl: pv, item: hit || null });
  }
  // FX captions on the P&L that no ledger account was matched to (often one combined caption).
  const extra = pl.filter((i) => !i.total && !used.has(i) && isFxName(i.label)).map((i) => ({ key: '', name: i.label, gl: 0, pl: signed(i), item: i }));
  const all = [...rows, ...extra];
  const glT = sum(all, (r) => r.gl); const plT = all.some((r) => r.pl) ? sum(all.filter((r) => r.pl), (r) => r.pl.v) : null;
  const analysed = sum(items, (i) => i.amount);
  return { rows: all, gl: glT, pl: plT, diff: plT === null ? null : glT - plT, analysed, analysedDiff: glT - analysed, note: plT !== null && glT !== plT ? `GL ${money(glT)} vs P&L ${money(plT)}` : '' };
}
