/**
 * AuditTrail.js — the record of who changed what, and when.
 *
 * The audit log is APPEND-ONLY and has no editing UI, deliberately. A log that
 * can be edited proves nothing. Entries are written in the same transaction as
 * the change they describe (see journal-service.js), so the log cannot drift
 * out of step with the ledger.
 *
 * This screen is the whole-instance view; the per-transaction history lives in
 * the transaction detail panel, which is where it is normally wanted.
 */

import { html, useState, useEffect, useMemo } from '../ui/html.js';
import { session } from '../app/session.js';
import { Chip, EmptyState, Banner } from '../components/primitives.js';
import { TABLES, AUDIT_ACTION } from '../data/schema.js';
import { exportReport, headerRow } from '../app/export-report.js';
import { today, addMonths, formatDate } from '../utils/dates.js';

const ACTION_TONE = {
  CREATE: 'mint',
  UPDATE: 'sky',
  DELETE: 'rose',
  VOID: 'rose',
  POST: 'mint',
  LOCK_PERIOD: 'lavender',
  UNLOCK_PERIOD: 'butter',
  IMPORT: 'peach',
  RECONCILE: 'mint',
};

const ACTION_LABEL = {
  CREATE: 'Created',
  UPDATE: 'Edited',
  DELETE: 'Deleted',
  VOID: 'Voided',
  POST: 'Posted',
  LOCK_PERIOD: 'Locked period',
  UNLOCK_PERIOD: 'Unlocked period',
  IMPORT: 'Imported',
  RECONCILE: 'Reconciled',
};

