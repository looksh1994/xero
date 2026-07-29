/**
 * ReportControls.js — the date range and filter bar shared by every report.
 *
 * One component so all four reports offer identical controls and cannot drift
 * into meaning slightly different things by "this quarter".
 */

import { html, useState } from '../ui/html.js';
import { session } from '../app/session.js';
import { datePresets, formatRange, today } from '../utils/dates.js';

/**
 * @param {{range: {from: string, to: string}, onChange: Function,
 *          showTags?: boolean, showContacts?: boolean, showCurrency?: boolean,
 *          filters?: object, onFilters?: Function, actions?: any}} props
 */
export function ReportControls({
  range, onChange, filters = {}, onFilters,
  showTags = true, showContacts = true, showCurrency = true, actions,
}) {
  const [open, setOpen] = useState(false);
  const fyStart = Number(session.settings.fiscalYearStartMonth || 1);
  const presets = datePresets(today(), fyStart);

  const activeFilterCount = [
    filters.tagIds && filters.tagIds.length,
    filters.contactIds && filters.contactIds.length,
    filters.currency ? 1 : 0,
  ].filter(Boolean).length;

  return html`
    <div class="card">
      <div class="card__body" style="padding:12px 14px">
        <div class="flex" style="flex-wrap:wrap;gap:8px">
          ${presets.map((p) => {
            const on = range.from === p.from && range.to === p.to;
            return html`
              <button key=${p.key} class="btn btn--sm ${on ? 'btn--primary' : ''}"
                onClick=${() => onChange({ from: p.from, to: p.to })}>${p.label}</button>
            `;
          })}
          <div class="spacer"></div>
          ${onFilters ? html`
            <button class="btn btn--sm ${activeFilterCount ? 'btn--primary' : ''}"
              onClick=${() => setOpen(!open)}>
              Filters${activeFilterCount ? ` (${activeFilterCount})` : ''}
            </button>
          ` : null}
          ${actions}
        </div>

        <div class="flex" style="margin-top:10px;gap:8px">
          <span class="tiny muted nowrap">From</span>
          <input type="date" class="input" style="max-width:150px" value=${range.from}
            onInput=${(e) => onChange({ ...range, from: e.target.value })} />
          <span class="tiny muted nowrap">to</span>
          <input type="date" class="input" style="max-width:150px" value=${range.to}
            onInput=${(e) => onChange({ ...range, to: e.target.value })} />
          <span class="small muted truncate">${formatRange(range.from, range.to)}</span>
        </div>

        ${open && onFilters ? html`
          <div style="margin-top:12px;padding-top:12px;border-top:1px solid var(--line)">
            <div class="row">
              ${showContacts ? html`
                <div>
                  <div class="field__label">Contact</div>
                  <select class="select" value=${(filters.contactIds || [])[0] || ''}
                    onChange=${(e) => onFilters({
                      ...filters, contactIds: e.target.value ? [e.target.value] : [],
                    })}>
                    <option value="">All contacts</option>
                    ${session.contacts.map((c) => html`
                      <option key=${c.id} value=${c.id}>${c.name}</option>
                    `)}
                  </select>
                </div>
              ` : null}
              ${showCurrency ? html`
                <div>
                  <div class="field__label">Original currency</div>
                  <select class="select" value=${filters.currency || ''}
                    onChange=${(e) => onFilters({ ...filters, currency: e.target.value })}>
                    <option value="">All currencies</option>
                    ${session.currencies.map((c) => html`<option key=${c} value=${c}>${c}</option>`)}
                  </select>
                </div>
              ` : null}
            </div>

            ${showTags && session.tags.length ? html`
              <div style="margin-top:10px">
                <div class="field__label">Tags</div>
                <div style="display:flex;flex-wrap:wrap;gap:6px">
                  ${session.tags.filter((t) => !t.isArchived).map((t) => {
                    const on = (filters.tagIds || []).includes(t.id);
                    return html`
                      <button key=${t.id} type="button"
                        onClick=${() => onFilters({
                          ...filters,
                          tagIds: on
                            ? (filters.tagIds || []).filter((x) => x !== t.id)
                            : [...(filters.tagIds || []), t.id],
                        })}
                        style=${{
                          padding: '3px 11px', borderRadius: '999px', cursor: 'pointer',
                          fontSize: '12.5px', fontWeight: 600, fontFamily: 'inherit',
                          background: on ? t.color : 'var(--surface)',
                          color: on ? 'var(--ink)' : 'var(--ink-faint)',
                          border: `1px solid ${on ? t.color : 'var(--line-strong)'}`,
                        }}>${t.name}</button>
                    `;
                  })}
                </div>
              </div>
            ` : null}

            ${activeFilterCount ? html`
              <button class="btn btn--sm btn--ghost" style="margin-top:10px"
                onClick=${() => onFilters({ tagIds: [], contactIds: [], currency: '' })}>
                Clear filters
              </button>
            ` : null}
          </div>
        ` : null}
      </div>
    </div>
  `;
}

/**
 * Report header shown above the figures and reused by the print/export view.
 * @param {{title: string, range: {from: string, to: string}, asAt?: boolean}} props
 */
export function ReportHeading({ title, range, asAt = false }) {
  return html`
    <div style="text-align:center;padding:6px 0 14px">
      <div class="strong" style="font-size:15px">${session.orgName}</div>
      <div style="font-size:17px;font-weight:600;margin-top:2px">${title}</div>
      <div class="small muted" style="margin-top:2px">
        ${asAt ? `As at ${formatRange('', range.to)}` : `For the period ${formatRange(range.from, range.to)}`}
      </div>
      <div class="tiny muted">All figures in ${session.baseCurrency}</div>
    </div>
  `;
}
