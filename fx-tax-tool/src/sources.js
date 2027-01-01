/* Reads client files into raw sheets. Everything happens in the browser; nothing is uploaded. */
import * as XLSX from '@e965/xlsx';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import * as pdfWorker from 'pdfjs-dist/legacy/build/pdf.worker.mjs';
import { createWorker } from 'tesseract.js';
import { txt, cents, isoDate } from './util.js';
import { detectKind } from './ledger.js';

globalThis.pdfjsWorker = pdfWorker; // run the PDF parser without a separate worker file

export function parseCsv(text) {
  text = text.replace(/^\uFEFF/, '');
  const head = text.slice(0, 5000); const sep = ['\t', ';', ','].map((s) => [s, head.split(s).length]).sort((a, b) => b[1] - a[1])[0][0];
  const rows = [[]]; let cur = ''; let q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += ch; } else if (ch === '"' && cur === '') q = true;
    else if (ch === sep) { rows[rows.length - 1].push(cur); cur = ''; } else if (ch === '\n') { rows[rows.length - 1].push(cur.replace(/\r$/, '')); cur = ''; rows.push([]); } else cur += ch;
  }
  rows[rows.length - 1].push(cur); if (rows[rows.length - 1].join('') === '') rows.pop();
  return rows;
}

export function parseWorkbook(buf) {
  const wb = XLSX.read(buf, { type: 'array', cellNF: true, cellText: false });
  return wb.SheetNames.map((name) => {
    const ws = wb.Sheets[name]; const rows = [];
    if (ws['!ref']) {
      const rg = XLSX.utils.decode_range(ws['!ref']);
      for (let r = 0; r <= rg.e.r; r++) {
        const row = [];
        for (let c = 0; c <= Math.min(rg.e.c, 80); c++) {
          const cell = ws[XLSX.utils.encode_cell({ r, c })]; let v = cell ? cell.v : '';
          if (cell && cell.t === 'n' && cell.z && XLSX.SSF.is_date(cell.z)) { const d = XLSX.SSF.parse_date_code(cell.v); if (d && d.y > 1950) v = `${d.y}-${String(d.m).padStart(2, '0')}-${String(d.d).padStart(2, '0')}`; }
          if (cell && cell.t === 'e') v = cell.w || '#ERR';
          if (cell && cell.t === 'd' && v instanceof Date) v = v.toISOString().slice(0, 10);
          if (typeof v === 'boolean') v = String(v);
          row.push(v ?? '');
        }
        while (row.length && row[row.length - 1] === '') row.pop();
        rows.push(row);
      }
    }
    while (rows.length && !rows[rows.length - 1].length) rows.pop();
    return { sheet: name, rows, hidden: Boolean(wb.Workbook && wb.Workbook.Sheets && wb.Workbook.Sheets.find((s) => s.name === name)?.Hidden) };
  }).filter((s) => s.rows.length);
}

const HEAD = /^(date|debit|credit|amount|balance|description|memo|reference|ref\.?|source|type|account|particulars|name|num|split|currency|details|narration|journal|voucher|contact|no\.?|dr|cr)\b/i;
/**
 * Words with positions -> rows of cells. Cells are placed under the page's
 * column headings when it has them, which is what keeps debit and credit apart.
 */
