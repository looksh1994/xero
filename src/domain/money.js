/**
 * money.js — integer-only monetary arithmetic.
 *
 * WHY INTEGERS: JavaScript numbers are IEEE-754 doubles. `0.1 + 0.2 !== 0.3`.
 * A ledger that accumulates float error will eventually fail its own balance
 * check for reasons no user can explain. So every amount in this system is
 * stored and manipulated as an INTEGER NUMBER OF MINOR UNITS (cents, pence,
 * yen). Conversion to/from a human decimal string happens only at the UI edge,
 * via parseAmount / formatAmount below.
 *
 * A "minor unit" count is meaningless without its currency, because currencies
 * disagree on how many decimal places they have (JPY 0, USD 2, KWD 3). Every
 * function that needs to know the scale therefore takes a currency code.
 *
 * SIGN CONVENTION (used consistently across the whole codebase):
 *   positive amount = DEBIT
 *   negative amount = CREDIT
 * See posting.js for why.
 */

/**
 * Number of decimal places per ISO-4217 currency.
 * Anything not listed defaults to 2, which is correct for the large majority.
 * @type {Record<string, number>}
 */
const CURRENCY_DECIMALS = {
  BHD: 3, IQD: 3, JOD: 3, KWD: 3, LYD: 3, OMR: 3, TND: 3,
  BIF: 0, CLP: 0, DJF: 0, GNF: 0, ISK: 0, JPY: 0, KMF: 0, KRW: 0,
  PYG: 0, RWF: 0, UGX: 0, UYI: 0, VND: 0, VUV: 0, XAF: 0, XOF: 0, XPF: 0,
};

const DEFAULT_DECIMALS = 2;

/**
 * Currencies offered in the UI pickers. This is a convenience list only —
 * the engine will happily handle any 3-letter code the user types, and the
 * base currency is chosen by the user in Settings, not hardcoded here.
 * @type {{code: string, name: string}[]}
 */
export const COMMON_CURRENCIES = [
  { code: 'AUD', name: 'Australian Dollar' },
  { code: 'CAD', name: 'Canadian Dollar' },
  { code: 'CHF', name: 'Swiss Franc' },
  { code: 'CNY', name: 'Chinese Yuan' },
  { code: 'EUR', name: 'Euro' },
  { code: 'GBP', name: 'Pound Sterling' },
  { code: 'HKD', name: 'Hong Kong Dollar' },
  { code: 'JPY', name: 'Japanese Yen' },
  { code: 'MYR', name: 'Malaysian Ringgit' },
  { code: 'NZD', name: 'New Zealand Dollar' },
  { code: 'SGD', name: 'Singapore Dollar' },
  { code: 'THB', name: 'Thai Baht' },
  { code: 'TWD', name: 'New Taiwan Dollar' },
  { code: 'USD', name: 'US Dollar' },
];

/**
 * How many decimal places this currency has.
 * @param {string} currency ISO-4217 code, e.g. "HKD"
 * @returns {number}
 */
export function decimalsFor(currency) {
  const code = String(currency || '').toUpperCase();
  return Object.prototype.hasOwnProperty.call(CURRENCY_DECIMALS, code)
    ? CURRENCY_DECIMALS[code]
    : DEFAULT_DECIMALS;
}

/**
 * 10 ** decimals — the number of minor units in one major unit.
 * @param {string} currency
 * @returns {number}
 */
export function minorPerMajor(currency) {
  return Math.pow(10, decimalsFor(currency));
}

/**
 * Round a possibly-fractional minor-unit value to a whole integer using
 * half-away-from-zero ("commercial rounding"), which is what accounting
 * convention expects: 2.5 -> 3, -2.5 -> -3.
 *
 * NOTE: deliberately NOT Math.round, which is half-UP and therefore
 * asymmetric for negatives (Math.round(-2.5) === -2). Asymmetric rounding
 * makes a credit and its mirroring debit round differently, which is exactly
 * how a journal silently stops balancing.
 *
 * @param {number} value
 * @returns {number} integer
 */
