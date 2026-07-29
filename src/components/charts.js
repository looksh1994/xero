/**
 * charts.js — hand-rolled SVG charts.
 *
 * No charting library: Recharts and friends are React + build-step only, and
 * the shapes needed here (line, grouped bar, horizontal bar) are a few dozen
 * lines of SVG each. That is genuinely lighter than vendoring a library.
 *
 * ── ON THE PALETTE ──
 *
 * The app's macaron pastels are used for CHROME only — nav accents, chips, tag
 * dots. They are NOT usable as data-series colours, and that is measured, not
 * an opinion: run through the accessibility validator, the six pastels fail
 * every check, and the worst adjacent pair (peach vs butter) sits at ΔE 5.6
 * for NORMAL colour vision. Readers with no colour deficiency at all cannot
 * reliably tell those two series apart.
 *
 * SERIES_LIGHT / SERIES_DARK below are deeper steps of the same six hue
 * families — rose→magenta, mint→aqua, lavender→violet, butter→yellow,
 * peach→orange, sky→blue — so the charts still read as part of the same design
 * language while actually being distinguishable. Both sets pass all six checks
 * (lightness band, chroma floor, CVD separation, normal-vision floor, contrast)
 * in their respective modes.
 *
 * Three light-mode slots sit below 3:1 contrast against the surface, which
 * obliges relief: every chart here ships VISIBLE LABELS and a TABLE VIEW, so
 * identity is never carried by colour alone.
 */

import { html, useState } from '../ui/html.js';
import { formatAmount } from '../domain/money.js';
import { formatMonth } from '../utils/dates.js';

/** Categorical series colours, in fixed order. Never cycled, never generated. */
export const SERIES_LIGHT = ['#2a78d6', '#eb6834', '#1baf7a', '#eda100', '#e87ba4', '#4a3aa7'];
export const SERIES_DARK = ['#3987e5', '#d95926', '#199e70', '#c98500', '#d55181', '#9085e9'];

/**
 * Colour for series index `i`.
 * Beyond the palette length the series folds into a neutral "Other" rather
 * than inventing a hue — a generated 7th colour is not validated and will
 * collide with one of the six.
 * @param {number} i
 * @returns {string}
 */
export function seriesColor(i) {
  return i < SERIES_LIGHT.length ? SERIES_LIGHT[i] : '#9a93a2';
}

/** Ink tokens — text never wears the series colour. */
const INK = 'var(--ink)';
const INK_SOFT = 'var(--ink-soft)';
const INK_FAINT = 'var(--ink-faint)';
const GRID = 'var(--line)';

/* ================================================================== *
 * Shared pieces
 * ================================================================== */

/**
 * Legend. Always present for two or more series — identity must never be
 * carried by colour alone.
 * @param {{items: {label: string, color: string}[]}} props
 */
export function Legend({ items }) {
  if (!items || items.length < 2) return null;
  return html`
    <div class="flex" style="flex-wrap:wrap;gap:14px;margin-top:10px;justify-content:center">
      ${items.map((item) => html`
        <span key=${item.label} class="flex tiny" style="gap:6px;color:var(--ink-soft)">
          <span style=${{
            width: '10px', height: '10px', borderRadius: '3px',
            background: item.color, flex: 'none',
          }}></span>
          ${item.label}
        </span>
      `)}
    </div>
  `;
}

/**
 * The table view every chart offers.
 *
 * Not decoration: three of the light-mode series colours fall below 3:1
 * contrast, and the accessibility rule for that is relief — a reader who
 * cannot separate two marks must be able to read the numbers instead.
 * @param {{columns: string[], rows: (string|number)[][]}} props
 */
export function ChartTable({ columns, rows }) {
  return html`
    <table class="table" style="margin-top:10px">
      <thead>
        <tr>${columns.map((c, i) => html`
          <th key=${c} class=${i === 0 ? '' : 'num'}>${c}</th>
        `)}</tr>
      </thead>
      <tbody>
        ${rows.map((row, r) => html`
          <tr key=${r}>${row.map((cell, i) => html`
            <td key=${i} class=${i === 0 ? 'small' : 'num small'}>${cell}</td>
          `)}</tr>
        `)}
      </tbody>
    </table>
  `;
}

/**
 * Wraps a chart with its title and a show-as-table toggle.
 * @param {{title: string, subtitle?: string, children: any, table: any, empty?: boolean}} props
 */
