/**
 * session.js — application state and the bridge between views and storage.
 *
 * WHAT LIVES HERE: the small, hot reference data every screen needs —
 * settings, the chart of accounts, contacts, tags, users. These are read
 * constantly (every transaction row resolves account names and contact names)
 * and change rarely, so they are cached in memory and refreshed explicitly
 * after a write.
 *
 * WHAT DOES NOT LIVE HERE: journals. The ledger grows without bound and each
 * screen wants a different slice of it, so views query the store directly
 * through `session.store.queryJournals(filter)`. Caching the ledger here would
 * turn into a second, subtly-stale copy of the books — precisely the bug this
 * kind of app can least afford.
 *
 * The subscribe/notify pattern is a deliberate ~40 lines rather than a state
 * library. There is exactly one store, it changes only after explicit writes,
 * and components re-render wholesale. Anything more elaborate would be
 * machinery without a problem to solve.
 */

import { IndexedDbStore } from '../data/indexeddb-store.js';
import { TABLES, SYSTEM_ROLE, INSTANCE_PROFILE } from '../data/schema.js';

/** @typedef {import('../data/schema.js').Account} Account */

class Session {
  constructor() {
    this.store = new IndexedDbStore();

    /** @type {Record<string, string>} */
    this.settings = {};
    /** @type {Account[]} */
    this.accounts = [];
    /** @type {import('../data/schema.js').Contact[]} */
    this.contacts = [];
    /** @type {import('../data/schema.js').Tag[]} */
    this.tags = [];
    /** @type {import('../data/schema.js').User[]} */
    this.users = [];

    /** @type {Map<string, Account>} */
    this.accountsById = new Map();
    /** @type {Map<string, import('../data/schema.js').Contact>} */
    this.contactsById = new Map();
    /** @type {Map<string, import('../data/schema.js').Tag>} */
    this.tagsById = new Map();
    /** @type {Map<string, Account>} */
    this.accountsByRole = new Map();

    this.ready = false;
    /** @type {Set<Function>} */
    this.listeners = new Set();
  }

  /* ---- lifecycle ---- */

  /** Open storage and load reference data. @returns {Promise<void>} */
  async init() {
    await this.store.open();
    await this.refresh();
    this.ready = true;
    this.notify();
  }

  /**
   * Reload every cached collection from storage. Called after any write that
   * touches reference data. Deliberately reloads all of it — these are small
   * tables, and a targeted invalidation scheme would be a source of stale-cache
   * bugs for no measurable gain.
   * @returns {Promise<void>}
   */
  async refresh() {
    const [settings, accounts, contacts, tags, users] = await Promise.all([
      this.store.getSettings(),
      this.store.all(TABLES.ACCOUNTS),
      this.store.all(TABLES.CONTACTS),
      this.store.all(TABLES.TAGS),
      this.store.all(TABLES.USERS),
    ]);

    this.settings = settings;
    this.accounts = accounts.sort(byAccountCode);
    this.contacts = contacts.sort((a, b) => a.name.localeCompare(b.name));
    this.tags = tags.sort((a, b) => a.name.localeCompare(b.name));
    this.users = users;

    this.accountsById = new Map(accounts.map((a) => [a.id, a]));
    this.contactsById = new Map(contacts.map((c) => [c.id, c]));
    this.tagsById = new Map(tags.map((t) => [t.id, t]));
    this.accountsByRole = new Map(
      accounts.filter((a) => a.systemRole).map((a) => [a.systemRole, a]),
    );
  }

  /** Reload reference data and re-render. @returns {Promise<void>} */
  async reload() {
    await this.refresh();
    this.notify();
  }

  /* ---- subscriptions ---- */

  /**
   * @param {Function} fn called on every change
   * @returns {() => void} unsubscribe
   */
  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  notify() {
    for (const fn of this.listeners) fn();
  }

  /* ---- derived configuration ---- */

  /** @returns {string} the functional currency, e.g. 'HKD' */
  get baseCurrency() {
    return this.settings.baseCurrency || 'USD';
  }

