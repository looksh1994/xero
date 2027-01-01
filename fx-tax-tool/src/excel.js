/*
 * Formula-linked workbook.
 *   original sheet cell -> GL -> Double Entry / FX Analysis -> Summary
 * Ledger Settings drives nature, so changing a category or nature in Excel
 * re-computes the tax adjustment. Every formula also carries its cached result.
 */
import ExcelJS from 'exceljs';
import { plainNumber, colLetter, cents, isoDate, txt } from './util.js';
import { CATEGORIES, NATURES, STATUSES, REV, CAP, REVIEW, EXCL, UNREAL, UNK, REAL } from './classify.js';

const NUM = '#,##0.00;[Red](#,##0.00);-'; const DATE = 'dd mmm yyyy';
const INK = 'FF1F3A4D'; const fill = (argb) => ({ type: 'pattern', pattern: 'solid', fgColor: { argb } });
const q = (n) => `'${n.replace(/'/g, "''")}'`;
const date = (iso) => new Date(`${iso}T00:00:00Z`);

export async function buildWorkbook(m) {
  const { meta, cfg, sources, lines, items, summary: S, tie, built, controls, skipped } = m;
  const wb = new ExcelJS.Workbook(); wb.creator = 'FX tax analyser'; wb.calcProperties.fullCalcOnLoad = true;
  const names = new Set(); const add = (n, opt) => { names.add(n.toLowerCase()); return wb.addWorksheet(n, opt); };
  const head = (ws, r, labels, widths) => {
    const row = ws.getRow(r); labels.forEach((l, i) => { const c = row.getCell(i + 1); c.value = l; c.font = { bold: true, color: { argb: 'FFFFFFFF' } }; c.fill = fill(INK); c.alignment = { wrapText: true, vertical: 'middle' }; });
    if (widths) widths.forEach((w, i) => { ws.getColumn(i + 1).width = w; });
  };
  const F = (formula, result) => ({ formula, result });
  const title = (ws, t, sub) => { ws.getCell('A1').value = t; ws.getCell('A1').font = { bold: true, size: 14, color: { argb: INK } }; ws.getCell('A2').value = sub; ws.getCell('A2').font = { color: { argb: 'FF666666' } }; };
  const input = (c) => { c.fill = fill('FFFFF6D6'); };

  const wsS = add('Summary'); const wsL = add('Ledger Settings'); const wsX = add('FX Analysis', { views: [{ state: 'frozen', ySplit: 4, xSplit: 2 }] });
  const wsJ = add('Double Entry', { views: [{ state: 'frozen', ySplit: 4 }] }); const wsT = add('PL Tie-out'); const wsG = add('GL', { views: [{ state: 'frozen', ySplit: 1 }] });

  /* ---- original data, same cell positions as the client's file ---- */
  const srcName = {};
  sources.forEach((s, i) => {
    let n = `SRC${i + 1} ${s.kind} ${s.sheet}`.replace(/[:\\/?*[\]']/g, '-').slice(0, 31).trim(); while (names.has(n.toLowerCase())) n = n.slice(0, 28) + `~${i}`;
    srcName[s.id] = n; const ws = add(n); const amountCols = s.kind === 'GL' && s.map ? [s.map.debit, s.map.credit, s.map.amount, s.map.balance, s.map.famount, s.map.rate].filter((x) => x !== undefined) : null;
    s.rows.forEach((row, r) => row.forEach((v, c) => {
      if (v === '' || v === null || v === undefined) return;
      const cell = ws.getCell(r + 1, c + 1); const num = typeof v === 'number' ? v : (amountCols ? amountCols.includes(c) : true) ? plainNumber(v) : null;
      if (num !== null && !(typeof v !== 'number' && !amountCols && /^\d{1,7}$/.test(txt(v)) && c === 0)) { cell.value = num; if (!Number.isInteger(num) || (amountCols && amountCols.includes(c))) cell.numFmt = amountCols && c === s.map.rate ? '0.######' : '#,##0.00;(#,##0.00)'; } else if (/^\d{4}-\d{2}-\d{2}$/.test(v)) { cell.value = date(v); cell.numFmt = DATE; } else cell.value = String(v);
    }));
    for (let c = 1; c <= Math.max(1, ...s.rows.slice(0, 200).map((r) => r.length)); c++) ws.getColumn(c).width = c === 1 ? 24 : 18;
  });
  const srcCells = Object.fromEntries(sources.map((s) => [s.id, s]));
  const srcNumeric = (sid, r, c) => { const v = (srcCells[sid].rows[r] || [])[c]; return typeof v === 'number' || plainNumber(v) !== null; };

  /* ---- GL ---- */
  head(wsG, 1, ['GL line', 'Date', 'Account code', 'Account', 'Ledger key', 'Journal no.', 'Type', 'Reference', 'Description', 'Contact', 'Debit', 'Credit', 'Net (Dr - Cr)', 'Currency', 'Foreign amount', 'Rate', 'Entry id', 'Source sheet', 'Source cell'], [8, 12, 11, 32, 36, 14, 16, 18, 40, 22, 15, 15, 15, 9, 14, 10, 9, 26, 11]);
  const glRow = new Map();
  lines.forEach((l, i) => {
    const r = i + 2; glRow.set(l.id, r); const row = wsG.getRow(r); const sh = q(srcName[l.src]);
    const ref = (c) => `${sh}!${colLetter(c)}${l.row + 1}`;
    const amt = (side) => {
      const v = (side === 'd' ? l.d : l.c) / 100; const col = side === 'd' ? l.dCol : l.cCol;
      if (!srcNumeric(l.src, l.row, col)) return v === 0 ? 0 : v; // e.g. "1,234.00 CR": no numeric cell to link to
      if (l.signed) return F(side === 'd' ? `MAX(${ref(col)},0)` : `MAX(-${ref(col)},0)`, v);
      return F(ref(col), v);
    };
    row.values = [i + 1, date(l.date), l.code, l.account, l.key, l.journal, l.type, l.ref, l.desc || l.head, l.contact, amt('d'), amt('c'), F(`K${r}-L${r}`, (l.d - l.c) / 100), l.currency, cents(l.famount) !== null ? cents(l.famount) / 100 : l.famount, Number(l.rate) || l.rate, l.jid || '', srcName[l.src], { text: `${colLetter(l.d || !l.c ? l.dCol : l.cCol)}${l.row + 1}`, hyperlink: `#${sh}!A${l.row + 1}` }];
    row.getCell(2).numFmt = DATE; [11, 12, 13, 15].forEach((c) => { row.getCell(c).numFmt = NUM; }); row.getCell(19).font = { color: { argb: 'FF1A5FB4' }, underline: true };
  });
  const last = Math.max(2, lines.length + 1); wsG.autoFilter = `A1:S${last}`;
  const G = (c) => `GL!$${c}$2:$${c}$${last}`;

  /* ---- Ledger settings ---- */
  title(wsL, 'Ledger settings', 'Yellow cells are inputs. Change a category or a default nature and the analysis and tax adjustment update.');
  head(wsL, 4, ['Ledger key', 'Category', 'Nature', 'Total debit', 'Total credit', 'Net movement (Dr - Cr)', '', 'Category', 'Default nature', 'Basis'], [44, 40, 12, 16, 16, 18, 3, 40, 16, 70]);
  const cats = Object.keys(CATEGORIES); const catRow = {};
  cats.forEach((k, i) => { const r = 5 + i; catRow[k] = r; wsL.getCell(`H${r}`).value = CATEGORIES[k][0]; const c = wsL.getCell(`I${r}`); c.value = cfg.natures[k]; input(c); c.dataValidation = { type: 'list', allowBlank: false, formulae: [`"${NATURES.join(',')}"`] }; wsL.getCell(`J${r}`).value = CATEGORIES[k][2]; });
  const catEnd = 4 + cats.length; const keys = [...new Set(lines.map((l) => l.key))].sort(); const keyRow = {};
  const tot = {}; lines.forEach((l) => { const t = (tot[l.key] ||= { d: 0, c: 0 }); t.d += l.d; t.c += l.c; });
  keys.forEach((k, i) => {
    const r = 5 + i; keyRow[k] = r; const row = wsL.getRow(r); row.getCell(1).value = k; row.getCell(2).value = CATEGORIES[cfg.cat[k]][0]; input(row.getCell(2));
    row.getCell(2).dataValidation = { type: 'list', allowBlank: false, formulae: [`$H$5:$H$${catEnd}`] };
    row.getCell(3).value = F(`IFERROR(INDEX($I$5:$I$${catEnd},MATCH(B${r},$H$5:$H$${catEnd},0)),"${REVIEW}")`, cfg.natures[cfg.cat[k]]);
    const esc = `A${r}`; // exact match, so names with * or ? stay safe
    row.getCell(4).value = F(`SUMPRODUCT((${G('E')}=${esc})*${G('K')})`, tot[k].d / 100); row.getCell(5).value = F(`SUMPRODUCT((${G('E')}=${esc})*${G('L')})`, tot[k].c / 100); row.getCell(6).value = F(`D${r}-E${r}`, (tot[k].d - tot[k].c) / 100);
    [4, 5, 6].forEach((c) => { row.getCell(c).numFmt = NUM; });
  });

  /* ---- Double entry ---- */
  title(wsJ, 'Original double entries for every FX posting', 'Debit and credit are linked to the GL sheet, which is linked to the client file.');
  head(wsJ, 4, ['Entry', 'Date', 'Ledger', 'Description', 'Reference', 'Debit', 'Credit', 'GL row', 'How the entry was matched'], [10, 12, 42, 46, 18, 16, 16, 10, 34]);
  let jr = 5; const jAnchor = {}; const seenJ = new Set();
  for (const it of items) {
    const id = it.jid || it.fx.id; if (seenJ.has(id)) { jAnchor[it.id] = jAnchor[id]; continue; } seenJ.add(id);
    const ls = it.jid ? built.byId.get(it.jid).lines : [it.fx, ...it.legs]; const start = jr; jAnchor[id] = jAnchor[it.id] = start;
    [...ls].sort((a, b) => (b.d - b.c) - (a.d - a.c)).forEach((l) => {
      const g = glRow.get(l.id); const row = wsJ.getRow(jr);
      row.values = [it.jid || 'Unmatched', F(`GL!B${g}`, date(l.date)), F(`GL!E${g}`, l.key), F(`GL!I${g}&""`, l.desc || l.head), F(`GL!H${g}&""`, l.ref), F(`GL!K${g}`, l.d / 100), F(`GL!L${g}`, l.c / 100), { text: String(g), hyperlink: `#GL!A${g}` }, it.method];
      row.getCell(2).numFmt = DATE; row.getCell(6).numFmt = NUM; row.getCell(7).numFmt = NUM; row.getCell(8).font = { color: { argb: 'FF1A5FB4' }, underline: true }; if (cfg.cat[l.key] === 'FX') row.getCell(3).font = { bold: true }; jr++;
    });
    const row = wsJ.getRow(jr); const dd = ls.reduce((t, l) => t + l.d, 0); const cc = ls.reduce((t, l) => t + l.c, 0);
    row.getCell(3).value = F(`IF(ROUND(F${jr}-G${jr},2)=0,"Balanced","Does not balance")`, dd === cc ? 'Balanced' : 'Does not balance');
    row.getCell(6).value = F(`SUM(F${start}:F${jr - 1})`, dd / 100); row.getCell(7).value = F(`SUM(G${start}:G${jr - 1})`, cc / 100);
    [3, 6, 7].forEach((c) => { row.getCell(c).font = { bold: true }; row.getCell(c).border = { top: { style: 'thin' } }; row.getCell(c).numFmt = NUM; }); jr += 2;
  }

  /* ---- FX analysis ---- */
  title(wsX, 'FX analysis', 'Gain is positive, loss is negative. Use the yellow override columns to record your conclusion.');
  head(wsX, 4, ['No.', 'Date', 'FX account', 'Description', 'Corresponding ledger', 'Dr / Cr', 'Gain / (loss)', 'Nature per settings', 'Nature override', 'Final nature', 'Realised / unrealised per ledger', 'Status override', 'Final status', 'Tax adjustment', 'Tax treatment', 'Basis', 'Status evidence', 'Confidence', 'Entry', 'GL row', 'Reviewer remark'], [6, 12, 32, 40, 40, 44, 16, 13, 13, 13, 15, 13, 14, 16, 34, 70, 34, 11, 10, 9, 40]);
  const X0 = 5; const xEnd = Math.max(X0, X0 + items.length - 1); const OPT = "Summary!$B$7";
  items.forEach((it, i) => {
    const r = X0 + i; const row = wsX.getRow(r); const g = glRow.get(it.fx.id); const legG = it.legs.map((l) => glRow.get(l.id));
    const k = it.drivers.map((d) => `'Ledger Settings'!$C$${keyRow[d]}`); const calm = it.drivers.length && !/Review/.test(it.auto);
    const all = (n) => (k.length === 1 ? `${k[0]}="${n}"` : `AND(${k.map((x) => `${x}="${n}"`).join(',')})`);
    const natF = k.length === 1 ? k[0] : it.ownBanks ? `IF(OR(${k.map((x) => `${x}="${REVIEW}"`).join(',')}),"${REVIEW}",IF(${all(REV)},"${REV}","${CAP}"))` : `IF(${all(REV)},"${REV}",IF(${all(CAP)},"${CAP}","${REVIEW}"))`;
    const amtF = it.mode === 'legs' ? legG.map((x) => `GL!K${x}-GL!L${x}`).join('+') : `GL!L${g}-GL!K${g}`;
    void calm;
    row.getCell(1).value = i + 1; row.getCell(2).value = F(`GL!B${g}`, date(it.fx.date)); row.getCell(3).value = F(`GL!E${g}`, it.fx.key); row.getCell(4).value = F(`GL!I${g}&""`, it.fx.desc || it.fx.head);
    row.getCell(5).value = it.drivers.length === 1 ? F(`'Ledger Settings'!$A$${keyRow[it.drivers[0]]}`, it.drivers[0]) : it.drivers.join('; ') || 'Not identified'; row.getCell(6).value = drcr(it, cfg);
    row.getCell(7).value = amtF.length > 8000 ? it.amount / 100 : F(amtF, it.amount / 100);
    row.getCell(8).value = k.length && natF.length < 8000 ? F(natF, it.auto) : it.auto; row.getCell(9).value = it.overridden && it.nature !== it.auto ? it.nature : null;
    row.getCell(10).value = F(`IF(I${r}<>"",I${r},H${r})`, it.nature); row.getCell(11).value = it.autoStatus; row.getCell(12).value = it.status !== it.autoStatus ? it.status : null;
    row.getCell(13).value = F(`IF(L${r}<>"",L${r},K${r})`, it.status);
    row.getCell(14).value = F(`IF(OR(J${r}="${CAP}",AND(J${r}="${REV}",${OPT}="Yes",M${r}="${UNREAL}")),-G${r},0)`, it.adjustment / 100);
    row.getCell(15).value = F(treatF(r, OPT), treatment(it, cfg)); row.getCell(16).value = it.why; row.getCell(17).value = it.statusWhy; row.getCell(18).value = it.confidence;
    row.getCell(19).value = { text: it.jid || 'Unmatched', hyperlink: `#'Double Entry'!A${jAnchor[it.jid || it.fx.id]}` }; row.getCell(20).value = { text: String(g), hyperlink: `#GL!A${g}` }; row.getCell(21).value = it.remark;
    row.getCell(2).numFmt = DATE; row.getCell(7).numFmt = NUM; row.getCell(14).numFmt = NUM; [9, 12, 21].forEach((c) => input(row.getCell(c))); [19, 20].forEach((c) => { row.getCell(c).font = { color: { argb: 'FF1A5FB4' }, underline: true }; });
    row.getCell(9).dataValidation = { type: 'list', allowBlank: true, formulae: [`"${NATURES.join(',')}"`] }; row.getCell(12).dataValidation = { type: 'list', allowBlank: true, formulae: [`"${STATUSES.join(',')}"`] };
    [4, 5, 6, 16].forEach((c) => { row.getCell(c).alignment = { wrapText: true, vertical: 'top' }; });
  });
  wsX.autoFilter = `A4:U${xEnd}`;
  const X = (c) => `'FX Analysis'!$${c}$${X0}:$${c}$${xEnd}`;

  /* ---- P&L tie-out ---- */
  title(wsT, 'FX per ledger compared with the P&L', 'Ledger totals are summed from GL. P&L figures link to the original statement.');
  head(wsT, 4, ['FX account', 'Per GL: gain / (loss)', 'Per P&L: gain / (loss)', 'Difference', 'P&L source'], [48, 22, 22, 18, 34]);
  const T0 = 5; tie.rows.forEach((t, i) => {
    const r = T0 + i; const row = wsT.getRow(r); row.getCell(1).value = t.key || `${t.name} (P&L caption, no matching ledger)`;
    row.getCell(2).value = t.key ? F(`-'Ledger Settings'!F${keyRow[t.key]}`, t.gl / 100) : 0;
    if (t.pl) { const ref = `${q(srcName[t.item.src])}!${colLetter(t.item.col)}${t.item.row + 1}`; row.getCell(3).value = srcNumeric(t.item.src, t.item.row, t.item.col) ? F(`${t.pl.sign < 0 ? '-' : ''}${ref}`, t.pl.v / 100) : t.pl.v / 100; row.getCell(5).value = { text: `${srcName[t.item.src]} ${colLetter(t.item.col)}${t.item.row + 1}`, hyperlink: `#${ref}` }; } else row.getCell(5).value = 'Not found separately on the P&L';
    row.getCell(4).value = F(`B${r}-C${r}`, (t.gl - (t.pl ? t.pl.v : 0)) / 100); [2, 3, 4].forEach((c) => { row.getCell(c).numFmt = NUM; });
  });
  const tEnd = T0 + Math.max(1, tie.rows.length) - 1; const tr = tEnd + 1; wsT.getRow(tr).getCell(1).value = 'Total';
  [['B', tie.gl], ['C', tie.pl || 0], ['D', tie.gl - (tie.pl || 0)]].forEach(([c, v]) => { wsT.getCell(`${c}${tr}`).value = F(`SUM(${c}${T0}:${c}${tEnd})`, v / 100); wsT.getCell(`${c}${tr}`).numFmt = NUM; }); wsT.getRow(tr).font = { bold: true };
  wsT.getCell(`A${tr + 2}`).value = 'FX analysed (sum of FX Analysis)'; wsT.getCell(`B${tr + 2}`).value = F(`SUM(${X('G')})`, tie.analysed / 100);
  wsT.getCell(`A${tr + 3}`).value = 'Check: GL less analysed (should be nil)'; wsT.getCell(`B${tr + 3}`).value = F(`ROUND(B${tr}-B${tr + 2},2)`, tie.analysedDiff / 100); [2, 3].forEach((d) => { wsT.getCell(`B${tr + d}`).numFmt = NUM; });
  if (controls.length) {
    let r = tr + 6; head(wsT, r, ['Ledger total check (per client file)', 'Lines read: Dr - Cr', 'Total printed: Dr - Cr', 'Difference', 'Row in original sheet']);
    controls.forEach((c) => { r++; const k = c.account; wsT.getRow(r).values = [k, (c.d - c.c) / 100, (c.expD - c.expC) / 100, F(`ROUND(B${r}-C${r},2)`, (c.d - c.c - c.expD + c.expC) / 100), { text: `${srcName[c.src]} row ${c.row + 1}`, hyperlink: `#${q(srcName[c.src])}!A${c.row + 1}` }]; [2, 3, 4].forEach((x) => { wsT.getRow(r).getCell(x).numFmt = NUM; }); });
  }

  /* ---- Summary ---- */
  title(wsS, `FX tax analysis${meta.client ? `: ${meta.client}` : ''}`, `${meta.ya ? `Year of Assessment ${meta.ya}. ` : ''}Basis period ${meta.from || ''} to ${meta.to || ''}. Amounts in ${meta.base}.`);
  [40, 20, 20, 20, 20, 44].forEach((w, i) => { wsS.getColumn(i + 1).width = w; });
  wsS.getCell('A4').value = 'Status'; wsS.getCell('B4').value = F(`IF(B5=0,"Complete","INCOMPLETE: "&B5&" item(s) need a decision")`, S.unresolved ? `INCOMPLETE: ${S.unresolved} item(s) need a decision` : 'Complete'); wsS.getCell('B4').font = { bold: true, color: { argb: S.unresolved ? 'FFB3261E' : 'FF1E7A46' } };
  wsS.getCell('A5').value = 'Items needing a decision'; wsS.getCell('B5').value = F(`COUNTIF(${X('J')},"${REVIEW}")+IF(B7="Yes",COUNTIFS(${X('J')},"${REV}",${X('M')},"${UNK}"),0)`, S.unresolved);
  wsS.getCell('A6').value = 'Value of those items'; wsS.getCell('B6').value = F(`SUMIFS(${X('G')},${X('J')},"${REVIEW}")+IF(B7="Yes",SUMIFS(${X('G')},${X('J')},"${REV}",${X('M')},"${UNK}"),0)`, S.unresolvedAmt / 100); wsS.getCell('B6').numFmt = NUM;
  wsS.getCell('A7').value = 'Opted out (revenue FX taxed only when realised)?'; wsS.getCell('B7').value = cfg.optOut ? 'Yes' : 'No'; input(wsS.getCell('B7')); wsS.getCell('B7').dataValidation = { type: 'list', allowBlank: false, formulae: ['"Yes,No"'] };
  wsS.getCell('A8').value = 'Tax rate for indicative effect'; wsS.getCell('B8').value = (cfg.rate || 0) / 100; wsS.getCell('B8').numFmt = '0.00%'; input(wsS.getCell('B8'));
  head(wsS, 10, ['FX gain / (loss) per P&L accounts', REAL, UNREAL, UNK, 'Total', 'Tax treatment']);
  const labels = { [REV]: 'Revenue (trade) in nature', [CAP]: 'Capital in nature', [REVIEW]: 'Needs review' };
  const tt = { [REV]: cfg.optOut ? 'Realised: taxable / deductible. Unrealised: adjusted until realised' : 'Taxable / deductible', [CAP]: 'Not taxable / not deductible', [REVIEW]: 'No adjustment until decided' };
  [REV, CAP, REVIEW].forEach((n, i) => { const r = 11 + i; wsS.getCell(`A${r}`).value = labels[n]; let t = 0; STATUSES.forEach((st, j) => { const gr = S.grid[`${n}|${st}`]; t += gr.gain + gr.loss; const c = wsS.getCell(r, 2 + j); c.value = F(`SUMIFS(${X('G')},${X('J')},"${n}",${X('M')},"${st}")`, (gr.gain + gr.loss) / 100); c.numFmt = NUM; }); wsS.getCell(`E${r}`).value = F(`SUM(B${r}:D${r})`, t / 100); wsS.getCell(`E${r}`).numFmt = NUM; wsS.getCell(`F${r}`).value = tt[n]; });
  wsS.getCell('A14').value = 'Total'; ['B', 'C', 'D', 'E'].forEach((c, j) => { const v = c === 'E' ? S.total : [REV, CAP, REVIEW].reduce((t, n) => t + S.grid[`${n}|${STATUSES[j]}`].gain + S.grid[`${n}|${STATUSES[j]}`].loss, 0); wsS.getCell(`${c}14`).value = F(`SUM(${c}11:${c}13)`, v / 100); wsS.getCell(`${c}14`).numFmt = NUM; }); wsS.getRow(14).font = { bold: true };
  head(wsS, 17, ['Tax computation adjustment', 'Amount']);
  const put = (r, l, f, v, b) => { wsS.getCell(`A${r}`).value = l; wsS.getCell(`B${r}`).value = f === null ? v / 100 : F(f, v / 100); wsS.getCell(`B${r}`).numFmt = NUM; if (b) wsS.getRow(r).font = { bold: true }; };
  put(18, 'Less: capital exchange gains (not taxable)', `SUMIFS(${X('N')},${X('J')},"${CAP}",${X('G')},">0")`, S.capGain); put(19, 'Add: capital exchange losses (not deductible)', `SUMIFS(${X('N')},${X('J')},"${CAP}",${X('G')},"<0")`, S.capLoss);
  put(20, 'Unrealised revenue differences (opt-out only)', `SUMIFS(${X('N')},${X('J')},"${REV}")`, S.opt);
  put(21, 'Prior-year unrealised now realised (opt-out only)', `IF(B7="Yes",D21,0)`, S.bf); wsS.getCell('C21').value = 'Input gain / (loss):'; wsS.getCell('D21').value = (cfg.broughtForward || 0) / 100; wsS.getCell('D21').numFmt = NUM; input(wsS.getCell('D21'));
  put(22, 'Net adjustment to accounting profit', 'SUM(B18:B21)', S.net, true); wsS.getCell('A23').value = 'Indicative tax effect at the rate above'; wsS.getCell('B23').value = F('ROUND(B22*B8,2)', Math.round(S.net * (cfg.rate || 0) / 100) / 100); wsS.getCell('B23').numFmt = NUM;
  head(wsS, 26, ['Checks', 'Result']);
  wsS.getCell('A27').value = 'GL less P&L FX'; wsS.getCell('B27').value = tie.pl === null ? 'No P&L FX line found' : F(`'PL Tie-out'!D${tr}`, tie.diff / 100); wsS.getCell('A28').value = 'GL less analysed'; wsS.getCell('B28').value = F(`'PL Tie-out'!B${tr + 3}`, tie.analysedDiff / 100); wsS.getCell('A29').value = 'Ledger rows with amounts that could not be read'; wsS.getCell('B29').value = skipped.length; wsS.getCell('B27').numFmt = wsS.getCell('B28').numFmt = NUM;
  let r = 31; head(wsS, r, ['Basis and points to confirm', '']); m.basis.forEach((b) => { r++; wsS.mergeCells(`A${r}:F${r}`); wsS.getCell(`A${r}`).value = b; wsS.getCell(`A${r}`).alignment = { wrapText: true, vertical: 'top' }; wsS.getRow(r).height = 32; });
  if (skipped.length) { const ws = add('Unread rows'); head(ws, 1, ['Original sheet', 'Row', 'Reason', 'Dr - Cr', 'Row text'], [30, 8, 24, 16, 100]); skipped.forEach((s, i) => { ws.getRow(i + 2).values = [srcName[s.src], { text: String(s.row + 1), hyperlink: `#${q(srcName[s.src])}!A${s.row + 1}` }, s.reason, s.net / 100, s.text]; ws.getRow(i + 2).getCell(4).numFmt = NUM; }); }
  const edits = sources.flatMap((s) => (s.edits || []).map((e) => [srcName[s.id], `${colLetter(e.c)}${e.r + 1}`, e.from, e.to]));
  if (edits.length) { const ws = add('OCR corrections'); head(ws, 1, ['Sheet', 'Cell', 'Read as', 'Corrected to'], [30, 10, 40, 40]); edits.forEach((e, i) => { ws.getRow(i + 2).values = e; }); }
  return wb.xlsx.writeBuffer();
}

/** "Dr Bank / Cr Unrealised FX" for the actual entry. */
export function drcr(it, cfg) {
  const ls = it.mode === 'legs' ? it.legs : [it.fx, ...it.legs]; const nm = (k) => [...new Set(k)].join(', ');
  const dr = ls.filter((l) => l.d - l.c > 0).map((l) => l.account); const cr = ls.filter((l) => l.d - l.c < 0).map((l) => l.account);
  if (it.mode === 'legs') (it.amount > 0 ? cr : dr).push(it.fx.account);
  if (!it.legs.length) { const other = it.drivers[0] ? it.drivers[0] : 'not identified'; (it.amount > 0 ? dr : cr).push(other); }
  void cfg; return `Dr ${nm(dr)} / Cr ${nm(cr)}`;
}
export function treatment(it, cfg) {
  if (it.nature === EXCL) return 'Excluded from analysis'; if (it.undecided) return 'Needs decision, no adjustment';
  if (it.nature === CAP) return it.amount > 0 ? 'Not taxable: deduct gain' : 'Not deductible: add back loss';
  if (cfg.optOut && it.status === UNREAL) return it.amount > 0 ? 'Unrealised: deduct gain until realised' : 'Unrealised: add back loss until realised';
  return it.amount > 0 ? 'Taxable: no adjustment' : 'Deductible: no adjustment';
}
const treatF = (r, O) => `IF(J${r}="${EXCL}","Excluded from analysis",IF(OR(J${r}="${REVIEW}",AND(J${r}="${REV}",${O}="Yes",M${r}="${UNK}")),"Needs decision, no adjustment",IF(J${r}="${CAP}",IF(G${r}>0,"Not taxable: deduct gain","Not deductible: add back loss"),IF(AND(${O}="Yes",M${r}="${UNREAL}"),IF(G${r}>0,"Unrealised: deduct gain until realised","Unrealised: add back loss until realised"),IF(G${r}>0,"Taxable: no adjustment","Deductible: no adjustment")))))`;
void isoDate;
