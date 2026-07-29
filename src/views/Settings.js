/**
 * Settings.js — instance configuration, period locking, backup and restore.
 *
 * The base currency is shown but NOT editable. Changing it after transactions
 * exist would require restating every stored base amount at historical rates —
 * a migration, not a setting. Saying so plainly is more useful than offering a
 * control that would quietly corrupt the ledger.
 */

import { html, useState, useEffect } from '../ui/html.js';
import { session } from '../app/session.js';
import { Field, Banner, Modal, Chip, Money } from '../components/primitives.js';
import { COMMON_CURRENCIES } from '../domain/money.js';
import { syncRates, rateAge } from '../domain/fx.js';
import { buildBackup, downloadBackup, readJsonFile, inspectBackup, restoreBackup, formatBytes } from '../app/backup.js';
import { attachmentUsage } from '../app/attachment-service.js';
import { buildAudit, todayIso } from '../app/journal-service.js';
import { TABLES, AUDIT_ACTION } from '../data/schema.js';
import { newId, nowIso, ID_PREFIX } from '../utils/ids.js';

export function Settings() {
  const [message, setMessage] = useState(null);
  const [usage, setUsage] = useState(null);
  const [rateCount, setRateCount] = useState(0);

  useEffect(() => {
    session.store.estimateUsage().then(setUsage);
    session.store.all(TABLES.EXCHANGE_RATES).then((r) => setRateCount(r.length));
  }, [message]);

  const notify = (tone, text) => setMessage({ tone, text });

  return html`
    <div class="stack--lg stack content--narrow">
      ${message ? html`<${Banner} tone=${message.tone}>${message.text}<//>` : null}

      <${OrgCard} notify=${notify} />
      <${CurrencyCard} notify=${notify} rateCount=${rateCount} />
      <${LockCard} notify=${notify} />
      <${UsersCard} notify=${notify} />
      <${BackupCard} notify=${notify} usage=${usage} />
      <${DangerCard} notify=${notify} />
    </div>
  `;
}

/* ------------------------------------------------------------------ */

function OrgCard({ notify }) {
  const [name, setName] = useState(session.orgName);
  const [busy, setBusy] = useState(false);

  async function save() {
    setBusy(true);
    await session.store.updateSettings({ orgName: name.trim() || 'My Ledger' });
    await session.reload();
    setBusy(false);
    notify('ok', 'Saved.');
  }

  return html`
    <div class="card">
      <div class="card__head"><h2>This ledger</h2></div>
      <div class="card__body">
        <${Field} label="Name">
          <input class="input" value=${name} onInput=${(e) => setName(e.target.value)} />
        <//>
        <div class="grid grid--3">
          <div>
            <div class="tiny muted">Profile</div>
            <div class="small strong">${session.isPersonal ? 'Personal' : 'Business'}</div>
          </div>
          <div>
            <div class="tiny muted">Base currency</div>
            <div class="small strong">${session.baseCurrency}</div>
          </div>
          <div>
            <div class="tiny muted">Financial year starts</div>
            <div class="small strong">
              ${['January', 'February', 'March', 'April', 'May', 'June', 'July',
                 'August', 'September', 'October', 'November', 'December'][
                   Number(session.settings.fiscalYearStartMonth || 1) - 1]}
            </div>
          </div>
        </div>
        <p class="tiny muted" style="margin-top:12px">
          The base currency cannot be changed here. Every stored transaction holds
          an amount converted into ${session.baseCurrency} at the rate that applied on
          its date — switching the base would mean restating all of them at historical
          rates. That is a data migration, not a setting, so the app does not pretend
          it is one.
        </p>
      </div>
      <div class="card__foot">
        <div class="spacer"></div>
        <button class="btn btn--primary" disabled=${busy} onClick=${save}>Save</button>
      </div>
    </div>
  `;
}

/* ------------------------------------------------------------------ */

function CurrencyCard({ notify, rateCount }) {
  const [codes, setCodes] = useState(() => session.currencies.slice(1));
  const [busy, setBusy] = useState(false);
  const age = rateAge(session.settings.fxLastFetchedAt);

  const toggle = (code) => setCodes(
    codes.includes(code) ? codes.filter((c) => c !== code) : [...codes, code],
  );

  async function save() {
    setBusy(true);
    await session.store.updateSettings({ foreignCurrencies: codes.join(',') });
    await session.reload();
    setBusy(false);
    notify('ok', 'Currencies updated.');
  }

  async function sync() {
    setBusy(true);
    const result = await syncRates(session.store, session.baseCurrency, codes, todayIso());
    await session.reload();
    setBusy(false);
    if (result.ok) notify('ok', `Fetched ${result.count} rate${result.count === 1 ? '' : 's'}.`);
    else notify('warn', result.error);
  }

  return html`
    <div class="card">
      <div class="card__head">
        <h2>Currencies &amp; exchange rates</h2>
        ${age.never
          ? html`<${Chip} tone="butter">Never synced<//>`
          : html`<${Chip} tone=${age.days > 7 ? 'butter' : 'mint'}>
              ${age.days === 0 ? 'Synced today' : `${age.days} day${age.days === 1 ? '' : 's'} old`}
            <//>`}
      </div>
      <div class="card__body">
        <${Field} label="Foreign currencies"
          hint="Which currencies appear in transaction pickers. Safe to change at any time.">
          <div style="display:flex;flex-wrap:wrap;gap:6px">
            ${COMMON_CURRENCIES.filter((c) => c.code !== session.baseCurrency).map((c) => {
              const on = codes.includes(c.code);
              return html`
                <button key=${c.code} type="button" onClick=${() => toggle(c.code)}
                  style=${{
                    padding: '4px 11px', borderRadius: '999px', cursor: 'pointer',
                    fontSize: '12.5px', fontWeight: 600, fontFamily: 'inherit',
                    background: on ? 'var(--lavender)' : 'var(--surface)',
                    color: on ? 'var(--lavender-ink)' : 'var(--ink-faint)',
                    border: `1px solid ${on ? 'var(--lavender)' : 'var(--line-strong)'}`,
                  }}>${c.code}</button>
              `;
            })}
          </div>
        <//>

        <${Banner} tone="info" title="How rates work here">
          Rates come from <span class="mono">open.er-api.com</span> — free, no API key.
          It provides <strong>today's</strong> rates only, not historical ones, so the app
          records each day's rates as it fetches them and builds up its own history.
          <br/><br/>
          Back-dating a transaction uses the most recent rate on or before that date —
          never a later one, since valuing a past transaction with a future rate would
          make your reports change retrospectively.
          <br/><br/>
          You can always override the rate on any individual transaction, and you should:
          the rate that belongs in your books is the one your bank actually gave you,
          not a mid-market reference.
          <br/><br/>
          <strong>${rateCount}</strong> rate${rateCount === 1 ? '' : 's'} stored.
        <//>
      </div>
      <div class="card__foot">
        <button class="btn" disabled=${busy || !codes.length} onClick=${sync}>
          ${busy ? 'Fetching…' : "Fetch today's rates"}
        </button>
        <div class="spacer"></div>
        <button class="btn btn--primary" disabled=${busy} onClick=${save}>Save currencies</button>
      </div>
    </div>
  `;
}

/* ------------------------------------------------------------------ */

function LockCard({ notify }) {
  const [date, setDate] = useState(session.lockDate);
  const [busy, setBusy] = useState(false);

  async function apply(newDate) {
    setBusy(true);
    const timestamp = nowIso();
    await session.store.transact([
      { kind: 'put', table: TABLES.SETTINGS, record: { key: 'lockDate', value: newDate } },
      {
        kind: 'put',
        table: TABLES.AUDIT_LOG,
        record: buildAudit({
          action: newDate ? AUDIT_ACTION.LOCK_PERIOD : AUDIT_ACTION.UNLOCK_PERIOD,
          entityType: TABLES.SETTINGS,
          entityId: 'lockDate',
          userId: session.currentUserId,
          timestamp,
          summary: newDate
            ? `Locked all periods up to and including ${newDate}`
            : `Removed the period lock (was ${session.lockDate})`,
          changes: [{ field: 'lockDate', from: session.lockDate, to: newDate }],
        }),
      },
    ]);
    await session.reload();
    setDate(newDate);
    setBusy(false);
    notify('ok', newDate ? `Locked up to ${newDate}.` : 'Period lock removed.');
  }

  return html`
    <div class="card">
      <div class="card__head">
        <h2>Period lock</h2>
        ${session.lockDate
          ? html`<${Chip} tone="sky">Locked to ${session.lockDate}<//>`
          : html`<${Chip}>Open<//>`}
      </div>
      <div class="card__body">
        <${Field} label="Lock everything up to and including"
          hint="Transactions dated on or before this date cannot be created, edited or deleted.">
          <input type="date" class="input" style="max-width:200px" value=${date}
            onInput=${(e) => setDate(e.target.value)} />
        <//>
        <p class="tiny muted">
          Locking does not stop you correcting a mistake — reverse the entry instead,
          and the reversal is dated in an open period. Both the original and the
          correction stay visible, which is the point.
          ${session.isPersonal ? '' : ' Any of your users can lock or unlock; all three are equal administrators.'}
        </p>
      </div>
      <div class="card__foot">
        ${session.lockDate ? html`
          <button class="btn btn--danger btn--sm" disabled=${busy} onClick=${() => apply('')}>
            Remove lock
          </button>
        ` : null}
        <div class="spacer"></div>
        <button class="btn btn--primary" disabled=${busy || !date} onClick=${() => apply(date)}>
          ${session.lockDate ? 'Update lock' : 'Lock period'}
        </button>
      </div>
    </div>
  `;
}

/* ------------------------------------------------------------------ */

function UsersCard({ notify }) {
  const [busy, setBusy] = useState(false);
  const [newName, setNewName] = useState('');

  async function addUser() {
    if (!newName.trim()) return;
    setBusy(true);
    await session.store.put(TABLES.USERS, {
      id: newId(ID_PREFIX.USER),
      name: newName.trim(),
      email: '',
      isActive: true,
      createdAt: nowIso(),
    });
    await session.reload();
    setNewName('');
    setBusy(false);
    notify('ok', 'User added.');
  }

  async function switchTo(id) {
    await session.store.updateSettings({ activeUserId: id });
    await session.reload();
    notify('ok', 'Switched user.');
  }

  return html`
    <div class="card">
      <div class="card__head"><h2>Users</h2></div>
      <div class="card__body">
        <p class="small muted" style="margin-bottom:12px">
          Everyone is an equal administrator — there are no permission tiers.
          The point of this list is attribution: the audit trail records which
          user recorded or changed each transaction.
        </p>
        <table class="table">
          <tbody>
            ${session.users.map((u) => html`
              <tr key=${u.id}>
                <td>
                  <span class="cell-strong">${u.name}</span>
                  ${u.id === session.currentUserId ? html` <${Chip} tone="mint">Active<//>` : null}
                </td>
                <td class="num">
                  ${u.id !== session.currentUserId ? html`
                    <button class="btn btn--sm btn--ghost" onClick=${() => switchTo(u.id)}>
                      Work as this user
                    </button>
                  ` : null}
                </td>
              </tr>
            `)}
          </tbody>
        </table>

        ${session.users.length < 3 || session.isPersonal ? html`
          <div class="flex" style="margin-top:12px">
            <input class="input" placeholder="Add a user…" value=${newName}
              onInput=${(e) => setNewName(e.target.value)}
              onKeyDown=${(e) => { if (e.key === 'Enter') addUser(); }} />
            <button class="btn" disabled=${busy || !newName.trim()} onClick=${addUser}>Add</button>
          </div>
        ` : null}
      </div>
    </div>
  `;
}

/* ------------------------------------------------------------------ */

function BackupCard({ notify, usage }) {
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState(null);
  const [attachments, setAttachments] = useState(null);

  useEffect(() => { attachmentUsage().then(setAttachments); }, [pending]);

  async function exportJson() {
    setBusy(true);
    const backup = await buildBackup(session.store, {
      orgName: session.orgName,
      baseCurrency: session.baseCurrency,
      instanceProfile: session.profile,
    });
    const safe = session.orgName.replace(/[^a-z0-9]+/gi, '-').toLowerCase();
    downloadBackup(backup, `ledger-${safe}-${todayIso()}.json`);
    setBusy(false);
    notify('ok', 'Backup downloaded.');
  }

  async function chooseFile(e) {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!file) return;
    try {
      const data = await readJsonFile(file);
      setPending({ data, check: inspectBackup(data), name: file.name });
    } catch (err) {
      notify('danger', err.message);
    }
  }

  async function confirmRestore() {
    setBusy(true);
    const result = await restoreBackup(session.store, pending.data);
    setBusy(false);
    setPending(null);
    if (!result.ok) { notify('danger', result.error); return; }
    await session.reload();
    notify('ok', 'Backup restored.');
  }

  const pct = usage && usage.quotaBytes
    ? Math.min(100, Math.round((usage.usedBytes / usage.quotaBytes) * 100)) : 0;

  return html`
    <div class="card">
      <div class="card__head"><h2>Backup &amp; restore</h2></div>
      <div class="card__body">
        <${Banner} tone="warn" title="Your data lives in this browser only">
          There is no server and no cloud copy. Clearing site data, or a browser
          reinstall, removes the ledger. Export regularly — the file is plain JSON
          you can read, keep anywhere, and import into another browser.
        <//>

        ${usage ? html`
          <div style="margin-bottom:14px">
            <div class="flex small" style="justify-content:space-between">
              <span class="muted">Storage used</span>
              <span class="strong">${formatBytes(usage.usedBytes)}${usage.quotaBytes
                ? ` of ${formatBytes(usage.quotaBytes)}` : ''}</span>
            </div>
            ${usage.quotaBytes ? html`
              <div style="height:5px;border-radius:3px;background:var(--surface-alt);margin-top:5px;overflow:hidden">
                <div style=${{
                  width: `${pct}%`, height: '100%',
                  background: pct > 85 ? 'var(--rose-ink)' : 'var(--mint)',
                }}></div>
              </div>
            ` : null}
            ${attachments && attachments.count ? html`
              <p class="tiny muted" style="margin-top:5px">
                ${attachments.count} attachment${attachments.count === 1 ? '' : 's'}
                using ${formatBytes(attachments.bytes)} of that — attachments are
                almost always the bulk of it; everything else is text.
              </p>
            ` : null}
            ${pct > 85 ? html`
              <p class="tiny" style="color:var(--danger-ink);margin-top:5px">
                Storage is nearly full. Export a backup now, then remove some
                attachments to free space.
              </p>
            ` : null}
          </div>
        ` : null}

        <p class="tiny muted">
          The export contains one section per table, so it is readable and repairable —
          not one opaque blob. Import validates the whole file first and refuses it
          outright if any transaction does not balance.
        </p>
      </div>
      <div class="card__foot">
        <label class="btn" style="cursor:pointer">
          Import backup…
          <input type="file" accept="application/json,.json" style="display:none" onChange=${chooseFile} />
        </label>
        <div class="spacer"></div>
        <button class="btn btn--primary" disabled=${busy} onClick=${exportJson}>Export backup</button>
      </div>

      ${pending ? html`
        <${Modal} title="Import backup"
          confirmLabel=${pending.check.ok ? 'Replace all data' : null}
          tone="danger" busy=${busy}
          onConfirm=${pending.check.ok ? confirmRestore : null}
          onCancel=${() => setPending(null)}>

          <p class="small muted" style="margin-bottom:12px">${pending.name}</p>

          ${pending.check.errors.length ? html`
            <${Banner} tone="danger" title="This file cannot be imported">
              <ul>${pending.check.errors.map((e) => html`<li key=${e}>${e}</li>`)}</ul>
            <//>
          ` : html`
            <${Banner} tone="warn" title="This replaces everything currently in this ledger">
              All existing transactions, accounts and contacts will be deleted and
              replaced by the contents of this file. Export your current data first
              if you might need it.
            <//>
          `}

          ${pending.check.warnings.length ? html`
            <${Banner} tone="warn" title="Worth checking">
              <ul>${pending.check.warnings.map((w) => html`<li key=${w}>${w}</li>`)}</ul>
            <//>
          ` : null}

          <h3 style="margin:14px 0 6px">Contents</h3>
          <table class="table">
            <tbody>
              ${Object.entries(pending.check.counts)
                .filter(([, n]) => n > 0)
                .map(([table, n]) => html`
                  <tr key=${table}>
                    <td class="small">${table}</td>
                    <td class="num small">${n}</td>
                  </tr>
                `)}
            </tbody>
          </table>
        <//>
      ` : null}
    </div>
  `;
}

/* ------------------------------------------------------------------ */

function DangerCard({ notify }) {
  const [confirming, setConfirming] = useState(false);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);

  async function reset() {
    setBusy(true);
    await session.store.destroy();
    location.reload();
  }

  return html`
    <div class="card">
      <div class="card__head"><h2>Reset</h2></div>
      <div class="card__body">
        <p class="small muted">
          Deletes every account, transaction and contact in this ledger and returns
          to the setup wizard. There is no undo — export a backup first.
        </p>
      </div>
      <div class="card__foot">
        <div class="spacer"></div>
        <button class="btn btn--danger" onClick=${() => setConfirming(true)}>Reset this ledger</button>
      </div>

      ${confirming ? html`
        <${Modal} title="Reset this ledger" tone="danger" busy=${busy}
          confirmLabel=${typed === 'DELETE' ? 'Delete everything' : null}
          onConfirm=${typed === 'DELETE' ? reset : null}
          onCancel=${() => { setConfirming(false); setTyped(''); }}>
          <${Banner} tone="danger" title="This cannot be undone">
            Every transaction, account and contact will be permanently deleted.
          <//>
          <${Field} label='Type DELETE to confirm'>
            <input class="input" value=${typed} onInput=${(e) => setTyped(e.target.value)} />
          <//>
        <//>
      ` : null}
    </div>
  `;
}