export function layoutRows(words, state = {}) {
  const ws = words.filter((w) => txt(w.s)); if (!ws.length) return [];
  const h = ws.map((w) => w.h).sort((a, b) => a - b)[Math.floor(ws.length / 2)] || 8;
  ws.sort((a, b) => a.y - b.y || a.x0 - b.x0);
  const lines = [];
  for (const w of ws) { const l = lines[lines.length - 1]; if (l && Math.abs(l.y - w.y) < h * 0.55) { l.w.push(w); l.y = (l.y * (l.w.length - 1) + w.y) / l.w.length; } else lines.push({ y: w.y, w: [w] }); }
  const out = lines.map((l) => {
    l.w.sort((a, b) => a.x0 - b.x0); const cells = [];
    for (const w of l.w) {
      const p = cells[cells.length - 1]; const gap = p ? w.x0 - p.x1 : 0;
      const numSplit = p && cents(p.s) !== null && cents(w.s) !== null && gap > h * 0.3;
      const headSplit = p && HEAD.test(w.s) && HEAD.test(p.s) && gap > h * 0.45;
      if (p && gap < h * 0.9 && !numSplit && !headSplit) { p.s += (gap > h * 0.12 ? ' ' : '') + w.s; p.x1 = Math.max(p.x1, w.x1); p.conf = Math.min(p.conf, w.conf); } else cells.push({ ...w });
    }
    return cells;
  });
  const isHead = (cells) => cells.filter((c) => HEAD.test(txt(c.s))).length >= 3 && cells.some((c) => /debit|credit|amount|^dr$|^cr$/i.test(c.s));
  const rows = [];
  // Statements have no heading row: cluster the right edges of their numbers instead.
  const clusters = [];
  out.flat().filter((c) => cents(c.s) !== null && /\d/.test(c.s)).sort((a, b) => a.x1 - b.x1).forEach((c) => { const k = clusters[clusters.length - 1]; if (k && c.x1 - k.x < h * 2) { k.x = c.x1; k.n++; } else clusters.push({ x: c.x1, n: 1 }); });
  for (const cells of out) {
    if (isHead(cells)) { state.cols = cells.map((c) => ({ x0: c.x0, x1: c.x1, num: /debit|credit|amount|balance|^dr$|^cr$|rate/i.test(c.s) })); rows.push(cells.map(cell)); continue; }
    const row = [];
    if (state.cols) {
      const cols = state.cols;
      for (const c of cells) {
        const s = txt(c.s); const numeric = cents(s) !== null && !isoDate(s); let best = 0; let bd = Infinity;
        cols.forEach((k, i) => {
          let d = numeric && k.num ? Math.min(Math.abs(c.x1 - k.x1), Math.abs((c.x0 + c.x1 - k.x0 - k.x1) / 2)) : Math.abs(c.x0 - k.x0);
          if (!numeric && k.num) d += h * 8; if (numeric && !k.num && /[.,]\d{2}\)?$/.test(s)) d += h * 30;
          if (d < bd) { bd = d; best = i; }
        });
        const nc = cell(c);
        if (row[best] === undefined) row[best] = nc;
        else if (numeric && cents(row[best].v ?? row[best]) !== null) { let k = best + 1; while (row[k] !== undefined) k++; row[k] = nc; } else row[best] = merge(row[best], nc);
      }
    } else {
      for (const c of cells) {
        if (cents(c.s) !== null && clusters.length && cells.length > 1 && c !== cells[0]) { let i = clusters.findIndex((k) => c.x1 <= k.x + 0.01); if (i < 0) i = clusters.length - 1; row[i + 2] = cell(c); } else if (row[0] === undefined) row[0] = cell(c); else if (row[1] === undefined) row[1] = cell(c); else row[1] = merge(row[1], cell(c));
      }
    }
    for (let i = 0; i < row.length; i++) if (row[i] === undefined) row[i] = '';
    rows.push(row);
  }
  return rows;
  function cell(c) { return c.conf < 100 ? { v: txt(c.s), conf: c.conf } : txt(c.s); }
  function merge(a, b) { const av = a.v ?? a; const bv = b.v ?? b; const conf = Math.min(a.conf ?? 100, b.conf ?? 100); return conf < 100 ? { v: `${av} ${bv}`, conf } : `${av} ${bv}`; }
}