  /** @returns {string} BUSINESS or PERSONAL */
  get profile() {
    return this.settings.instanceProfile || INSTANCE_PROFILE.BUSINESS;
  }

  /** @returns {boolean} */
  get isPersonal() {
    return this.profile === INSTANCE_PROFILE.PERSONAL;
  }

  /** @returns {string} display name of this instance */
  get orgName() {
    return this.settings.orgName || 'My Ledger';
  }

  /**
   * Everything on/before this date is frozen. '' means nothing is locked.
   * @returns {string} 'YYYY-MM-DD' or ''
   */
  get lockDate() {
    return this.settings.lockDate || '';
  }

  /**
   * Currencies this instance transacts in — base first, then the extras the
   * user enabled in Settings.
   * @returns {string[]}
   */
  get currencies() {
    const extra = (this.settings.foreignCurrencies || '')
      .split(',').map((c) => c.trim().toUpperCase()).filter(Boolean);
    return [this.baseCurrency, ...extra.filter((c) => c !== this.baseCurrency)];
  }

  /** @returns {import('../data/schema.js').User|undefined} */
  get currentUser() {
    return this.users.find((u) => u.id === this.settings.activeUserId) || this.users[0];
  }

  /** @returns {string} */
  get currentUserId() {
    const user = this.currentUser;
    return user ? user.id : '';
  }

  /**
   * Find an account by the role the engine knows it by, rather than by code —
   * users are free to renumber their chart, so codes are not stable keys.
   * @param {string} role a SYSTEM_ROLE value
   * @returns {Account|undefined}
   */
  accountForRole(role) {
    return this.accountsByRole.get(role);
  }

  /**
   * The context object the posting engine needs. Built fresh on each call so a
   * long-lived form can never validate against a stale chart or a stale lock
   * date — both of which another user may have changed since the form opened.
   * @returns {import('../domain/posting.js').PostingContext}
   */
  postingContext() {
    const fx = this.accountForRole(SYSTEM_ROLE.FX_GAIN_LOSS);
    return {
      baseCurrency: this.baseCurrency,
      accountsById: this.accountsById,
      lockDate: this.lockDate,
      fxGainLossAccountId: fx ? fx.id : '',
    };
  }

  /* ---- convenience lookups for the view layer ---- */

  /**
   * @param {string} id
   * @returns {Account|undefined}
   */
  account(id) { return this.accountsById.get(id); }

  /**
   * Display label for an account, falling back to something meaningful when
   * the account has been deleted out from under a historical transaction.
   * @param {string} id
   * @returns {string}
   */
  accountName(id) {
    const a = this.accountsById.get(id);
    return a ? `${a.code} · ${a.name}` : '(unknown account)';
  }

  /**
   * @param {string} id
   * @returns {string}
   */
  contactName(id) {
    const c = this.contactsById.get(id);
    return c ? c.name : '';
  }

  /**
   * Accounts available for new postings — archived ones are excluded, because
   * archiving exists precisely to keep them out of the pickers while
   * preserving their history.
   * @returns {Account[]}
   */
  activeAccounts() {
    return this.accounts.filter((a) => !a.isArchived);
  }

  /** @returns {Account[]} bank/cash/credit-card accounts, for reconciliation */
  bankAccounts() {
    return this.accounts.filter((a) => a.isBank && !a.isArchived);
  }

  /**
   * Is this date inside the locked period?
   * @param {string} date 'YYYY-MM-DD'
   * @returns {boolean}
   */
  isLocked(date) {
    return Boolean(this.lockDate) && date <= this.lockDate;
  }
}

/**
 * Sort by account code, numerically where the codes are numeric.
 * A plain string sort puts '1000' before '900', which reads as wrong in a
 * chart of accounts that uses the conventional numeric blocks.
 * @param {Account} a
 * @param {Account} b
 */
export function byAccountCode(a, b) {
  const na = Number(a.code);
  const nb = Number(b.code);
  if (Number.isFinite(na) && Number.isFinite(nb) && na !== nb) return na - nb;
  return String(a.code).localeCompare(String(b.code), undefined, { numeric: true });
}

/** The one session for this instance. There is no multi-org switching by design. */
export const session = new Session();
