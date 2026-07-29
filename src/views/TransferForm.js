/**
 * TransferForm.js — moving money between your own accounts.
 *
 * A transfer is NOT income and NOT an expense. It touches two asset/liability
 * accounts and never the P&L. Recording one as a payment plus a receipt would
 * inflate both revenue and expenses by the transferred amount — which is the
 * most common way a self-taught set of books ends up overstating turnover.
 *
 * CROSS-CURRENCY is the case that needs care. Moving 7,800 HKD out and 1,000
 * USD in is one event with two currency amounts. Each side is recorded in its
 * own currency at its own rate; the entry balances in base currency. If the
 * two sides disagree by more than rounding, one of the figures is wrong and
 * the engine says so rather than inventing an FX loss to paper over it.
 */

import { html, useState, useEffect, useMemo } from '../ui/html.js';
import { session } from '../app/session.js';
import { Field, Banner, IssueList, Money } from '../components/primitives.js';
import { AmountInput, AccountSelect, DateInput, RateInput } from '../components/inputs.js';
import { buildTransferJournal, blankTransferForm } from '../domain/transactions.js';
import { validateJournal } from '../domain/posting.js';
import { saveJournal, todayIso } from '../app/journal-service.js';
import { lookupRate } from '../domain/fx.js';
import { convert, impliedRate } from '../domain/money.js';
import { MULTI_CURRENCY, TABLES, JOURNAL_STATUS } from '../data/schema.js';