async function asset(id) {
  const bin = atob(document.getElementById(id).textContent.trim()); const u = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  return u;
}
const gunzip = async (u) => new Uint8Array(await new Response(new Blob([u]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
let ocrP = null;
function ocr() {
  return (ocrP ||= (async () => {
    // Engine and worker share one script: browsers refuse nested script loads from file://.
    // The language file is answered from memory because there is no server to fetch it from.
    const lang = document.getElementById('ocr-lang').textContent.trim();
    const serve = `{const b=atob("${lang}"),u=new Uint8Array(b.length);for(let i=0;i<b.length;i++)u[i]=b.charCodeAt(i);self.fetch=async()=>new Response(u);}\n`;
    const code = [serve, await gunzip(await asset('ocr-core')), '\n;', await gunzip(await asset('ocr-worker'))];
    const workerPath = URL.createObjectURL(new Blob(code, { type: 'text/javascript' }));
    const w = await new Promise((ok, fail) => {
      const stop = (e) => fail(new Error(`OCR could not start (${e?.message || e}). Try current Chrome or Edge.`)); const timer = setTimeout(() => stop('timed out'), 60000);
      createWorker('eng', 1, { workerPath, corePath: 'preloaded.js', langPath: 'memory', workerBlobURL: false, cacheMethod: 'none', errorHandler: stop }).then((x) => { clearTimeout(timer); ok(x); }, stop);
    });
    await w.setParameters({ tessedit_pageseg_mode: '6', preserve_interword_spaces: '1' });
    return w;
  })().catch((e) => { ocrP = null; throw e; }));
}
async function ocrWords(canvas) {
  const { data } = await (await ocr()).recognize(canvas, {}, { blocks: true, text: false });
  return (data.blocks || []).flatMap((b) => b.paragraphs).flatMap((p) => p.lines).flatMap((l) => l.words)
    .filter((w) => /[A-Za-z0-9\u00c0-\uffff]/.test(w.text))
    .map((w) => ({ s: w.text.replace(/^[|[\]_]+|[|[\]_]+$/g, ''), x0: w.bbox.x0, x1: w.bbox.x1, y: w.bbox.y1, h: w.bbox.y1 - w.bbox.y0, conf: Math.min(99, Math.round(w.confidence)) }));
}

const unpack = (rows, page) => { const conf = []; const plain = rows.map((row, r) => row.map((c, i) => { if (c && typeof c === 'object') { conf.push([r, i, c.conf]); return c.v; } return c; })); return { rows: plain, conf, page }; };

export async function readPdf(buf, progress = () => {}) {
  const doc = await pdfjs.getDocument({ data: new Uint8Array(buf), isEvalSupported: false, useSystemFonts: true }).promise;
  const pages = []; let state = {};
  for (let n = 1; n <= doc.numPages; n++) {
    progress(`page ${n} of ${doc.numPages}`);
    const page = await doc.getPage(n); const tc = await page.getTextContent(); const vp = page.getViewport({ scale: 1 });
    let words = tc.items.filter((i) => i.str && i.str.trim()).map((i) => { const [x, y] = vp.convertToViewportPoint(i.transform[4], i.transform[5]); return { s: i.str, x0: x, x1: x + i.width, y, h: i.height || 8, conf: 100 }; });
    const isOcr = words.reduce((t, w) => t + w.s.trim().length, 0) < 25;
    if (isOcr) {
      progress(`page ${n} of ${doc.numPages} (scanned, running OCR)`);
      const v = page.getViewport({ scale: 3 }); const cv = document.createElement('canvas'); cv.width = v.width; cv.height = v.height;
      await page.render({ canvasContext: cv.getContext('2d'), viewport: v }).promise; words = await ocrWords(cv);
    }
    const title = words.slice(0, 40).map((w) => w.s).join(' ');
    if (/balance sheet|financial position|profit (and|&|or) loss|income statement|trial balance/i.test(title)) state = {};
    const rows = layoutRows(words, state); if (rows.length) pages.push({ ...unpack(rows, n), ocr: isOcr });
  }
  return groupPages(pages);
}
/** Join consecutive pages of one report; start a new sheet when the report changes. */
function groupPages(pages) {
  const out = [];
  for (const p of pages) {
    const k = detectKind(p.rows); const prev = out[out.length - 1];
    if (prev && (k === prev.kind || k === 'OTHER')) {
      const off = prev.rows.length; prev.rows.push(...p.rows); prev.conf.push(...p.conf.map(([r, c, v]) => [r + off, c, v])); prev.pages.push(p.page); prev.ocr ||= p.ocr;
    } else out.push({ kind: k, rows: p.rows, conf: p.conf, pages: [p.page], ocr: p.ocr });
  }
  return out.map((o) => ({ sheet: `p${o.pages[0]}${o.pages.length > 1 ? `-${o.pages[o.pages.length - 1]}` : ''}`, rows: o.rows, ocr: o.ocr, conf: o.conf }));
}

export async function readFile(file, progress) {
  const ext = file.name.split('.').pop().toLowerCase(); const buf = await file.arrayBuffer();
  if (ext === 'json') return { session: JSON.parse(new TextDecoder().decode(buf)) };
  if (ext === 'pdf') return { sheets: await readPdf(buf, progress) };
  if (['png', 'jpg', 'jpeg', 'webp', 'bmp'].includes(ext)) {
    progress('running OCR'); const bmp = await createImageBitmap(file); const cv = document.createElement('canvas'); const k = Math.max(1, Math.min(3, 2400 / bmp.width)); cv.width = bmp.width * k; cv.height = bmp.height * k;
    cv.getContext('2d').drawImage(bmp, 0, 0, cv.width, cv.height); return { sheets: [{ sheet: 'image', ocr: true, ...unpack(layoutRows(await ocrWords(cv)), 1) }] };
  }
  if (['csv', 'tsv', 'txt'].includes(ext)) { let s; try { s = new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { s = new TextDecoder('windows-1252').decode(buf); } return { sheets: [{ sheet: 'data', rows: parseCsv(s) }] }; }
  if (['xlsx', 'xls', 'xlsm', 'xlsb', 'ods'].includes(ext)) return { sheets: parseWorkbook(buf) };
  throw new Error(`.${ext} files are not supported. Use Excel, CSV, PDF or an image.`);
}
