/**
 * ManualJournalForm.js — the raw double-entry grid.
 *
 * This is the escape hatch: accruals, prepayments, opening balances,
 * corrections, depreciation entries typed by hand. Unlike the other forms it
 * makes no assumptions about direction — the user states the debits and
 * credits explicitly, and the running difference is shown live so the entry
 * cannot be saved until it balances.
 *
 * A row may carry a debit OR a credit, never both. That is enforced in the UI
 * (typing in one column clears the other) as well as in the builder, because a
 * row with both filled has no single meaning.
 */

import { html, useState, useEffect, useMemo } from '../ui/html.js';
import { session } from '../app/session.js';
import { Field, Banner, IssueList, Money } from '../components/primitives.js';
import {
  AmountInput, AccountSelect, ContactSelect, DateInput, CurrencySelect, RateInput, TagPicker,
} from '../components/inputs.js';
import { buildManualJournal, blankManualForm, manualFormFromJournal } from '../domain/transactions.js';
import { validateJournal, journalTotals } from '../domain/posting.js';
import { saveJournal, todayIso } from '../app/journal-service.js';
import { lookupRate } from '../domain/fx.js';
import { TABLES, JOURNAL_STATUS } from '../data/schema.js';

const emptyRow = (currency) => ({
  accountId: '', description: '', debitMinor: 0, creditMinor: 0,
  currency, fxRate: 1, contactId: '',
});

