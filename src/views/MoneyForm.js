/**
 * MoneyForm.js — the Spend Money and Receive Money screens.
 *
 * One component serves both, because they differ only in direction: which side
 * the bank line lands on, and the wording. Building them as two near-identical
 * files would guarantee they drift apart.
 *
 * The user types only POSITIVE amounts. Which account is debited and which is
 * credited is decided by the transaction type in domain/transactions.js — the
 * user should never have to remember to type a minus sign, because getting
 * that wrong silently reverses a transaction.
 */

import { html, useState, useEffect, useMemo } from '../ui/html.js';
import { session } from '../app/session.js';
import { Field, Banner, IssueList, Money } from '../components/primitives.js';
import {
  AmountInput, AccountSelect, ContactSelect, DateInput, CurrencySelect, RateInput, TagPicker,
} from '../components/inputs.js';
import { buildMoneyJournal, blankMoneyForm, moneyFormFromJournal } from '../domain/transactions.js';
import { validateJournal, journalTotals } from '../domain/posting.js';
import { saveJournal, todayIso } from '../app/journal-service.js';
import { lookupRate } from '../domain/fx.js';
import { JOURNAL_TYPE, TABLES, JOURNAL_STATUS } from '../data/schema.js';
import { convert } from '../domain/money.js';

/**
 * @param {{kind: 'SPEND'|'RECEIVE', journalId?: string, onDone?: Function}} props
 */
