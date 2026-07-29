/**
 * Accounts.js — the Chart of Accounts screen.
 *
 * Accounts are ARCHIVED, never deleted, once they carry history — deleting one
 * would orphan every journal line that points at it and silently change past
 * reports. The UI enforces that: the delete action only appears for accounts
 * with no postings, and everything else offers archive instead.
 */

import { html, useState, useEffect, useMemo } from '../ui/html.js';
import { session } from '../app/session.js';
import { Field, Banner, EmptyState, Modal, Chip } from '../components/primitives.js';
import {
  ACCOUNT_TYPE, ACCOUNT_SUBTYPES, SUBTYPE_INDEX, MULTI_CURRENCY, TABLES, SYSTEM_ROLE,
} from '../data/schema.js';
import { newId, nowIso, ID_PREFIX } from '../utils/ids.js';
import { COMMON_CURRENCIES } from '../domain/money.js';

/** Each statement class gets one macaron accent, used consistently app-wide. */
const TYPE_ACCENT = {
  ASSET: 'sky',
  LIABILITY: 'peach',
  EQUITY: 'lavender',
  REVENUE: 'mint',
  EXPENSE: 'rose',
};

const TYPE_ORDER = [
  ACCOUNT_TYPE.ASSET, ACCOUNT_TYPE.LIABILITY, ACCOUNT_TYPE.EQUITY,
  ACCOUNT_TYPE.REVENUE, ACCOUNT_TYPE.EXPENSE,
];

const TYPE_LABEL = {
  ASSET: 'Assets', LIABILITY: 'Liabilities', EQUITY: 'Equity',
  REVENUE: 'Revenue', EXPENSE: 'Expenses',
};

