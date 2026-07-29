/**
 * ProfitLoss.js — the income statement.
 *
 * Structure follows the standard presentation, because it answers questions in
 * the order a reader asks them:
 *
 *     Revenue
 *   – Cost of sales
 *   = Gross profit
 *   – Operating expenses
 *   = Operating profit
 *   + Other income – Other expenses
 *   = Net profit
 *
 * Gross profit is only shown when there ARE cost-of-sales accounts with
 * activity. A services business has none, and a "Gross profit" line identical
 * to revenue is noise that makes the statement harder to read.
 */

import { html, useState, useEffect, useMemo } from '../../ui/html.js';
import { session } from '../../app/session.js';
import { Money, EmptyState } from '../../components/primitives.js';
import { ReportControls, ReportHeading } from '../../components/ReportControls.js';
import { movementTotals, toNatural } from '../../domain/reports/balances.js';
import { SUBTYPE_INDEX, ACCOUNT_TYPE, TABLES } from '../../data/schema.js';
import { datePresets, today } from '../../utils/dates.js';
import { exportReport, headerRow, moneyCell } from '../../app/export-report.js';

export function ProfitLoss() {
  const fyStart = Number(session.settings.fiscalYearStartMonth || 1);
  const [range, setRange] = useState(() => {
    const p = datePresets(today(), fyStart).find((x) => x.key === 'this-year');
    return { from: p.from, to: p.to };
  });
  const [filters, setFilters] = useState({ tagIds: [], contactIds: [], currency: '' });
  const [journals, setJournals] = useState(null);
  const [tagsByJournal, setTagsByJournal] = useState(new Map());

  useEffect(() => {
    let alive = true;
    Promise.all([
      session.store.queryJournals({}),
      session.store.all(TABLES.JOURNAL_TAGS),
    ]).then(([j, links]) => {
      if (!alive) return;
      const map = new Map();
      for (const l of links) {
        const bucket = map.get(l.journalId);
        if (bucket) bucket.push(l.tagId); else map.set(l.journalId, [l.tagId]);
      }
      setTagsByJournal(map);
      setJournals(j);
    });
    return () => { alive = false; };
  }, []);

  const report = useMemo(() => {
    if (!journals) return null;
    const totals = movementTotals(journals, { ...range, dateFrom: range.from, dateTo: range.to, ...filters }, tagsByJournal);
    return buildProfitLoss(totals, session.accounts);
  }, [journals, range, filters, tagsByJournal]);

  if (!journals) return html`<div class="card"><div class="card__body muted">Loading…</div></div>`;

  const hasActivity = report && (report.revenue.total || report.expenses.total
    || report.costOfSales.total || report.otherIncome.total || report.otherExpenses.total);

  return html`
    <div class="stack">
      <${ReportControls} range=${range} onChange=${setRange}
        filters=${filters} onFilters=${setFilters}
        actions=${html`
          <button class="btn btn--sm" disabled=${!hasActivity}
            onClick=${() => exportReport('profit-and-loss', 'Profit & Loss', profitLossRows(report), range)}>
            Export Excel
          </button>
        `} />

      <div class="card">
        <div class="card__body">
          <${ReportHeading} title="Profit & Loss" range=${range} />

          ${!hasActivity ? html`
            <${EmptyState} title="No activity in this period"
              body="Nothing was posted to a revenue or expense account between these dates." />
          ` : html`
            <table class="table">
              <thead>
                <tr>
                  <th>Account</th>
                  <th style="width:160px" class="num">${session.baseCurrency}</th>
                </tr>
              </thead>
              <tbody>
                ${section('Revenue', report.revenue)}
                ${report.costOfSales.groups.length ? html`
                  ${section('Cost of Sales', report.costOfSales)}
                  ${subtotal('Gross profit', report.grossProfit)}
                ` : null}
                ${section('Operating Expenses', report.expenses)}
                ${report.costOfSales.groups.length || report.otherIncome.groups.length
                  || report.otherExpenses.groups.length
                  ? subtotal('Operating profit', report.operatingProfit) : null}
                ${report.otherIncome.groups.length ? section('Other Income', report.otherIncome) : null}
                ${report.otherExpenses.groups.length ? section('Other Expenses', report.otherExpenses) : null}
                <tr>
                  <td class="strong" style="font-size:14px;padding-top:14px">Net profit</td>
                  <td class="num num--grand" style="padding-top:14px">
                    <${Money} minor=${report.netProfit} currency=${session.baseCurrency} />
                  </td>
                </tr>
              </tbody>
            </table>

            ${report.netProfit < 0 ? html`
              <p class="tiny muted" style="margin-top:10px">
                A negative net profit is a loss for the period.
              </p>
            ` : null}
          `}
        </div>
      </div>
    </div>
  `;
}