/**
 * Collapse negative zero to zero, leaving every other value untouched.
 *
 * USE THIS AT EVERY SITE THAT NEGATES A MONETARY VALUE. `-0` arises from any
 * `-x` where x is 0 — which includes flipping a credit to a debit, presenting a
 * revenue balance positive, and computing net profit as `-(sum)`. It is poison
 * in a ledger for three separate reasons:
 *
 *   - `Object.is(-0, 0)` is false, so equality checks and test assertions fail
 *     against a value that looks identical when printed;
 *   - `JSON.stringify(-0)` is "0" but `-0` survives in memory, so a value can
 *     change identity across a save/load cycle;
 *   - a stored `-0` makes an otherwise-unchanged line register as modified in
 *     the audit diff, producing phantom edits.
 *
 * @param {number} value
 * @returns {number}
 */
export function normalizeZero(value) {
  return value === 0 ? 0 : value;
}

export function roundMinor(value) {
  if (!Number.isFinite(value)) throw new TypeError(`roundMinor: not finite: ${value}`);
  // `-Math.round(0.4)` is -0 — see normalizeZero for why that matters.
  return normalizeZero(value < 0 ? -Math.round(-value) : Math.round(value));
}

/**
 * Assert a value really is an integer minor-unit amount. Used at trust
 * boundaries (data coming out of storage, or in from an import file) so a
 * corrupt value surfaces immediately rather than three reports later.
 * @param {unknown} value
 * @param {string} [label] for the error message
 * @returns {number}
 */
export function assertMinor(value, label = 'amount') {
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    throw new TypeError(`${label} must be an integer minor-unit amount, got: ${String(value)}`);
  }
  if (!Number.isSafeInteger(value)) {
    throw new RangeError(`${label} exceeds safe integer range: ${value}`);
  }
  return value;
}

/**
 * Parse user input into minor units. Deliberately forgiving, because this also
 * backs the Excel/CSV importers where data is messy:
 *   "1,234.56"  ->  123456
 *   "$1 234,56" ->  123456   (comma as decimal separator, when unambiguous)
 *   "(45.00)"   ->  -4500    (accounting parentheses = negative)
 *   "1.2345"    ->  123      (extra precision rounded to the currency's scale)
 *
 * Returns null for anything it cannot confidently read — callers must treat
 * null as a validation error and never as zero. Silently importing an
 * unparseable cell as 0 is the single most dangerous thing an importer can do.
 *
 * @param {string|number} input
 * @param {string} currency
 * @returns {number|null} integer minor units, or null if unparseable
 */
