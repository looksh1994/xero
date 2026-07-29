/**
 * App.js — the shell: routing, navigation chrome, and the three top-level
 * states (loading, first-run setup, running).
 *
 * Routing is the URL hash. No router library: there are ~12 screens, they are
 * flat, and the hash survives a reload — which matters when a browser refresh
 * is how you recover from a mistake. It also keeps the app a pure static file
 * set, which is what Phase 2's Apps Script hosting will want.
 */

import { html, useState, useEffect } from './ui/html.js';
import { session } from './app/session.js';
import { SetupWizard } from './views/SetupWizard.js';
import { Accounts } from './views/Accounts.js';
import { Dashboard } from './views/Dashboard.js';
import { Transactions } from './views/Transactions.js';
import { MoneyForm } from './views/MoneyForm.js';
import { TransferForm } from './views/TransferForm.js';
import { ManualJournalForm } from './views/ManualJournalForm.js';
import { Contacts } from './views/Contacts.js';
import { Tags } from './views/Tags.js';
import { Recurring } from './views/Recurring.js';
import { Reconcile } from './views/Reconcile.js';
import { BankRules } from './views/BankRules.js';
import { Settings } from './views/Settings.js';
import { AuditTrail } from './views/AuditTrail.js';
import { ImportExport } from './views/ImportExport.js';
import { ProfitLoss } from './views/reports/ProfitLoss.js';
import { BalanceSheet } from './views/reports/BalanceSheet.js';
import { CashFlow } from './views/reports/CashFlow.js';
import { AccountTransactions } from './views/reports/AccountTransactions.js';
import { Banner } from './components/primitives.js';
import { JOURNAL_TYPE } from './data/schema.js';

/**
 * Screens. `soon` marks the ones not yet built — shown greyed rather than
 * hidden, so the shape of the finished app is visible while it is built out.
 */
const NAV = [
  { group: 'Overview', items: [
    { path: 'dashboard', label: 'Dashboard' },
  ] },
  { group: 'Transactions', items: [
    { path: 'transactions', label: 'All transactions' },
    { path: 'spend', label: 'Spend money' },
    { path: 'receive', label: 'Receive money' },
    { path: 'transfer', label: 'Transfer' },
    { path: 'journal', label: 'Manual journal' },
  ] },
  { group: 'Records', items: [
    { path: 'accounts', label: 'Chart of accounts' },
    { path: 'contacts', label: 'Contacts' },
    { path: 'tags', label: 'Tags' },
    { path: 'recurring', label: 'Recurring' },
  ] },
  { group: 'Banking', items: [
    { path: 'reconcile', label: 'Reconciliation' },
    { path: 'rules', label: 'Bank rules' },
  ] },
  { group: 'Reports', items: [
    { path: 'profit-loss', label: 'Profit & loss' },
    { path: 'balance-sheet', label: 'Balance sheet' },
    { path: 'cash-flow', label: 'Cash flow' },
    { path: 'ledger', label: 'Account transactions' },
  ] },
  { group: 'Admin', items: [
    { path: 'settings', label: 'Settings' },
    { path: 'import-export', label: 'Import & export' },
    { path: 'audit', label: 'Audit trail' },
  ] },
];

const TITLES = Object.fromEntries(
  NAV.flatMap((g) => g.items.map((i) => [i.path, i.label])),
);

