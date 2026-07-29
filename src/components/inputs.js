/**
 * inputs.js — form controls that understand accounting data types.
 */

import { html, useState, useEffect, useRef } from '../ui/html.js';
import { formatAmount, parseAmount } from '../domain/money.js';
import { session } from '../app/session.js';
import { MULTI_CURRENCY } from '../data/schema.js';

/**
 * A money input.
 *
 * THE PROBLEM THIS SOLVES: the stored value is an integer number of cents, but
 * the user types free text. Reformatting on every keystroke fights the user —
 * type "1", get "1.00", and the caret jumps. So this keeps the raw text in
 * local state while focused, and only normalises on blur.
 *
 * Unparseable text is NEVER silently treated as zero. It is reported, because
 * an importer or a form that reads "abc" as 0.00 corrupts the ledger quietly.
 *
 * @param {{value: number, currency: string, onChange: (minor: number) => void,
 *          placeholder?: string, disabled?: boolean, invalid?: boolean, align?: string}} props
 */
export function AmountInput({ value, currency, onChange, placeholder = '0.00', disabled, invalid }) {
  const [text, setText] = useState(() => (value ? formatAmount(value, currency, { grouped: false }) : ''));
  const [focused, setFocused] = useState(false);
  const [bad, setBad] = useState(false);

  // Re-sync when the value changes from outside (e.g. a rate change recalculated
  // the amount) — but never while the field has focus, which would fight typing.
  useEffect(() => {
    if (!focused) setText(value ? formatAmount(value, currency, { grouped: false }) : '');
  }, [value, currency, focused]);

  function commit(raw) {
    const trimmed = raw.trim();
    if (trimmed === '') { setBad(false); onChange(0); return; }
    const minor = parseAmount(trimmed, currency);
    if (minor === null) { setBad(true); return; }
    setBad(false);
    onChange(minor);
    setText(formatAmount(minor, currency, { grouped: false }));
  }

  return html`
    <input
      class="input input--num ${invalid || bad ? 'input--invalid' : ''}"
      inputMode="decimal"
      value=${text}
      placeholder=${placeholder}
      disabled=${disabled}
      title=${bad ? 'This is not a number the ledger can read.' : ''}
      onFocus=${(e) => { setFocused(true); e.target.select(); }}
      onInput=${(e) => setText(e.target.value)}
      onBlur=${(e) => { setFocused(false); commit(e.target.value); }}
      onKeyDown=${(e) => { if (e.key === 'Enter') e.target.blur(); }} />
  `;
}

/**
 * Account picker, grouped by statement type so a 40-account chart stays
 * navigable. Archived accounts are excluded, except the one already selected —
 * otherwise editing an old transaction would silently blank its account.
 *
 * @param {{value: string, onChange: Function, filter?: Function, placeholder?: string,
 *          invalid?: boolean, disabled?: boolean}} props
 */
export function AccountSelect({ value, onChange, filter, placeholder = 'Choose account…', invalid, disabled }) {
  const accounts = session.accounts.filter((a) => {
    if (a.id === value) return true;          // keep the current selection visible
    if (a.isArchived) return false;
    return filter ? filter(a) : true;
  });

  const groups = ['ASSET', 'LIABILITY', 'EQUITY', 'REVENUE', 'EXPENSE']
    .map((type) => ({ type, list: accounts.filter((a) => a.type === type) }))
    .filter((g) => g.list.length);

  const LABEL = {
    ASSET: 'Assets', LIABILITY: 'Liabilities', EQUITY: 'Equity',
    REVENUE: 'Revenue', EXPENSE: 'Expenses',
  };

  return html`
    <select class="select ${invalid ? 'select--invalid' : ''}" value=${value} disabled=${disabled}
      onChange=${(e) => onChange(e.target.value)}>
      <option value="">${placeholder}</option>
      ${groups.map((g) => html`
        <optgroup key=${g.type} label=${LABEL[g.type]}>
          ${g.list.map((a) => html`
            <option key=${a.id} value=${a.id}>
              ${a.code} · ${a.name}${a.isArchived ? ' (archived)' : ''}
            </option>
          `)}
        </optgroup>
      `)}
    </select>
  `;
}

