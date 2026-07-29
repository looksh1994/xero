/**
 * BalanceSheet.js — the statement of position.
 *
 * THE CRITICAL MECHANIC: assets = liabilities + equity only holds if the
 * current period's profit is closed into equity. Assets reflect every
 * transaction ever posted, but equity accounts only hold capital contributions
 * and prior-year retained earnings — the profit earned since the last close is
 * sitting in revenue and expense accounts, which do not appear here.
 *
 * So the statement adds two derived equity lines:
 *   - Retained earnings brought forward: net profit of everything before the
 *     period start;
 *   - Profit for the period: net profit within the period.
 *
 * Together they capture the entire P&L, and the statement balances. This is
 * done as a CALCULATION rather than a year-end closing journal, so there is no
 * ritual the user can forget to perform and no window during which the report
 * is wrong.
 *
 * The out-of-balance check at the foot is not decoration. If it ever fires,
 * something is genuinely broken and the number shown is the size of the
 * problem.
 */

import { html, useState, useEffect, useMemo } from '../../ui/html.js';
import { session } from '../../app/session.js';
import { Money, EmptyState, Banner } from '../../components/primitives.js';
import { ReportControls, ReportHeading } from '../../components/ReportControls.js';
import { positionTotals, netProfit, accountTotals, toNatural } from '../../domain/reports/balances.js';
import { SUBTYPE_INDEX, ACCOUNT_TYPE, SYSTEM_ROLE, TABLES } from '../../data/schema.js';
import { datePresets, today } from '../../utils/dates.js';
import { exportReport, headerRow, moneyCell } from '../../app/export-report.js';

export function BalanceSheet() {
  const fyStart = Number(session.settings.fiscalYearStartMonth || 1);
  const [range, setRange] = useState(() => {
    const p = datePresets(today(), fyStart).find((x) => x.key === 'this-year');
    return { from: p.from, to: p.to };
  });
  const [journals, setJournals] = useState(null);

  useEffect(() => {
    let alive = true;
    session.store.queryJournals({}).then((j) => { if (alive) setJournals(j); });
    return () => { alive = false; };
  }, []);

  const report = useMemo(
    () => (journals ? buildBalanceSheet(journals, session.accounts, session.accountsById, range) : null),
    [journals, range],
  );

  if (!journals) return html`<div class="card"><div class="card__body muted">Loading…</div></div>`;

  const hasData = report && (report.assets.total || report.liabilities.total || report.equity.total);

  return html`
    <div class="stack">
      <${ReportControls} range=${range} onChange=${setRange} showTags=${false}
        actions=${html`
          <button class="btn btn--sm" disabled=${!hasData}
            onClick=${() => exportReport('balance-sheet', 'Balance Sheet', balanceSheetRows(report), range)}>
            Export Excel
          </button>
        `} />

      <div class="card">
        <div class="card__body">
          <${ReportHeading} title="Balance Sheet" range=${range} asAt=${true} />

          ${!hasData ? html`
            <${EmptyState} title="Nothing to report yet"
              body="Once transactions are posted, this shows what you own and what you owe as at the end date." />
          ` : html`
            ${Math.abs(report.difference) > 0 ? html`
              <${Banner} tone="danger" title="The balance sheet does not balance">
                Assets exceed liabilities plus equity by
                ${' '}<${Money} minor=${report.difference} currency=${session.baseCurrency} />
                ${' '}${session.baseCurrency}. This should be impossible — every entry is
                validated as balanced before it is stored. Please report it.
              <//>
            ` : null}

            <table class="table">
              <thead>
                <tr>
                  <th>Account</th>
                  <th style="width:160px" class="num">${session.baseCurrency}</th>
                </tr>
              </thead>
              <tbody>
                ${section('Assets', report.assets)}
                ${section('Liabilities', report.liabilities)}
                ${subtotalRow('Net assets', report.netAssets)}
                ${section('Equity', report.equity, report.derivedEquity)}
                <tr>
                  <td class="strong" style="padding-top:14px;font-size:14px">Total equity</td>
                  <td class="num num--grand" style="padding-top:14px">
                    <${Money} minor=${report.equity.total} currency=${session.baseCurrency} />
                  </td>
                </tr>
              </tbody>
            </table>

            <p class="tiny muted" style="margin-top:12px;line-height:1.6">
              Net assets (what you own less what you owe) equals total equity.
              Profit for the period is calculated from the revenue and expense
              accounts rather than requiring a year-end closing journal — so the
              statement is correct on any date, with nothing to remember to run.
            </p>
          `}
        </div>
      </div>
    </div>
  `;
}