export function TransferForm({ onDone }) {
  const [form, setForm] = useState(() => blankTransferForm(todayIso(), session.baseCurrency));
  const [rates, setRates] = useState([]);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState('');
  const [serverIssues, setServerIssues] = useState([]);

  const set = (patch) => { setForm((f) => ({ ...f, ...patch })); setSaved(''); };

  useEffect(() => { session.store.all(TABLES.EXCHANGE_RATES).then(setRates); }, []);

  /** Currency of an account, or the base currency for "any currency" accounts. */
  const currencyOf = (accountId) => {
    const acc = session.account(accountId);
    if (!acc) return session.baseCurrency;
    return acc.currency === MULTI_CURRENCY ? session.baseCurrency : acc.currency;
  };

  function chooseFrom(accountId) {
    const currency = currencyOf(accountId);
    const fxRate = currency === session.baseCurrency
      ? 1
      : (lookupRate(rates, currency, session.baseCurrency, form.date) || { rate: form.fromFxRate }).rate;
    set({ fromAccountId: accountId, fromCurrency: currency, fromFxRate: fxRate });
  }

  function chooseTo(accountId) {
    const currency = currencyOf(accountId);
    const fxRate = currency === session.baseCurrency
      ? 1
      : (lookupRate(rates, currency, session.baseCurrency, form.date) || { rate: form.toFxRate }).rate;
    // Same-currency transfers move the same amount on both sides, so mirror it.
    const sameCurrency = currency === form.fromCurrency;
    set({
      toAccountId: accountId,
      toCurrency: currency,
      toFxRate: fxRate,
      toAmountMinor: sameCurrency ? form.fromAmountMinor : form.toAmountMinor,
    });
  }

  const crossCurrency = form.fromCurrency !== form.toCurrency;

  // Same-currency transfers keep both sides locked together: typing one amount
  // is enough, and letting them differ would only allow a mistake.
  function setFromAmount(minor) {
    set(crossCurrency
      ? { fromAmountMinor: minor }
      : { fromAmountMinor: minor, toAmountMinor: minor });
  }

  const draft = useMemo(() => {
    if (!form.fromAccountId || !form.toAccountId) return null;
    return buildTransferJournal(form, {
      baseCurrency: session.baseCurrency,
      userId: session.currentUserId,
    });
  }, [form]);

  const issues = useMemo(
    () => (draft ? validateJournal(draft, session.postingContext()) : []),
    [draft],
  );
  const errors = issues.filter((i) => i.severity === 'error');

  const sameAccount = form.fromAccountId && form.fromAccountId === form.toAccountId;

  const fromBase = form.fromAmountMinor
    ? convert(form.fromAmountMinor, form.fromCurrency, session.baseCurrency, form.fromFxRate) : 0;
  const toBase = form.toAmountMinor
    ? convert(form.toAmountMinor, form.toCurrency, session.baseCurrency, form.toFxRate) : 0;
  const gap = toBase - fromBase;

  const canSave = draft && !errors.length && !sameAccount
    && form.fromAmountMinor > 0 && form.toAmountMinor > 0;

  async function submit(status) {
    setBusy(true);
    setServerIssues([]);
    const result = await saveJournal({ ...draft, status });
    setBusy(false);
    if (!result.ok) { setServerIssues(result.issues); return; }
    if (onDone) { onDone(result.journal); return; }
    setSaved('Transfer recorded.');
    setForm(blankTransferForm(form.date, session.baseCurrency));
  }

  const accounts = session.accounts.filter((a) => !a.isArchived
    && (a.type === 'ASSET' || a.type === 'LIABILITY'));

  if (accounts.length < 2) {
    return html`
      <${Banner} tone="warn" title="Not enough accounts">
        A transfer needs two asset or liability accounts — for example two bank
        accounts, or a bank account and a credit card.
      <//>
    `;
  }

  return html`
    <div class="stack">
      ${saved ? html`<${Banner} tone="ok">${saved}<//>` : null}
      <${IssueList} issues=${serverIssues} />

      <${Banner} tone="info">
        A transfer moves money between your own accounts. It never appears on
        the profit &amp; loss — only the balance sheet changes.
      <//>

      <div class="card">
        <div class="card__body">
          <div class="row">
            <${Field} label="Date" required>
              <${DateInput} value=${form.date} onChange=${(v) => set({ date: v })} />
            <//>
            <div style="flex:2">
              <${Field} label="Description">
                <input class="input" value=${form.narration} placeholder="e.g. Top up USD account"
                  onInput=${(e) => set({ narration: e.target.value })} />
              <//>
            </div>
            <${Field} label="Reference">
              <input class="input" value=${form.reference}
                onInput=${(e) => set({ reference: e.target.value })} />
            <//>
          </div>

          <div class="row" style="align-items:flex-start">
            <div class="rail rail--rose" style="flex:1">
              <${Field} label="From — money leaves this account" required>
                <${AccountSelect} value=${form.fromAccountId}
                  filter=${(a) => a.type === 'ASSET' || a.type === 'LIABILITY'}
                  onChange=${chooseFrom} />
              <//>
              <${Field} label=${`Amount ${form.fromCurrency}`} required>
                <${AmountInput} value=${form.fromAmountMinor} currency=${form.fromCurrency}
                  onChange=${setFromAmount} />
              <//>
              ${form.fromCurrency !== session.baseCurrency ? html`
                <${Field} label=${`Rate ${form.fromCurrency} → ${session.baseCurrency}`}>
                  <${RateInput} rate=${form.fromFxRate} currency=${form.fromCurrency}
                    suggestion=${lookupRate(rates, form.fromCurrency, session.baseCurrency, form.date)}
                    onChange=${(v) => set({ fromFxRate: v })} />
                <//>
              ` : null}
            </div>

            <div style="flex:0 0 34px;text-align:center;padding-top:34px;font-size:20px;color:var(--ink-faint)">
              →
            </div>

            <div class="rail rail--mint" style="flex:1">
              <${Field} label="To — money arrives in this account" required>
                <${AccountSelect} value=${form.toAccountId}
                  filter=${(a) => a.type === 'ASSET' || a.type === 'LIABILITY'}
                  onChange=${chooseTo} />
              <//>
              <${Field} label=${`Amount ${form.toCurrency}`} required
                hint=${crossCurrency ? 'Enter the amount that actually landed in this account.' : ''}>
                <${AmountInput} value=${form.toAmountMinor} currency=${form.toCurrency}
                  disabled=${!crossCurrency}
                  onChange=${(v) => set({ toAmountMinor: v })} />
              <//>
              ${form.toCurrency !== session.baseCurrency ? html`
                <${Field} label=${`Rate ${form.toCurrency} → ${session.baseCurrency}`}>
                  <${RateInput} rate=${form.toFxRate} currency=${form.toCurrency}
                    suggestion=${lookupRate(rates, form.toCurrency, session.baseCurrency, form.date)}
                    onChange=${(v) => set({ toFxRate: v })} />
                <//>
              ` : null}
            </div>
          </div>

          ${sameAccount ? html`
            <${Banner} tone="danger">
              The source and destination are the same account — nothing would move.
            <//>
          ` : null}

          ${crossCurrency && form.fromAmountMinor > 0 && form.toAmountMinor > 0 ? html`
            <div class=${`banner banner--${Math.abs(gap) > 2 ? 'danger' : 'info'}`}>
              <div class="grow">
                <div class="banner__title">
                  ${Math.abs(gap) > 2 ? 'The two sides do not agree' : 'Cross-currency transfer'}
                </div>
                <div class="small">
                  Out: <${Money} minor=${fromBase} currency=${session.baseCurrency} colour=${false} /> ${session.baseCurrency}
                  · In: <${Money} minor=${toBase} currency=${session.baseCurrency} colour=${false} /> ${session.baseCurrency}
                  ${Math.abs(gap) > 2 ? html`
                    <div style="margin-top:5px">
                      A difference of <${Money} minor=${gap} currency=${session.baseCurrency} colour=${false} />
                      ${session.baseCurrency} is too large to be rounding. Check the amounts and rates —
                      the implied rate between what you entered is
                      ${' '}${formatImplied(form)}.
                    </div>
                  ` : null}
                </div>
              </div>
            </div>
          ` : null}
        </div>

        <div class="card__foot">
          <div class="grow small muted">
            ${canSave
              ? 'Credits the source account and debits the destination.'
              : 'Choose both accounts and enter an amount.'}
          </div>
          <button class="btn" disabled=${busy || !canSave}
            onClick=${() => submit(JOURNAL_STATUS.DRAFT)}>Save as draft</button>
          <button class="btn btn--primary" disabled=${busy || !canSave}
            onClick=${() => submit(JOURNAL_STATUS.POSTED)}>
            ${busy ? 'Saving…' : 'Record transfer'}
          </button>
        </div>
      </div>

      ${errors.length ? html`<${IssueList} issues=${errors} />` : null}
    </div>
  `;
}

/** The rate the user's two amounts actually imply, for the mismatch message. */
function formatImplied(form) {
  const rate = impliedRate(form.toAmountMinor, form.toCurrency, form.fromAmountMinor, form.fromCurrency);
  if (!rate) return 'not computable';
  return `1 ${form.toCurrency} = ${Number(rate.toFixed(6))} ${form.fromCurrency}`;
}
