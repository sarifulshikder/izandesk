/**
 * Spreadsheet parsing/writing via ExcelJS.
 *
 * Replaces the `xlsx` (SheetJS npm) package, whose published builds carry
 * unpatched HIGH advisories (prototype pollution + ReDoS) with no patched
 * npm release. ExcelJS reads modern .xlsx (zip) and CSV; legacy binary .xls
 * is rejected with a clear error instead of being parsed by a second engine.
 */
import ExcelJS = require('exceljs');

function cellVal(v: any): any {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) return v;
  if (typeof v === 'object') {
    if (Array.isArray(v.richText)) return v.richText.map((t: any) => String(t?.text ?? '')).join('');
    if ('result' in v) return cellVal(v.result);
    if (typeof v.text === 'string') return v.text;
    return '';
  }
  return v;
}

/** Minimal RFC-4180-ish CSV parser (quoted fields, escaped quotes, CRLF). */
export function parseCsvText(text: string): any[][] {
  const src = String(text).replace(/^\uFEFF/, '');
  const rows: any[][] = [];
  let row: any[] = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') { field += '"'; i++; } else inQuotes = false;
      } else field += ch;
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field); field = '';
    } else if (ch === '\n') {
      row.push(field); field = '';
      rows.push(row); row = [];
    } else if (ch !== '\r') {
      field += ch;
    }
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((c) => String(c).trim() !== ''));
}

function aoaToObjects(aoa: any[][]): { rows: any[]; headers: string[] } {
  if (!aoa.length) return { rows: [], headers: [] };
  const seen = new Map<string, number>();
  const headers = aoa[0].map((h: any, i: number) => {
    let name = String(cellVal(h) ?? '').trim() || `Column${i + 1}`;
    const n = (seen.get(name) || 0) + 1;
    seen.set(name, n);
    if (n > 1) name = `${name}_${n}`;
    return name;
  });
  const rows = aoa.slice(1)
    .filter((r) => r.some((c) => cellVal(c) !== ''))
    .map((r) => {
      const obj: Record<string, any> = {};
      headers.forEach((h, i) => { obj[h] = cellVal(r[i]); });
      return obj;
    });
  return { rows, headers };
}

export async function parseWorkbookRows(buffer: Buffer): Promise<{ rows: any[]; headers: string[] }> {
  const head = buffer.subarray(0, 4).toString('latin1');
  const isZip = head.startsWith('PK');
  const isOle = head.charCodeAt(0) === 0xd0 && head.charCodeAt(1) === 0xcf;
  if (isOle) {
    throw new Error('Legacy .xls files are no longer supported for security reasons — re-save as .xlsx or export CSV.');
  }
  if (!isZip) {
    // CSV/text (decode UTF-8 first so Bangla names survive; SheetJS mangled them).
    return aoaToObjects(parseCsvText(buffer.toString('utf8')));
  }
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer as any);
  const sheet = wb.worksheets[0];
  if (!sheet) return { rows: [], headers: [] };
  const aoa: any[][] = [];
  sheet.eachRow({ includeEmpty: false }, (row: any) => {
    aoa.push(row.values.slice(1).map((v: any) => cellVal(v)));
  });
  return aoaToObjects(aoa);
}

/** Excel serial date (days since 1899-12-30) -> YYYY-MM-DD, or null. */
export function excelSerialToYmd(v: number): string | null {
  const d = new Date(Date.UTC(1899, 11, 30) + Math.floor(Number(v)) * 86400000);
  if (!Number.isFinite(d.getTime())) return null;
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}

export async function writeWorkbookBuffer(aoa: any[][], sheetName: string): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(sheetName || 'Sheet1');
  for (const row of aoa) ws.addRow(row.map((c) => (c === null || c === undefined ? '' : c)));
  const buf = await wb.xlsx.writeBuffer();
  return Buffer.from(buf as any);
}
