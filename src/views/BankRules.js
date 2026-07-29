/**
 * BankRules.js — managing auto-categorisation rules.
 *
 * The editor shows a LIVE COUNT of how many existing statement lines a rule
 * would catch, with samples. A rule matching 400 lines is almost certainly too
 * broad, and seeing that before saving is far better than discovering it after
 * it has coded a year of transactions to the wrong account.
 */

import { html, useState, useEffect, useMemo } from '../ui/html.js';
import { session } from '../app/session.js';
import { Field, Banner, EmptyState, Modal, Chip } from '../components/primitives.js';
import { AccountSelect, ContactSelect, TagPicker } from '../components/inputs.js';
import {
  validateRule, describeRule, previewRule, blankRule, ruleActions,
  RULE_FIELD, RULE_OP, OP_LABEL,
} from '../domain/reconciliation/rules.js';
import { TABLES } from '../data/schema.js';
import { newId, nowIso, ID_PREFIX } from '../utils/ids.js';

export function BankRules() {
  const [rules, setRules] = useState(null);
  const [lines, setLines] = useState([]);
  const [editing, setEditing] = useState(null);

  const load = () => Promise.all([
    session.store.all(TABLES.BANK_RULES),
    session.store.all(TABLES.BANK_STATEMENT_LINES),
  ]).then(([r, l]) => { setRules(r.sort((a, b) => (a.priority || 0) - (b.priority || 0))); setLines(l); });

  useEffect(() => { load(); }, [editing]);

  if (!rules) return html`<div class="card"><div class="card__body muted">Loading…</div></div>`;

  return html`
    <div class="stack">
      <${Banner} tone="info">
        Rules pre-fill a transaction when a statement line matches — they never
        post to your ledger on their own. You still confirm each one during
        reconciliation.
      <//>

      <div class="flex">
        <p class="small muted grow">
          Rules are checked in order and the first match wins.
        </p>
        <button class="btn btn--primary" onClick=${() => setEditing(blankRule())}>New rule</button>
      </div>

      <div class="card">
        ${rules.length === 0 ? html`
          <${EmptyState} title="No bank rules yet"
            body="Create rules for the payments that repeat every month, so they code themselves during reconciliation."
            action=${html`<button class="btn btn--primary" onClick=${() => setEditing(blankRule())}>Add a rule</button>`} />
        ` : html`
          <table class="table table--clickable">
            <thead>
              <tr>
                <th style="width:60px" class="num">Order</th>
                <th>Rule</th>
                <th>When</th>
                <th style="width:190px">Code to</th>
                <th style="width:90px" class="num">Matches</th>
              </tr>
            </thead>
            <tbody>
              ${rules.map((rule) => {
                const actions = ruleActions(rule);
                const hits = previewRule(rule, lines).count;
                return html`
                  <tr key=${rule.id} onClick=${() => setEditing(rule)}>
                    <td class="num small muted">${rule.priority}</td>
                    <td>
                      <span class="cell-strong">${rule.name}</span>
                      ${!rule.isActive ? html` <${Chip}>Paused<//>` : null}
                      ${rule.accountId ? html`
                        <span class="cell-sub">Only ${session.accountName(rule.accountId)}</span>
                      ` : null}
                    </td>
                    <td class="small soft">${describeRule(rule)}</td>
                    <td class="small soft truncate">${session.accountName(actions.accountId)}</td>
                    <td class="num small muted">${hits}</td>
                  </tr>
                `;
              })}
            </tbody>
          </table>
        `}
      </div>

      ${editing ? html`
        <${RuleEditor} rule=${editing} lines=${lines} onClose=${() => setEditing(null)} />
      ` : null}
    </div>
  `;
}

/* ------------------------------------------------------------------ */

function RuleEditor({ rule, lines, onClose }) {
  const isNew = !rule.id;
  const initialConditions = useMemo(() => {
    try {
      const spec = JSON.parse(rule.conditionsJson || '{}');
      return {
        mode: spec.any ? 'any' : 'all',
        list: spec.any || spec.all || [{ field: RULE_FIELD.DESCRIPTION, op: RULE_OP.CONTAINS, value: '' }],
      };
    } catch {
      return { mode: 'all', list: [{ field: RULE_FIELD.DESCRIPTION, op: RULE_OP.CONTAINS, value: '' }] };
    }
  }, [rule.conditionsJson]);

  const initialActions = useMemo(() => ruleActions(rule), [rule.actionsJson]);

  const [form, setForm] = useState(() => ({
    name: rule.name || '',
    accountId: rule.accountId || '',
    priority: rule.priority || 100,
    isActive: rule.isActive !== false,
    mode: initialConditions.mode,
    conditions: initialConditions.list,
    targetAccountId: initialActions.accountId,
    contactId: initialActions.contactId,
    tagIds: initialActions.tagIds,
    narration: initialActions.narration,
  }));
  const [busy, setBusy] = useState(false);

  const set = (patch) => setForm((f) => ({ ...f, ...patch }));
  const setCondition = (i, patch) => set({
    conditions: form.conditions.map((c, idx) => (idx === i ? { ...c, ...patch } : c)),
  });

  const candidate = {
    ...rule,
    name: form.name,
    accountId: form.accountId,
    priority: Number(form.priority) || 100,
    isActive: form.isActive,
    conditionsJson: JSON.stringify({ [form.mode]: form.conditions }),
    actionsJson: JSON.stringify({
      accountId: form.targetAccountId,
      contactId: form.contactId,
      tagIds: form.tagIds,
      narration: form.narration,
    }),
  };

  const problems = validateRule(candidate);
  const preview = previewRule(candidate, lines);

  async function save() {
    setBusy(true);
    await session.store.put(TABLES.BANK_RULES, {
      ...candidate,
      id: rule.id || newId(ID_PREFIX.BANK_RULE),
      createdAt: rule.createdAt || nowIso(),
    });
    onClose();
  }

  async function remove() {
    setBusy(true);
    await session.store.remove(TABLES.BANK_RULES, rule.id);
    onClose();
  }

  const needsValue = (op) => ![RULE_OP.IS_MONEY_IN, RULE_OP.IS_MONEY_OUT].includes(op);

  return html`
    <${Modal} title=${isNew ? 'New bank rule' : 'Edit rule'} wide=${true} busy=${busy}
      confirmLabel=${isNew ? 'Create rule' : 'Save changes'}
      onConfirm=${problems.length ? null : save} onCancel=${onClose}
      footer=${!isNew ? html`
        <button class="btn btn--danger btn--sm" onClick=${remove} disabled=${busy}>Delete</button>
        <div class="spacer"></div>
      ` : null}>

      <div class="row">
        <div style="flex:2">
          <${Field} label="Rule name" required>
            <input class="input" value=${form.name} placeholder="e.g. Coffee shops"
              onInput=${(e) => set({ name: e.target.value })} />
          <//>
        </div>
        <${Field} label="Order" hint="Lower runs first">
          <input class="input input--num" type="number" value=${form.priority}
            onInput=${(e) => set({ priority: Number(e.target.value) })} />
        <//>
      </div>

      <${Field} label="Applies to" hint="Restrict to one bank account, or leave for all.">
        <${AccountSelect} value=${form.accountId} filter=${(a) => a.isBank}
          placeholder="All bank accounts" onChange=${(v) => set({ accountId: v })} />
      <//>

      <div class="field__label">When a statement line…</div>
      <div class="flex small" style="margin-bottom:8px;gap:6px">
        <button class="btn btn--sm ${form.mode === 'all' ? 'btn--primary' : ''}"
          onClick=${() => set({ mode: 'all' })}>matches all of these</button>
        <button class="btn btn--sm ${form.mode === 'any' ? 'btn--primary' : ''}"
          onClick=${() => set({ mode: 'any' })}>matches any of these</button>
      </div>

      <table class="table" style="margin-bottom:8px">
        <tbody>
          ${form.conditions.map((c, i) => html`
            <tr key=${i}>
              <td style="width:140px">
                <select class="select" value=${c.field || 'description'}
                  onChange=${(e) => setCondition(i, { field: e.target.value })}>
                  <option value="description">Description</option>
                  <option value="reference">Reference</option>
                  <option value="amount">Amount</option>
                </select>
              </td>
              <td style="width:170px">
                <select class="select" value=${c.op}
                  onChange=${(e) => setCondition(i, { op: e.target.value })}>
                  ${(c.field === 'amount'
                    ? [RULE_OP.GREATER_THAN, RULE_OP.LESS_THAN, RULE_OP.EQUALS, RULE_OP.IS_MONEY_IN, RULE_OP.IS_MONEY_OUT]
                    : [RULE_OP.CONTAINS, RULE_OP.NOT_CONTAINS, RULE_OP.EQUALS, RULE_OP.STARTS_WITH, RULE_OP.ENDS_WITH]
                  ).map((op) => html`<option key=${op} value=${op}>${OP_LABEL[op]}</option>`)}
                </select>
              </td>
              <td>
                ${needsValue(c.op) ? html`
                  <input class="input" value=${c.value || ''}
                    placeholder=${c.field === 'amount' ? 'Amount in minor units' : 'Text to look for'}
                    onInput=${(e) => setCondition(i, { value: e.target.value })} />
                ` : html`<span class="small muted">No value needed</span>`}
              </td>
              <td style="width:36px">
                ${form.conditions.length > 1 ? html`
                  <button class="btn btn--ghost btn--icon"
                    onClick=${() => set({ conditions: form.conditions.filter((_, idx) => idx !== i) })}>✕</button>
                ` : null}
              </td>
            </tr>
          `)}
        </tbody>
      </table>
      <button class="btn btn--sm btn--ghost" style="margin-bottom:16px"
        onClick=${() => set({ conditions: [...form.conditions, { field: RULE_FIELD.DESCRIPTION, op: RULE_OP.CONTAINS, value: '' }] })}>
        + Add condition
      </button>

      <p class="tiny muted" style="margin-bottom:14px">
        Text is matched loosely — card numbers, dates and words like "POS" are
        ignored, so a rule for "STARBUCKS" still catches "POS STARBUCKS #4821 04MAR".
      </p>

      <div class="divider"></div>

      <div class="field__label">…then code it to</div>
      <div class="row">
        <${Field} label="Account" required>
          <${AccountSelect} value=${form.targetAccountId} filter=${(a) => !a.isBank}
            onChange=${(v) => set({ targetAccountId: v })} />
        <//>
        <${Field} label="Contact">
          <${ContactSelect} value=${form.contactId} onChange=${(v) => set({ contactId: v })} />
        <//>
      </div>

      <${Field} label="Description" hint="Leave blank to keep the bank's own wording.">
        <input class="input" value=${form.narration}
          onInput=${(e) => set({ narration: e.target.value })} />
      <//>

      <${Field} label="Tags">
        <${TagPicker} selected=${form.tagIds} onChange=${(v) => set({ tagIds: v })} />
      <//>

      ${!isNew ? html`
        <label class="flex small" style="gap:8px;cursor:pointer">
          <input type="checkbox" checked=${form.isActive} onChange=${(e) => set({ isActive: e.target.checked })} />
          <span><span class="strong">Active</span></span>
        </label>
      ` : null}

      <div class=${`banner banner--${preview.count > 100 ? 'warn' : 'info'}`} style="margin-top:14px">
        <div class="grow">
          <div class="banner__title">
            Matches ${preview.count} of your ${lines.length} imported statement line(s)
          </div>
          ${preview.count > 100 ? html`
            <div class="small">That is a lot — check the conditions are specific enough.</div>
          ` : null}
          ${preview.samples.length ? html`
            <ul class="small" style="margin-top:5px">
              ${preview.samples.map((s) => html`
                <li key=${s.id}>${s.date} · ${s.description}</li>
              `)}
            </ul>
          ` : null}
        </div>
      </div>

      ${problems.length ? html`
        <${Banner} tone="danger"><ul>${problems.map((p) => html`<li key=${p}>${p}</li>`)}</ul><//>
      ` : null}
    <//>
  `;
}