function section(label, block, derived) {
  if (!block.groups.length && !(derived && derived.length)) return null;
  return html`
    <${Rows}>
      <tr><td colspan="2" class="strong" style="padding-top:14px;font-size:13px">${label}</td></tr>
      ${block.groups.map((group) => html`
        <${Rows} key=${group.subType}>
          <tr><td colspan="2" class="small muted" style="padding-left:14px;padding-top:8px">
            ${(SUBTYPE_INDEX[group.subType] || {}).label || group.subType}
          </td></tr>
          ${group.accounts.map(({ account, amount }) => html`
            <tr key=${account.id}>
              <td class="small" style="padding-left:28px">
                <span class="code">${account.code}</span> ${account.name}
              </td>
              <td><${Money} minor=${amount} currency=${session.baseCurrency} /></td>
            </tr>
          `)}
        <//>
      `)}
      ${(derived || []).map((row) => html`
        <tr key=${row.label}>
          <td class="small" style="padding-left:28px">
            ${row.label}
            <span class="cell-sub">${row.note}</span>
          </td>
          <td><${Money} minor=${row.amount} currency=${session.baseCurrency} /></td>
        </tr>
      `)}
      <tr>
        <td class="small strong" style="padding-left:14px">Total ${label.toLowerCase()}</td>
        <td class="num num--total"><${Money} minor=${block.total} currency=${session.baseCurrency} /></td>
      </tr>
    <//>
  `;
}

function subtotalRow(label, amount) {
  return html`
    <tr>
      <td class="strong" style="padding-top:10px">${label}</td>
      <td class="num num--total" style="padding-top:10px">
        <${Money} minor=${amount} currency=${session.baseCurrency} />
      </td>
    </tr>
  `;
}

function Rows({ children }) { return children; }

/* ------------------------------------------------------------------ */

/**
 * Build the statement.
 * @param {import('../../data/schema.js').JournalWithLines[]} journals
 * @param {import('../../data/schema.js').Account[]} accounts
 * @param {Map<string, import('../../data/schema.js').Account>} accountsById
 * @param {{from: string, to: string}} range
 */
export function buildBalanceSheet(journals, accounts, accountsById, range) {
  const totals = positionTotals(journals, range.to);

  const collect = (type) => {
    /** @type {Map<string, any>} */
    const groups = new Map();
    let total = 0;
    for (const account of accounts) {
      if (account.type !== type) continue;
      const raw = totals.get(account.id);
      if (raw === undefined || raw === 0) continue;
      const amount = toNatural(raw, account.type);
      if (!groups.has(account.subType)) {
        groups.set(account.subType, { subType: account.subType, accounts: [], total: 0 });
      }
      const group = groups.get(account.subType);
      group.accounts.push({ account, amount });
      group.total += amount;
      total += amount;
    }
    return { groups: [...groups.values()], total };
  };

  const assets = collect(ACCOUNT_TYPE.ASSET);
  const liabilities = collect(ACCOUNT_TYPE.LIABILITY);
  const equity = collect(ACCOUNT_TYPE.EQUITY);

  // Profit earned BEFORE the period start, and profit earned DURING it.
  // Together these are the whole P&L, which is what makes the statement balance.
  const priorJournals = journals.filter((j) => j.date < range.from);
  const periodJournals = journals.filter((j) => j.date >= range.from && j.date <= range.to);

  const broughtForward = netProfit(accountTotals(priorJournals, {}), accountsById);
  const periodProfit = netProfit(accountTotals(periodJournals, {}), accountsById);

  // Any retained-earnings account the user has posted to directly is already
  // inside `equity`; the derived lines cover only the unclosed P&L.
  const derivedEquity = [];
  if (broughtForward !== 0) {
    derivedEquity.push({
      label: 'Retained earnings brought forward',
      note: `Accumulated profit up to ${range.from}`,
      amount: broughtForward,
    });
  }
  derivedEquity.push({
    label: 'Profit for the period',
    note: 'Revenue less expenses for the dates shown',
    amount: periodProfit,
  });

  equity.total += broughtForward + periodProfit;

  const netAssets = assets.total - liabilities.total;
  const difference = netAssets - equity.total;

  return {
    assets, liabilities, equity, derivedEquity,
    netAssets, broughtForward, periodProfit, difference,
  };
}

function balanceSheetRows(report) {
  const rows = [headerRow(['Account code', 'Account', `Amount ${session.baseCurrency}`])];

  const push = (label, block, derived) => {
    rows.push(['', { v: label, t: 's', bold: true }, '']);
    for (const group of block.groups) {
      for (const { account, amount } of group.accounts) {
        rows.push([account.code, account.name, moneyCell(amount)]);
      }
    }
    for (const row of derived || []) rows.push(['', row.label, moneyCell(row.amount)]);
    rows.push(['', { v: `Total ${label}`, t: 's', bold: true }, moneyCell(block.total)]);
  };

  push('Assets', report.assets);
  push('Liabilities', report.liabilities);
  rows.push(['', { v: 'Net assets', t: 's', bold: true }, moneyCell(report.netAssets)]);
  push('Equity', report.equity, report.derivedEquity);
  rows.push([]);
  // Exported so the reader can see the statement balances, not just be told.
  rows.push(['', { v: 'Check: net assets less total equity', t: 's', bold: true }, moneyCell(report.difference)]);
  return rows;
}
