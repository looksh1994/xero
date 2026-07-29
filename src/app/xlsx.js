/**
 * xlsx.js — a minimal, dependency-free .xlsx writer.
 *
 * An .xlsx file is a ZIP archive of XML parts. Writing one therefore needs a
 * ZIP writer, which is why most projects reach for SheetJS (~900 KB). But we
 * only ever WRITE, never compress-optimise, so the ZIP can use the STORE
 * method (no compression) — which removes the need for a DEFLATE
 * implementation and reduces the whole problem to: lay out some bytes, and
 * compute CRC-32.
 *
 * That is ~150 lines, versus a large vendored dependency, and it is why this
 * exists rather than a library.
 *
 * WHAT THIS BUYS OVER CSV, which is the honest question:
 *   - multiple sheets in one file (Accounts, Contacts, Transactions together);
 *   - real typed numbers, so Excel does not turn an account code like "007"
 *     into 7, or a long reference into scientific notation;
 *   - real dates, formatted as dates rather than as text.
 *
 * The last two are the actual motivation. CSV silently mangles accounting data
 * on the way into Excel, and there is no way to prevent it from the CSV side.
 */

/* ------------------------------------------------------------------ *
 * CRC-32
 * ------------------------------------------------------------------ */

let CRC_TABLE = null;

function crcTable() {
  if (CRC_TABLE) return CRC_TABLE;
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
    table[i] = c >>> 0;
  }
  CRC_TABLE = table;
  return table;
}

/** @param {Uint8Array} bytes @returns {number} */
function crc32(bytes) {
  const table = crcTable();
  let crc = 0xFFFFFFFF;
  for (let i = 0; i < bytes.length; i++) crc = table[(crc ^ bytes[i]) & 0xFF] ^ (crc >>> 8);
  return (crc ^ 0xFFFFFFFF) >>> 0;
}

/* ------------------------------------------------------------------ *
 * ZIP (STORE only)
 * ------------------------------------------------------------------ */

const encoder = new TextEncoder();

/**
 * Build a ZIP archive from named byte arrays.
 * @param {{name: string, data: Uint8Array}[]} files
 * @returns {Blob}
 */
function makeZip(files) {
  const chunks = [];
  const central = [];
  let offset = 0;

  // DOS timestamp. A fixed value keeps output byte-identical between runs,
  // which makes diffing two exports meaningful.
  const dosTime = 0;
  const dosDate = (2026 - 1980) << 9 | (1 << 5) | 1;

  for (const file of files) {
    const nameBytes = encoder.encode(file.name);
    const crc = crc32(file.data);
    const size = file.data.length;

    const local = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);  // local file header signature
    lv.setUint16(4, 20, true);          // version needed
    lv.setUint16(6, 0, true);           // flags
    lv.setUint16(8, 0, true);           // method 0 = STORE
    lv.setUint16(10, dosTime, true);
    lv.setUint16(12, dosDate, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, size, true);       // compressed size
    lv.setUint32(22, size, true);       // uncompressed size
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);          // extra field length
    local.set(nameBytes, 30);

    chunks.push(local, file.data);

    const dir = new Uint8Array(46 + nameBytes.length);
    const dv = new DataView(dir.buffer);
    dv.setUint32(0, 0x02014b50, true);  // central directory signature
    dv.setUint16(4, 20, true);          // version made by
    dv.setUint16(6, 20, true);          // version needed
    dv.setUint16(8, 0, true);
    dv.setUint16(10, 0, true);          // STORE
    dv.setUint16(12, dosTime, true);
    dv.setUint16(14, dosDate, true);
    dv.setUint32(16, crc, true);
    dv.setUint32(20, size, true);
    dv.setUint32(24, size, true);
    dv.setUint16(28, nameBytes.length, true);
    dv.setUint16(30, 0, true);
    dv.setUint16(32, 0, true);
    dv.setUint16(34, 0, true);
    dv.setUint16(36, 0, true);
    dv.setUint32(38, 0, true);
    dv.setUint32(42, offset, true);     // offset of local header
    dir.set(nameBytes, 46);
    central.push(dir);

    offset += local.length + size;
  }

  const centralSize = central.reduce((sum, c) => sum + c.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);    // end of central directory
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);

  return new Blob([...chunks, ...central, end], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
}

/* ------------------------------------------------------------------ *
 * XLSX parts
 * ------------------------------------------------------------------ */

/** Escape text for XML content. */
function xmlEscape(text) {
  return String(text)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&apos;')
    // Control characters are illegal in XML 1.0 and make Excel reject the
    // whole file rather than skip the cell.
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '');
}

