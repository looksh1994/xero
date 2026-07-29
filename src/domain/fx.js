/**
 * fx.js — exchange rates.
 *
 * PROVIDER: open.er-api.com. Chosen because it needs no API key and no signup
 * — a key would have to be committed into a static client-side app, where it
 * is public anyway, and would eventually expire and break the app silently.
 * Free tier, ~160 currencies, updated daily. Rates are mid-market.
 *
 * Endpoint:  https://open.er-api.com/v6/latest/USD
 * Response:  { result: "success", base_code: "USD", time_last_update_utc: ...,
 *              rates: { "HKD": 7.78, "EUR": 0.92, ... } }
 *
 * IMPORTANT LIMITATION, surfaced in the UI rather than hidden: this endpoint
 * returns LATEST rates only, not historical ones. Back-dating a transaction
 * does not retrieve that day's rate. The app therefore stores every rate it
 * fetches, keyed by date, and builds up its own history over time — and always
 * lets the user override the rate on any individual transaction, which is the
 * correct answer anyway since the rate that matters is the one the bank
 * actually gave you, not a mid-market reference.
 *
 * OFFLINE / FAILURE is a normal condition, not an error state. Rate fetching
 * never blocks saving a transaction: the user can always type a rate.
 */

import { TABLES } from '../data/schema.js';
import { newId, nowIso, ID_PREFIX } from '../utils/ids.js';

const API_BASE = 'https://open.er-api.com/v6/latest';

/**
 * Fetch the latest rates for one base currency.
 *
 * @param {string} baseCurrency
 * @returns {Promise<{ok: boolean, rates?: Record<string, number>, updatedAt?: string, error?: string}>}
 */
export async function fetchLatestRates(baseCurrency) {
  try {
    const response = await fetch(`${API_BASE}/${encodeURIComponent(baseCurrency.toUpperCase())}`);
    if (!response.ok) {
      return { ok: false, error: `Rate service returned ${response.status}.` };
    }
    const data = await response.json();
    if (data.result !== 'success' || !data.rates) {
      return { ok: false, error: data['error-type'] || 'Rate service returned an unexpected response.' };
    }
    return { ok: true, rates: data.rates, updatedAt: data.time_last_update_utc || nowIso() };
  } catch (e) {
    // Offline, blocked, or DNS failure. Not exceptional — just report it.
    return { ok: false, error: 'Could not reach the rate service. Check your connection, or enter rates manually.' };
  }
}

/**
 * Fetch and store today's rates for the currencies this instance uses.
 *
 * Stored in the direction the engine wants: FOREIGN -> BASE, matching the
 * convention in money.js (`rate` = units of `to` per 1 unit of `from`). The
 * API gives BASE -> foreign, so each rate is inverted on the way in. Doing the
 * inversion once here means no other code has to remember which way round the
 * stored numbers are.
 *
 * @param {import('../data/datastore.js').DataStore} store
 * @param {string} baseCurrency
 * @param {string[]} currencies foreign currencies to record
 * @param {string} date 'YYYY-MM-DD'
 * @returns {Promise<{ok: boolean, count?: number, error?: string}>}
 */
export async function syncRates(store, baseCurrency, currencies, date) {
  const result = await fetchLatestRates(baseCurrency);
  if (!result.ok) return { ok: false, error: result.error };

  const timestamp = nowIso();
  const ops = [];

  for (const currency of currencies) {
    const code = currency.toUpperCase();
    if (code === baseCurrency.toUpperCase()) continue;
    const perBase = result.rates[code];
    if (!perBase || !Number.isFinite(perBase) || perBase <= 0) continue;

    ops.push({
      kind: 'put',
      table: TABLES.EXCHANGE_RATES,
      record: {
        // Deterministic id from the natural key, so re-syncing the same day
        // overwrites rather than accumulating duplicate rows.
        id: rateId(date, code, baseCurrency),
        date,
        fromCurrency: code,
        toCurrency: baseCurrency.toUpperCase(),
        rate: 1 / perBase, // invert: API gives base->foreign, we store foreign->base
        source: 'api',
        fetchedAt: timestamp,
      },
    });
  }

  if (!ops.length) return { ok: false, error: 'No usable rates were returned.' };
  await store.transact(ops);
  await store.updateSettings({ fxLastFetchedAt: timestamp });
  return { ok: true, count: ops.length };
}

/**
 * Deterministic primary key for a rate, so the natural key (date + pair) is
 * enforced by the store rather than by a uniqueness check we would have to
 * remember to run.
 * @param {string} date
 * @param {string} from
 * @param {string} to
 */
export function rateId(date, from, to) {
  return `${ID_PREFIX.RATE}_${date}_${from.toUpperCase()}_${to.toUpperCase()}`;
}

/**
 * Best known rate for a currency pair on a given date.
 *
 * Falls back to the most recent rate BEFORE that date rather than the nearest
 * in either direction: using a future rate to value a past transaction is
 * hindsight, and would make a report change retrospectively as new rates
 * arrive. An older rate is at least a number that was true at the time.
 *
 * @param {import('../data/schema.js').ExchangeRate[]} rates all stored rates
 * @param {string} from
 * @param {string} to
 * @param {string} date 'YYYY-MM-DD'
 * @returns {{rate: number, date: string, source: string}|null}
 */
export function lookupRate(rates, from, to, date) {
  const f = from.toUpperCase();
  const t = to.toUpperCase();
  if (f === t) return { rate: 1, date, source: 'identity' };

  const direct = rates
    .filter((r) => r.fromCurrency === f && r.toCurrency === t && r.date <= date)
    .sort((a, b) => b.date.localeCompare(a.date))[0];
  if (direct) return { rate: direct.rate, date: direct.date, source: direct.source };

  // Try the inverse pair before giving up — a stored HKD->USD rate answers a
  // USD->HKD question perfectly well.
  const inverse = rates
    .filter((r) => r.fromCurrency === t && r.toCurrency === f && r.date <= date && r.rate > 0)
    .sort((a, b) => b.date.localeCompare(a.date))[0];
  if (inverse) return { rate: 1 / inverse.rate, date: inverse.date, source: inverse.source };

  return null;
}

/**
 * Record a rate the user typed. Manual rates take precedence over API ones for
 * the same day, because the user is telling us what their bank actually
 * charged — which is the figure the books should reflect.
 *
 * @param {import('../data/datastore.js').DataStore} store
 * @param {{date: string, from: string, to: string, rate: number}} spec
 * @returns {Promise<void>}
 */
export async function saveManualRate(store, { date, from, to, rate }) {
  await store.put(TABLES.EXCHANGE_RATES, {
    id: rateId(date, from, to),
    date,
    fromCurrency: from.toUpperCase(),
    toCurrency: to.toUpperCase(),
    rate,
    source: 'manual',
    fetchedAt: nowIso(),
  });
}

/**
 * How stale is the stored rate set?
 * @param {string} fxLastFetchedAt ISO timestamp, '' if never
 * @returns {{never: boolean, days: number}}
 */
export function rateAge(fxLastFetchedAt) {
  if (!fxLastFetchedAt) return { never: true, days: Infinity };
  const then = new Date(fxLastFetchedAt).getTime();
  if (!Number.isFinite(then)) return { never: true, days: Infinity };
  return { never: false, days: Math.floor((Date.now() - then) / 86400000) };
}
