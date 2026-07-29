/**
 * primitives.js — the small presentational building blocks shared by every
 * screen. Purely visual: no storage access, no business logic.
 */

import { html } from '../ui/html.js';
import { formatAmount } from '../domain/money.js';

/**
 * A labelled form field.
 * @param {{label: string, hint?: string, error?: string, children: any, required?: boolean}} props
 */
export function Field({ label, hint, error, required, children }) {
  return html`
    <label class="field">
      <span class="field__label">
        ${label}${required ? html`<span style="color:var(--danger-ink)"> *</span>` : null}
      </span>
      ${children}
      ${error ? html`<span class="field__error">${error}</span>` : null}
      ${hint && !error ? html`<span class="field__hint">${hint}</span>` : null}
    </label>
  `;
}

/**
 * A message banner.
 * @param {{tone?: 'info'|'warn'|'danger'|'ok', title?: string, children?: any}} props
 */
export function Banner({ tone = 'info', title, children }) {
  return html`
    <div class="banner banner--${tone}">
      <div class="grow">
        ${title ? html`<div class="banner__title">${title}</div>` : null}
        ${children}
      </div>
    </div>
  `;
}

/**
 * @param {{tone?: string, children: any}} props
 */
export function Chip({ tone = '', children }) {
  return html`<span class="chip ${tone ? `chip--${tone}` : ''}">${children}</span>`;
}

/**
 * The empty state shown when a list has nothing in it. Always offers the
 * action that would fix it, rather than just reporting emptiness.
 * @param {{title: string, body?: string, action?: any}} props
 */
export function EmptyState({ title, body, action }) {
  return html`
    <div class="empty">
      <div class="empty__mark"></div>
      <div class="empty__title">${title}</div>
      ${body ? html`<p class="empty__body">${body}</p>` : null}
      ${action}
    </div>
  `;
}

/**
 * A monetary figure.
 *
 * Three deliberate conventions, all of them things accountants expect and
 * notice the absence of:
 *   - tabular numerals and right alignment, so decimal points form a column;
 *   - negatives in red AND in parentheses, never colour alone (colour is not
 *     available to every reader, and prints badly);
 *   - zero shown muted, so a genuine zero is distinguishable at a glance from
 *     a figure that simply is not large.
 *
 * @param {{minor: number, currency: string, showCurrency?: boolean, muted?: boolean, colour?: boolean}} props
 */
export function Money({ minor, currency, showCurrency = false, muted = false, colour = true }) {
  const negative = minor < 0;
  const classes = [
    'num',
    colour && negative ? 'num--neg' : '',
    muted || minor === 0 ? 'num--muted' : '',
  ].filter(Boolean).join(' ');

  return html`<span class=${classes}>
    ${formatAmount(minor, currency, { parensForNegative: true, showCurrency })}
  </span>`;
}

/**
 * Renders validation issues from the posting engine. Errors block the save;
 * warnings are shown but do not.
 * @param {{issues: import('../domain/posting.js').ValidationIssue[]}} props
 */
export function IssueList({ issues }) {
  if (!issues || !issues.length) return null;
  const errors = issues.filter((i) => i.severity === 'error');
  const warnings = issues.filter((i) => i.severity === 'warning');

  return html`
    <${Fragmentish}>
      ${errors.length ? html`
        <${Banner} tone="danger" title=${errors.length === 1 ? 'This cannot be saved yet' : `${errors.length} problems to fix`}>
          <ul>${errors.map((e) => html`<li key=${e.code + (e.lineNo || '')}>${e.message}</li>`)}</ul>
        <//>
      ` : null}
      ${warnings.length ? html`
        <${Banner} tone="warn" title="Worth checking">
          <ul>${warnings.map((w) => html`<li key=${w.code + (w.lineNo || '')}>${w.message}</li>`)}</ul>
        <//>
      ` : null}
    <//>
  `;
}

/** Fragment wrapper usable as a component tag inside htm. */
function Fragmentish({ children }) { return children; }

/**
 * A loading placeholder shaped like the table it will become, so the layout
 * does not jump when data arrives.
 * @param {{rows?: number}} props
 */
export function TableSkeleton({ rows = 5 }) {
  return html`
    <div class="card__body stack--sm stack">
      ${Array.from({ length: rows }, (_, i) => html`
        <div class="skeleton" key=${i} style=${{ width: `${92 - (i % 3) * 14}%` }}></div>
      `)}
    </div>
  `;
}

/**
 * A confirm/cancel dialog.
 * @param {{title: string, children: any, confirmLabel?: string, tone?: string,
 *          onConfirm: Function, onCancel: Function, busy?: boolean, wide?: boolean}} props
 */
export function Modal({
  title, children, confirmLabel = 'Save', tone = 'primary',
  onConfirm, onCancel, busy = false, wide = false, footer,
}) {
  return html`
    <div class="modal-scrim" onClick=${(e) => { if (e.target === e.currentTarget) onCancel(); }}>
      <div class="modal ${wide ? 'modal--wide' : ''}" role="dialog" aria-modal="true" aria-label=${title}>
        <div class="modal__head">
          <h2>${title}</h2>
          <button class="btn btn--ghost btn--icon" onClick=${onCancel} aria-label="Close">✕</button>
        </div>
        <div class="modal__body">${children}</div>
        <div class="modal__foot">
          ${footer}
          <button class="btn" onClick=${onCancel} disabled=${busy}>Cancel</button>
          ${onConfirm ? html`
            <button class="btn btn--${tone}" onClick=${onConfirm} disabled=${busy}>
              ${busy ? 'Working…' : confirmLabel}
            </button>
          ` : null}
        </div>
      </div>
    </div>
  `;
}
