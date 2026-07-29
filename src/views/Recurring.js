/**
 * Recurring.js — scheduled transaction templates and the due queue.
 *
 * Due items are generated as DRAFTS awaiting confirmation, not posted
 * automatically. See domain/recurring.js for why that is the default.
 */

import { html, useState, useEffect, useMemo } from '../ui/html.js';
import { session } from '../app/session.js';
import { Field, Banner, EmptyState, Modal, Chip, Money } from '../components/primitives.js';
import { AmountInput, AccountSelect, ContactSelect } from '../components/inputs.js';
import {
  dueTemplates, describeSchedule, occurrenceCount, journalFromTemplate,
  templateJsonFromJournal, validateTemplate, nextOccurrenceOnOrAfter,
} from '../domain/recurring.js';
import { saveJournal, todayIso } from '../app/journal-service.js';
import { TABLES, RECURRENCE_FREQUENCY, JOURNAL_TYPE, JOURNAL_STATUS } from '../data/schema.js';
import { newId, nowIso, ID_PREFIX } from '../utils/ids.js';
import { formatDate } from '../utils/dates.js';

export function Recurring() {
  const [templates, setTemplates] = useState(null);
  const [editing, setEditing] = useState(null);
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState(null);

  const load = () => session.store.all(TABLES.RECURRING_TEMPLATES).then(setTemplates);
  useEffect(() => { load(); }, [editing]);

  const due = useMemo(
    () => (templates ? dueTemplates(templates, todayIso()) : []),
    [templates],
  );

  /**
   * Generate the drafts for one template's outstanding occurrences.
   * Each generated journal goes through the normal save path, so it is
   * validated and balanced exactly like a hand-typed entry.
   */
  async function generate(item) {
    setBusy(item.template.id);
    setMessage(null);
    const ctx = {
      baseCurrency: session.baseCurrency,
      userId: session.currentUserId,
      timestamp: nowIso(),
    };

    let created = 0;
    const failures = [];
    for (const date of item.dates) {
      try {
        const draft = journalFromTemplate(item.template, date, ctx);
        const status = item.template.autoPost ? JOURNAL_STATUS.POSTED : JOURNAL_STATUS.DRAFT;
        const result = await saveJournal({ ...draft, status });
        if (result.ok) created++;
        else failures.push(`${date}: ${result.issues.map((i) => i.message).join(' ')}`);
      } catch (e) {
        failures.push(`${date}: ${e.message}`);
      }
    }

    // Advance the watermark only over the dates that actually produced an
    // entry, so a failure is retried next time rather than silently skipped.
    if (created > 0) {
      await session.store.put(TABLES.RECURRING_TEMPLATES, {
        ...item.template,
        lastGeneratedDate: item.dates[item.dates.length - 1],
        nextRunDate: nextOccurrenceOnOrAfter(item.template, todayIso()) || '',
      });
    }

    await load();
    setBusy('');
    setMessage(failures.length
      ? { tone: 'warn', text: `Created ${created}. Problems: ${failures.join('; ')}` }
      : {
        tone: 'ok',
        text: item.template.autoPost
          ? `Posted ${created} transaction${created === 1 ? '' : 's'}.`
          : `Created ${created} draft${created === 1 ? '' : 's'} — review and post them from All transactions.`,
      });
  }

  async function skip(item) {
    setBusy(item.template.id);
    await session.store.put(TABLES.RECURRING_TEMPLATES, {
      ...item.template,
      lastGeneratedDate: item.dates[item.dates.length - 1],
    });
    await load();
    setBusy('');
    setMessage({ tone: 'ok', text: 'Skipped — those dates will not be offered again.' });
  }

  if (!templates) return html`<div class="card"><div class="card__body muted">Loading…</div></div>`;

  return html`
    <div class="stack">
      ${message ? html`<${Banner} tone=${message.tone}>${message.text}<//>` : null}

      ${due.length ? html`
        <div class="card">
          <div class="card__head">
            <h2>Awaiting confirmation</h2>
            <${Chip} tone="butter">${due.reduce((n, d) => n + d.dates.length, 0)} due<//>
          </div>
          <div class="card__body" style="padding-bottom:6px">
            <p class="small muted">
              These are due but nothing has been recorded yet. Nothing is posted to
              your ledger until you confirm it here.
            </p>
          </div>
          <table class="table">
            <tbody>
              ${due.map((item) => html`
                <tr key=${item.template.id}>
                  <td>
                    <span class="cell-strong">${item.template.name}</span>
                    <span class="cell-sub">
                      ${item.dates.length === 1
                        ? `Due ${formatDate(item.dates[0])}`
                        : `${item.dates.length} occurrences: ${formatDate(item.dates[0])} to ${formatDate(item.dates[item.dates.length - 1])}`}
                      ${item.template.autoPost ? ' · posts automatically' : ''}
                    </span>
                  </td>
                  <td class="num" style="width:230px">
                    <button class="btn btn--sm btn--ghost" disabled=${busy === item.template.id}
                      onClick=${() => skip(item)}>Skip</button>
                    <button class="btn btn--sm btn--primary" disabled=${busy === item.template.id}
                      onClick=${() => generate(item)}>
                      ${busy === item.template.id ? 'Working…'
                        : item.template.autoPost ? 'Post now' : 'Create draft'}
                    </button>
                  </td>
                </tr>
              `)}
            </tbody>
          </table>
        </div>
      ` : null}

      <div class="flex">
        <p class="small muted grow">
          Templates for transactions that repeat — rent, salaries, subscriptions.
        </p>
        <button class="btn btn--primary" onClick=${() => setEditing({})}>New template</button>
      </div>

      <div class="card">
        ${templates.length === 0 ? html`
          <${EmptyState} title="No recurring templates"
            body="Set up templates for anything that repeats. They appear here when due, and nothing is posted until you confirm."
            action=${html`<button class="btn btn--primary" onClick=${() => setEditing({})}>Add a template</button>`} />
        ` : html`
          <table class="table table--clickable">
            <thead>
              <tr>
                <th>Name</th>
                <th style="width:230px">Schedule</th>
                <th style="width:120px">Next due</th>
                <th style="width:100px" class="num">Generated</th>
                <th style="width:90px"></th>
              </tr>
            </thead>
            <tbody>
              ${templates.map((t) => {
                const counts = occurrenceCount(t, todayIso());
                const next = nextOccurrenceOnOrAfter(t, todayIso());
                return html`
                  <tr key=${t.id} onClick=${() => setEditing(t)}>
                    <td><span class="cell-strong">${t.name}</span></td>
                    <td class="small soft">${describeSchedule(t)}</td>
                    <td class="small soft">${next ? formatDate(next) : '—'}</td>
                    <td class="num small muted">
                      ${counts.done}${counts.total !== null ? ` / ${counts.total}` : ''}
                    </td>
                    <td>
                      ${!t.isActive ? html`<${Chip}>Paused<//>`
                        : t.autoPost ? html`<${Chip} tone="peach">Auto<//>`
                        : html`<${Chip} tone="mint">Active<//>`}
                    </td>
                  </tr>
                `;
              })}
            </tbody>
          </table>
        `}
      </div>

      ${editing ? html`
        <${TemplateEditor} template=${editing} onClose=${() => setEditing(null)} />
      ` : null}
    </div>
  `;
}

/* ------------------------------------------------------------------ */

const emptyLine = (currency) => ({ accountId: '', description: '', amountMinor: 0, currency, fxRate: 1, contactId: '' });

function TemplateEditor({ template, onClose }) {
  const isNew = !template.id;
  const spec = useMemo(() => {
    try { return JSON.parse(template.templateJson || '{}'); } catch { return {}; }
  }, [template.templateJson]);

  const [form, setForm] = useState(() => ({
    name: template.name || '',
    journalType: template.journalType || JOURNAL_TYPE.SPEND,
    frequency: template.frequency || RECURRENCE_FREQUENCY.MONTHLY,
    interval: template.interval || 1,
    startDate: template.startDate || todayIso(),
    endDate: template.endDate || '',
    autoPost: Boolean(template.autoPost),
    isActive: template.isActive !== false,
    narration: spec.narration || '',
    reference: spec.reference || '',
    contactId: spec.contactId || '',
    lines: (spec.lines && spec.lines.length ? spec.lines : [
      emptyLine(session.baseCurrency), emptyLine(session.baseCurrency),
    ]),
  }));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const set = (patch) => setForm((f) => ({ ...f, ...patch }));
  const setLine = (i, patch) => set({ lines: form.lines.map((l, idx) => (idx === i ? { ...l, ...patch } : l)) });

  const candidate = {
    ...template,
    name: form.name,
    journalType: form.journalType,
    frequency: form.frequency,
    interval: Number(form.interval) || 0,
    startDate: form.startDate,
    endDate: form.endDate,
    templateJson: JSON.stringify({
      narration: form.narration,
      reference: form.reference,
      contactId: form.contactId,
      currency: session.baseCurrency,
      lines: form.lines,
    }),
  };
  const problems = validateTemplate(candidate);
  const total = form.lines.reduce((s, l) => s + (l.amountMinor || 0), 0);

  async function save() {
    setBusy(true); setError('');
    try {
      await session.store.put(TABLES.RECURRING_TEMPLATES, {
        ...candidate,
        id: template.id || newId(ID_PREFIX.TEMPLATE),
        autoPost: form.autoPost,
        isActive: form.isActive,
        lastGeneratedDate: template.lastGeneratedDate || '',
        nextRunDate: nextOccurrenceOnOrAfter(candidate, todayIso()) || '',
        createdAt: template.createdAt || nowIso(),
      });
      onClose();
    } catch (e) { setError(String(e)); setBusy(false); }
  }

  async function remove() {
    setBusy(true);
    await session.store.remove(TABLES.RECURRING_TEMPLATES, template.id);
    onClose();
  }

  return html`
    <${Modal} title=${isNew ? 'New recurring template' : 'Edit template'} wide=${true}
      confirmLabel=${isNew ? 'Create template' : 'Save changes'}
      onConfirm=${problems.length ? null : save} onCancel=${onClose} busy=${busy}
      footer=${!isNew ? html`
        <button class="btn btn--danger btn--sm" onClick=${remove} disabled=${busy}>Delete</button>
        <div class="spacer"></div>
      ` : null}>

      ${error ? html`<${Banner} tone="danger">${error}<//>` : null}

      <div class="row">
        <div style="flex:2">
          <${Field} label="Template name" required>
            <input class="input" value=${form.name} placeholder="e.g. Office rent"
              onInput=${(e) => set({ name: e.target.value })} />
          <//>
        </div>
        <${Field} label="Type">
          <select class="select" value=${form.journalType}
            onChange=${(e) => set({ journalType: e.target.value })}>
            <option value="SPEND">Spend money</option>
            <option value="RECEIVE">Receive money</option>
            <option value="MANUAL">Manual journal</option>
          </select>
        <//>
      </div>

      <div class="row">
        <${Field} label="Repeats">
          <select class="select" value=${form.frequency}
            onChange=${(e) => set({ frequency: e.target.value })}>
            <option value="DAILY">Daily</option>
            <option value="WEEKLY">Weekly</option>
            <option value="MONTHLY">Monthly</option>
            <option value="YEARLY">Yearly</option>
          </select>
        <//>
        <${Field} label="Every">
          <input class="input input--num" type="number" min="1" value=${form.interval}
            onInput=${(e) => set({ interval: Number(e.target.value) })} />
        <//>
        <${Field} label="Starting" required>
          <input type="date" class="input" value=${form.startDate}
            onInput=${(e) => set({ startDate: e.target.value })} />
        <//>
        <${Field} label="Ending" hint="Optional">
          <input type="date" class="input" value=${form.endDate}
            onInput=${(e) => set({ endDate: e.target.value })} />
        <//>
      </div>

      <${Banner} tone="info">${describeSchedule(candidate)}<//>

      <div class="row">
        <div style="flex:2">
          <${Field} label="Description">
            <input class="input" value=${form.narration}
              onInput=${(e) => set({ narration: e.target.value })} />
          <//>
        </div>
        <${Field} label="Contact">
          <${ContactSelect} value=${form.contactId} onChange=${(v) => set({ contactId: v })} />
        <//>
      </div>

      <div class="field__label">Lines</div>
      <table class="table" style="margin-bottom:12px">
        <thead>
          <tr>
            <th>Account</th>
            <th>Description</th>
            <th style="width:140px" class="num">Amount</th>
            <th style="width:36px"></th>
          </tr>
        </thead>
        <tbody>
          ${form.lines.map((line, i) => html`
            <tr key=${i}>
              <td><${AccountSelect} value=${line.accountId}
                onChange=${(v) => setLine(i, { accountId: v })} /></td>
              <td><input class="input" value=${line.description}
                onInput=${(e) => setLine(i, { description: e.target.value })} /></td>
              <td><${AmountInput} value=${line.amountMinor} currency=${session.baseCurrency}
                onChange=${(v) => setLine(i, { amountMinor: v })} /></td>
              <td>
                ${form.lines.length > 2 ? html`
                  <button class="btn btn--ghost btn--icon"
                    onClick=${() => set({ lines: form.lines.filter((_, idx) => idx !== i) })}>✕</button>
                ` : null}
              </td>
            </tr>
          `)}
          <tr>
            <td colspan="2">
              <button class="btn btn--sm btn--ghost"
                onClick=${() => set({ lines: [...form.lines, emptyLine(session.baseCurrency)] })}>
                + Add line
              </button>
            </td>
            <td class="num num--total">
              <${Money} minor=${total} currency=${session.baseCurrency} />
            </td>
            <td></td>
          </tr>
        </tbody>
      </table>
      <p class="tiny muted" style="margin-top:-6px;margin-bottom:14px">
        Enter positive amounts for debits and negative for credits. The total must
        be zero — the same balance rule as any other transaction.
      </p>

      <label class="flex small" style="gap:8px;cursor:pointer">
        <input type="checkbox" checked=${form.autoPost} onChange=${(e) => set({ autoPost: e.target.checked })} />
        <span>
          <span class="strong">Post automatically when due</span>
          <span class="cell-sub">
            Off by default. Left off, due items appear here as drafts for you to confirm —
            safer, because a real amount usually differs from the template and an
            entry you did not enter is an alarming thing to find in your books.
          </span>
        </span>
      </label>

      ${!isNew ? html`
        <label class="flex small" style="gap:8px;cursor:pointer;margin-top:8px">
          <input type="checkbox" checked=${form.isActive} onChange=${(e) => set({ isActive: e.target.checked })} />
          <span><span class="strong">Active</span>
            <span class="cell-sub">Uncheck to pause without deleting.</span></span>
        </label>
      ` : null}

      ${problems.length ? html`
        <${Banner} tone="danger"><ul>${problems.map((p) => html`<li key=${p}>${p}</li>`)}</ul><//>
      ` : null}
    <//>
  `;
}
