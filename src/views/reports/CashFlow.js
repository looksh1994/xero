/**
 * CashFlow.js — the cash flow statement, with a toggle between methods.
 *
 * Both methods arrive at the same net change in cash by construction (see
 * domain/reports/cashflow.js). The reconciliation strip at the foot proves it
 * on the user's own data rather than asking them to take it on trust.
 */

import { html, useState, useEffect, useMemo } from '../../ui/html.js';
import { session } from '../../app/session.js';
import { Money, EmptyState, Banner } from '../../components/primitives.js';
import { ReportControls, ReportHeading } from '../../components/ReportControls.js';
import { buildCashFlow, describeAdjustment } from '../../domain/reports/cashflow.js';
import { datePresets, today } from '../../utils/dates.js';
import { exportReportSheets, headerRow, moneyCell } from '../../app/export-report.js';

export function CashFlow() {
  const fyStart = Number(session.settings.fiscalYearStartMonth || 1);
  const [range, setRange] = useState(() => {
    const p = datePresets(today(), fyStart).find((x) => x.key === 'this-year');
    return { from: p.from, to: p.to };
  });
  const [method, setMethod] = useState('indirect');
  const [journals, setJournals] = useState(null);

  useEffect(() => {
    let alive = true;
    session.store.queryJournals({}).then((j) => { if (alive) setJournals(j); });
    return () => { alive = false; };
  }, []);

  const report = useMemo(
    () => (journals ? buildCashFlow(journals, session.accountsById, range) : null),
    [journals, range],
  );

  if (!journals) return html`<div class="card"><div class="card__body muted">Loading…</div></div>`;

  const active = method === 'direct' ? report.direct : report.indirect;
  const hasData = report.opening !== 0 || report.closing !== 0 || active.total !== 0;

  return html`
    <div class="stack">
      <${ReportControls} range=${range} onChange=${setRange} showTags=${false} showContacts=${false}
        actions=${html`
          <button class="btn btn--sm" disabled=${!hasData}
            onClick=${() => exportReportSheets('cash-flow', 'Cash Flow Statement', [
              { name: 'Indirect', rows: indirectRows(report) },
              { name: 'Direct', rows: directRows(report) },
            ], range)}>
            Export Excel
          </button>
        `} />

      <div class="card">
        <div class="card__body">
          <${ReportHeading} title="Cash Flow Statement" range=${range} />

          <div class="flex" style="justify-content:center;gap:6px;margin-bottom:18px">
            ${[['indirect', 'Indirect'], ['direct', 'Direct']].map(([key, label]) => html`
              <button key=${key} class="btn btn--sm ${method === key ? 'btn--primary' : ''}"
                onClick=${() => setMethod(key)}>${label} method</button>
            `)}
          </div>

          <p class="small muted" style="text-align:center;max-width:520px;margin:0 auto 18px;line-height:1.6">
            ${method === 'indirect'
              ? 'Starts from profit and adjusts for the things that did not move cash. Answers "we made a profit — where did the money go?"'
              : 'Lists actual cash received and paid, grouped by what it was for. Answers "what came in, and what went out?"'}
          </p>

          ${!hasData ? html`
            <${EmptyState} title="No cash movement in this period"
              body="Nothing was received into or paid out of a bank or cash account between these dates." />
          ` : html`
            ${!active.reconciles ? html`
              <${Banner} tone="danger" title="The statement does not reconcile">
                This method reports a net change of
                ${' '}<${Money} minor=${active.total} currency=${session.baseCurrency} />, but the cash
                accounts actually moved by
                ${' '}<${Money} minor=${active.actual} currency=${session.baseCurrency} /> —
                a difference of <${Money} minor=${active.difference} currency=${session.baseCurrency} />.
                This should be impossible; please report it.
              <//>
            ` : null}

            ${method === 'indirect'
              ? html`<${IndirectView} report=${report.indirect} />`
              : html`<${DirectView} report=${report.direct} />`}

            <table class="table" style="margin-top:18px">
              <tbody>
                <tr>
                  <td class="strong">Net change in cash</td>
                  <td style="width:160px">
                    <${Money} minor=${active.total} currency=${session.baseCurrency} />
                  </td>
                </tr>
                <tr>
                  <td class="small soft">Cash at start of period</td>
                  <td><${Money} minor=${report.opening} currency=${session.baseCurrency} /></td>
                </tr>
                <tr>
                  <td class="strong">Cash at end of period</td>
                  <td class="num num--grand">
                    <${Money} minor=${report.closing} currency=${session.baseCurrency} />
                  </td>
                </tr>
              </tbody>
            </table>

            <p class="tiny muted" style="margin-top:10px;line-height:1.6">
              "Cash" means bank and cash accounts only. A credit card is
              reconcilable but is short-term borrowing, not cash, so it is
              treated as a financing balance rather than as money you hold.
              ${report.direct.total === report.indirect.total
                ? ' Both methods agree on the net change, as they must.'
                : ''}
            </p>
          `}
        </div>
      </div>
    </div>
  `;
}

/* ------------------------------------------------------------------ */

