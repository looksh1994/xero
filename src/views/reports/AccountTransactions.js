/**
 * AccountTransactions.js — the general ledger detail report.
 *
 * Every posting to a chosen account over a date range, with a running balance
 * that CONTINUES from the account's history rather than restarting at zero.
 * The opening balance line is what makes the report auditable: you can tie the
 * closing figure here to the Balance Sheet.
 *
 * The contra-account column ("what was this against?") is the single most
 * useful thing in a general ledger, and the reason this report beats scrolling
 * the transaction list.
 */

import { html, useState, useEffect, useMemo } from '../../ui/html.js';
import { session } from '../../app/session.js';
import { Money, EmptyState, Chip } from '../../components/primitives.js';
import { ReportControls, ReportHeading } from '../../components/ReportControls.js';
import { accountLedger, toNatural } from '../../domain/reports/balances.js';
import { datePresets, today, formatDate } from '../../utils/dates.js';
import { exportReport, headerRow, moneyCell, dateCell } from '../../app/export-report.js';
import { formatAmount } from '../../domain/money.js';

export function AccountTransactions() {
  const fyStart = Number(session.settings.fiscalYearStartMonth || 1);
  const [range, setRange] = useState(() => {
    const p = datePresets(today(), fyStart).find((x) => x.key === 'this-year');
    return { from: p.from, to: p.to };
  });
  const [accountId, setAccountId] = useState('');
  const [journals, setJournals] = useState(null);

  useEffect(() => {
    let alive = true;
    session.store.queryJournals({}).then((j) => { if (alive) setJournals(j); });
    return () => { alive = false; };
  }, []);

  // Default to the first bank account — the one people look at most.
  useEffect(() => {
    if (accountId) return;
    const first = session.bankAccounts()[0] || session.activeAccounts()[0];
    if (first) setAccountId(first.id);
  }, [session.accounts.length]);

  const account = session.account(accountId);

  const ledger = useMemo(
    () => (journals && accountId
      ? accountLedger(journals, accountId, { dateFrom: range.from, dateTo: range.to })
      : null),
    [journals, accountId, range],
  );

  if (!journals) return html`<div class="card"><div class="card__body muted">Loading…</div></div>`;

  return html`
    <div class="stack">
      <${ReportControls} range=${range} onChange=${setRange} showTags=${false} showContacts=${false}
        showCurrency=${false}
        actions=${html`
          <button class="btn btn--sm" disabled=${!ledger || !ledger.rows.length}
            onClick=${() => exportReport(
              `account-${account ? account.code : ''}`,
              account ? `${account.code} ${account.name}` : 'Account transactions',
              ledgerRows(ledger), range,
            )}>
            Export Excel
          </button>
        `} />

      <div class="card">
        <div class="card__body" style="padding-bottom:0">
          <div style="max-width:380px">
            <div class="field__label">Account</div>
            <select class="select" value=${accountId} onChange=${(e) => setAccountId(e.target.value)}>
              ${['ASSET', 'LIABILITY', 'EQUITY', 'REVENUE', 'EXPENSE'].map((type) => {
                const list = session.accounts.filter((a) => a.type === type && !a.isArchived);
                if (!list.length) return null;
                return html`
                  <optgroup key=${type} label=${type[0] + type.slice(1).toLowerCase()}>
                    ${list.map((a) => html`
                      <option key=${a.id} value=${a.id}>${a.code} · ${a.name}</option>
                    `)}
                  </optgroup>
                `;
              })}
            </select>
          </div>
        </div>

        <div class="card__body">
          ${!account ? html`
            <${EmptyState} title="Choose an account" body="Pick an account to see every posting to it." />
          ` : html`
            <${ReportHeading} title=${`${account.code} · ${account.name}`} range=${range} />

            ${!ledger.rows.length ? html`
              <${EmptyState} title="No postings in this period"
                body=${`The opening balance was ${formatAmount(toNatural(ledger.opening, account.type), session.baseCurrency)} ${session.baseCurrency} and did not change.`} />
            ` : html`
              <table class="table">
                <thead>
                  <tr>
                    <th style="width:96px">Date</th>
                    <th>Description</th>
                    <th style="width:170px">Against</th>
                    <th style="width:104px" class="num">Debit</th>
                    <th style="width:104px" class="num">Credit</th>
                    <th style="width:118px" class="num">Balance</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td class="small soft nowrap">${formatDate(range.from)}</td>
                    <td class="small strong" colspan="4">Opening balance</td>
                    <td class="num strong">
                      <${Money} minor=${ledger.opening} currency=${session.baseCurrency} />
                    </td>
                  </tr>

                  ${ledger.rows.map((row, i) => html`
                    <tr key=${`${row.journal.id}-${row.line.id}-${i}`}>
                      <td class="small nowrap">${row.journal.date}</td>
                      <td class="small">
                        ${row.line.description || row.journal.narration || row.journal.reference || '—'}
                        ${row.journal.contactId ? html`
                          <span class="cell-sub">${session.contactName(row.journal.contactId)}</span>
                        ` : null}
                      </td>
                      <td class="small soft">
                        ${row.contra.length === 0 ? '—'
                          : row.contra.length === 1 ? session.accountName(row.contra[0])
                          : html`<span title=${row.contra.map((id) => session.accountName(id)).join(', ')}>
                              ${row.contra.length} accounts
                            </span>`}
                        ${row.line.currency !== session.baseCurrency ? html`
                          <span class="cell-sub">
                            ${formatAmount(row.line.amountMinor, row.line.currency)} ${row.line.currency}
                            @ ${Number(row.line.fxRate.toFixed(6))}
                          </span>
                        ` : null}
                      </td>
                      <td>${row.line.baseAmountMinor > 0
                        ? html`<${Money} minor=${row.line.baseAmountMinor} currency=${session.baseCurrency} colour=${false} />`
                        : html`<span class="num muted">—</span>`}</td>
                      <td>${row.line.baseAmountMinor < 0
                        ? html`<${Money} minor=${-row.line.baseAmountMinor} currency=${session.baseCurrency} colour=${false} />`
                        : html`<span class="num muted">—</span>`}</td>
                      <td><${Money} minor=${row.balance} currency=${session.baseCurrency} /></td>
                    </tr>
                  `)}

                  <tr>
                    <td class="small soft nowrap">${formatDate(range.to)}</td>
                    <td class="small strong" colspan="4">Closing balance</td>
                    <td class="num num--grand">
                      <${Money} minor=${ledger.closing} currency=${session.baseCurrency} />
                    </td>
                  </tr>
                </tbody>
              </table>

              <p class="tiny muted" style="margin-top:10px;line-height:1.6">
                Balances are shown as raw ledger figures — debits positive, credits
                negative — so the running total adds up exactly as the postings do.
                On the Balance Sheet and P&amp;L the same account is presented in its
                natural direction, which for
                ${account.type === 'REVENUE' || account.type === 'LIABILITY' || account.type === 'EQUITY'
                  ? ` a ${account.type.toLowerCase()} account means the opposite sign.`
                  : ' this account is the same sign.'}
              </p>
            `}
          `}
        </div>
      </div>
    </div>
  `;
}