/**
 * @param {{value: string, onChange: Function, placeholder?: string, type?: string}} props
 */
export function ContactSelect({ value, onChange, placeholder = 'No contact', type }) {
  const contacts = session.contacts.filter((c) => {
    if (c.id === value) return true;
    if (c.isArchived) return false;
    if (!type) return true;
    return c.type === type || c.type === 'BOTH';
  });

  return html`
    <select class="select" value=${value} onChange=${(e) => onChange(e.target.value)}>
      <option value="">${placeholder}</option>
      ${contacts.map((c) => html`<option key=${c.id} value=${c.id}>${c.name}</option>`)}
    </select>
  `;
}

/**
 * Date input with a lock-period warning. The native picker is used because it
 * is keyboard-friendly and locale-correct for free.
 * @param {{value: string, onChange: Function, invalid?: boolean}} props
 */
export function DateInput({ value, onChange, invalid }) {
  const locked = value && session.isLocked(value);
  return html`
    <div>
      <input type="date" class="input ${invalid || locked ? 'input--invalid' : ''}"
        value=${value} onInput=${(e) => onChange(e.target.value)} />
      ${locked ? html`
        <span class="field__error">Inside the locked period ending ${session.lockDate}.</span>
      ` : null}
    </div>
  `;
}

/**
 * Currency picker limited to the currencies this instance actually uses,
 * configured in Settings.
 * @param {{value: string, onChange: Function, disabled?: boolean}} props
 */
export function CurrencySelect({ value, onChange, disabled }) {
  const options = session.currencies.includes(value)
    ? session.currencies
    : [...session.currencies, value].filter(Boolean);

  return html`
    <select class="select" value=${value} disabled=${disabled} onChange=${(e) => onChange(e.target.value)}>
      ${options.map((c) => html`<option key=${c} value=${c}>${c}</option>`)}
    </select>
  `;
}

/**
 * Exchange-rate input, shown only when the transaction is not in the base
 * currency. Displays the resulting base amount live, because a rate typed the
 * wrong way round (0.13 instead of 7.8) is the classic FX data-entry error and
 * is obvious the moment you see the converted total.
 *
 * @param {{rate: number, currency: string, onChange: Function, suggestion?: object|null}} props
 */
export function RateInput({ rate, currency, onChange, suggestion }) {
  const [text, setText] = useState(String(rate ?? 1));
  const [focused, setFocused] = useState(false);

  useEffect(() => { if (!focused) setText(String(rate ?? 1)); }, [rate, focused]);

  function commit(raw) {
    const parsed = Number(String(raw).replace(/,/g, '').trim());
    if (Number.isFinite(parsed) && parsed > 0) onChange(parsed);
    else setText(String(rate ?? 1));
  }

  return html`
    <div>
      <input class="input input--num" inputMode="decimal" value=${text}
        onFocus=${(e) => { setFocused(true); e.target.select(); }}
        onInput=${(e) => setText(e.target.value)}
        onBlur=${(e) => { setFocused(false); commit(e.target.value); }}
        onKeyDown=${(e) => { if (e.key === 'Enter') e.target.blur(); }} />
      <span class="field__hint">
        1 ${currency} = ${rate} ${session.baseCurrency}
        ${suggestion ? html`
          · <a href="#" onClick=${(e) => { e.preventDefault(); onChange(suggestion.rate); }}>
            use ${Number(suggestion.rate.toFixed(6))} from ${suggestion.date}
          </a>
        ` : null}
      </span>
    </div>
  `;
}

/**
 * Multi-select tag picker rendered as toggle pills.
 * @param {{selected: string[], onChange: Function}} props
 */
export function TagPicker({ selected, onChange }) {
  const tags = session.tags.filter((t) => !t.isArchived);
  if (!tags.length) {
    return html`<span class="small muted">No tags defined yet.</span>`;
  }
  const toggle = (id) => onChange(
    selected.includes(id) ? selected.filter((t) => t !== id) : [...selected, id],
  );

  return html`
    <div style="display:flex;flex-wrap:wrap;gap:6px;">
      ${tags.map((t) => {
        const on = selected.includes(t.id);
        return html`
          <button key=${t.id} type="button" onClick=${() => toggle(t.id)}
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
  `;
}
