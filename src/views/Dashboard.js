/**
 * Dashboard.js — the at-a-glance home screen.
 *
 * Answers, in the order people actually ask them:
 *   1. How much money do I have?          → stat tiles per bank account
 *   2. Am I making or losing money?       → P&L snapshot for the period
 *   3. What is the trend?                 → income vs expenses by month
 *   4. Where is it going?                 → top categories
 *   5. What just happened?                → recent transactions
 *   6. What needs my attention?           → unreconciled, drafts, due recurring
 *
 * Every figure is computed by the SAME report functions the statements use, so
 * the dashboard can never quietly disagree with the P&L.
 */

import { html, useState, useEffect, useMemo } from '../ui/html.js';
import { session } from '../app/session.js';
import { Money, Chip, EmptyState } from '../components/primitives.js';
import {
  ChartCard, ChartTable, LineChart, GroupedBarChart, BarList, StatTile,
  Legend, seriesColor,
} from '../components/charts.js';
import { movementTotals, positionTotals, toNatural, accountTotals } from '../domain/reports/balances.js';
import { buildProfitLoss } from './reports/ProfitLoss.js';
import { cashAt, isCashAccount } from '../domain/reports/cashflow.js';
import { dueTemplates } from '../domain/recurring.js';
import { TABLES, ACCOUNT_TYPE, JOURNAL_STATUS, BANK_LINE_STATUS } from '../data/schema.js';
import {
  today, startOfMonth, endOfMonth, addMonths, monthsInRange, formatMonth, financialYear, formatDate,
} from '../utils/dates.js';
import { formatAmount } from '../domain/money.js';