function ledgerRows(ledger) {
  const bold = (text) => ({ v: text, t: 's', bold: true });
  const base = session.baseCurrency;

  const rows = [headerRow([
    'Date', 'Reference', 'Description', 'Against', 'Contact',
    `Debit ${base}`, `Credit ${base}`, `Balance ${base}`,
    'Original amount', 'Currency', 'Rate',
  ])];

  rows.push(['', '', bold('Opening balance'), '', '', '', '', moneyCell(ledger.opening), '', '', '']);

  for (const row of ledger.rows) {
    rows.push([
      dateCell(row.journal.date),
      row.journal.reference || '',
      row.line.description || row.journal.narration || '',
      row.contra.map((id) => session.accountName(id)).join('; '),
      session.contactName(row.journal.contactId) || '',
      row.line.baseAmountMinor > 0 ? moneyCell(row.line.baseAmountMinor) : '',
      row.line.baseAmountMinor < 0 ? moneyCell(-row.line.baseAmountMinor) : '',
      moneyCell(row.balance),
      // The original-currency figures are carried too, so a foreign entry can
      // be traced back to what was actually paid rather than only its
      // converted value.
      row.line.currency === base ? '' : moneyCell(row.line.amountMinor),
      row.line.currency,
      row.line.fxRate === 1 ? '' : { v: row.line.fxRate, t: 'n' },
    ]);
  }

  rows.push(['', '', bold('Closing balance'), '', '', '', '', moneyCell(ledger.closing), '', '', '']);
  return rows;
}