/** Read the current route from the URL hash. */
function currentRoute() {
  const raw = location.hash.replace(/^#\/?/, '').trim();
  return raw || 'dashboard';
}

export function App() {
  const [, forceRender] = useState(0);
  const [route, setRoute] = useState(currentRoute());
  const [booted, setBooted] = useState(false);
  const [bootError, setBootError] = useState('');

  // Re-render whenever session data changes.
  useEffect(() => session.subscribe(() => forceRender((n) => n + 1)), []);

  useEffect(() => {
    const onHash = () => setRoute(currentRoute());
    addEventListener('hashchange', onHash);
    return () => removeEventListener('hashchange', onHash);
  }, []);

  useEffect(() => {
    session.init()
      .then(() => setBooted(true))
      .catch((e) => setBootError(e && e.message ? e.message : String(e)));
  }, []);

  if (bootError) {
    return html`
      <div style="max-width:560px;margin:12vh auto;padding:0 20px;">
        <${Banner} tone="danger" title="Could not open the database">
          ${bootError}
          <p style="margin-top:8px">
            If this ledger is open in another tab, close it and reload.
          </p>
        <//>
      </div>
    `;
  }

  if (!booted) {
    return html`
      <div style="display:flex;align-items:center;justify-content:center;min-height:100vh;">
        <div class="muted small">Opening ledger…</div>
      </div>
    `;
  }

  // A database with no base currency has never been set up.
  if (!session.settings.baseCurrency) {
    return html`<${SetupWizard} onDone=${() => { location.hash = '#/accounts'; setRoute('accounts'); }} />`;
  }

  return html`
    <div class="app">
      <${Sidebar} route=${route} />
      <div class="main">
        <div class="topbar">
          <div class="topbar__title">
            <h1>${TITLES[route] || 'Not found'}</h1>
            <div class="topbar__sub">${subtitleFor(route)}</div>
          </div>
        </div>
        <div class="content">
          <${Screen} route=${route} />
        </div>
      </div>
    </div>
  `;
}

function subtitleFor(route) {
  const lock = session.lockDate ? ` · locked to ${session.lockDate}` : '';
  switch (route) {
    case 'dashboard':
      return `${session.orgName} · ${session.baseCurrency}${lock}`;
    case 'accounts': {
      const active = session.accounts.filter((a) => !a.isArchived).length;
      return `${active} active accounts · base currency ${session.baseCurrency}${lock}`;
    }
    case 'spend':
      return `Money leaving a bank or cash account${lock}`;
    case 'receive':
      return `Money arriving in a bank or cash account${lock}`;
    case 'transactions':
      return `Every entry in the ledger${lock}`;
    case 'transfer':
      return `Move money between your own accounts — never touches profit & loss${lock}`;
    case 'journal':
      return `Raw double entry for accruals and corrections${lock}`;
    case 'contacts':
      return `${session.contacts.filter((c) => !c.isArchived).length} active contacts`;
    default:
      return '';
  }
}

function Screen({ route }) {
  switch (route) {
    case 'dashboard':
      return html`<${Dashboard} />`;
    case 'accounts':
      return html`<${Accounts} />`;
    case 'transactions':
      return html`<${Transactions} />`;
    // `key` forces a fresh component when switching between Spend and Receive,
    // so the form state does not leak from one direction into the other.
    case 'spend':
      return html`<${MoneyForm} key="spend" kind=${JOURNAL_TYPE.SPEND} />`;
    case 'receive':
      return html`<${MoneyForm} key="receive" kind=${JOURNAL_TYPE.RECEIVE} />`;
    case 'transfer':
      return html`<${TransferForm} />`;
    case 'journal':
      return html`<${ManualJournalForm} />`;
    case 'contacts':
      return html`<${Contacts} />`;
    case 'tags':
      return html`<${Tags} />`;
    case 'recurring':
      return html`<${Recurring} />`;
    case 'reconcile':
      return html`<${Reconcile} />`;
    case 'rules':
      return html`<${BankRules} />`;
    case 'settings':
      return html`<${Settings} />`;
    case 'audit':
      return html`<${AuditTrail} />`;
    case 'import-export':
      return html`<${ImportExport} />`;
    case 'profit-loss':
      return html`<${ProfitLoss} />`;
    case 'balance-sheet':
      return html`<${BalanceSheet} />`;
    case 'cash-flow':
      return html`<${CashFlow} />`;
    case 'ledger':
      return html`<${AccountTransactions} />`;
    default:
      return html`<${NotBuiltYet} route=${route} />`;
  }
}

/** Honest placeholder for screens that do not exist yet. */
function NotBuiltYet({ route }) {
  return html`
    <div class="card">
      <div class="empty">
        <div class="empty__mark"></div>
        <div class="empty__title">${TITLES[route] || 'Unknown screen'}</div>
        <p class="empty__body">
          Not built yet. The accounting engine and storage layer underneath it are
          done and tested — this screen is next in the queue.
        </p>
        <a class="btn" href="#/accounts">Go to chart of accounts</a>
      </div>
    </div>
  `;
}

function Sidebar({ route }) {
  return html`
    <aside class="sidebar">
      <div class="sidebar__brand">
        <div class="sidebar__mark">
          <span class="sidebar__dot"></span>
          <span class="truncate">Ledger</span>
        </div>
        <div class="sidebar__org">${session.orgName}</div>
      </div>

      <nav class="sidebar__nav">
        ${NAV.map((group) => html`
          <div key=${group.group}>
            <div class="sidebar__group">${group.group}</div>
            ${group.items.map((item) => html`
              <a key=${item.path}
                 class="navlink ${route === item.path ? 'navlink--on' : ''}"
                 href=${`#/${item.path}`}
                 style=${item.soon ? { opacity: 0.45 } : null}>
                <span class="navlink__accent"></span>
                <span class="truncate">${item.label}</span>
              </a>
            `)}
          </div>
        `)}
      </nav>

      <div class="sidebar__foot">
        <div class="truncate">${session.currentUser ? session.currentUser.name : ''}</div>
        <div class="tiny">${session.isPersonal ? 'Personal' : 'Business'} · ${session.baseCurrency}</div>
      </div>
    </aside>
  `;
}