export function MoneyForm({ kind, journalId, onDone }) {
  const isSpend = kind === JOURNAL_TYPE.SPEND;
  const [form, setForm] = useState(() => blankMoneyForm(todayIso(), session.baseCurrency));
  const [tagIds, setTagIds] = useState([]);
  const [rates, setRates] = useState([]);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState('');
  const [serverIssues, setServerIssues] = useState([]);
  const [loading, setLoading] = useState(Boolean(journalId));

  const set = (patch) => { setForm((f) => ({ ...f, ...patch })); setSaved(''); };

  /* ---- load stored rates, and the journal when editing ---- */

  useEffect(() => {
    session.store.all(TABLES.EXCHANGE_RATES).then(setRates);
  }, []);

  useEffect(() => {
    if (!journalId) return;
    let alive = true;
    (async () => {
      const journal = await session.store.getJournal(journalId);
      if (!alive || !journal) { setLoading(false); return; }
      setForm(moneyFormFromJournal(journal, session.accountsById));
      const links = await session.store.getBy(TABLES.JOURNAL_TAGS, 'journalId', journalId);
      if (alive) { setTagIds(links.map((l) => l.tagId)); setLoading(false); }
    })();
    return () => { alive = false; };
  }, [journalId]);

  /* ---- default the bank account to the first one available ---- */

  useEffect(() => {
    if (form.bankAccountId || journalId) return;
    const first = session.bankAccounts()[0];
    if (first) set({ bankAccountId: first.id });
  }, [session.accounts.length]);

  /* ---- rate suggestion when the currency is not the base ---- */

  const isForeign = form.currency !== session.baseCurrency;
  const suggestion = useMemo(() => (
    isForeign ? lookupRate(rates, form.currency, session.baseCurrency, form.date) : null
  ), [rates, form.currency, form.date, isForeign]);

  // Adopt a suggested rate automatically when the currency changes, so the
  // common case needs no typing. The user can still override it.
  useEffect(() => {
    if (!isForeign) { if (form.fxRate !== 1) set({ fxRate: 1 }); return; }
    if (suggestion && form.fxRate === 1) set({ fxRate: suggestion.rate });
  }, [form.currency, suggestion]);

  /* ---- build + validate live ---- */

  const draft = useMemo(() => buildMoneyJournal(form, kind, {
    baseCurrency: session.baseCurrency,
    userId: session.currentUserId,
  }), [form, kind]);

  const issues = useMemo(() => validateJournal(draft, session.postingContext()), [draft]);
  const errors = issues.filter((i) => i.severity === 'error');
  const totals = journalTotals(draft.lines);

  const rowTotal = form.rows.reduce((sum, r) => sum + (r.amountMinor || 0), 0);
  const baseTotal = isForeign
    ? convert(rowTotal, form.currency, session.baseCurrency, form.fxRate)
    : rowTotal;

  /* ---- row helpers ---- */

  const setRow = (i, patch) => {
    const rows = form.rows.map((r, idx) => (idx === i ? { ...r, ...patch } : r));
    set({ rows });
  };
  const addRow = () => set({
    rows: [...form.rows, { accountId: '', description: '', amountMinor: 0, contactId: '' }],
  });
  const removeRow = (i) => set({ rows: form.rows.filter((_, idx) => idx !== i) });

  /* ---- save ---- */

  async function submit(status) {
    setBusy(true);
    setServerIssues([]);
    const result = await saveJournal({ ...draft, status }, { tagIds });
    setBusy(false);

    if (!result.ok) { setServerIssues(result.issues); return; }

    if (onDone) { onDone(result.journal); return; }
    // Stay on the form and reset, so consecutive entries are fast to type.
    setSaved(status === JOURNAL_STATUS.DRAFT ? 'Saved as draft.' : 'Transaction recorded.');
    setForm(blankMoneyForm(form.date, session.baseCurrency, form.bankAccountId));
    setTagIds([]);
  }

  if (loading) return html`<div class="card"><div class="card__body muted">Loading…</div></div>`;

  const bankAccounts = session.bankAccounts();
  if (!bankAccounts.length) {
    return html`
      <${Banner} tone="warn" title="No bank accounts yet">
        Mark at least one account as a bank account in the chart of accounts before recording money in or out.
      <//>
    `;
  }

  const noun = isSpend ? 'Paid from' : 'Received into';
  const categoryLabel = isSpend ? 'What it was for' : 'What it was for';

  return html`
    <div class="stack">
      ${saved ? html`<${Banner} tone="ok">${saved}<//>` : null}
      <${IssueList} issues=${serverIssues.length ? serverIssues : issues.filter((i) => i.severity === 'warning')} />

      <div class="card">
        <div class="card__body">
          <div class="row">
            <${Field} label="Date" required>
              <${DateInput} value=${form.date} onChange=${(v) => set({ date: v })} />
            <//>
            <${Field} label=${noun} required>
              <${AccountSelect} value=${form.bankAccountId}
                filter=${(a) => a.isBank}
                onChange=${(v) => {
                  // Adopt the account's own currency — a HKD account cannot
                  // take a USD posting, so silently keeping the old currency
                  // would just produce a validation error the user has to
                  // decode.
                  const acc = session.account(v);
                  const currency = acc && acc.currency !== 'MULTI' ? acc.currency : form.currency;
                  set({ bankAccountId: v, currency, fxRate: currency === session.baseCurrency ? 1 : form.fxRate });
                }} />
            <//>
            <${Field} label=${isSpend ? 'Paid to' : 'Received from'}>
              <${ContactSelect} value=${form.contactId}
                type=${isSpend ? 'SUPPLIER' : 'CUSTOMER'}
                onChange=${(v) => set({ contactId: v })} />
            <//>
          </div>

          <div class="row">
            <${Field} label="Reference" hint="Cheque number, bank reference, invoice number.">
              <input class="input" value=${form.reference} onInput=${(e) => set({ reference: e.target.value })} />
            <//>
            <div style="flex:2">
              <${Field} label="Description">
                <input class="input" value=${form.narration}
                  placeholder=${isSpend ? 'What was this payment for?' : 'What was this receipt for?'}
                  onInput=${(e) => set({ narration: e.target.value })} />
              <//>
            </div>
            <div style="flex:0 0 110px">
              <${Field} label="Currency">
                <${CurrencySelect} value=${form.currency}
                  onChange=${(v) => set({ currency: v, fxRate: v === session.baseCurrency ? 1 : form.fxRate })} />
              <//>
            </div>
          </div>

          ${isForeign ? html`
            <${Field} label=${`Exchange rate (${form.currency} → ${session.baseCurrency})`}>
              <${RateInput} rate=${form.fxRate} currency=${form.currency}
                suggestion=${suggestion} onChange=${(v) => set({ fxRate: v })} />
            <//>
          ` : null}
        </div>

        <table class="table">
          <thead>
            <tr>
              <th style="width:34%">${categoryLabel}</th>
              <th>Description</th>
              <th style="width:150px" class="num">Amount ${form.currency}</th>
              <th style="width:40px"></th>
            </tr>
          </thead>
          <tbody>
            ${form.rows.map((row, i) => html`
              <tr key=${i}>
                <td>
                  <${AccountSelect} value=${row.accountId}
                    filter=${(a) => !a.isBank}
                    onChange=${(v) => setRow(i, { accountId: v })} />
                </td>
                <td>
                  <input class="input" value=${row.description}
                    onInput=${(e) => setRow(i, { description: e.target.value })} />
                </td>
                <td>
                  <${AmountInput} value=${row.amountMinor} currency=${form.currency}
                    onChange=${(v) => setRow(i, { amountMinor: v })} />
                </td>
                <td>
                  ${form.rows.length > 1 ? html`
                    <button class="btn btn--ghost btn--icon" title="Remove line"
                      onClick=${() => removeRow(i)}>✕</button>
                  ` : null}
                </td>
              </tr>
            `)}
            <tr>
              <td colspan="2">
                <button class="btn btn--sm btn--ghost" onClick=${addRow}>+ Add line</button>
              </td>
              <td class="num strong">
                <${Money} minor=${rowTotal} currency=${form.currency} colour=${false} />
                ${isForeign ? html`
                  <span class="cell-sub num">
                    = <${Money} minor=${baseTotal} currency=${session.baseCurrency} colour=${false} /> ${session.baseCurrency}
                  </span>
                ` : null}
              </td>
              <td></td>
            </tr>
          </tbody>
        </table>

        <div class="card__body" style="border-top:1px solid var(--line)">
          <${Field} label="Tags" hint="Free-form labels for analysis, independent of the chart of accounts.">
            <${TagPicker} selected=${tagIds} onChange=${setTagIds} />
          <//>

          ${!session.isPersonal ? html`
            <label class="flex small" style="gap:8px;cursor:pointer;margin-top:4px;">
              <input type="checkbox" checked=${form.isOutstanding}
                onChange=${(e) => set({ isOutstanding: e.target.checked })} />
              <span>
                <span class="strong">Track as ${isSpend ? 'unpaid bill' : 'unpaid invoice'}</span>
                <span class="cell-sub">
                  Appears in the contact's outstanding balance until it is settled.
                </span>
              </span>
            </label>
          ` : null}

          ${form.isOutstanding ? html`
            <div style="max-width:220px;margin-top:10px">
              <${Field} label="Due date">
                <input type="date" class="input" value=${form.dueDate}
                  onInput=${(e) => set({ dueDate: e.target.value })} />
              <//>
            </div>
          ` : null}
        </div>

        <div class="card__foot">
          <div class="grow small">
            ${errors.length ? html`
              <span style="color:var(--danger-ink)">
                ${errors.length} problem${errors.length === 1 ? '' : 's'} to fix
              </span>
            ` : html`
              <span class="muted">
                Debits <${Money} minor=${totals.debitMinor} currency=${session.baseCurrency} colour=${false} />
                · Credits <${Money} minor=${totals.creditMinor} currency=${session.baseCurrency} colour=${false} />
                ${totals.isBalanced ? ' · balanced' : ''}
              </span>
            `}
          </div>
          <button class="btn" disabled=${busy} onClick=${() => submit(JOURNAL_STATUS.DRAFT)}>
            Save as draft
          </button>
          <button class="btn btn--primary" disabled=${busy || errors.length > 0}
            onClick=${() => submit(JOURNAL_STATUS.POSTED)}>
            ${busy ? 'Saving…' : (isSpend ? 'Record payment' : 'Record receipt')}
          </button>
        </div>
      </div>

      ${errors.length ? html`<${IssueList} issues=${errors} />` : null}
    </div>
  `;
}
