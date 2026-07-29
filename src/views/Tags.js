/**
 * Tags.js — free-form labels, independent of the chart of accounts.
 *
 * Tags answer questions the chart cannot. The chart says WHAT a cost was
 * (Travel, Meals); a tag says WHICH THING it belonged to (Client X, Japan
 * trip, Reimbursable). Forcing that second dimension into the chart is how a
 * chart of accounts grows to 300 near-duplicate lines and stops being useful.
 *
 * Tags attach to the transaction, not the line, and live in a junction table
 * so the model stays flat for Phase 2.
 */

import { html, useState, useEffect, useMemo } from '../ui/html.js';
import { session } from '../app/session.js';
import { Field, Banner, EmptyState, Modal, Money } from '../components/primitives.js';
import { TABLES } from '../data/schema.js';
import { newId, nowIso, ID_PREFIX } from '../utils/ids.js';

/** The macaron palette, offered as tag colours. */
const PALETTE = [
  { hex: '#f4c2ce', name: 'Rose' },
  { hex: '#b6e3d1', name: 'Mint' },
  { hex: '#cfc7ec', name: 'Lavender' },
  { hex: '#f7e6b0', name: 'Butter' },
  { hex: '#fbd3bb', name: 'Peach' },
  { hex: '#bfd9f2', name: 'Sky' },
];

export function Tags() {
  const [editing, setEditing] = useState(null);
  const [links, setLinks] = useState([]);
  const [journals, setJournals] = useState([]);

  useEffect(() => {
    let alive = true;
    Promise.all([
      session.store.all(TABLES.JOURNAL_TAGS),
      session.store.queryJournals({}),
    ]).then(([l, j]) => { if (alive) { setLinks(l); setJournals(j); } });
    return () => { alive = false; };
  }, [editing]);

  /** tagId -> { count, total } across posted transactions. */
  const stats = useMemo(() => {
    const byId = new Map(journals.map((j) => [j.id, j]));
    const map = new Map();
    for (const link of links) {
      const journal = byId.get(link.journalId);
      if (!journal || journal.status !== 'POSTED') continue;
      const gross = journal.lines
        .filter((l) => l.baseAmountMinor > 0)
        .reduce((s, l) => s + l.baseAmountMinor, 0);
      const entry = map.get(link.tagId) || { count: 0, total: 0 };
      entry.count += 1;
      entry.total += gross;
      map.set(link.tagId, entry);
    }
    return map;
  }, [links, journals]);

  const visible = session.tags;

  return html`
    <div class="stack">
      <div class="flex">
        <p class="small muted grow">
          Tags cut across the chart of accounts. Use them for projects, trips,
          clients or anything else you want to total separately.
        </p>
        <button class="btn btn--primary" onClick=${() => setEditing({})}>New tag</button>
      </div>

      <div class="card">
        ${visible.length === 0 ? html`
          <${EmptyState} title="No tags yet"
            body="Add tags like 'Client X', 'Japan trip' or 'Reimbursable' to group transactions across accounts."
            action=${html`<button class="btn btn--primary" onClick=${() => setEditing({})}>Add a tag</button>`} />
        ` : html`
          <table class="table table--clickable">
            <thead>
              <tr>
                <th>Tag</th>
                <th style="width:130px" class="num">Transactions</th>
                <th style="width:150px" class="num">Total</th>
                <th style="width:100px"></th>
              </tr>
            </thead>
            <tbody>
              ${visible.map((tag) => {
                const stat = stats.get(tag.id) || { count: 0, total: 0 };
                return html`
                  <tr key=${tag.id} onClick=${() => setEditing(tag)}>
                    <td>
                      <span class="flex" style="gap:8px">
                        <span style=${{
                          width: '11px', height: '11px', borderRadius: '4px',
                          background: tag.color, flex: 'none',
                        }}></span>
                        <span class="cell-strong">${tag.name}</span>
                      </span>
                    </td>
                    <td class="num small muted">${stat.count}</td>
                    <td>${stat.total
                      ? html`<${Money} minor=${stat.total} currency=${session.baseCurrency} colour=${false} />`
                      : html`<span class="num muted">—</span>`}</td>
                    <td class="small muted">${tag.isArchived ? 'Archived' : ''}</td>
                  </tr>
                `;
              })}
            </tbody>
          </table>
        `}
      </div>

      ${editing ? html`
        <${TagEditor} tag=${editing} usage=${(stats.get(editing.id) || {}).count || 0}
          onClose=${() => setEditing(null)} />
      ` : null}
    </div>
  `;
}

