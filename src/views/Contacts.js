/**
 * Contacts.js — customers and suppliers, with outstanding balances.
 *
 * Like accounts, contacts are archived rather than deleted once they have
 * transaction history: deleting one would leave journals pointing at nothing
 * and quietly blank the counterparty on past entries.
 */

import { html, useState, useEffect, useMemo } from '../ui/html.js';
import { session } from '../app/session.js';
import { Field, Banner, EmptyState, Modal, Chip, Money } from '../components/primitives.js';
import { CONTACT_TYPE, TABLES, SETTLEMENT_STATUS } from '../data/schema.js';
import { newId, nowIso, ID_PREFIX } from '../utils/ids.js';
import { COMMON_CURRENCIES } from '../domain/money.js';
import {
  contactBalance, contactLedger, openItemsFor, ageingBuckets, settlementFor,
} from '../domain/outstanding.js';
import { todayIso } from '../app/journal-service.js';

const TYPE_LABEL = { CUSTOMER: 'Customer', SUPPLIER: 'Supplier', BOTH: 'Customer & supplier' };
const TYPE_TONE = { CUSTOMER: 'mint', SUPPLIER: 'peach', BOTH: 'lavender' };

export function Contacts() {
  const [editing, setEditing] = useState(null);
  const [viewing, setViewing] = useState(null);
  const [search, setSearch] = useState('');
  const [showArchived, setShowArchived] = useState(false);
  const [journals, setJournals] = useState([]);
  const [allocations, setAllocations] = useState([]);

  useEffect(() => {
    let alive = true;
    Promise.all([
      session.store.queryJournals({}),
      session.store.all(TABLES.ALLOCATIONS),
    ]).then(([j, a]) => { if (alive) { setJournals(j); setAllocations(a); } });
    return () => { alive = false; };
  }, [editing, viewing]);

  const visible = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return session.contacts.filter((c) => {
      if (c.isArchived && !showArchived) return false;
      if (!needle) return true;
      return `${c.name} ${c.email} ${c.phone}`.toLowerCase().includes(needle);
    });
  }, [session.contacts, search, showArchived]);

  const balances = useMemo(() => {
    const map = new Map();
    for (const c of session.contacts) map.set(c.id, contactBalance(c, journals, allocations));
    return map;
  }, [session.contacts, journals, allocations]);

  const totals = useMemo(() => {
    let receivable = 0; let payable = 0;
    for (const b of balances.values()) { receivable += b.receivable; payable += b.payable; }
    return { receivable, payable };
  }, [balances]);

  return html`
    <div class="stack">
      ${!session.isPersonal && (totals.receivable || totals.payable) ? html`
        <div class="grid grid--2">
          <div class="card"><div class="card__body">
            <div class="tiny muted">Owed to you</div>
            <div style="font-size:22px;font-weight:600;margin-top:2px">
              <${Money} minor=${totals.receivable} currency=${session.baseCurrency} colour=${false} />
              <span class="small muted"> ${session.baseCurrency}</span>
            </div>
          </div></div>
          <div class="card"><div class="card__body">
            <div class="tiny muted">You owe</div>
            <div style="font-size:22px;font-weight:600;margin-top:2px">
              <${Money} minor=${totals.payable} currency=${session.baseCurrency} colour=${false} />
              <span class="small muted"> ${session.baseCurrency}</span>
            </div>
          </div></div>
        </div>
      ` : null}

      <div class="flex">
        <input class="input" style="max-width:280px" placeholder="Search contacts…"
          value=${search} onInput=${(e) => setSearch(e.target.value)} />
        <label class="flex small soft" style="gap:6px;cursor:pointer">
          <input type="checkbox" checked=${showArchived} onChange=${(e) => setShowArchived(e.target.checked)} />
          Show archived
        </label>
        <div class="spacer"></div>
        <button class="btn btn--primary" onClick=${() => setEditing({})}>New contact</button>
      </div>

      <div class="card">
        ${visible.length === 0 ? html`
          <${EmptyState}
            title=${search ? 'No contacts match' : 'No contacts yet'}
            body=${search
              ? 'Try a different name.'
              : 'Add the customers and suppliers you transact with, so you can track who owes what.'}
            action=${search ? null : html`
              <button class="btn btn--primary" onClick=${() => setEditing({})}>Add a contact</button>
            `} />
        ` : html`
          <table class="table table--clickable">
            <thead>
              <tr>
                <th>Name</th>
                <th style="width:170px">Type</th>
                <th style="width:150px">Contact</th>
                <th style="width:70px">Currency</th>
                <th style="width:130px" class="num">Owed to you</th>
                <th style="width:130px" class="num">You owe</th>
              </tr>
            </thead>
            <tbody>
              ${visible.map((c) => {
                const bal = balances.get(c.id) || { receivable: 0, payable: 0 };
                return html`
                  <tr key=${c.id} onClick=${() => setViewing(c)}>
                    <td>
                      <span class="cell-strong">${c.name}</span>
                      ${c.isArchived ? html` <${Chip}>Archived<//>` : null}
                    </td>
                    <td><${Chip} tone=${TYPE_TONE[c.type]}>${TYPE_LABEL[c.type]}<//></td>
                    <td class="small soft truncate">${c.email || c.phone || '—'}</td>
                    <td class="small soft">${c.defaultCurrency || session.baseCurrency}</td>
                    <td>${bal.receivable
                      ? html`<${Money} minor=${bal.receivable} currency=${session.baseCurrency} colour=${false} />`
                      : html`<span class="num muted">—</span>`}</td>
                    <td>${bal.payable
                      ? html`<${Money} minor=${bal.payable} currency=${session.baseCurrency} colour=${false} />`
                      : html`<span class="num muted">—</span>`}</td>
                  </tr>
                `;
              })}
            </tbody>
          </table>
        `}
      </div>

      ${editing ? html`
        <${ContactEditor} contact=${editing} journals=${journals} onClose=${() => setEditing(null)} />
      ` : null}
      ${viewing ? html`
        <${ContactDetail} contact=${viewing} journals=${journals} allocations=${allocations}
          onClose=${() => setViewing(null)}
          onEdit=${() => { const c = viewing; setViewing(null); setEditing(c); }} />
      ` : null}
    </div>
  `;
}

/* ------------------------------------------------------------------ */

function ContactEditor({ contact, journals, onClose }) {
  const isNew = !contact.id;
  const [form, setForm] = useState(() => ({
    name: contact.name || '',
    type: contact.type || CONTACT_TYPE.SUPPLIER,
    email: contact.email || '',
    phone: contact.phone || '',
    address: contact.address || '',
    defaultCurrency: contact.defaultCurrency || '',
    notes: contact.notes || '',
    isArchived: Boolean(contact.isArchived),
  }));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const set = (patch) => setForm((f) => ({ ...f, ...patch }));
  const usageCount = journals.filter((j) => j.contactId === contact.id).length;

  const problems = [];
  if (!form.name.trim()) problems.push('Enter a name.');
  const duplicate = session.contacts.find(
    (c) => c.name.trim().toLowerCase() === form.name.trim().toLowerCase() && c.id !== contact.id,
  );
  if (duplicate) problems.push(`"${duplicate.name}" already exists.`);

  async function save() {
    setBusy(true); setError('');
    try {
      const timestamp = nowIso();
      await session.store.put(TABLES.CONTACTS, {
        ...contact,
        id: contact.id || newId(ID_PREFIX.CONTACT),
        name: form.name.trim(),
        type: form.type,
        email: form.email.trim(),
        phone: form.phone.trim(),
        address: form.address.trim(),
        defaultCurrency: form.defaultCurrency,
        notes: form.notes.trim(),
        isArchived: form.isArchived,
        createdAt: contact.createdAt || timestamp,
        updatedAt: timestamp,
      });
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
      await session.store.remove(TABLES.CONTACTS, contact.id);
      await session.reload();
      onClose();
    } catch (e) { setError(String(e)); setBusy(false); }
  }

  return html`
    <${Modal} title=${isNew ? 'New contact' : 'Edit contact'}
      confirmLabel=${isNew ? 'Create contact' : 'Save changes'}
      onConfirm=${problems.length ? null : save} onCancel=${onClose} busy=${busy}
      footer=${!isNew && usageCount === 0 ? html`
        <button class="btn btn--danger btn--sm" onClick=${remove} disabled=${busy}>Delete</button>
        <div class="spacer"></div>
      ` : null}>

      ${error ? html`<${Banner} tone="danger">${error}<//>` : null}

      ${!isNew && usageCount > 0 ? html`
        <${Banner} tone="info">
          ${usageCount} transaction${usageCount === 1 ? '' : 's'} reference this contact,
          so it cannot be deleted. Archive it instead to hide it from the pickers.
        <//>
      ` : null}

      <${Field} label="Name" required>
        <input class="input" value=${form.name} onInput=${(e) => set({ name: e.target.value })} />
      <//>

      <${Field} label="Type" required
        hint="Controls which pickers this contact appears in. 'Both' is fine — plenty of counterparties are both.">
        <select class="select" value=${form.type} onChange=${(e) => set({ type: e.target.value })}>
          ${Object.entries(TYPE_LABEL).map(([v, l]) => html`<option key=${v} value=${v}>${l}</option>`)}
        </select>
      <//>

      <div class="row">
        <${Field} label="Email">
          <input class="input" type="email" value=${form.email}
            onInput=${(e) => set({ email: e.target.value })} />
        <//>
        <${Field} label="Phone">
          <input class="input" value=${form.phone} onInput=${(e) => set({ phone: e.target.value })} />
        <//>
      </div>

      <${Field} label="Default currency" hint="Pre-selected on new transactions with this contact.">
        <select class="select" value=${form.defaultCurrency}
          onChange=${(e) => set({ defaultCurrency: e.target.value })}>
          <option value="">Use base currency (${session.baseCurrency})</option>
          ${COMMON_CURRENCIES.map((c) => html`
            <option key=${c.code} value=${c.code}>${c.code} — ${c.name}</option>
          `)}
        </select>
      <//>

      <${Field} label="Address">
        <textarea class="textarea" value=${form.address}
          onInput=${(e) => set({ address: e.target.value })}></textarea>
      <//>

      <${Field} label="Notes">
        <textarea class="textarea" value=${form.notes}
          onInput=${(e) => set({ notes: e.target.value })}></textarea>
      <//>

      ${!isNew ? html`
        <label class="flex small" style="gap:8px;cursor:pointer">
          <input type="checkbox" checked=${form.isArchived}
            onChange=${(e) => set({ isArchived: e.target.checked })} />
          <span><span class="strong">Archived</span>
            <span class="cell-sub">Hidden from pickers; history is unaffected.</span></span>
        </label>
      ` : null}

      ${problems.length ? html`
        <${Banner} tone="danger"><ul>${problems.map((p) => html`<li key=${p}>${p}</li>`)}</ul><//>
      ` : null}
    <//>
  `;
}

/* ------------------------------------------------------------------ */

function ContactDetail({ contact, journals, allocations, onClose, onEdit }) {
  const ledger = useMemo(() => contactLedger(contact.id, journals).reverse(), [contact.id, journals]);
  const openItems = useMemo(
    () => openItemsFor(contact.id, journals, allocations),
    [contact.id, journals, allocations],
  );
  const ageing = useMemo(() => ageingBuckets(openItems, todayIso()), [openItems]);
  const balance = useMemo(
    () => contactBalance(contact, journals, allocations),
    [contact, journals, allocations],
  );

  return html`
    <${Modal} title=${contact.name} wide=${true} onConfirm=${null} onCancel=${onClose}
      footer=${html`
        <div class="spacer"></div>
        <button class="btn btn--sm" onClick=${onEdit}>Edit contact</button>
      `}>

      <div class="grid grid--4" style="margin-bottom:18px">
        ${[
          ['Type', TYPE_LABEL[contact.type]],
          ['Email', contact.email || '—'],
          ['Phone', contact.phone || '—'],
          ['Currency', contact.defaultCurrency || session.baseCurrency],
        ].map(([label, value]) => html`
          <div key=${label}>
            <div class="tiny muted">${label}</div>
            <div class="small strong truncate">${value}</div>
          </div>
        `)}
      </div>

      ${openItems.length ? html`
        <h3 style="margin-bottom:8px">Open items</h3>
        <table class="table" style="margin-bottom:8px">
          <thead>
            <tr>
              <th style="width:100px">Date</th>
              <th>Description</th>
              <th style="width:100px">Due</th>
              <th style="width:110px" class="num">Amount</th>
              <th style="width:110px" class="num">Outstanding</th>
              <th style="width:80px">Status</th>
            </tr>
          </thead>
          <tbody>
            ${openItems.map((item) => html`
              <tr key=${item.journal.id}>
                <td class="small nowrap">${item.journal.date}</td>
                <td class="small">${item.journal.narration || item.journal.reference || '—'}</td>
                <td class="small soft nowrap">${item.journal.dueDate || '—'}</td>
                <td><${Money} minor=${item.gross} currency=${session.baseCurrency} colour=${false} /></td>
                <td><${Money} minor=${item.outstanding} currency=${session.baseCurrency} colour=${false} /></td>
                <td>
                  <${Chip} tone=${item.status === SETTLEMENT_STATUS.PARTIAL ? 'butter' : 'rose'}>
                    ${item.status === SETTLEMENT_STATUS.PARTIAL ? 'Part paid' : 'Unpaid'}
                  <//>
                </td>
              </tr>
            `)}
          </tbody>
        </table>

        <div class="grid grid--4" style="margin-bottom:20px">
          ${[['Not yet due', ageing.current], ['1–30 days', ageing.d30],
             ['31–60 days', ageing.d60], ['60+ days', ageing.d90]].map(([label, amount]) => html`
            <div key=${label} class="rail ${amount > 0 && label === '60+ days' ? 'rail--rose' : 'rail--mint'}">
              <div class="tiny muted">${label}</div>
              <div class="small strong num" style="text-align:left">
                <${Money} minor=${amount} currency=${session.baseCurrency} colour=${false} />
              </div>
            </div>
          `)}
        </div>
      ` : html`
        <${Banner} tone="ok">Nothing outstanding with this contact.<//>
      `}

      <h3 style="margin-bottom:8px">Transaction history</h3>
      ${ledger.length === 0 ? html`
        <p class="small muted">No transactions recorded yet.</p>
      ` : html`
        <table class="table">
          <thead>
            <tr>
              <th style="width:100px">Date</th>
              <th>Description</th>
              <th style="width:120px" class="num">Amount</th>
              <th style="width:130px" class="num">Running balance</th>
            </tr>
          </thead>
          <tbody>
            ${ledger.map((row) => html`
              <tr key=${row.journal.id}>
                <td class="small nowrap">${row.journal.date}</td>
                <td class="small">${row.journal.narration || row.journal.reference || '—'}</td>
                <td><${Money} minor=${row.delta} currency=${session.baseCurrency} /></td>
                <td><${Money} minor=${row.balance} currency=${session.baseCurrency} /></td>
              </tr>
            `)}
          </tbody>
        </table>
        <p class="tiny muted" style="margin-top:8px">
          Positive means money received from this contact; negative means money paid to them.
          Running balance is cumulative, oldest first.
        </p>
      `}
    <//>
  `;
}