export function parseAmount(input, currency) {
  if (typeof input === 'number') {
    if (!Number.isFinite(input)) return null;
    return roundMinor(input * minorPerMajor(currency));
  }
  if (typeof input !== 'string') return null;

  let s = input.trim();
  if (s === '') return null;

  // Accounting parentheses mean negative: (45.00)
  let negative = false;
  if (/^\(.*\)$/.test(s)) {
    negative = true;
    s = s.slice(1, -1).trim();
  }

  // Strip currency symbols, codes and spaces (incl. non-breaking / narrow nbsp).
  s = s.replace(/[\s  ]/g, '');
  s = s.replace(/^[^\d,.\-+]+/, '').replace(/[^\d,.\-+]+$/, '');

  if (s.startsWith('-')) { negative = !negative; s = s.slice(1); }
  else if (s.startsWith('+')) { s = s.slice(1); }

  if (s === '' || !/^[\d.,]+$/.test(s)) return null;

  // Work out which of . and , is the decimal separator.
  const lastDot = s.lastIndexOf('.');
  const lastComma = s.lastIndexOf(',');
  let decimalSep = '';
  if (lastDot >= 0 && lastComma >= 0) {
    // Whichever comes last is the decimal separator; the other groups thousands.
    decimalSep = lastDot > lastComma ? '.' : ',';
  } else if (lastDot >= 0 || lastComma >= 0) {
    const sep = lastDot >= 0 ? '.' : ',';
    const tail = s.slice(s.lastIndexOf(sep) + 1);
    const occurrences = s.split(sep).length - 1;

    // Only one separator kind is present, so we must guess its role.
    //   "1.234.567" / "1,234,567" — repeated, so it must be grouping.
    //   "1,234"     — a lone COMMA with exactly 3 trailing digits is grouping.
    //   "1.239"     — a lone DOT is always the decimal point.
    //
    // The asymmetry is deliberate. Both readings of "1.239" are defensible
    // (1239 in de-DE, 1.239 almost everywhere else), but this app's own inputs
    // and its CSV exports write the decimal point as a dot, so reading a lone
    // dot as a decimal is right far more often than it is wrong. A lone comma
    // gets the opposite default for the same reason.
    if (occurrences > 1) decimalSep = '';
    else if (sep === ',' && tail.length === 3 && /^\d{1,3}$/.test(s.slice(0, s.lastIndexOf(sep)))) decimalSep = '';
    else decimalSep = sep;
  }

  let intPart;
  let fracPart = '';
  if (decimalSep) {
    const idx = s.lastIndexOf(decimalSep);
    intPart = s.slice(0, idx);
    fracPart = s.slice(idx + 1);
  } else {
    intPart = s;
  }
  intPart = intPart.replace(/[.,]/g, '');
  if (intPart === '') intPart = '0';
  if (!/^\d*$/.test(intPart) || !/^\d*$/.test(fracPart)) return null;

  const decimals = decimalsFor(currency);
  // Pad or round the fraction to the currency's scale.
  const scaled = Number(`${intPart}.${fracPart || '0'}`);
  if (!Number.isFinite(scaled)) return null;
  const minor = roundMinor(scaled * Math.pow(10, decimals));
  return negative ? -minor : minor;
}

/**
 * Format minor units for display.
 * @param {number} minor integer minor units
 * @param {string} currency
 * @param {object} [opts]
 * @param {boolean} [opts.showCurrency=false] append the currency code
 * @param {boolean} [opts.parensForNegative=false] render -50 as (50.00)
 * @param {boolean} [opts.blankIfZero=false] render 0 as an empty string
 * @param {boolean} [opts.grouped=true] use thousands separators
 * @returns {string}
 */
export function formatAmount(minor, currency, opts = {}) {
  const {
    showCurrency = false,
    parensForNegative = false,
    blankIfZero = false,
    grouped = true,
  } = opts;

  if (minor === 0 && blankIfZero) return '';
  assertMinor(minor, 'formatAmount minor');

  const decimals = decimalsFor(currency);
  const negative = minor < 0;
  const abs = Math.abs(minor);
  const major = Math.trunc(abs / Math.pow(10, decimals));
  const frac = abs - major * Math.pow(10, decimals);

  let intText = String(major);
  if (grouped) intText = intText.replace(/\B(?=(\d{3})+(?!\d))/g, ',');

  let text = decimals > 0
    ? `${intText}.${String(frac).padStart(decimals, '0')}`
    : intText;

  if (negative) text = parensForNegative ? `(${text})` : `-${text}`;
  if (showCurrency) text = `${text} ${String(currency).toUpperCase()}`;
  return text;
}

/**
 * Convert an amount from one currency to another at a given rate.
 *
 * RATE CONVENTION (fixed across the entire system — do not vary it):
 *   rate = how many units of `toCurrency` one unit of `fromCurrency` buys.
 *   So converting 100 USD to HKD at rate 7.8 gives 780 HKD.
 *
 * The multiplication is done on major units conceptually, but implemented on
 * minor units with a scale correction, because the two currencies may have
 * different decimal counts (e.g. USD 2dp -> JPY 0dp).
 *
 * @param {number} minor integer minor units in `fromCurrency`
 * @param {string} fromCurrency
 * @param {string} toCurrency
 * @param {number} rate positive finite number
 * @returns {number} integer minor units in `toCurrency`
 */