function TagEditor({ tag, usage, onClose }) {
  const isNew = !tag.id;
  const [name, setName] = useState(tag.name || '');
  const [color, setColor] = useState(tag.color || PALETTE[0].hex);
  const [isArchived, setArchived] = useState(Boolean(tag.isArchived));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const duplicate = session.tags.find(
    (t) => t.name.trim().toLowerCase() === name.trim().toLowerCase() && t.id !== tag.id,
  );
  const problems = [];
  if (!name.trim()) problems.push('Enter a name.');
  if (duplicate) problems.push(`"${duplicate.name}" already exists.`);

  async function save() {
    setBusy(true); setError('');
    try {
      await session.store.put(TABLES.TAGS, {
        ...tag,
        id: tag.id || newId(ID_PREFIX.TAG),
        name: name.trim(),
        color,
        isArchived,
        createdAt: tag.createdAt || nowIso(),
      });
      await session.reload();
      onClose();
    } catch (e) { setError(String(e)); setBusy(false); }
  }

  async function remove() {
    setBusy(true);
    try {
      // Remove the junction rows too, or transactions keep a link to a tag
      // that no longer exists.
      const links = await session.store.getBy(TABLES.JOURNAL_TAGS, 'tagId', tag.id);
      await session.store.transact([
        ...links.map((l) => ({ kind: 'delete', table: TABLES.JOURNAL_TAGS, id: l.id })),
        { kind: 'delete', table: TABLES.TAGS, id: tag.id },
      ]);
      await session.reload();
      onClose();
    } catch (e) { setError(String(e)); setBusy(false); }
  }

  return html`
    <${Modal} title=${isNew ? 'New tag' : 'Edit tag'}
      confirmLabel=${isNew ? 'Create tag' : 'Save changes'}
      onConfirm=${problems.length ? null : save} onCancel=${onClose} busy=${busy}
      footer=${!isNew ? html`
        <button class="btn btn--danger btn--sm" onClick=${remove} disabled=${busy}>Delete</button>
        <div class="spacer"></div>
      ` : null}>

      ${error ? html`<${Banner} tone="danger">${error}<//>` : null}

      ${!isNew && usage > 0 ? html`
        <${Banner} tone="warn">
          Used on ${usage} transaction${usage === 1 ? '' : 's'}. Deleting the tag
          removes it from those transactions — the transactions themselves are
          unaffected. Archive instead to keep the history but hide it from pickers.
        <//>
      ` : null}

      <${Field} label="Name" required>
        <input class="input" value=${name} placeholder="e.g. Client X, Japan trip"
          onInput=${(e) => setName(e.target.value)} />
      <//>

      <${Field} label="Colour">
        <div style="display:flex;gap:8px">
          ${PALETTE.map((c) => html`
            <button key=${c.hex} type="button" title=${c.name} onClick=${() => setColor(c.hex)}
              style=${{
                width: '34px', height: '34px', borderRadius: '9px', cursor: 'pointer',
                background: c.hex,
                border: color === c.hex ? '2px solid var(--ink)' : '1px solid var(--line-strong)',
              }}></button>
          `)}
        </div>
      <//>

      ${!isNew ? html`
        <label class="flex small" style="gap:8px;cursor:pointer">
          <input type="checkbox" checked=${isArchived} onChange=${(e) => setArchived(e.target.checked)} />
          <span><span class="strong">Archived</span>
            <span class="cell-sub">Hidden from pickers; existing tagged transactions keep it.</span></span>
        </label>
      ` : null}

      ${problems.length ? html`
        <${Banner} tone="danger"><ul>${problems.map((p) => html`<li key=${p}>${p}</li>`)}</ul><//>
      ` : null}
    <//>
  `;
}