/** Column index (0-based) to spreadsheet letters: 0 -> A, 26 -> AA. */
export function columnLetter(index) {
  let out = '';
  let n = index;
  while (n >= 0) {
    out = String.fromCharCode(65 + (n % 26)) + out;
    n = Math.floor(n / 26) - 1;
  }
  return out;
}

/**
 * A cell value with an explicit type.
 * @typedef {{v: string|number, t?: 'n'|'s'|'d', bold?: boolean}} Cell
 */

/**
 * Convert an ISO date to an Excel serial number.
 * Excel counts days from 1899-12-30 (not 1900-01-01) because it wrongly
 * believes 1900 was a leap year and the offset absorbs the bug.
 * @param {string} iso 'YYYY-MM-DD'
 * @returns {number|null}
 */
export function excelDate(iso) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''));
  if (!match) return null;
  const ms = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return Math.round((ms - Date.UTC(1899, 11, 30)) / 86400000);
}

/** Build one worksheet's XML. */
function sheetXml(rows) {
  const body = rows.map((row, r) => {
    const cells = row.map((cell, c) => {
      const ref = `${columnLetter(c)}${r + 1}`;
      if (cell === null || cell === undefined || cell === '') return '';

      const value = typeof cell === 'object' ? cell.v : cell;
      const type = typeof cell === 'object' && cell.t ? cell.t : (typeof cell === 'number' ? 'n' : 's');
      const styleIndex = typeof cell === 'object' && cell.bold ? 1 : (type === 'd' ? 2 : 0);
      const style = styleIndex ? ` s="${styleIndex}"` : '';

      if (type === 'n') {
        return Number.isFinite(Number(value))
          ? `<c r="${ref}"${style}><v>${Number(value)}</v></c>` : '';
      }
      if (type === 'd') {
        const serial = excelDate(value);
        return serial === null
          ? `<c r="${ref}" t="inlineStr"><is><t>${xmlEscape(value)}</t></is></c>`
          : `<c r="${ref}" s="2"><v>${serial}</v></c>`;
      }
      // Inline strings avoid maintaining a shared-strings table. Slightly
      // larger output, dramatically simpler and impossible to desynchronise.
      return `<c r="${ref}"${style} t="inlineStr"><is><t xml:space="preserve">${xmlEscape(value)}</t></is></c>`;
    }).join('');
    return `<row r="${r + 1}">${cells}</row>`;
  }).join('');

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<sheetData>${body}</sheetData></worksheet>`;
}

/**
 * Write a workbook.
 * @param {{name: string, rows: (Cell|string|number)[][]}[]} sheets
 * @returns {Blob}
 */
export function buildXlsx(sheets) {
  const files = [];
  const add = (name, text) => files.push({ name, data: encoder.encode(text) });

  add('[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
${sheets.map((s, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}
<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
</Types>`);

  add('_rels/.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`);

  add('xl/workbook.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"
 xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheets>${sheets.map((s, i) => `<sheet name="${xmlEscape(safeSheetName(s.name))}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets>
</workbook>`);

  add('xl/_rels/workbook.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
${sheets.map((s, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}
<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`);

  // Three styles: 0 default, 1 bold (headers), 2 date.
  add('xl/styles.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy\\-mm\\-dd"/></numFmts>
<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>
<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>
<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="3">
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>
<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`);

  sheets.forEach((sheet, i) => add(`xl/worksheets/sheet${i + 1}.xml`, sheetXml(sheet.rows)));

  return makeZip(files);
}

/**
 * Excel rejects sheet names over 31 characters or containing : \ / ? * [ ].
 * @param {string} name
 */
export function safeSheetName(name) {
  return String(name).replace(/[:\\/?*[\]]/g, '-').slice(0, 31) || 'Sheet';
}

/**
 * Build and download a workbook.
 * @param {string} filename without extension
 * @param {{name: string, rows: any[][]}[]} sheets
 */
export function downloadXlsx(filename, sheets) {
  const blob = buildXlsx(sheets);
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${filename}.xlsx`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

/** Header row helper — bold cells. @param {string[]} labels */
export function headerRow(labels) {
  return labels.map((label) => ({ v: label, t: 's', bold: true }));
}

/** A money cell as a real number, so Excel can sum it. @param {number} minor */
export function moneyCell(minor) {
  return { v: minor / 100, t: 'n' };
}

/** A date cell Excel formats as a date. @param {string} iso */
export function dateCell(iso) {
  return { v: iso, t: 'd' };
}