export function ChartCard({ title, subtitle, children, table, empty, emptyText }) {
  const [showTable, setShowTable] = useState(false);
  return html`
    <div class="card">
      <div class="card__head">
        <div class="grow">
          <h2>${title}</h2>
          ${subtitle ? html`<div class="tiny muted" style="margin-top:1px">${subtitle}</div>` : null}
        </div>
        ${!empty && table ? html`
          <button class="btn btn--sm btn--ghost" onClick=${() => setShowTable(!showTable)}>
            ${showTable ? 'Show chart' : 'Show table'}
          </button>
        ` : null}
      </div>
      <div class="card__body">
        ${empty
          ? html`<p class="small muted" style="text-align:center;padding:28px 0">
              ${emptyText || 'Not enough data yet.'}
            </p>`
          : (showTable ? table : children)}
      </div>
    </div>
  `;
}

/** Y-axis tick values: a rounded step covering the range. */
function ticksFor(min, max, count = 4) {
  if (min === max) return [min];
  const rawStep = (max - min) / count;
  const magnitude = Math.pow(10, Math.floor(Math.log10(Math.abs(rawStep) || 1)));
  const step = Math.ceil(rawStep / magnitude) * magnitude;
  const start = Math.floor(min / step) * step;
  const out = [];
  for (let v = start; v <= max + step * 0.5; v += step) out.push(v);
  return out;
}

/** Compact axis label for money, e.g. "12.5k". */
function compact(minor, currency) {
  const major = minor / 100;
  const abs = Math.abs(major);
  if (abs >= 1000000) return `${(major / 1000000).toFixed(1)}m`;
  if (abs >= 1000) return `${Math.round(major / 1000)}k`;
  return formatAmount(minor, currency, { grouped: false }).replace(/\.00$/, '');
}

/* ================================================================== *
 * Line chart — change over time
 * ================================================================== */

/**
 * A single-series line chart with a crosshair tooltip.
 *
 * One series, so no legend box — the title names it. 2px stroke, 8px markers
 * on hover only, so a 30-point series does not become a field of dots.
 *
 * @param {{points: {label: string, value: number}[], currency: string,
 *          height?: number, color?: string}} props
 */
