/**
 * Transactions.js — the ledger listing.
 *
 * Shows journals, not lines: one row per transaction. The "amount" of a
 * multi-line entry is ambiguous, so the convention here is the total of its
 * DEBITS in base currency — which equals the total of its credits, and matches
 * what a reader intuitively means by "how big was this transaction".
 */

import { html, useState, useEffect, useMemo } from '../ui/html.js';
import { session } from '../app/session.js';
import { Money, Chip, EmptyState, Banner, Modal } from '../components/primitives.js';
import { MoneyForm } from './MoneyForm.js';
import { Attachments } from '../components/Attachments.js';
import { reverseJournal, deleteJournal, todayIso } from '../app/journal-service.js';
import { JOURNAL_STATUS, JOURNAL_TYPE, TABLES } from '../data/schema.js';

const TYPE_LABEL = {
  SPEND: 'Spent', RECEIVE: 'Received', TRANSFER: 'Transfer',
  MANUAL: 'Journal', OPENING_BALANCE: 'Opening', FX_REVALUATION: 'FX revaluation',
};
const TYPE_TONE = {
  SPEND: 'rose', RECEIVE: 'mint', TRANSFER: 'sky',
  MANUAL: 'lavender', OPENING_BALANCE: 'butter', FX_REVALUATION: 'peach',
};