export function Dashboard() {
  const [data, setData] = useState(null);

  useEffect(() => {
    let alive = true;
    Promise.all([
      session.store.queryJournals({}),
      session.store.all(TABLES.BANK_STATEMENT_LINES),
      session.store.all(TABLES.RECURRING_TEMPLATES),
    ]).then(([journals, bankLines, templates]) => {
      if (alive) setData({ journals, bankLines, templates });
    });
    return () => { alive = false; };
  }, []);

  const view = useMemo(() => (data ? buildDashboard(data) : null), [data]);

  if (!view) return html`<div class="card"><div class="card__body muted">Loading…</div></div>`;

  if (!view.hasAnyData) {
    return html`
      <div class="card">
        <${EmptyState}
          title="Nothing recorded yet"
          body="Once you record transactions, this page shows your balances, whether you are making money, and where it is going."
          action=${html`
            <div class="flex" style="justify-content:center;gap:8px">
              <a class="btn btn--primary" href="#/spend">Record a payment</a>
              <a class="btn" href="#/reconcile">Import a statement</a>
            </div>
          `} />
      </div>
    `;
  }

  return html`
    <div class="stack--lg stack">

      ${view.attention.length ? html`
        <div class="card">
          <div class="card__body" style="padding:13px 17px">
            <div class="flex" style="flex-wrap:wrap;gap:16px">
              <span class="tiny muted nowrap" style="align-self:center">Needs attention</span>
              ${view.attention.map((item) => html`
                <a key=${item.label} class="flex small" href=${item.href} style="gap:7px">
                  <${Chip} tone=${item.tone}>${item.count}<//>
                  ${item.label}
                </a>
              `)}
            </div>
          </div>
        </div>
      ` : null}

      <!-- 1. What have I got? -->
      <div>
        <h2 style="margin-bottom:10px">Cash and bank</h2>
        <div class="grid grid--4">
          ${view.bankTiles.map((tile, i) => html`
            <${StatTile} key=${tile.label} label=${tile.label} value=${tile.value}
              currency=${session.baseCurrency} accent=${seriesColor(i)} />
          `)}
          <${StatTile} label="Total" value=${view.totalCash} currency=${session.baseCurrency}
            hint=${`as at ${formatDate(view.asAt)}`} />
        </div>
      </div>

      <!-- 2. Am I making money? -->
      <div>
        <h2 style="margin-bottom:10px">
          This month
          <span class="tiny muted" style="font-weight:400"> · ${formatMonth(view.thisMonth)}</span>
        </h2>
        <div class="grid grid--3">
          <${StatTile} label="Income" value=${view.month.revenue} currency=${session.baseCurrency}
            accent=${seriesColor(2)} />
          <${StatTile} label="Expenses" value=${view.month.expenses} currency=${session.baseCurrency}
            accent=${seriesColor(1)} />
          <${StatTile} label=${view.month.profit >= 0 ? 'Surplus' : 'Deficit'}
            value=${view.month.profit} currency=${session.baseCurrency}
            hint=${`${formatAmount(view.year.profit, session.baseCurrency)} this financial year`} />
        </div>
      </div>

      <!-- 3. Trend -->
      <div class="grid grid--2">
        <${ChartCard}
          title="Income and expenses"
          subtitle=${`Last ${view.series.length} months, ${session.baseCurrency}`}
          empty=${view.series.every((m) => m.revenue === 0 && m.expenses === 0)}
          emptyText="No income or expenses recorded in the last 12 months."
          table=${html`
            <${ChartTable}
              columns=${['Month', 'Income', 'Expenses', 'Net']}
              rows=${view.series.map((m) => [
                formatMonth(m.month),
                formatAmount(m.revenue, session.baseCurrency),
                formatAmount(m.expenses, session.baseCurrency),
                formatAmount(m.profit, session.baseCurrency),
              ])} />
          `}>
          <${GroupedBarChart}
            groups=${view.series.map((m) => ({ label: formatMonth(m.month), values: [m.revenue, m.expenses] }))}
            seriesNames=${['Income', 'Expenses']}
            currency=${session.baseCurrency} />
          <${Legend} items=${[
            { label: 'Income', color: seriesColor(0) },
            { label: 'Expenses', color: seriesColor(1) },
          ]} />
        <//>

        <${ChartCard}
          title="Cash balance"
          subtitle=${`End of each month, ${session.baseCurrency}`}
          empty=${view.cashSeries.every((p) => p.value === 0)}
          emptyText="No bank activity recorded yet."
          table=${html`
            <${ChartTable}
              columns=${['Month', 'Balance']}
              rows=${view.cashSeries.map((p) => [p.label, formatAmount(p.value, session.baseCurrency)])} />
          `}>
          <${LineChart} points=${view.cashSeries} currency=${session.baseCurrency}
            color=${seriesColor(0)} />
        <//>
      </div>

      <!-- 4. Where is it going? -->
      <div class="grid grid--2">
        <${ChartCard}
          title="Top expenses"
          subtitle=${`This financial year, ${session.baseCurrency}`}
          empty=${view.topExpenses.length === 0}
          emptyText="No expenses recorded this financial year."
          table=${html`
            <${ChartTable}
              columns=${['Account', 'Amount']}
              rows=${view.topExpenses.map((e) => [e.label, formatAmount(e.value, session.baseCurrency)])} />
          `}>
          <${BarList} items=${view.topExpenses} currency=${session.baseCurrency} />
        <//>

        <div class="card">
          <div class="card__head">
            <h2 class="grow">Recent transactions</h2>
            <a class="btn btn--sm btn--ghost" href="#/transactions">See all</a>
          </div>
          ${view.recent.length === 0 ? html`
            <div class="card__body"><p class="small muted">Nothing recorded yet.</p></div>
          ` : html`
            <table class="table">
              <tbody>
                ${view.recent.map((j) => html`
                  <tr key=${j.id}>
                    <td class="small nowrap" style="width:88px">${j.date}</td>
                    <td class="small">
                      <span class="truncate" style="display:block">
                        ${j.narration || j.reference || '(no description)'}
                      </span>
                      ${j.contactId ? html`
                        <span class="cell-sub">${session.contactName(j.contactId)}</span>
                      ` : null}
                    </td>
                    <td style="width:120px">
                      <${Money} minor=${j.amount} currency=${session.baseCurrency} colour=${false} />
                    </td>
                  </tr>
                `)}
              </tbody>
            </table>
          `}
        </div>
      </div>
    </div>
  `;
}

/* ------------------------------------------------------------------ */

/**
 * Assemble everything the dashboard shows.
 * Pure: takes stored data, returns view data. No I/O, so it is testable.
 *
 * @param {{journals: object[], bankLines: object[], templates: object[]}} data
 */
