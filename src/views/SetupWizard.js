/**
 * SetupWizard.js — first-run configuration.
 *
 * Shown only when the database has no baseCurrency/instanceProfile. The two
 * choices made here (functional currency and instance profile) are the ones
 * that are painful to change later, so the wizard says so plainly rather than
 * letting the user discover it after entering three months of data.
 */

import { html, useState } from '../ui/html.js';
import { Field, Banner } from '../components/primitives.js';
import { session } from '../app/session.js';
import { initialiseInstance, defaultSetupConfig, validateSetupConfig } from '../app/setup.js';
import { COMMON_CURRENCIES } from '../domain/money.js';
import { INSTANCE_PROFILE } from '../data/schema.js';
import { BUSINESS_CHART, PERSONAL_CHART } from '../data/seed/chart-of-accounts.js';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'];

export function SetupWizard({ onDone }) {
  const [config, setConfig] = useState(defaultSetupConfig());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const set = (patch) => setConfig((c) => ({ ...c, ...patch }));
  const problems = validateSetupConfig(config);
  const isPersonal = config.profile === INSTANCE_PROFILE.PERSONAL;
  const accountCount = isPersonal ? PERSONAL_CHART.length : BUSINESS_CHART.length;

  async function finish() {
    setBusy(true);
    setError('');
    try {
      await initialiseInstance(session.store, config);
      await session.reload();
      onDone();
    } catch (e) {
      setError(e && e.message ? e.message : String(e));
      setBusy(false);
    }
  }

  const toggleCurrency = (code) => {
    const has = config.foreignCurrencies.includes(code);
    set({
      foreignCurrencies: has
        ? config.foreignCurrencies.filter((c) => c !== code)
        : [...config.foreignCurrencies, code],
    });
  };

  return html`
    <div style="min-height:100vh;display:flex;align-items:flex-start;justify-content:center;padding:6vh 20px 40px;">
      <div style="width:100%;max-width:600px;">

        <div style="text-align:center;margin-bottom:26px;">
          <div style="width:44px;height:44px;border-radius:14px;margin:0 auto 14px;
                      background:linear-gradient(135deg,var(--rose),var(--lavender) 55%,var(--mint));"></div>
          <h1>Set up your ledger</h1>
          <p class="muted small" style="margin-top:5px;">
            A few choices that shape how this instance works.
          </p>
        </div>

        ${error ? html`<${Banner} tone="danger" title="Setup failed">${error}<//>` : null}

        <div class="card">
          <div class="card__body stack--lg stack">

            <${Field}
              label="What is this ledger for?"
              hint=${isPersonal
                ? `A leaner chart of accounts — ${accountCount} accounts, no customer or supplier control accounts.`
                : `The full chart of accounts — ${accountCount} accounts, including receivables and payables.`}>
              <div class="row row--tight">
                ${[
                  [INSTANCE_PROFILE.BUSINESS, 'Business', 'Bookkeeping for a company'],
                  [INSTANCE_PROFILE.PERSONAL, 'Personal', 'Income and spending tracking'],
                ].map(([value, title, sub]) => html`
                  <button
                    key=${value}
                    type="button"
                    onClick=${() => set({ profile: value })}
                    style=${{
                      textAlign: 'left', padding: '12px 14px', borderRadius: '10px', cursor: 'pointer',
                      background: config.profile === value ? 'var(--surface-alt)' : 'var(--surface)',
                      border: `1px solid ${config.profile === value ? 'var(--lavender-ink)' : 'var(--line-strong)'}`,
                      boxShadow: config.profile === value ? '0 0 0 3px rgba(92,78,147,.10)' : 'none',
                      font: 'inherit', color: 'var(--ink)',
                    }}>
                    <div class="strong">${title}</div>
                    <div class="tiny muted" style="margin-top:2px;">${sub}</div>
                  </button>
                `)}
              </div>
            <//>

            <${Field} label="Name" required
              hint="Shown in the sidebar and on exported reports.">
              <input class="input" value=${config.orgName} placeholder=${isPersonal ? 'Personal Finances' : 'Acme Trading Ltd'}
                onInput=${(e) => set({ orgName: e.target.value })} />
            <//>

            <${Field}
              label="Functional (base) currency" required
              hint="Every report is presented in this currency. Choose carefully — changing it after transactions exist would require restating every entry.">
              <select class="select" value=${config.baseCurrency}
                onChange=${(e) => set({ baseCurrency: e.target.value })}>
                ${COMMON_CURRENCIES.map((c) => html`
                  <option key=${c.code} value=${c.code}>${c.code} — ${c.name}</option>
                `)}
              </select>
            <//>

            <${Field}
              label="Foreign currencies you also transact in"
              hint="Optional, up to 5. You can change these later in Settings — unlike the base currency, these are safe to adjust.">
              <div style="display:flex;flex-wrap:wrap;gap:6px;">
                ${COMMON_CURRENCIES.filter((c) => c.code !== config.baseCurrency).map((c) => {
                  const on = config.foreignCurrencies.includes(c.code);
                  const full = !on && config.foreignCurrencies.length >= 5;
                  return html`
                    <button key=${c.code} type="button" disabled=${full}
                      onClick=${() => toggleCurrency(c.code)}
                      style=${{
                        padding: '4px 11px', borderRadius: '999px', cursor: full ? 'not-allowed' : 'pointer',
                        fontSize: '12.5px', fontWeight: 600, fontFamily: 'inherit',
                        background: on ? 'var(--lavender)' : 'var(--surface)',
                        color: on ? 'var(--lavender-ink)' : 'var(--ink-soft)',
                        border: `1px solid ${on ? 'var(--lavender)' : 'var(--line-strong)'}`,
                        opacity: full ? 0.45 : 1,
                      }}>${c.code}</button>
                  `;
                })}
              </div>
            <//>

            <${Field} label="Financial year starts in">
              <select class="select" value=${String(config.fiscalYearStartMonth)}
                onChange=${(e) => set({ fiscalYearStartMonth: Number(e.target.value) })}>
                ${MONTHS.map((m, i) => html`<option key=${m} value=${String(i + 1)}>${m}</option>`)}
              </select>
            <//>

            <${Field}
              label=${isPersonal ? 'Your name' : 'Users'}
              required
              hint=${isPersonal
                ? 'Used to attribute entries in the audit trail.'
                : 'Up to 3 users, all equal administrators. Names appear in the audit trail so you can see who recorded what.'}>
              <div class="stack--sm stack">
                ${(isPersonal ? [0] : [0, 1, 2]).map((i) => html`
                  <input key=${i} class="input" value=${config.userNames[i] || ''}
                    placeholder=${i === 0 ? 'Name' : `User ${i + 1} (optional)`}
                    onInput=${(e) => {
                      const next = [...config.userNames];
                      next[i] = e.target.value;
                      set({ userNames: next });
                    }} />
                `)}
              </div>
            <//>

          </div>

          <div class="card__foot">
            <div class="grow tiny muted">
              ${problems.length
                ? problems[0]
                : `Creates ${accountCount} accounts. You can add, rename and archive them freely afterwards.`}
            </div>
            <button class="btn btn--primary" disabled=${busy || problems.length > 0} onClick=${finish}>
              ${busy ? 'Creating…' : 'Create ledger'}
            </button>
          </div>
        </div>

        <p class="tiny muted" style="text-align:center;margin-top:16px;line-height:1.6;">
          Data is stored in this browser only. Nothing is uploaded anywhere.<br/>
          Use Settings → Export to take a backup.
        </p>
      </div>
    </div>
  `;
}