export function LineChart({ points, currency, height = 190, color = SERIES_LIGHT[0] }) {
  const [hover, setHover] = useState(null);

  const W = 640;
  const H = height;
  const PAD = { top: 12, right: 14, bottom: 26, left: 58 };
  const plotW = W - PAD.left - PAD.right;
  const plotH = H - PAD.top - PAD.bottom;

  const values = points.map((p) => p.value);
  const rawMin = Math.min(...values, 0);
  const rawMax = Math.max(...values, 0);
  const ticks = ticksFor(rawMin, rawMax);
  const min = Math.min(...ticks, rawMin);
  const max = Math.max(...ticks, rawMax);
  const span = max - min || 1;

  const x = (i) => PAD.left + (points.length === 1 ? plotW / 2 : (i / (points.length - 1)) * plotW);
  const y = (v) => PAD.top + plotH - ((v - min) / span) * plotH;

  const path = points.map((p, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(p.value).toFixed(1)}`).join(' ');
  const zeroY = y(0);

  return html`
    <div style="position:relative">
      <svg viewBox=${`0 0 ${W} ${H}`} style="width:100%;height:auto;display:block"
        onMouseLeave=${() => setHover(null)}>

        ${ticks.map((t) => html`
          <g key=${t}>
            <line x1=${PAD.left} y1=${y(t)} x2=${W - PAD.right} y2=${y(t)}
              stroke=${GRID} stroke-width="1" />
            <text x=${PAD.left - 8} y=${y(t) + 3.5} text-anchor="end"
              font-size="10" fill=${INK_FAINT}>${compact(t, currency)}</text>
          </g>
        `)}

        ${min < 0 && max > 0 ? html`
          <line x1=${PAD.left} y1=${zeroY} x2=${W - PAD.right} y2=${zeroY}
            stroke="var(--line-strong)" stroke-width="1" />
        ` : null}

        <path d=${path} fill="none" stroke=${color} stroke-width="2"
          stroke-linejoin="round" stroke-linecap="round" />

        ${hover !== null ? html`
          <${Fragmentish}>
            <line x1=${x(hover)} y1=${PAD.top} x2=${x(hover)} y2=${PAD.top + plotH}
              stroke="var(--line-strong)" stroke-width="1" stroke-dasharray="3 3" />
            <circle cx=${x(hover)} cy=${y(points[hover].value)} r="5"
              fill=${color} stroke="var(--surface)" stroke-width="2" />
          <//>
        ` : null}

        ${points.map((p, i) => html`
          <rect key=${i} x=${x(i) - plotW / (points.length * 2 || 1)} y=${PAD.top}
            width=${Math.max(8, plotW / (points.length || 1))} height=${plotH}
            fill="transparent" onMouseEnter=${() => setHover(i)} />
        `)}

        ${points.map((p, i) => (
          // Label every point when there is room, otherwise every other one,
          // so the axis never turns into overlapping text.
          i % Math.ceil(points.length / 8) === 0 ? html`
            <text key=${`l${i}`} x=${x(i)} y=${H - 8} text-anchor="middle"
              font-size="10" fill=${INK_FAINT}>${p.label}</text>
          ` : null
        ))}
      </svg>

      ${hover !== null ? html`
        <div style=${{
          position: 'absolute', left: `${(x(hover) / W) * 100}%`, top: '4px',
          transform: 'translateX(-50%)', pointerEvents: 'none',
          background: 'var(--surface)', border: '1px solid var(--line-strong)',
          borderRadius: '8px', padding: '5px 9px', boxShadow: 'var(--shadow)',
          whiteSpace: 'nowrap', fontSize: '12px',
        }}>
          <div style=${{ color: 'var(--ink-faint)', fontSize: '11px' }}>${points[hover].label}</div>
          <div style=${{ fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>
            ${formatAmount(points[hover].value, currency)}
          </div>
        </div>
      ` : null}
    </div>
  `;
}

/* ================================================================== *
 * Grouped bar chart — comparing two measures over time
 * ================================================================== */

/**
 * Grouped bars with a 2px surface gap between adjacent fills, per the mark
 * spec — touching fills read as one shape.
 *
 * @param {{groups: {label: string, values: number[]}[], seriesNames: string[],
 *          currency: string, height?: number}} props
 */
export function GroupedBarChart({ groups, seriesNames, currency, height = 200 }) {
  const [hover, setHover] = useState(null);

  const W = 640;
  const H = height;
  const PAD = { top: 12, right: 14, bottom: 26, left: 58 };
  const plotW = W - PAD.left - PAD.right;
  const plotH = H - PAD.top - PAD.bottom;

  const all = groups.flatMap((g) => g.values);
  const ticks = ticksFor(Math.min(...all, 0), Math.max(...all, 0));
  const min = Math.min(...ticks, 0);
  const max = Math.max(...ticks, ...all, 0);
  const span = max - min || 1;

  const y = (v) => PAD.top + plotH - ((v - min) / span) * plotH;
  const groupW = plotW / (groups.length || 1);
  const seriesCount = seriesNames.length;
  const GAP = 2; // surface gap between adjacent fills
  const barW = Math.max(4, (groupW * 0.68 - GAP * (seriesCount - 1)) / seriesCount);

  return html`
    <div style="position:relative">
      <svg viewBox=${`0 0 ${W} ${H}`} style="width:100%;height:auto;display:block"
        onMouseLeave=${() => setHover(null)}>

        ${ticks.map((t) => html`
          <g key=${t}>
            <line x1=${PAD.left} y1=${y(t)} x2=${W - PAD.right} y2=${y(t)}
              stroke=${GRID} stroke-width="1" />
            <text x=${PAD.left - 8} y=${y(t) + 3.5} text-anchor="end"
              font-size="10" fill=${INK_FAINT}>${compact(t, currency)}</text>
          </g>
        `)}

        ${groups.map((group, gi) => {
          const groupX = PAD.left + gi * groupW + (groupW - (barW * seriesCount + GAP * (seriesCount - 1))) / 2;
          return html`
            <g key=${group.label}
              onMouseEnter=${() => setHover(gi)}>
              <rect x=${PAD.left + gi * groupW} y=${PAD.top} width=${groupW} height=${plotH}
                fill=${hover === gi ? 'var(--surface-alt)' : 'transparent'} />
              ${group.values.map((value, si) => {
                const barX = groupX + si * (barW + GAP);
                const top = value >= 0 ? y(value) : y(0);
                const barH = Math.abs(y(value) - y(0));
                return html`
                  <rect key=${si} x=${barX} y=${top} width=${barW}
                    height=${Math.max(1, barH)} rx="4"
                    fill=${seriesColor(si)} />
                `;
              })}
            </g>
          `;
        })}

        ${groups.map((group, gi) => html`
          <text key=${`l${gi}`} x=${PAD.left + gi * groupW + groupW / 2} y=${H - 8}
            text-anchor="middle" font-size="10" fill=${INK_FAINT}>${group.label}</text>
        `)}
      </svg>

      ${hover !== null ? html`
        <div style=${{
          position: 'absolute',
          left: `${((PAD.left + hover * groupW + groupW / 2) / W) * 100}%`,
          top: '4px', transform: 'translateX(-50%)', pointerEvents: 'none',
          background: 'var(--surface)', border: '1px solid var(--line-strong)',
          borderRadius: '8px', padding: '6px 10px', boxShadow: 'var(--shadow)',
          whiteSpace: 'nowrap', fontSize: '12px', zIndex: 2,
        }}>
          <div style=${{ color: 'var(--ink-faint)', fontSize: '11px', marginBottom: '2px' }}>
            ${groups[hover].label}
          </div>
          ${groups[hover].values.map((v, si) => html`
            <div key=${si} class="flex" style="gap:6px;justify-content:space-between">
              <span class="flex" style="gap:5px">
                <span style=${{ width: '8px', height: '8px', borderRadius: '2px', background: seriesColor(si) }}></span>
                ${seriesNames[si]}
              </span>
              <span style=${{ fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>
                ${formatAmount(v, currency)}
              </span>
            </div>
          `)}
        </div>
      ` : null}
    </div>
  `;
}

/* ================================================================== *
 * Horizontal bar — ranked magnitude
 * ================================================================== */

/**
 * Ranked horizontal bars.
 *
 * Chosen over a pie deliberately: comparing magnitudes is what this data is
 * for, and people read bar LENGTH accurately while judging pie ANGLES badly.
 * A pie also needs a legend or leader lines for every slice, where a bar can
 * carry its own label inline.
 *
 * @param {{items: {label: string, value: number}[], currency: string}} props
 */
export function BarList({ items, currency }) {
  const max = Math.max(...items.map((i) => Math.abs(i.value)), 1);

  return html`
    <div class="stack--sm stack">
      ${items.map((item, i) => {
        const pct = (Math.abs(item.value) / max) * 100;
        return html`
          <div key=${item.label}>
            <div class="flex" style="justify-content:space-between;margin-bottom:3px">
              <span class="small flex" style="gap:7px;min-width:0">
                <span style=${{
                  width: '9px', height: '9px', borderRadius: '3px', flex: 'none',
                  background: seriesColor(i),
                }}></span>
                <span class="truncate">${item.label}</span>
              </span>
              <span class="num small strong" style="flex:none">
                ${formatAmount(item.value, currency)}
              </span>
            </div>
            <div style="height:7px;background:var(--surface-alt);border-radius:4px;overflow:hidden">
              <div style=${{
                width: `${pct}%`, height: '100%', borderRadius: '4px',
                background: seriesColor(i),
              }}></div>
            </div>
          </div>
        `;
      })}
    </div>
  `;
}

/* ================================================================== *
 * Stat tile
 * ================================================================== */

/**
 * A single headline figure. Sometimes the right answer is not a chart.
 * @param {{label: string, value: number, currency: string, hint?: string, tone?: string}} props
 */
export function StatTile({ label, value, currency, hint, accent }) {
  return html`
    <div class="card">
      <div class="card__body" style="padding:15px 17px">
        <div class="flex" style="gap:8px">
          ${accent ? html`<span style=${{
            width: '4px', height: '26px', borderRadius: '3px', background: accent, flex: 'none',
          }}></span>` : null}
          <div class="grow" style="min-width:0">
            <div class="tiny muted">${label}</div>
            <div style=${{
              fontSize: '20px', fontWeight: 600, marginTop: '1px',
              fontVariantNumeric: 'tabular-nums',
              color: value < 0 ? 'var(--negative)' : 'var(--ink)',
            }}>
              ${formatAmount(value, currency, { parensForNegative: true })}
            </div>
            ${hint ? html`<div class="tiny muted" style="margin-top:2px">${hint}</div>` : null}
          </div>
        </div>
      </div>
    </div>
  `;
}

function Fragmentish({ children }) { return children; }

export { formatMonth };