export function ManualJournalForm({ journalId, onDone }) {
  const [form, setForm] = useState(() => blankManualForm(todayIso(), session.baseCurrency));
  const [tagIds, setTagIds] = useState([]);
  const [rates, setRates] = useState([]);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState('');
  const [serverIssues, setServerIssues] = useState([]);
  const [showFx, setShowFx] = useState(false);

  const set = (patch) => { setForm((f) => ({ ...f, ...patch })); setSaved(''); };

  useEffect(() => { session.store.all(TABLES.EXCHANGE_RATES).then(setRates); }, []);

  useEffect(() => {
    if (!journalId) return;
    let alive = true;
    (async () => {
      const journal = await session.store.getJournal(journalId);
      if (!alive || !journal) return;
      const model = manualFormFromJournal(journal);
      setForm(model);
      if (model.rows.some((r) => r.currency !== session.baseCurrency)) setShowFx(true);
      const links = await session.store.getBy(TABLES.JOURNAL_TAGS, 'journalId', journalId);
      if (alive) setTagIds(links.map((l) => l.tagId));
    })();
    return () => { alive = false; };
  }, [journalId]);

  const setRow = (i, patch) => set({
    rows: form.rows.map((r, idx) => (idx === i ? { ...r, ...patch } : r)),
  });

  // Typing in one column clears the other — a row cannot be both.
  const setDebit = (i, minor) => setRow(i, { debitMinor: minor, creditMinor: minor ? 0 : form.rows[i].creditMinor });
  const setCredit = (i, minor) => setRow(i, { creditMinor: minor, debitMinor: minor ? 0 : form.rows[i].debitMinor });

  const addRow = () => set({ rows: [...form.rows, emptyRow(session.baseCurrency)] });
  const removeRow = (i) => set({ rows: form.rows.filter((_, idx) => idx !== i) });

  const draft = useMemo(() => buildManualJournal(form, {
    baseCurrency: session.baseCurrency,
    userId: session.currentUserId,
  }), [form]);

  const issues = useMemo(() => validateJournal(draft, session.postingContext()), [draft]);
  const errors = issues.filter((i) => i.severity === 'error');
  const totals = journalTotals(draft.lines);

  async function submit(status) {
    setBusy(true);
    setServerIssues([]);
    const result = await saveJournal({ ...draft, status }, { tagIds });
    setBusy(false);
    if (!result.ok) { setServerIssues(result.issues); return; }
    if (onDone) { onDone(result.journal); return; }
    setSaved('Journal posted.');
    setForm(blankManualForm(form.date, session.baseCurrency));
    setTagIds([]);
  }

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
            <div style="flex:2">
              <${Field} label="Narration" required
                hint="Why this entry exists — the first thing you will want to know when reviewing it later.">
                <input class="input" value=${form.narration} placeholder="e.g. Accrue March electricity"
                  onInput=${(e) => set({ narration: e.target.value })} />
              <//>
            </div>
            <${Field} label="Reference">
              <input class="input" value=${form.reference}
                onInput=${(e) => set({ reference: e.target.value })} />
            <//>
            <${Field} label="Contact">
              <${ContactSelect} value=${form.contactId} onChange=${(v) => set({ contactId: v })} />
            <//>
          </div>

          <label class="flex small soft" style="gap:7px;cursor:pointer">
            <input type="checkbox" checked=${showFx} onChange=${(e) => setShowFx(e.target.checked)} />
            Show currency and rate columns
          </label>
        </div>

        <table class="table">
          <thead>
            <tr>
              <th style="width:26%">Account</th>
              <th>Description</th>
              ${showFx ? html`<th style="width:88px">Currency</th>` : null}
              ${showFx ? html`<th style="width:96px" class="num">Rate</th>` : null}
              <th style="width:126px" class="num">Debit</th>
              <th style="width:126px" class="num">Credit</th>
              <th style="width:36px"></th>
            </tr>
          </thead>
          <tbody>
            ${form.rows.map((row, i) => html`
              <tr key=${i}>
                <td>
                  <${AccountSelect} value=${row.accountId}
                    onChange=${(v) => setRow(i, { accountId: v })} />
                </td>
                <td>
                  <input class="input" value=${row.description}
                    onInput=${(e) => setRow(i, { description: e.target.value })} />
                </td>
                ${showFx ? html`
                  <td>
                    <${CurrencySelect} value=${row.currency}
                      onChange=${(v) => {
                        const suggestion = lookupRate(rates, v, session.baseCurrency, form.date);
                        setRow(i, {
                          currency: v,
                          fxRate: v === session.baseCurrency ? 1 : (suggestion ? suggestion.rate : row.fxRate),
                        });
                      }} />
                  </td>
                ` : null}
                ${showFx ? html`
                  <td>
                    ${row.currency === session.baseCurrency ? html`
                      <span class="num muted">—</span>
                    ` : html`
                      <input class="input input--num" value=${row.fxRate}
                        onInput=${(e) => {
                          const v = Number(e.target.value);
                          if (Number.isFinite(v) && v > 0) setRow(i, { fxRate: v });
                        }} />
                    `}
                  </td>
                ` : null}
                <td>
                  <${AmountInput} value=${row.debitMinor} currency=${row.currency}
                    onChange=${(v) => setDebit(i, v)} placeholder="—" />
                </td>
                <td>
                  <${AmountInput} value=${row.creditMinor} currency=${row.currency}
                    onChange=${(v) => setCredit(i, v)} placeholder="—" />
                </td>
                <td>
                  ${form.rows.length > 2 ? html`
                    <button class="btn btn--ghost btn--icon" title="Remove line"
                      onClick=${() => removeRow(i)}>✕</button>
                  ` : null}
                </td>
              </tr>
            `)}
            <tr>
              <td colspan=${showFx ? 4 : 2}>
                <button class="btn btn--sm btn--ghost" onClick=${addRow}>+ Add line</button>
              </td>
              <td class="num num--total">
                <${Money} minor=${totals.debitMinor} currency=${session.baseCurrency} colour=${false} />
              </td>
              <td class="num num--total">
                <${Money} minor=${totals.creditMinor} currency=${session.baseCurrency} colour=${false} />
              </td>
              <td></td>
            </tr>
            ${totals.differenceMinor !== 0 ? html`
              <tr>
                <td colspan=${showFx ? 4 : 2} class="num small" style="color:var(--danger-ink)">
                  Out of balance by
                </td>
                <td colspan="2" class="num" style="color:var(--danger-ink)">
                  <${Money} minor=${Math.abs(totals.differenceMinor)} currency=${session.baseCurrency} colour=${false} />
                </td>
                <td></td>
              </tr>
            ` : null}
          </tbody>
        </table>

        <div class="card__body" style="border-top:1px solid var(--line)">
          <${Field} label="Tags">
            <${TagPicker} selected=${tagIds} onChange=${setTagIds} />
          <//>
        </div>

        <div class="card__foot">
          <div class="grow small">
            ${totals.isBalanced && totals.debitMinor > 0
              ? html`<span style="color:var(--positive)">Balanced</span>`
              : html`<span class="muted">Debits must equal credits before this can be posted.</span>`}
            ${showFx ? html`
              <span class="muted"> · totals are shown in ${session.baseCurrency}</span>
            ` : null}
          </div>
          <button class="btn" disabled=${busy} onClick=${() => submit(JOURNAL_STATUS.DRAFT)}>Save as draft</button>
          <button class="btn btn--primary" disabled=${busy || errors.length > 0}
            onClick=${() => submit(JOURNAL_STATUS.POSTED)}>
            ${busy ? 'Posting…' : 'Post journal'}
          </button>
        </div>
      </div>

      ${errors.length ? html`<${IssueList} issues=${errors} />` : null}
    </div>
  `;
}