function IndirectView({ report }) {
  return html`
    <table class="table">
      <thead>
        <tr><th>Operating activities</th><th style="width:160px" class="num">${session.baseCurrency}</th></tr>
      </thead>
      <tbody>
        <tr>
          <td class="small" style="padding-left:14px">Net profit for the period</td>
          <td><${Money} minor=${report.profit} currency=${session.baseCurrency} /></td>
        </tr>

        ${report.workingCapital.length ? html`
          <tr><td colspan="2" class="small muted" style="padding-left:14px;padding-top:10px">
            Movements in working capital
          </td></tr>
          ${report.workingCapital.map((adj) => html`
            <tr key=${adj.account.id}>
              <td class="small" style="padding-left:28px">
                <span class="code">${adj.account.code}</span> ${adj.account.name}
                <span class="cell-sub">${describeAdjustment(adj.account, adj.amount)}</span>
              </td>
              <td><${Money} minor=${adj.amount} currency=${session.baseCurrency} /></td>
            </tr>
          `)}
        ` : null}

        <tr>
          <td class="small strong" style="padding-left:14px">Cash from operating activities</td>
          <td class="num num--total"><${Money} minor=${report.operatingTotal} currency=${session.baseCurrency} /></td>
        </tr>

        ${section('Investing activities', report.investing, report.investingTotal)}
        ${section('Financing activities', report.financing, report.financingTotal)}
      </tbody>
    </table>
  `;
}

function DirectView({ report }) {
  return html`
    <table class="table">
      <thead>
        <tr><th>Cash movements</th><th style="width:160px" class="num">${session.baseCurrency}</th></tr>
      </thead>
      <tbody>
        ${report.sections.map((s) => html`
          <${Rows} key=${s.activity}>
            <tr><td colspan="2" class="strong" style="padding-top:14px;font-size:13px">${s.label}</td></tr>
            ${s.accounts.map(({ account, amount }) => html`
              <tr key=${account.id}>
                <td class="small" style="padding-left:14px">
                  <span class="code">${account.code}</span> ${account.name}
                  <span class="cell-sub">${amount >= 0 ? 'Cash received' : 'Cash paid'}</span>
                </td>
                <td><${Money} minor=${amount} currency=${session.baseCurrency} /></td>
              </tr>
            `)}
            <tr>
              <td class="small strong" style="padding-left:14px">Total ${s.label.toLowerCase()}</td>
              <td class="num num--total"><${Money} minor=${s.total} currency=${session.baseCurrency} /></td>
            </tr>
          <//>
        `)}
      </tbody>
    </table>
  `;
}

function section(label, rows, total) {
  if (!rows.length) return null;
  return html`
    <${Rows}>
      <tr><td colspan="2" class="strong" style="padding-top:14px;font-size:13px">${label}</td></tr>
      ${rows.map((adj) => html`
        <tr key=${adj.account.id}>
          <td class="small" style="padding-left:14px">
            <span class="code">${adj.account.code}</span> ${adj.account.name}
          </td>
          <td><${Money} minor=${adj.amount} currency=${session.baseCurrency} /></td>
        </tr>
      `)}
      <tr>
        <td class="small strong" style="padding-left:14px">Total ${label.toLowerCase()}</td>
        <td class="num num--total"><${Money} minor=${total} currency=${session.baseCurrency} /></td>
      </tr>
    <//>
  `;
}

function Rows({ children }) { return children; }

/* ------------------------------------------------------------------ */

/** Both sheets end with the same reconciliation block, so a reader can see the
 *  two methods agree rather than being asked to trust it. */
function cashTail(report, total) {
  return [
    [],
    ['', { v: 'Net change in cash', t: 's', bold: true }, moneyCell(total)],
    ['', 'Cash at start of period', moneyCell(report.opening)],
    ['', { v: 'Cash at end of period', t: 's', bold: true }, moneyCell(report.closing)],
  ];
}

const bold = (text) => ({ v: text, t: 's', bold: true });

function indirectRows(report) {
  const r = report.indirect;
  const rows = [headerRow(['Section', 'Account', `Amount ${session.baseCurrency}`])];

  rows.push(['Operating', bold('Net profit for the period'), moneyCell(r.profit)]);
  for (const a of r.workingCapital) {
    rows.push(['Operating', `${a.account.code} ${a.account.name}`, moneyCell(a.amount)]);
  }
  rows.push(['Operating', bold('Cash from operating activities'), moneyCell(r.operatingTotal)]);

  for (const a of r.investing) {
    rows.push(['Investing', `${a.account.code} ${a.account.name}`, moneyCell(a.amount)]);
  }
  if (r.investing.length) rows.push(['Investing', bold('Total investing'), moneyCell(r.investingTotal)]);

  for (const a of r.financing) {
    rows.push(['Financing', `${a.account.code} ${a.account.name}`, moneyCell(a.amount)]);
  }
  if (r.financing.length) rows.push(['Financing', bold('Total financing'), moneyCell(r.financingTotal)]);

  return [...rows, ...cashTail(report, r.total)];
}

function directRows(report) {
  const rows = [headerRow(['Section', 'Account', `Amount ${session.baseCurrency}`])];
  for (const s of report.direct.sections) {
    for (const { account, amount } of s.accounts) {
      rows.push([s.label, `${account.code} ${account.name}`, moneyCell(amount)]);
    }
    rows.push([s.label, bold(`Total ${s.label}`), moneyCell(s.total)]);
  }
  return [...rows, ...cashTail(report, report.direct.total)];
}