/** A group of accounts under a heading, with its own total. */
function section(label, block) {
  if (!block.groups.length) return null;
  return html`
    <${Rows}>
      <tr>
        <td colspan="2" class="strong" style="padding-top:14px;font-size:13px">${label}</td>
      </tr>
      ${block.groups.map((group) => html`
        <${Rows} key=${group.subType}>
          ${block.groups.length > 1 ? html`
            <tr><td colspan="2" class="small muted" style="padding-left:14px;padding-top:8px">
              ${(SUBTYPE_INDEX[group.subType] || {}).label || group.subType}
            </td></tr>
          ` : null}
          ${group.accounts.map(({ account, amount }) => html`
            <tr key=${account.id}>
              <td class="small" style="padding-left:${block.groups.length > 1 ? 28 : 14}px">
                <span class="code">${account.code}</span> ${account.name}
              </td>
              <td><${Money} minor=${amount} currency=${session.baseCurrency} /></td>
            </tr>
          `)}
        <//>
      `)}
      <tr>
        <td class="small strong" style="padding-left:14px">Total ${label.toLowerCase()}</td>
        <td class="num num--total"><${Money} minor=${block.total} currency=${session.baseCurrency} /></td>
      </tr>
    <//>
  `;
}

function subtotal(label, amount) {
  return html`
    <tr>
      <td class="strong" style="padding-top:10px">${label}</td>
      <td class="num num--total" style="padding-top:10px">
        <${Money} minor=${amount} currency=${session.baseCurrency} />
      </td>
    </tr>
  `;
}

/** Fragment helper so htm can return multiple sibling rows. */
function Rows({ children }) { return children; }

/* ------------------------------------------------------------------ */

/**
 * Assemble the statement from raw account totals.
 * Exported so the dashboard and the CSV exporter use the identical figures.
 *
 * @param {Map<string, number>} totals raw debit-positive sums
 * @param {import('../../data/schema.js').Account[]} accounts
 */
export function buildProfitLoss(totals, accounts) {
  const collect = (predicate) => {
    /** @type {Map<string, any>} */
    const groups = new Map();
    let total = 0;
    for (const account of accounts) {
      if (!predicate(account)) continue;
      const raw = totals.get(account.id);
      if (raw === undefined) continue;
      const amount = toNatural(raw, account.type);
      // An account that moved and netted back to zero is kept — that is
      // information. One with no postings at all is omitted.
      if (!groups.has(account.subType)) groups.set(account.subType, { subType: account.subType, accounts: [], total: 0 });
      const group = groups.get(account.subType);
      group.accounts.push({ account, amount });
      group.total += amount;
      total += amount;
    }
    return { groups: [...groups.values()], total };
  };

  const revenue = collect((a) => a.type === ACCOUNT_TYPE.REVENUE && a.subType === 'REVENUE');
  const otherIncome = collect((a) => a.type === ACCOUNT_TYPE.REVENUE && a.subType === 'OTHER_INCOME');
  const costOfSales = collect((a) => a.type === ACCOUNT_TYPE.EXPENSE && a.subType === 'COST_OF_SALES');
  const expenses = collect((a) => a.type === ACCOUNT_TYPE.EXPENSE && a.subType === 'EXPENSE');
  const otherExpenses = collect((a) => a.type === ACCOUNT_TYPE.EXPENSE && a.subType === 'OTHER_EXPENSE');

  const grossProfit = revenue.total - costOfSales.total;
  const operatingProfit = grossProfit - expenses.total;
  const netProfit = operatingProfit + otherIncome.total - otherExpenses.total;

  return { revenue, otherIncome, costOfSales, expenses, otherExpenses, grossProfit, operatingProfit, netProfit };
}

/**
 * Flatten the statement into worksheet rows.
 * Amounts are moneyCell() so Excel receives real numbers it can total —
 * the whole point of exporting a workbook rather than CSV.
 */
function profitLossRows(report) {
  const rows = [headerRow(['Account code', 'Account', `Amount ${session.baseCurrency}`])];

  const push = (label, block) => {
    if (!block.groups.length) return;
    rows.push(['', { v: label, t: 's', bold: true }, '']);
    for (const group of block.groups) {
      for (const { account, amount } of group.accounts) {
        rows.push([account.code, account.name, moneyCell(amount)]);
      }
    }
    rows.push(['', { v: `Total ${label}`, t: 's', bold: true }, moneyCell(block.total)]);
  };

  push('Revenue', report.revenue);
  push('Cost of Sales', report.costOfSales);
  if (report.costOfSales.groups.length) {
    rows.push(['', { v: 'Gross profit', t: 's', bold: true }, moneyCell(report.grossProfit)]);
  }
  push('Operating Expenses', report.expenses);
  rows.push(['', { v: 'Operating profit', t: 's', bold: true }, moneyCell(report.operatingProfit)]);
  push('Other Income', report.otherIncome);
  push('Other Expenses', report.otherExpenses);
  rows.push([]);
  rows.push(['', { v: 'Net profit', t: 's', bold: true }, moneyCell(report.netProfit)]);
  return rows;
}
