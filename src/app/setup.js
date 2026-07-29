/**
 * setup.js — first-run initialisation.
 *
 * Turns an empty database into a usable instance: settings, users, the chart
 * of accounts, and starter tags. Everything is written in ONE transaction, so
 * an interrupted setup leaves an empty database that can simply be set up
 * again — never a half-seeded chart missing the accounts the engine needs.
 */

import { TABLES, INSTANCE_PROFILE } from '../data/schema.js';
import { chartForProfile, REQUIRED_SYSTEM_ROLES } from '../data/seed/chart-of-accounts.js';
import { newId, nowIso, ID_PREFIX } from '../utils/ids.js';

/** Macaron hues cycled through when colouring the starter tags. */
const TAG_COLORS = ['#f4c2ce', '#b6e3d1', '#cfc7ec', '#f7e6b0', '#fbd3bb', '#bfd9f2'];

/**
 * @typedef {object} SetupConfig
 * @property {string} orgName
 * @property {string} profile           BUSINESS or PERSONAL
 * @property {string} baseCurrency      ISO code — the functional currency
 * @property {string[]} foreignCurrencies
 * @property {string[]} userNames       1 for personal, up to 3 for business
 * @property {number} fiscalYearStartMonth 1–12
 */

/**
 * Seed an empty instance.
 *
 * @param {import('../data/datastore.js').DataStore} store
 * @param {SetupConfig} config
 * @returns {Promise<void>}
 */
export async function initialiseInstance(store, config) {
  const timestamp = nowIso();
  const base = config.baseCurrency.toUpperCase();
  const { accounts, tags } = chartForProfile(config.profile);

  /** @type {import('../data/datastore.js').WriteOp[]} */
  const ops = [];

  /* ---- users ---- */
  const names = config.userNames.filter((n) => n.trim());
  const users = (names.length ? names : ['Me']).map((name) => ({
    id: newId(ID_PREFIX.USER),
    name: name.trim(),
    email: '',
    isActive: true,
    createdAt: timestamp,
  }));
  for (const user of users) ops.push({ kind: 'put', table: TABLES.USERS, record: user });

  /* ---- accounts ---- */
  const seeded = accounts.map((template) => ({
    ...template,
    id: newId(ID_PREFIX.ACCOUNT),
    // Bank accounts are pinned to the functional currency at setup. A bank
    // account genuinely holding a foreign currency is the exception, and the
    // user changes it afterwards — but defaulting every bank account to MULTI
    // would let a HKD current account silently accumulate USD postings, whose
    // balance is then meaningless.
    currency: template.isBank ? base : template.currency,
    createdAt: timestamp,
    updatedAt: timestamp,
  }));
  for (const account of seeded) ops.push({ kind: 'put', table: TABLES.ACCOUNTS, record: account });

  // Fail before writing anything if the chart cannot support the engine.
  const roles = new Set(seeded.map((a) => a.systemRole).filter(Boolean));
  const missing = REQUIRED_SYSTEM_ROLES.filter((r) => !roles.has(r));
  if (missing.length) {
    throw new Error(`Chart of accounts is missing required system roles: ${missing.join(', ')}`);
  }

  /* ---- tags ---- */
  tags.forEach((name, i) => {
    ops.push({
      kind: 'put',
      table: TABLES.TAGS,
      record: {
        id: newId(ID_PREFIX.TAG),
        name,
        color: TAG_COLORS[i % TAG_COLORS.length],
        isArchived: false,
        createdAt: timestamp,
      },
    });
  });

  /* ---- settings ---- */
  const settings = {
    orgName: config.orgName.trim() || 'My Ledger',
    instanceProfile: config.profile,
    baseCurrency: base,
    foreignCurrencies: config.foreignCurrencies
      .map((c) => c.toUpperCase()).filter((c) => c !== base).join(','),
    fiscalYearStartMonth: String(config.fiscalYearStartMonth || 1),
    lockDate: '',
    activeUserId: users[0].id,
    fxProvider: 'open.er-api.com',
    fxLastFetchedAt: '',
    schemaVersion: '1',
    createdAt: timestamp,
  };
  for (const [key, value] of Object.entries(settings)) {
    ops.push({ kind: 'put', table: TABLES.SETTINGS, record: { key, value: String(value) } });
  }

  // `baseCurrency` and `instanceProfile` are what isInitialised() checks, and
  // they are written in this same atomic batch as everything else — so the app
  // can never see a "set up" instance whose chart failed to write.
  await store.transact(ops);
}

/**
 * Defaults for the wizard form.
 * @returns {SetupConfig}
 */
export function defaultSetupConfig() {
  return {
    orgName: '',
    profile: INSTANCE_PROFILE.BUSINESS,
    baseCurrency: 'USD',
    foreignCurrencies: [],
    userNames: ['', '', ''],
    fiscalYearStartMonth: 1,
  };
}

/**
 * Validate the wizard form before enabling Finish.
 * @param {SetupConfig} config
 * @returns {string[]} human-readable problems; empty means valid
 */
export function validateSetupConfig(config) {
  const problems = [];
  if (!config.orgName.trim()) problems.push('Give this instance a name.');
  if (!/^[A-Za-z]{3}$/.test(config.baseCurrency || '')) {
    problems.push('Base currency must be a 3-letter code, such as USD or HKD.');
  }
  if (!Object.values(INSTANCE_PROFILE).includes(config.profile)) {
    problems.push('Choose whether this is a business or personal instance.');
  }
  if (!config.userNames.some((n) => n.trim())) problems.push('Enter at least one user name.');
  for (const code of config.foreignCurrencies) {
    if (!/^[A-Za-z]{3}$/.test(code)) problems.push(`"${code}" is not a valid currency code.`);
  }
  if (config.foreignCurrencies.length > 5) {
    problems.push('Up to 5 foreign currencies are supported.');
  }
  return problems;
}