export function buildDashboard({ journals, bankLines, templates }) {
  const asAt = today();
  const fyStart = Number(session.settings.fiscalYearStartMonth || 1);
  const fy = financialYear(asAt, fyStart);
  const thisMonth = asAt.slice(0, 7);

  const posted = journals.filter((j) => j.status === JOURNAL_STATUS.POSTED);
  const hasAnyData = journals.length > 0;

  /* ---- cash ---- */
  const positions = positionTotals(journals, asAt);
  const bankTiles = session.accounts
    .filter((a) => isCashAccount(a) && !a.isArchived)
    .map((a) => ({ label: a.name, value: toNatural(positions.get(a.id) || 0, a.type) }))
    .filter((t) => t.value !== 0 || session.bankAccounts().length <= 3)
    .slice(0, 3);
  const totalCash = cashAt(journals, session.accountsById, asAt);

  /* ---- P&L snapshots, using the same builder as the statement ---- */
  const monthPl = buildProfitLoss(
    movementTotals(journals, { dateFrom: startOfMonth(asAt), dateTo: endOfMonth(asAt) }),
    session.accounts,
  );
  const yearPl = buildProfitLoss(
    movementTotals(journals, { dateFrom: fy.from, dateTo: fy.to }),
    session.accounts,
  );

  const month = {
    revenue: monthPl.revenue.total + monthPl.otherIncome.total,
    expenses: monthPl.costOfSales.total + monthPl.expenses.total + monthPl.otherExpenses.total,
    profit: monthPl.netProfit,
  };
  const year = { profit: yearPl.netProfit };

  /* ---- 12-month series ---- */
  const seriesFrom = addMonths(startOfMonth(asAt), -11);
  const months = monthsInRange(seriesFrom, asAt);

  const series = months.map((m) => {
    const totals = movementTotals(journals, { dateFrom: `${m}-01`, dateTo: endOfMonth(`${m}-01`) });
    let revenue = 0;
    let expenses = 0;
    for (const [accountId, raw] of totals) {
      const account = session.account(accountId);
      if (!account) continue;
      if (account.type === ACCOUNT_TYPE.REVENUE) revenue += -raw;
      else if (account.type === ACCOUNT_TYPE.EXPENSE) expenses += raw;
    }
    return { month: m, revenue, expenses, profit: revenue - expenses };
  });

  const cashSeries = months.map((m) => ({
    label: formatMonth(m),
    value: cashAt(journals, session.accountsById, endOfMonth(`${m}-01`)),
  }));

  /* ---- top expenses this financial year ---- */
  const yearTotals = accountTotals(journals, { dateFrom: fy.from, dateTo: fy.to });
  const topExpenses = [...yearTotals]
    .map(([accountId, raw]) => {
      const account = session.account(accountId);
      if (!account || account.type !== ACCOUNT_TYPE.EXPENSE) return null;
      return { label: account.name, value: toNatural(raw, account.type) };
    })
    .filter((e) => e && e.value > 0)
    .sort((a, b) => b.value - a.value)
    .slice(0, 6);

  /* ---- recent ---- */
  const recent = posted.slice(0, 6).map((j) => ({
    ...j,
    amount: j.lines.filter((l) => l.baseAmountMinor > 0).reduce((s, l) => s + l.baseAmountMinor, 0),
  }));

  /* ---- what needs attention ---- */
  const attention = [];
  const unmatched = bankLines.filter((l) => l.status === BANK_LINE_STATUS.UNMATCHED).length;
  if (unmatched) {
    attention.push({ label: 'bank lines to reconcile', count: unmatched, href: '#/reconcile', tone: 'butter' });
  }
  const drafts = journals.filter((j) => j.status === JOURNAL_STATUS.DRAFT).length;
  if (drafts) {
    attention.push({ label: 'draft transactions', count: drafts, href: '#/transactions', tone: 'sky' });
  }
  const due = dueTemplates(templates || [], asAt).reduce((n, d) => n + d.dates.length, 0);
  if (due) {
    attention.push({ label: 'recurring due', count: due, href: '#/recurring', tone: 'peach' });
  }
  const suspense = session.accountForRole('SUSPENSE');
  if (suspense) {
    const parked = positions.get(suspense.id) || 0;
    if (parked !== 0) {
      attention.push({ label: 'in suspense', count: '!', href: '#/ledger', tone: 'rose' });
    }
  }

  return {
    asAt, thisMonth, hasAnyData, bankTiles, totalCash,
    month, year, series, cashSeries, topExpenses, recent, attention,
  };
}
