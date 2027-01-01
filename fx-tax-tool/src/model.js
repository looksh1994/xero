/* Session state -> full result. Pure, so the tests and the page share it. */
import { detectKind, findHeader, dateOrder, readGL, readStatement, buildJournals, duplicateLines } from './ledger.js';
import { CATEGORIES, guessCategory, analyse, summarise, tieOut } from './classify.js';

export const newState = () => ({
  meta: { client: '', ya: '', from: '', to: '', base: 'SGD' }, sources: [], cat: {}, natures: Object.fromEntries(Object.entries(CATEGORIES).map(([k, v]) => [k, v[1]])),
  overrides: {}, flips: {}, optOut: false, broughtForward: 0, rate: 17, seq: 1,
});
export function addSource(st, file, sh) {
  const s = { id: `S${st.seq++}`, file, sheet: sh.sheet, rows: sh.rows, ocr: Boolean(sh.ocr), conf: sh.conf || [], edits: [], base: st.meta.base };
  s.kind = sh.hidden ? 'OTHER' : detectKind(s.rows, `${sh.sheet} ${file}`, st.meta.base); setHeader(s, findHeader(s.rows, st.meta.base)); st.sources.push(s); return s;
}
export function setHeader(s, h) {
  s.headerRow = h ? h.headerRow : null; s.map = h ? h.map : {};
  const o = dateOrder(h ? s.rows.slice(h.headerRow + 1) : s.rows, h ? h.map.date : undefined); s.order = o.order; s.orderNote = o.mixed ? 'mixed' : o.ambiguous ? 'ambiguous' : '';
}
export function compute(st) {
  const gls = st.sources.filter((s) => s.kind === 'GL').map((s) => ({ src: s, ...readGL(s) }));
  const allLines = gls.flatMap((g) => g.lines);
  const dates = allLines.map((l) => l.date).sort(); const from = st.meta.from || dates[0] || ''; const to = st.meta.to || dates[dates.length - 1] || '';
  const lines = allLines.filter((l) => l.date >= from && l.date <= to);
  const statements = st.sources.filter((s) => s.kind === 'PL' || s.kind === 'BS').map((s) => ({ kind: s.kind, src: s.id, ...readStatement(s) }));
  const kindOf = {}; statements.forEach((s) => s.items.forEach((i) => { kindOf[i.name.toLowerCase()] = s.kind; }));
  const cat = {}; const guessed = {};
  for (const l of allLines) if (!cat[l.key]) { guessed[l.key] = guessCategory(l.account, kindOf[l.account.toLowerCase()]); cat[l.key] = st.cat[l.key] || guessed[l.key]; }
  const cfg = { cat, natures: st.natures, overrides: st.overrides, optOut: st.optOut, broughtForward: st.broughtForward, flips: st.flips, rate: st.rate };
  const built = buildJournals(lines); const { items } = analyse(lines, cfg, built); const summary = summarise(items, cfg); const tie = tieOut(items, statements, cfg, lines);
  const controls = gls.flatMap((g) => g.controls); const skipped = gls.flatMap((g) => g.skipped);
  const warnings = [];
  const dup = duplicateLines(allLines); if (dup && dup > allLines.length * 0.05) warnings.push(`${dup} ledger lines appear in more than one file. If a GL and a journal report cover the same period, set one of them to "Ignore" so amounts are not counted twice.`);
  const bad = controls.filter((c) => !c.ok); if (bad.length) warnings.push(`${bad.length} account total(s) printed in the ledger do not agree with the lines read: ${bad.slice(0, 4).map((c) => c.account).join('; ')}.`);
  if (skipped.length) warnings.push(`${skipped.length} ledger row(s) contain an amount but could not be used. They are listed under Original GL.`);
  const off = allLines.reduce((t, l) => t + l.d - l.c, 0); if (allLines.length && off) warnings.push(`The ledger loaded does not balance: debits less credits is ${(off / 100).toFixed(2)}. Some accounts may be missing from the files.`);
  st.sources.filter((s) => s.kind === 'GL' && s.orderNote).forEach((s) => warnings.push(`${s.file} / ${s.sheet}: dates could be day/month or month/day${s.orderNote === 'mixed' ? ' (both appear)' : ''}. Read as ${s.order === 'DMY' ? 'day/month' : 'month/day'}; check under Files.`));
  st.sources.filter((s) => s.ocr && s.kind !== 'OTHER').forEach((s) => warnings.push(`${s.file} / ${s.sheet} was scanned. Check the figures against the original; low-confidence cells are highlighted under Files.`));
  if (allLines.length !== lines.length) warnings.push(`${allLines.length - lines.length} ledger line(s) fall outside the basis period and are excluded.`);
  if (tie.pl !== null && tie.diff) warnings.push(`FX per GL and per P&L differ by ${(tie.diff / 100).toFixed(2)}.`);
  const basis = [
    'Revenue differences: taxable or deductible as recognised in the accounts, whether realised or unrealised, unless the business has opted out. Reference: IRAS e-Tax Guide "Income Tax Treatment of Foreign Exchange Gains or Losses for Businesses" (Fifth Edition).',
    'Capital differences: not taxable and not deductible, so gains are deducted and losses added back.',
    'Foreign currency bank balances are treated as held on capital account unless the account is a designated bank account. Set designated accounts under Ledger settings. Differences on converting between own bank accounts default to capital, unless every account involved is designated.',
    'Designated bank accounts: confirm the election and the de-minimis limit for capital transactions (reported by tax firms as 12 transactions and S$500,000 a year) against the current IRAS guide. This tool does not test the limit.',
    'Intercompany and related-party balances without a trade or non-trade label are left for review.',
    `Nature is proposed from ledger names and the rebuilt double entries. ${st.optOut ? 'The business is treated as having opted out: unrealised revenue differences are adjusted until realised.' : 'The business is treated as not having opted out.'} The conclusion on each item remains a professional judgement.`,
  ];
  return { meta: { ...st.meta, from, to }, cfg, sources: st.sources, lines, allLines, items, built, summary, tie, statements, controls, skipped, warnings, basis, guessed };
}