export function Transactions() {
  const [journals, setJournals] = useState(null);
  const [filter, setFilter] = useState({ search: '', status: '', type: '', accountId: '' });
  const [editing, setEditing] = useState(null);
  const [detail, setDetail] = useState(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let alive = true;
    session.store.queryJournals({}).then((rows) => { if (alive) setJournals(rows); });
    return () => { alive = false; };
  }, [reloadKey]);

  const visible = useMemo(() => {
    if (!journals) return [];
    const needle = filter.search.trim().toLowerCase();
    return journals.filter((j) => {
      if (filter.status && j.status !== filter.status) return false;
      if (filter.type && j.type !== filter.type) return false;
      if (filter.accountId && !j.lines.some((l) => l.accountId === filter.accountId)) return false;
      if (!needle) return true;
      return `${j.narration} ${j.reference} ${session.contactName(j.contactId)}`
        .toLowerCase().includes(needle);
    });
  }, [journals, filter]);

  const refresh = () => setReloadKey((k) => k + 1);

  if (editing) {
    return html`
      <div class="stack">
        <button class="btn btn--sm btn--ghost" onClick=${() => { setEditing(null); refresh(); }}>
          ← Back to transactions
        </button>
        <${MoneyForm} kind=${editing.type} journalId=${editing.id}
          onDone=${() => { setEditing(null); refresh(); }} />
      </div>
    `;
  }

  return html`
    <div class="stack">
      <div class="flex">
        <input class="input" style="max-width:260px" placeholder="Search description, reference, contact…"
          value=${filter.search} onInput=${(e) => setFilter({ ...filter, search: e.target.value })} />
        <select class="select" style="max-width:150px" value=${filter.type}
          onChange=${(e) => setFilter({ ...filter, type: e.target.value })}>
          <option value="">All types</option>
          ${Object.entries(TYPE_LABEL).map(([v, l]) => html`<option key=${v} value=${v}>${l}</option>`)}
        </select>
        <select class="select" style="max-width:140px" value=${filter.status}
          onChange=${(e) => setFilter({ ...filter, status: e.target.value })}>
          <option value="">All statuses</option>
          <option value="POSTED">Posted</option>
          <option value="DRAFT">Draft</option>
          <option value="VOID">Void</option>
        </select>
        <div class="spacer"></div>
        <a class="btn" href="#/spend">Spend money</a>
        <a class="btn btn--primary" href="#/receive">Receive money</a>
      </div>

      <div class="card">
        ${journals === null ? html`
          <div class="card__body muted">Loading transactions…</div>
        ` : visible.length === 0 ? html`
          <${EmptyState}
            title=${journals.length ? 'Nothing matches those filters' : 'No transactions yet'}
            body=${journals.length
              ? 'Try clearing the search or filters.'
              : 'Record your first payment or receipt to get started.'}
            action=${journals.length ? null : html`<a class="btn btn--primary" href="#/spend">Spend money</a>`} />
        ` : html`
          <table class="table table--clickable">
            <thead>
              <tr>
                <th style="width:104px">Date</th>
                <th style="width:104px">Type</th>
                <th>Description</th>
                <th style="width:150px">Contact</th>
                <th style="width:140px" class="num">Amount</th>
                <th style="width:92px"></th>
              </tr>
            </thead>
            <tbody>
              ${visible.map((j) => {
                const amount = j.lines
                  .filter((l) => l.baseAmountMinor > 0)
                  .reduce((sum, l) => sum + l.baseAmountMinor, 0);
                return html`
                  <tr key=${j.id} onClick=${() => setDetail(j)}>
                    <td class="nowrap small">${j.date}</td>
                    <td><${Chip} tone=${TYPE_TONE[j.type]}>${TYPE_LABEL[j.type] || j.type}<//></td>
                    <td>
                      <span class="cell-strong">${j.narration || j.reference || '(no description)'}</span>
                      <span class="cell-sub">
                        ${j.lines.length} line${j.lines.length === 1 ? '' : 's'}
                        ${j.reference ? ` · ${j.reference}` : ''}
                        ${j.currency !== session.baseCurrency ? ` · ${j.currency}` : ''}
                      </span>
                    </td>
                    <td class="small soft truncate">${session.contactName(j.contactId)}</td>
                    <td><${Money} minor=${amount} currency=${session.baseCurrency} colour=${false} /></td>
                    <td>
                      ${j.status === JOURNAL_STATUS.DRAFT ? html`<${Chip} tone="butter">Draft<//>` : null}
                      ${j.status === JOURNAL_STATUS.VOID ? html`<${Chip}>Void<//>` : null}
                      ${j.reversesJournalId ? html`<${Chip} tone="peach">Reversal<//>` : null}
                      ${session.isLocked(j.date) ? html`<${Chip} tone="sky">Locked<//>` : null}
                    </td>
                  </tr>
                `;
              })}
            </tbody>
          </table>
        `}
      </div>

      ${detail ? html`
        <${JournalDetail}
          journal=${detail}
          onClose=${() => setDetail(null)}
          onChanged=${() => { setDetail(null); refresh(); }}
          onEdit=${(j) => { setDetail(null); setEditing(j); }} />
      ` : null}
    </div>
  `;
}

/* ------------------------------------------------------------------ */

/**
 * The detail panel: the actual debits and credits, plus the audit history.
 * Showing the raw double entry matters — it is how a user confirms the app did
 * what they meant, rather than trusting a summary line.
 */
function JournalDetail({ journal, onClose, onChanged, onEdit }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [audit, setAudit] = useState([]);
  const [confirmReverse, setConfirmReverse] = useState(false);

  useEffect(() => {
    session.store.getBy(TABLES.AUDIT_LOG, 'entityId', journal.id)
      .then((rows) => setAudit(rows.sort((a, b) => b.timestamp.localeCompare(a.timestamp))));
  }, [journal.id]);

  const locked = session.isLocked(journal.date);
  const isPosted = journal.status === JOURNAL_STATUS.POSTED;
  const editable = [JOURNAL_TYPE.SPEND, JOURNAL_TYPE.RECEIVE].includes(journal.type);

  async function doReverse() {
    setBusy(true); setError('');
    const result = await reverseJournal(journal.id, { date: todayIso() });
    setBusy(false);
    if (!result.ok) { setError(result.issues.map((i) => i.message).join(' ')); return; }
    onChanged();
  }

  async function doDelete() {
    setBusy(true); setError('');
    const result = await deleteJournal(journal.id);
    setBusy(false);
    if (!result.ok) { setError(result.error); return; }
    onChanged();
  }

  if (confirmReverse) {
    return html`
      <${Modal} title="Reverse this transaction" confirmLabel="Create reversal" tone="danger"
        busy=${busy} onCancel=${() => setConfirmReverse(false)} onConfirm=${doReverse}>
        <p>
          A new transaction dated <strong>${todayIso()}</strong> will be created with every
          debit and credit mirrored, cancelling this one out.
        </p>
        <p style="margin-top:10px" class="small muted">
          The original stays in the ledger. That is deliberate — reversing keeps
          both the mistake and the correction visible, which is what makes the
          record auditable. It is dated today rather than on the original's date
          so it does not alter a period you may already have reported on.
        </p>
      <//>
    `;
  }

  const totals = journal.lines.reduce((acc, l) => {
    if (l.baseAmountMinor > 0) acc.debit += l.baseAmountMinor;
    else acc.credit += -l.baseAmountMinor;
    return acc;
  }, { debit: 0, credit: 0 });

  return html`
    <${Modal} title=${journal.narration || journal.reference || 'Transaction'} wide=${true}
      onConfirm=${null} onCancel=${onClose}
      footer=${html`
        ${error ? html`<span class="small" style="color:var(--danger-ink)">${error}</span>` : null}
        <div class="spacer"></div>
        ${!locked && journal.status === JOURNAL_STATUS.DRAFT ? html`
          <button class="btn btn--danger btn--sm" disabled=${busy} onClick=${doDelete}>Delete draft</button>
        ` : null}
        ${!locked && isPosted ? html`
          <button class="btn btn--sm" disabled=${busy} onClick=${() => setConfirmReverse(true)}>Reverse</button>
        ` : null}
        ${!locked && editable ? html`
          <button class="btn btn--sm" onClick=${() => onEdit(journal)}>Edit</button>
        ` : null}
      `}>

      ${locked ? html`
        <${Banner} tone="info" title="Locked period">
          This transaction is dated on or before ${session.lockDate} and cannot be
          changed. Unlock the period in Settings first.
        <//>
      ` : null}

      <div class="grid grid--3" style="margin-bottom:16px">
        ${[['Date', journal.date], ['Type', TYPE_LABEL[journal.type] || journal.type],
           ['Status', journal.status], ['Reference', journal.reference || '—'],
           ['Contact', session.contactName(journal.contactId) || '—'],
           ['Currency', journal.currency]].map(([label, value]) => html`
          <div key=${label}>
            <div class="tiny muted">${label}</div>
            <div class="small strong">${value}</div>
          </div>
        `)}
      </div>

      <table class="table">
        <thead>
          <tr>
            <th>Account</th>
            <th>Description</th>
            <th style="width:70px" class="num">Rate</th>
            <th style="width:110px" class="num">Debit</th>
            <th style="width:110px" class="num">Credit</th>
          </tr>
        </thead>
        <tbody>
          ${journal.lines.map((l) => html`
            <tr key=${l.id}>
              <td class="small">${session.accountName(l.accountId)}</td>
              <td class="small soft">${l.description || '—'}</td>
              <td class="num small muted">${l.fxRate === 1 ? '—' : Number(l.fxRate.toFixed(6))}</td>
              <td>${l.baseAmountMinor > 0
                ? html`<${Money} minor=${l.baseAmountMinor} currency=${session.baseCurrency} colour=${false} />`
                : html`<span class="num muted">—</span>`}</td>
              <td>${l.baseAmountMinor < 0
                ? html`<${Money} minor=${-l.baseAmountMinor} currency=${session.baseCurrency} colour=${false} />`
                : html`<span class="num muted">—</span>`}</td>
            </tr>
          `)}
          <tr>
            <td colspan="3" class="num strong">Totals</td>
            <td class="num num--total"><${Money} minor=${totals.debit} currency=${session.baseCurrency} colour=${false} /></td>
            <td class="num num--total"><${Money} minor=${totals.credit} currency=${session.baseCurrency} colour=${false} /></td>
          </tr>
        </tbody>
      </table>

      ${journal.lines.some((l) => l.currency !== session.baseCurrency) ? html`
        <p class="tiny muted" style="margin-top:8px">
          Debits and credits are shown in ${session.baseCurrency}. Each line also
          stores its original amount and the rate used.
        </p>
      ` : null}

      <h3 style="margin:22px 0 8px">Receipts and documents</h3>
      <${Attachments} journalId=${journal.id} readOnly=${locked} />

      <h3 style="margin:22px 0 8px">History</h3>
      ${audit.length === 0 ? html`
        <p class="small muted">No recorded changes.</p>
      ` : html`
        <div class="stack--sm stack">
          ${audit.map((entry) => {
            const changes = safeParse(entry.changesJson);
            const user = session.users.find((u) => u.id === entry.userId);
            return html`
              <div key=${entry.id} class="rail rail--lavender">
                <div class="small">${entry.summary}</div>
                <div class="tiny muted">
                  ${user ? user.name : 'Unknown user'} · ${new Date(entry.timestamp).toLocaleString()}
                </div>
                ${changes.length ? html`
                  <ul class="tiny muted" style="margin:4px 0 0;padding-left:16px">
                    ${changes.map((c, i) => html`
                      <li key=${i}>${c.field}: ${c.from || '(empty)'} → ${c.to || '(empty)'}</li>
                    `)}
                  </ul>
                ` : null}
              </div>
            `;
          })}
        </div>
      `}
    <//>
  `;
}

function safeParse(json) {
  try { const v = JSON.parse(json || '[]'); return Array.isArray(v) ? v : []; }
  catch { return []; }
}
