/* Synthetic Xero-style files. No client data. */
export function demoFiles() {
  const A = {}; const post = (date, type, ref, desc, legs) => legs.forEach(([a, v]) => (A[a] ||= []).push([date, type, desc, ref, v > 0 ? v : '', v < 0 ? -v : '']));
  const [B, D, AR, AP, IT, IN, IU, LN, RG, UG, SL, CG, CAP] = ['DBS USD Account (091)', 'DBS SGD Account (090)', 'Trade Receivables (610)', 'Trade Payables (800)', 'Amount due from Holding Co - Trade (620)', 'Amount due to Director - Non-trade (850)', 'Amount due to Related Company (851)', 'USD Term Loan (900)', 'Realised Currency Gains (497)', 'Unrealised Currency Gains (498)', 'Sales (200)', 'Cost of Goods Sold (310)', 'Share Capital (970)'];
  post('02 Jan 2025', 'Manual Journal', 'JV-001', 'Share capital injected', [[D, 300000], [CAP, -300000]]);
  post('15 Jan 2025', 'Receivable Invoice', 'INV-1001', 'Sale USD 50,000 @1.3600', [[AR, 68000], [SL, -68000]]);
  post('10 Feb 2025', 'Payable Invoice', 'BILL-2001', 'Purchase USD 20,000 @1.3500', [[CG, 27000], [AP, -27000]]);
  post('28 Feb 2025', 'Receivable Payment', 'INV-1001', 'Receipt USD 50,000 @1.3450', [[B, 67250], [RG, 750], [AR, -68000]]);
  post('20 Mar 2025', 'Payable Payment', 'BILL-2001', 'Payment USD 20,000 @1.3380', [[AP, 27000], [B, -26760], [RG, -240]]);
  post('01 Apr 2025', 'Receive Money', 'LOAN-01', 'USD term loan drawdown USD 100,000', [[B, 134500], [LN, -134500]]);
  post('15 Jun 2025', 'Manual Journal', 'JV-010', 'Billing to holding company USD 30,000', [[IT, 38700], [SL, -38700]]);
  post('30 Jun 2025', 'Manual Journal', 'JV-011', 'Advance from director USD 40,000', [[B, 51200], [IN, -51200]]);
  post('30 Sep 2025', 'Manual Journal', 'JV-015', 'Expenses paid by related company USD 10,000', [[CG, 12900], [IU, -12900]]);
  post('01 Dec 2025', 'Receivable Invoice', 'INV-1055', 'Sale USD 60,000 @1.3000', [[AR, 78000], [SL, -78000]]);
  post('31 Dec 2025', 'Manual Journal', 'JV-031', 'Year end revaluation of bank', [[UG, 3190], [B, -3190]]);
  post('31 Dec 2025', 'Manual Journal', 'JV-032', 'Year end revaluation of loan', [[LN, 5500], [UG, -5500]]);
  post('31 Dec 2025', 'Manual Journal', 'JV-033', 'Year end revaluation of trade and related balances', [[AR, -900], [IT, -150], [IN, 400], [IU, 100], [UG, 550]]);
  const rows = [['Sample Trading Pte Ltd'], ['General Ledger Detail'], ['For the year ended 31 December 2025'], [], ['Date', 'Source', 'Description', 'Reference', 'Debit (SGD)', 'Credit (SGD)', 'Running Balance (SGD)']]; const net = {};
  Object.entries(A).forEach(([a, ls]) => { rows.push([a]); let b = 0; let d = 0; let c = 0; ls.forEach((l) => { b += (l[4] || 0) - (l[5] || 0); d += l[4] || 0; c += l[5] || 0; rows.push([...l, b]); }); rows.push([`Total ${a}`, '', '', '', d, c, b]); net[a] = b; rows.push([]); });
  const gross = -net[SL] - net[CG]; const fx = -net[RG] - net[UG];
  const pl = [['Sample Trading Pte Ltd'], ['Profit and Loss'], ['For the year ended 31 December 2025'], [], ['Account', '2025'], ['Trading Income'], ['Sales', -net[SL]], ['Total Trading Income', -net[SL]], [], ['Cost of Sales'], ['Cost of Goods Sold', net[CG]], ['Total Cost of Sales', net[CG]], [], ['Gross Profit', gross], [], ['Other gains and losses'], ['Realised Currency Gains', -net[RG]], ['Unrealised Currency Gains', -net[UG]], ['Total Other gains and losses', fx], [], ['Net Profit', gross + fx]];
  const n = (a) => a.replace(/ \(\d+\)$/, ''); const sec = (t, ks, s) => [[t], ...ks.map((k) => [n(k), s * net[k]]), [`Total ${t}`, s * ks.reduce((x, k) => x + net[k], 0)], []];
  const bs = [['Sample Trading Pte Ltd'], ['Balance Sheet'], ['As at 31 December 2025'], [], ['Account', '31 Dec 2025'], ...sec('Assets', [D, B, AR, IT], 1), ...sec('Liabilities', [AP, LN, IN, IU], -1), ['Equity'], ['Share Capital', -net[CAP]], ['Current Year Earnings', gross + fx], ['Total Equity', -net[CAP] + gross + fx]];
  return [{ file: 'Sample GL.xlsx', sheet: 'General Ledger Detail', rows }, { file: 'Sample PL.xlsx', sheet: 'Profit and Loss', rows: pl }, { file: 'Sample BS.xlsx', sheet: 'Balance Sheet', rows: bs }];
}