export function Accounts() {
  const [editing, setEditing] = useState(null);
  const [showArchived, setShowArchived] = useState(false);
  const [search, setSearch] = useState('');
  /** accountId -> number of journal lines, so we know what may be deleted. */
  const [usage, setUsage] = useState(new Map());

  useEffect(() => {
    let alive = true;
    session.store.all(TABLES.JOURNAL_LINES).then((lines) => {
      if (!alive) return;
      const counts = new Map();
      for (const l of lines) counts.set(l.accountId, (counts.get(l.accountId) || 0) + 1);
      setUsage(counts);
    });
    return () => { alive = false; };
  }, [session.accounts.length, editing]);

  const visible = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return session.accounts.filter((a) => {
      if (a.isArchived && !showArchived) return false;
      if (!needle) return true;
      return `${a.code} ${a.name} ${a.description}`.toLowerCase().includes(needle);
    });
  }, [session.accounts, search, showArchived]);

  const grouped = TYPE_ORDER
    .map((type) => ({ type, accounts: visible.filter((a) => a.type === type) }))
    .filter((g) => g.accounts.length);

  const archivedCount = session.accounts.filter((a) => a.isArchived).length;

  return html`
    <div class="stack">
      <div class="flex">
        <input class="input" style="max-width:280px" placeholder="Search accounts…"
          value=${search} onInput=${(e) => setSearch(e.target.value)} />
        <label class="flex small soft" style="gap:6px;cursor:pointer;">
          <input type="checkbox" checked=${showArchived} onChange=${(e) => setShowArchived(e.target.checked)} />
          Show archived${archivedCount ? ` (${archivedCount})` : ''}
        </label>
        <div class="spacer"></div>
        <button class="btn btn--primary" onClick=${() => setEditing({})}>New account</button>
      </div>

      ${grouped.length === 0 ? html`
        <div class="card">
          <${EmptyState}
            title=${search ? 'No accounts match that search' : 'No accounts yet'}
            body=${search ? 'Try a different code or name.' : 'Add your first account to begin.'} />
        </div>
      ` : grouped.map(({ type, accounts }) => html`
        <div class="card" key=${type}>
          <div class="card__head">
            <${Chip} tone=${TYPE_ACCENT[type]}><span class="chip__dot"></span>${TYPE_LABEL[type]}<//>
            <span class="muted small">${accounts.length} account${accounts.length === 1 ? '' : 's'}</span>
          </div>
          <table class="table table--clickable">
            <thead>
              <tr>
                <th style="width:88px">Code</th>
                <th>Name</th>
                <th style="width:180px">Type</th>
                <th style="width:88px">Currency</th>
                <th style="width:96px" class="num">Entries</th>
              </tr>
            </thead>
            <tbody>
              ${accounts.map((a) => html`
                <tr key=${a.id} onClick=${() => setEditing(a)}>
                  <td class="code">${a.code}</td>
                  <td>
                    <span class="cell-strong">${a.name}</span>
                    ${a.isArchived ? html` <${Chip}>Archived<//>` : null}
                    ${a.systemRole ? html` <${Chip} tone="butter">System<//>` : null}
                    ${a.description ? html`<span class="cell-sub">${a.description}</span>` : null}
                  </td>
                  <td class="small soft">${(SUBTYPE_INDEX[a.subType] || {}).label || a.subType}</td>
                  <td class="small soft">${a.currency === MULTI_CURRENCY ? 'Any' : a.currency}</td>
                  <td class="num small muted">${usage.get(a.id) || 0}</td>
                </tr>
              `)}
            </tbody>
          </table>
        </div>
      `)}

      ${editing ? html`
        <${AccountEditor}
          account=${editing}
          entryCount=${usage.get(editing.id) || 0}
          onClose=${() => setEditing(null)} />
      ` : null}
    </div>
  `;
}

/* ------------------------------------------------------------------ */

function AccountEditor({ account, entryCount, onClose }) {
  const isNew = !account.id;
  const [form, setForm] = useState(() => ({
    code: account.code || '',
    name: account.name || '',
    type: account.type || ACCOUNT_TYPE.EXPENSE,
    subType: account.subType || 'EXPENSE',
    currency: account.currency || MULTI_CURRENCY,
    description: account.description || '',
    isBank: Boolean(account.isBank),
    isArchived: Boolean(account.isArchived),
  }));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const set = (patch) => setForm((f) => ({ ...f, ...patch }));

  // Changing type must reset the sub-type, or an account can end up classified
  // as, say, an ASSET with the sub-type COST_OF_SALES — which would place it on
  // both statements at once.
  const changeType = (type) => {
    set({ type, subType: ACCOUNT_SUBTYPES[type][0].code });
  };

  const problems = [];
  if (!form.code.trim()) problems.push('Enter an account code.');
  if (!form.name.trim()) problems.push('Enter an account name.');
  const duplicate = session.accounts.find(
    (a) => a.code.trim().toLowerCase() === form.code.trim().toLowerCase() && a.id !== account.id,
  );
  if (duplicate) problems.push(`Code ${form.code} is already used by "${duplicate.name}".`);

  async function save() {
    setBusy(true);
    setError('');
    try {
      const timestamp = nowIso();
      const record = {
        ...account,
        id: account.id || newId(ID_PREFIX.ACCOUNT),
        code: form.code.trim(),
        name: form.name.trim(),
        type: form.type,
        subType: form.subType,
        currency: form.currency,
        description: form.description.trim(),
        isBank: form.isBank,
        systemRole: account.systemRole || '',
        isArchived: form.isArchived,
        createdAt: account.createdAt || timestamp,
        updatedAt: timestamp,
      };
      await session.store.put(TABLES.ACCOUNTS, record);
      await session.reload();
      onClose();
    } catch (e) {
      setError(e && e.message ? e.message : String(e));
      setBusy(false);
    }
  }

  async function remove() {
    setBusy(true);
    try {
      await session.store.remove(TABLES.ACCOUNTS, account.id);
      await session.reload();
      onClose();
    } catch (e) {
      setError(e && e.message ? e.message : String(e));
      setBusy(false);
    }
  }

  const isSystem = Boolean(account.systemRole);
  const canDelete = !isNew && entryCount === 0 && !isSystem;

  return html`
    <${Modal}
      title=${isNew ? 'New account' : 'Edit account'}
      confirmLabel=${isNew ? 'Create account' : 'Save changes'}
      onConfirm=${problems.length ? null : save}
      onCancel=${onClose}
      busy=${busy}
      footer=${canDelete ? html`
        <button class="btn btn--danger btn--sm" onClick=${remove} disabled=${busy}>Delete</button>
        <div class="spacer"></div>
      ` : null}>

      ${error ? html`<${Banner} tone="danger">${error}<//>` : null}

      ${isSystem ? html`
        <${Banner} tone="info" title="This account has a system role">
          The engine posts here automatically${account.systemRole === SYSTEM_ROLE.FX_GAIN_LOSS
            ? ' (exchange differences and conversion rounding)' : ''}.
          You can rename and renumber it freely, but it cannot be deleted.
        <//>
      ` : null}

      ${!isNew && entryCount > 0 ? html`
        <${Banner} tone="warn" title=${`${entryCount} journal line${entryCount === 1 ? '' : 's'} post here`}>
          This account has history, so it cannot be deleted — archive it instead
          to hide it from the pickers while keeping past reports intact.
          Changing its type will also restate every report that includes it.
        <//>
      ` : null}

      <div class="row">
        <${Field} label="Code" required>
          <input class="input" value=${form.code} onInput=${(e) => set({ code: e.target.value })} />
        <//>
        <div style="flex:3">
          <${Field} label="Name" required>
            <input class="input" value=${form.name} onInput=${(e) => set({ name: e.target.value })} />
          <//>
        </div>
      </div>

      <div class="row">
        <${Field} label="Type" required>
          <select class="select" value=${form.type} onChange=${(e) => changeType(e.target.value)}>
            ${TYPE_ORDER.map((t) => html`<option key=${t} value=${t}>${TYPE_LABEL[t]}</option>`)}
          </select>
        <//>
        <${Field} label="Sub-type" required>
          <select class="select" value=${form.subType} onChange=${(e) => set({ subType: e.target.value })}>
            ${ACCOUNT_SUBTYPES[form.type].map((st) => html`
              <option key=${st.code} value=${st.code}>${st.label}</option>
            `)}
          </select>
        <//>
      </div>

      <${Field} label="Currency"
        hint=${form.currency === MULTI_CURRENCY
          ? 'Accepts postings in any currency. Right for control accounts and most income and expense accounts.'
          : `Only accepts ${form.currency} postings. Right for a real bank account, whose balance would be meaningless if currencies were mixed.`}>
        <select class="select" value=${form.currency} onChange=${(e) => set({ currency: e.target.value })}>
          <option value=${MULTI_CURRENCY}>Any currency</option>
          ${COMMON_CURRENCIES.map((c) => html`
            <option key=${c.code} value=${c.code}>${c.code} — ${c.name}</option>
          `)}
        </select>
      <//>

      <${Field} label="Description" hint="Optional. Shown under the account name in listings.">
        <textarea class="textarea" value=${form.description}
          onInput=${(e) => set({ description: e.target.value })}></textarea>
      <//>

      <div class="stack--sm stack">
        <label class="flex small" style="gap:8px;cursor:pointer;">
          <input type="checkbox" checked=${form.isBank} onChange=${(e) => set({ isBank: e.target.checked })} />
          <span>
            <span class="strong">Bank account</span>
            <span class="cell-sub">Appears in bank reconciliation and accepts statement imports.</span>
          </span>
        </label>

        ${!isNew ? html`
          <label class="flex small" style="gap:8px;cursor:pointer;">
            <input type="checkbox" checked=${form.isArchived}
              onChange=${(e) => set({ isArchived: e.target.checked })} />
            <span>
              <span class="strong">Archived</span>
              <span class="cell-sub">Hidden from pickers. Existing transactions and reports are unaffected.</span>
            </span>
          </label>
        ` : null}
      </div>

      ${problems.length ? html`
        <${Banner} tone="danger">
          <ul>${problems.map((p) => html`<li key=${p}>${p}</li>`)}</ul>
        <//>
      ` : null}
    <//>
  `;
}