export function convert(minor, fromCurrency, toCurrency, rate) {
  assertMinor(minor, 'convert minor');
  if (typeof rate !== 'number' || !Number.isFinite(rate) || rate <= 0) {
    throw new RangeError(`convert: rate must be a positive finite number, got ${String(rate)}`);
  }
  const from = String(fromCurrency).toUpperCase();
  const to = String(toCurrency).toUpperCase();
  if (from === to) {
    // Same currency: a rate other than 1 is a caller bug, not something to
    // silently apply. Guard rather than quietly distorting the ledger.
    if (Math.abs(rate - 1) > 1e-9) {
      throw new RangeError(`convert: ${from} -> ${to} must use rate 1, got ${rate}`);
    }
    return minor;
  }
  const scaleCorrection = Math.pow(10, decimalsFor(to) - decimalsFor(from));
  return roundMinor(minor * rate * scaleCorrection);
}

/**
 * The exchange rate implied by a pair of amounts. Used when the user enters
 * the converted total directly (common when copying a figure off a bank
 * statement) and we need to back out the rate to store alongside it.
 * @param {number} fromMinor
 * @param {string} fromCurrency
 * @param {number} toMinor
 * @param {string} toCurrency
 * @returns {number|null} rate, or null if it cannot be derived
 */
export function impliedRate(fromMinor, fromCurrency, toMinor, toCurrency) {
  if (fromMinor === 0) return null;
  const scaleCorrection = Math.pow(10, decimalsFor(toCurrency) - decimalsFor(fromCurrency));
  const rate = toMinor / (fromMinor * scaleCorrection);
  return Number.isFinite(rate) && rate > 0 ? rate : null;
}

/**
 * Sum a list of minor-unit amounts. Trivial, but centralised so that every
 * total in the app goes through one asserted code path.
 * @param {number[]} amounts
 * @returns {number}
 */
export function sumMinor(amounts) {
  let total = 0;
  for (const a of amounts) total += assertMinor(a, 'sumMinor element');
  return total;
}

/**
 * Split an amount into `parts` pieces as evenly as possible, distributing the
 * remainder one minor unit at a time so the pieces always add back to exactly
 * the original. Used by split bank-statement lines and by recurring templates
 * that apportion a total across accounts.
 * @param {number} minor
 * @param {number} parts
 * @returns {number[]}
 */
export function allocateEvenly(minor, parts) {
  assertMinor(minor, 'allocateEvenly minor');
  if (!Number.isInteger(parts) || parts <= 0) {
    throw new RangeError(`allocateEvenly: parts must be a positive integer, got ${parts}`);
  }
  const sign = minor < 0 ? -1 : 1;
  const abs = Math.abs(minor);
  const base = Math.floor(abs / parts);
  let remainder = abs - base * parts;
  const out = [];
  for (let i = 0; i < parts; i++) {
    const extra = remainder > 0 ? 1 : 0;
    remainder -= extra;
    out.push(sign * (base + extra));
  }
  return out;
}

/**
 * Apportion an amount across weights, preserving the total exactly.
 * Largest-remainder method: floor every share, then hand the leftover minor
 * units to whichever shares were cut by the most. Guarantees
 * sum(result) === minor, which a naive round-each-share does not.
 * @param {number} minor
 * @param {number[]} weights non-negative, at least one > 0
 * @returns {number[]}
 */
export function allocateByWeight(minor, weights) {
  assertMinor(minor, 'allocateByWeight minor');
  const totalWeight = weights.reduce((a, w) => a + w, 0);
  if (!(totalWeight > 0)) throw new RangeError('allocateByWeight: weights must sum to > 0');

  const sign = minor < 0 ? -1 : 1;
  const abs = Math.abs(minor);
  const exact = weights.map((w) => (abs * w) / totalWeight);
  const floored = exact.map((v) => Math.floor(v));
  let leftover = abs - floored.reduce((a, b) => a + b, 0);

  const order = exact
    .map((v, i) => ({ i, frac: v - Math.floor(v) }))
    .sort((a, b) => b.frac - a.frac);

  for (let k = 0; leftover > 0; k = (k + 1) % order.length) {
    floored[order[k].i] += 1;
    leftover -= 1;
  }
  return floored.map((v) => sign * v);
}
