/* Small pure helpers. Amounts are integer cents everywhere inside the engine. */
export const txt = (v) => (v === null || v === undefined ? '' : String(v)).replace(/\s+/g, ' ').trim();
export const norm = (v) => txt(v).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/** Parse an accounting amount into cents. null when the cell is not an amount. */
export function cents(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? Math.round(Math.abs(v) * 100 + 1e-7) * (v < 0 ? -1 : 1) || 0 : null;
  let s = txt(v);
  if (!s) return null;
  if (/^[-–—]$/.test(s)) return 0;
  let neg = false;
  const sfx = /\s*(dr|cr)\.?$/i.exec(s);
  if (sfx) { neg = sfx[1].toLowerCase() === 'cr'; s = s.slice(0, sfx.index); }
  if (/^\(.*\)$/.test(s)) { neg = !neg; s = s.slice(1, -1); }
  s = s.replace(/^(s\$|us\$|sgd|usd|\$)/i, '').replace(/\s/g, '').replace(/^(s\$|\$)/i, '');
  if (/^[-–−]/.test(s)) { neg = !neg; s = s.slice(1); } else if (/[-–−]$/.test(s)) { neg = !neg; s = s.slice(0, -1); }
  s = s.replace(/^\$/, '');
  if (!/^(\d{1,3}(,\d{3})+|\d+)?(\.\d+)?$/.test(s) || !/\d/.test(s)) return null;
  const n = Math.round(Number(s.replace(/,/g, '')) * 100 + 1e-7);
  return neg ? -n || 0 : n;
}
/** True when a text cell can be written to Excel as a plain number without changing its meaning. */
export function plainNumber(v) {
  if (typeof v === 'number') return v;
  const s = txt(v);
  if (!/[\d]/.test(s) || /(dr|cr)\.?$/i.test(s) || /^0\d/.test(s)) return null;
  const c = cents(s);
  return c === null ? null : c / 100;
}
export const money = (c) => {
  const a = Math.abs(c); const s = `${Math.floor(a / 100).toString().replace(/\B(?=(\d{3})+$)/g, ',')}.${String(a % 100).padStart(2, '0')}`;
  return c < 0 ? `(${s})` : s;
};

const MON = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const mk = (y, m, d) => {
  y = Number(y); m = Number(m); d = Number(d);
  if (y < 100) y += y < 70 ? 2000 : 1900;
  if (!(m >= 1 && m <= 12 && d >= 1 && d <= new Date(Date.UTC(y, m, 0)).getUTCDate()) || y < 1970 || y > 2100) return '';
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
};
/** Strict date parse to YYYY-MM-DD; '' when the cell is not a date. order is 'DMY' or 'MDY'. */
export function isoDate(v, order = 'DMY') {
  const s = txt(v);
  let m;
  if ((m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T ].*)?$/.exec(s))) return mk(m[1], m[2], m[3]);
  if ((m = /^(\d{1,2})[-/. ](\d{1,2})[-/. ](\d{4}|\d{2})(?: \d{1,2}:.*)?$/.exec(s))) return order === 'MDY' ? mk(m[3], m[1], m[2]) : mk(m[3], m[2], m[1]);
  if ((m = /^(\d{1,2})[-/ ]?([a-z]{3})[a-z]*\.?[-/, ]*(\d{4}|\d{2})$/i.exec(s)) && MON[m[2].toLowerCase()]) return mk(m[3], MON[m[2].toLowerCase()], m[1]);
  if ((m = /^([a-z]{3})[a-z]*\.? (\d{1,2}),? (\d{4})$/i.exec(s)) && MON[m[1].toLowerCase()]) return mk(m[3], MON[m[1].toLowerCase()], m[2]);
  return '';
}
export const isMonthEnd = (iso) => { const [y, m, d] = iso.split('-').map(Number); return d === new Date(Date.UTC(y, m, 0)).getUTCDate(); };
export const colLetter = (i) => { let s = ''; for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s; return s; };
export const sum = (a, f = (x) => x) => a.reduce((t, x) => t + f(x), 0);