export function AuditTrail() {
  const [entries, setEntries] = useState(null);
  const [filters, setFilters] = useState({ userId: '', action: '', search: '', from: '', to: '' });
  const [expanded, setExpanded] = useState(new Set());

  useEffect(() => {
    let alive = true;
    session.store.all(TABLES.AUDIT_LOG).then((rows) => {
      if (!alive) return;
      setEntries(rows.sort((a, b) => b.timestamp.localeCompare(a.timestamp)));
    });
    return () => { alive = false; };
  }, []);

  const visible = useMemo(() => {
    if (!entries) return [];
    const needle = filters.search.trim().toLowerCase();
    return entries.filter((e) => {
      if (filters.userId && e.userId !== filters.userId) return false;
      if (filters.action && e.action !== filters.action) return false;
      // Timestamps are ISO, so a date-prefix comparison is chronological.
      if (filters.from && e.timestamp.slice(0, 10) < filters.from) return false;
      if (filters.to && e.timestamp.slice(0, 10) > filters.to) return false;
      if (!needle) return true;
      return `${e.summary} ${e.changesJson}`.toLowerCase().includes(needle);
    });
  }, [entries, filters]);

  if (!entries) return html`<div class="card"><div class="card__body muted">Loading…</div></div>`;

  const toggle = (id) => {
    const next = new Set(expanded);
    if (next.has(id)) next.delete(id); else next.add(id);
    setExpanded(next);
  };

  const userName = (id) => {
    const user = session.users.find((u) => u.id === id);
    return user ? user.name : 'Unknown user';
  };

  return html`
    <div class="stack">
      <${Banner} tone="info">
        Every change to a transaction is recorded here automatically, in the same
        write as the change itself. Nothing on this page can be edited or removed —
        a log that could be altered would prove nothing.
      <//>

      <div class="card">
        <div class="card__body" style="padding:12px 14px">
          <div class="flex" style="flex-wrap:wrap;gap:8px">
            <input class="input" style="max-width:230px" placeholder="Search the log…"
              value=${filters.search} onInput=${(e) => setFilters({ ...filters, search: e.target.value })} />

            ${session.users.length > 1 ? html`
              <select class="select" style="max-width:160px" value=${filters.userId}
                onChange=${(e) => setFilters({ ...filters, userId: e.target.value })}>
                <option value="">All users</option>
                ${session.users.map((u) => html`<option key=${u.id} value=${u.id}>${u.name}</option>`)}
              </select>
            ` : null}

            <select class="select" style="max-width:170px" value=${filters.action}
              onChange=${(e) => setFilters({ ...filters, action: e.target.value })}>
              <option value="">All actions</option>
              ${Object.values(AUDIT_ACTION).map((a) => html`
                <option key=${a} value=${a}>${ACTION_LABEL[a] || a}</option>
              `)}
            </select>

            <input type="date" class="input" style="max-width:150px" value=${filters.from}
              onInput=${(e) => setFilters({ ...filters, from: e.target.value })} />
            <input type="date" class="input" style="max-width:150px" value=${filters.to}
              onInput=${(e) => setFilters({ ...filters, to: e.target.value })} />

            <div class="spacer"></div>
            <button class="btn btn--sm" onClick=${() => setFilters({ userId: '', action: '', search: '', from: addMonths(today(), -1), to: today() })}>
              Last month
            </button>
            <button class="btn btn--sm" disabled=${!visible.length}
              onClick=${() => exportReport('audit-trail', 'Audit Trail', auditRows(visible, userName),
                { from: filters.from, to: filters.to || today() })}>
              Export Excel
            </button>
          </div>
        </div>
      </div>

      <div class="card">
        ${visible.length === 0 ? html`
          <${EmptyState}
            title=${entries.length ? 'Nothing matches those filters' : 'No activity recorded yet'}
            body=${entries.length
              ? 'Try widening the date range or clearing the search.'
              : 'Changes to transactions, period locks and imports will appear here.'} />
        ` : html`
          <table class="table">
            <thead>
              <tr>
                <th style="width:150px">When</th>
                <th style="width:120px">Action</th>
                <th>What</th>
                <th style="width:130px">Who</th>
                <th style="width:80px"></th>
              </tr>
            </thead>
            <tbody>
              ${visible.slice(0, 400).map((entry) => {
                const changes = safeParse(entry.changesJson);
                const isOpen = expanded.has(entry.id);
                return html`
                  <${Rows} key=${entry.id}>
                    <tr>
                      <td class="small nowrap">
                        ${formatDate(entry.timestamp.slice(0, 10))}
                        <span class="cell-sub">${entry.timestamp.slice(11, 16)}</span>
                      </td>
                      <td>
                        <${Chip} tone=${ACTION_TONE[entry.action] || ''}>
                          ${ACTION_LABEL[entry.action] || entry.action}
                        <//>
                      </td>
                      <td class="small">${entry.summary}</td>
                      <td class="small soft truncate">${userName(entry.userId)}</td>
                      <td class="num">
                        ${changes.length ? html`
                          <button class="btn btn--sm btn--ghost" onClick=${() => toggle(entry.id)}>
                            ${isOpen ? 'Hide' : `${changes.length} change${changes.length === 1 ? '' : 's'}`}
                          </button>
                        ` : null}
                      </td>
                    </tr>
                    ${isOpen ? html`
                      <tr>
                        <td colspan="5" style="background:var(--surface-alt);padding:12px 14px">
                          <table class="table" style="background:var(--surface);border-radius:8px">
                            <thead>
                              <tr>
                                <th style="width:150px">Field</th>
                                <th>Was</th>
                                <th>Became</th>
                              </tr>
                            </thead>
                            <tbody>
                              ${changes.map((c, i) => html`
                                <tr key=${i}>
                                  <td class="small strong">${c.field}</td>
                                  <td class="small" style="color:var(--danger-ink)">${c.from || '(empty)'}</td>
                                  <td class="small" style="color:var(--positive)">${c.to || '(empty)'}</td>
                                </tr>
                              `)}
                            </tbody>
                          </table>
                        </td>
                      </tr>
                    ` : null}
                  <//>
                `;
              })}
            </tbody>
          </table>

          ${visible.length > 400 ? html`
            <div class="card__foot">
              <span class="small muted">
                Showing the most recent 400 of ${visible.length} entries. Narrow the
                dates to see older activity, or export to CSV for the full record.
              </span>
            </div>
          ` : null}
        `}
      </div>
    </div>
  `;
}

function Rows({ children }) { return children; }

function safeParse(json) {
  try { const v = JSON.parse(json || '[]'); return Array.isArray(v) ? v : []; }
  catch { return []; }
}

function auditRows(entries, userName) {
  const rows = [headerRow(['Date', 'Time', 'User', 'Action', 'Summary', 'Field', 'Was', 'Became'])];
  for (const entry of entries) {
    const date = entry.timestamp.slice(0, 10);
    const time = entry.timestamp.slice(11, 19);
    const base = [dateCellSafe(date), time, userName(entry.userId), entry.action, entry.summary];
    const changes = safeParse(entry.changesJson);
    if (!changes.length) { rows.push([...base, '', '', '']); continue; }
    // One row per changed field, so the export can be filtered and pivoted in
    // a spreadsheet rather than needing the JSON unpicked by hand.
    for (const c of changes) rows.push([...base, c.field, c.from, c.to]);
  }
  return rows;
}

/** Audit timestamps are always well-formed, but never trust a stored string. */
function dateCellSafe(iso) {
  return /^\d{4}-\d{2}-\d{2}$/.test(iso) ? { v: iso, t: 'd' } : iso;
}
