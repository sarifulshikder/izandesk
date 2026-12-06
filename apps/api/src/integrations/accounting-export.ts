import { pool } from '../db';

/**
 * Accounting export: turn IzanDesk business documents into double-entry
 * vouchers and render them for Tally (XML), QuickBooks (IIF) or any other
 * system (flat CSV).
 *
 * Sources are optional and de-duplicated: journal entries generated from
 * payments/vouchers are skipped when those documents are exported too, so an
 * accountant importing the file does not post the same money twice.
 */

export type AccountingLine = { accountCode: string; accountName: string; debit: number; credit: number; memo?: string | null };
export type AccountingVoucher = {
  id: string;
  date: string;
  type: 'SALES' | 'RECEIPT' | 'PAYMENT' | 'JOURNAL';
  voucherNo: string;
  reference?: string | null;
  party?: string | null;
  narration?: string | null;
  currency: string;
  lines: AccountingLine[];
};

export type AccountRef = { code: string; name: string };
export type AccountMapping = {
  receivable: AccountRef; revenue: AccountRef; taxPayable: AccountRef; advance: AccountRef;
  cash: AccountRef; bank: AccountRef; mfs: AccountRef; suspense: AccountRef;
};

export type ExportOptions = {
  from?: string;
  to?: string;
  sources?: string[];        // invoices, payments, journals, vouchers
  dedupe?: boolean;
  currency?: string;
  mappingOverrides?: Record<string, string>;
};

const DEFAULT_MAPPING: AccountMapping = {
  receivable: { code: '1100', name: 'Accounts Receivable' },
  revenue: { code: '4000', name: 'Service Revenue' },
  taxPayable: { code: '2100', name: 'VAT Payable' },
  advance: { code: '2300', name: 'Customer Advance' },
  cash: { code: '1000', name: 'Cash' },
  bank: { code: '1010', name: 'Bank' },
  mfs: { code: '1020', name: 'bKash/MFS' },
  suspense: { code: '9999', name: 'Suspense' },
};

const round2 = (n: any) => +Number(n || 0).toFixed(2);
const ymd = (v: any): string => {
  if (!v) return '';
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  const m = String(v).match(/^\d{4}-\d{2}-\d{2}/);
  return m ? m[0] : String(v).slice(0, 10);
};

/** Resolve the ledger mapping from finance_accounts, honouring operator overrides. */
export async function resolveAccountMapping(overrides: Record<string, string> = {}): Promise<AccountMapping> {
  const accounts = (await pool.query('SELECT code, name, type FROM finance_accounts')).rows as any[];
  const byCode = new Map(accounts.filter((a) => a.code).map((a) => [String(a.code), a]));
  const byName = new Map(accounts.map((a) => [String(a.name).toLowerCase(), a]));
  const pick = (role: keyof AccountMapping, preferred: string[]): AccountRef => {
    const ov = overrides[role];
    if (ov) {
      const a = byCode.get(ov) || byName.get(String(ov).toLowerCase());
      return a ? { code: String(a.code || ov), name: a.name } : { code: ov, name: ov };
    }
    for (const code of preferred) if (byCode.has(code)) { const a = byCode.get(code)!; return { code: String(a.code), name: a.name }; }
    // Never fall back to an arbitrary account of the same type: an A/R line
    // must not silently become "Cash" just because no receivable account
    // exists yet. The virtual default is the correct ledger name to export.
    return DEFAULT_MAPPING[role];
  };
  return {
    receivable: pick('receivable', ['1100', '1200']),
    revenue: pick('revenue', ['4000']),
    taxPayable: pick('taxPayable', ['2100', '2200']),
    advance: pick('advance', ['2300', '2400']),
    cash: pick('cash', ['1000']),
    bank: pick('bank', ['1010']),
    mfs: pick('mfs', ['1020']),
    suspense: pick('suspense', ['9999']),
  };
}

function paymentAccount(mapping: AccountMapping, gateway?: string | null, method?: string | null): AccountRef {
  const s = `${gateway || ''} ${method || ''}`.toUpperCase();
  if (/BKASH|NAGAD|ROCKET|MFS|MOBILE|WALLET/.test(s)) return mapping.mfs;
  if (/BANK|CARD|STRIPE|PAYPAL|SSL|CHEQUE|TRANSFER/.test(s)) return mapping.bank;
  return mapping.cash;
}

/** Balance a voucher by pushing any rounding residual into the last credit line (or the first line). */
function balance(v: AccountingVoucher): AccountingVoucher {
  const debit = round2(v.lines.reduce((a, l) => a + Number(l.debit || 0), 0));
  const credit = round2(v.lines.reduce((a, l) => a + Number(l.credit || 0), 0));
  const diff = round2(debit - credit);
  if (diff !== 0 && v.lines.length) {
    const target = [...v.lines].reverse().find((l) => l.credit > 0) || v.lines[0];
    if (target.credit > 0) target.credit = round2(target.credit + diff);
    else target.debit = round2(target.debit - diff);
  }
  v.lines = v.lines.filter((l) => Number(l.debit) || Number(l.credit));
  return v;
}

export async function buildAccountingVouchers(opts: ExportOptions = {}): Promise<AccountingVoucher[]> {
  const sources = new Set((opts.sources && opts.sources.length ? opts.sources : ['invoices', 'payments', 'journals']).map((s) => s.toLowerCase()));
  const dedupe = opts.dedupe !== false;
  const from = opts.from || '1970-01-01';
  const to = opts.to || '2999-12-31';
  const currency = opts.currency || 'BDT';
  const m = await resolveAccountMapping(opts.mappingOverrides || {});
  const out: AccountingVoucher[] = [];

  if (sources.has('invoices')) {
    const rows = (await pool.query(
      `SELECT id, invoice_number, subscriber_name, client_code, username, issue_date, due_date, amount, discount, tax, total_amount, status
       FROM invoices WHERE COALESCE(issue_date, created_at::date) BETWEEN $1::date AND $2::date AND status <> 'CANCELLED'
       ORDER BY issue_date, invoice_number`, [from, to])).rows as any[];
    for (const inv of rows) {
      const amount = round2(inv.amount);
      const tax = round2(inv.tax);
      const credit = round2(inv.discount);
      const total = round2(inv.total_amount);
      const receivable = round2(total - credit);
      const lines: AccountingLine[] = [
        { accountCode: m.receivable.code, accountName: m.receivable.name, debit: receivable, credit: 0, memo: `Invoice ${inv.invoice_number}` },
      ];
      if (credit > 0) lines.push({ accountCode: m.advance.code, accountName: m.advance.name, debit: credit, credit: 0, memo: 'Advance credit applied' });
      lines.push({ accountCode: m.revenue.code, accountName: m.revenue.name, debit: 0, credit: amount, memo: inv.subscriber_name || inv.username || '' });
      if (tax > 0) lines.push({ accountCode: m.taxPayable.code, accountName: m.taxPayable.name, debit: 0, credit: tax, memo: 'VAT' });
      out.push(balance({ id: inv.id, date: ymd(inv.issue_date), type: 'SALES', voucherNo: inv.invoice_number, reference: inv.client_code || inv.username, party: inv.subscriber_name || inv.username, narration: `Sales invoice ${inv.invoice_number}${inv.status ? ` (${inv.status})` : ''}`, currency, lines }));
    }
  }

  if (sources.has('payments')) {
    const rows = (await pool.query(
      `SELECT p.id, p.payment_ref, p.amount, p.gateway, p.method, p.currency, p.verified_at, p.created_at, p.trx_id,
              s.full_name AS subscriber_name, s.client_code
       FROM payments p LEFT JOIN subscribers s ON s.id=p.subscriber_id
       WHERE p.status='COMPLETED' AND COALESCE(p.verified_at, p.created_at)::date BETWEEN $1::date AND $2::date
       ORDER BY COALESCE(p.verified_at, p.created_at), p.payment_ref`, [from, to])).rows as any[];
    for (const p of rows) {
      const amount = round2(p.amount);
      const acc = paymentAccount(m, p.gateway, p.method);
      out.push(balance({
        id: p.id, date: ymd(p.verified_at || p.created_at), type: 'RECEIPT', voucherNo: p.payment_ref || String(p.id).slice(0, 8),
        reference: p.trx_id || null, party: p.subscriber_name || null,
        narration: `Payment received via ${p.gateway || p.method || 'cash'}`, currency: p.currency || currency,
        lines: [
          { accountCode: acc.code, accountName: acc.name, debit: amount, credit: 0, memo: p.gateway || p.method || '' },
          { accountCode: m.receivable.code, accountName: m.receivable.name, debit: 0, credit: amount, memo: p.client_code || '' },
        ],
      }));
    }
  }

  if (sources.has('journals')) {
    const rows = (await pool.query(
      `SELECT e.id, e.entry_no, e.entry_date, e.description, e.source_type, e.source_id,
              l.debit, l.credit, l.memo, a.code, a.name
       FROM finance_journal_entries e JOIN finance_journal_lines l ON l.entry_id=e.id
       LEFT JOIN finance_accounts a ON a.id=l.account_id
       WHERE e.entry_date BETWEEN $1::date AND $2::date ORDER BY e.entry_date, e.entry_no, l.id`, [from, to])).rows as any[];
    const skipSource = (st: string | null) => {
      if (!dedupe) return false;
      const s = String(st || '').toUpperCase();
      if (sources.has('payments') && ['PAYMENT', 'PAYMENT_SYNC'].includes(s)) return true;
      if (sources.has('vouchers') && s === 'VOUCHER') return true;
      return false;
    };
    const byEntry = new Map<string, any[]>();
    for (const r of rows) { if (skipSource(r.source_type)) continue; const arr = byEntry.get(r.id) || []; arr.push(r); byEntry.set(r.id, arr); }
    for (const [id, lines] of byEntry) {
      const head = lines[0];
      out.push(balance({
        id, date: ymd(head.entry_date), type: 'JOURNAL', voucherNo: head.entry_no || String(id).slice(0, 8),
        reference: head.source_id || null, party: null, narration: head.description || null, currency,
        lines: lines.map((l) => ({
          accountCode: String(l.code || m.suspense.code), accountName: l.name || m.suspense.name,
          debit: round2(l.debit), credit: round2(l.credit), memo: l.memo || null,
        })),
      }));
    }
  }

  if (sources.has('vouchers')) {
    const rows = (await pool.query(
      `SELECT * FROM finance_vouchers WHERE date BETWEEN $1::date AND $2::date ORDER BY date, voucher_no`, [from, to])).rows as any[];
    for (const v of rows) {
      const amount = round2(v.amount);
      const acc = paymentAccount(m, null, v.method);
      const type = String(v.voucher_type || '').toUpperCase() === 'RECEIPT' ? 'RECEIPT' : String(v.voucher_type || '').toUpperCase() === 'PAYMENT' ? 'PAYMENT' : 'JOURNAL';
      let lines: AccountingLine[] = [];
      const rawLines = Array.isArray(v.lines) ? v.lines : [];
      for (const l of rawLines) {
        const code = String(l.account_code || l.code || '').trim();
        if (!code) continue;
        lines.push({ accountCode: code, accountName: l.account_name || l.name || code, debit: round2(l.debit), credit: round2(l.credit), memo: l.memo || null });
      }
      if (!lines.length) {
        lines = type === 'RECEIPT'
          ? [{ accountCode: acc.code, accountName: acc.name, debit: amount, credit: 0 }, { accountCode: m.receivable.code, accountName: m.receivable.name, debit: 0, credit: amount }]
          : type === 'PAYMENT'
            ? [{ accountCode: m.suspense.code, accountName: m.suspense.name, debit: amount, credit: 0 }, { accountCode: acc.code, accountName: acc.name, debit: 0, credit: amount }]
            : [{ accountCode: acc.code, accountName: acc.name, debit: amount, credit: 0 }, { accountCode: m.suspense.code, accountName: m.suspense.name, debit: 0, credit: amount }];
      }
      out.push(balance({ id: v.id, date: ymd(v.date), type, voucherNo: v.voucher_no || String(v.id).slice(0, 8), reference: v.party_id || null, party: null, narration: v.narration || null, currency, lines }));
    }
  }

  return out.sort((a, b) => (a.date + a.voucherNo).localeCompare(b.date + b.voucherNo));
}

export function summarizeVouchers(vouchers: AccountingVoucher[]) {
  const byType: Record<string, { count: number; amount: number }> = {};
  let debit = 0, credit = 0;
  const unbalanced: any[] = [];
  for (const v of vouchers) {
    const d = round2(v.lines.reduce((a, l) => a + Number(l.debit || 0), 0));
    const c = round2(v.lines.reduce((a, l) => a + Number(l.credit || 0), 0));
    debit = round2(debit + d); credit = round2(credit + c);
    const t = (byType[v.type] = byType[v.type] || { count: 0, amount: 0 });
    t.count++; t.amount = round2(t.amount + d);
    if (Math.abs(d - c) > 0.01) unbalanced.push({ voucherNo: v.voucherNo, debit: d, credit: c });
  }
  return { vouchers: vouchers.length, lines: vouchers.reduce((a, v) => a + v.lines.length, 0), debit_total: debit, credit_total: credit, balanced: unbalanced.length === 0, unbalanced, by_type: byType };
}

/* ------------------------------------------------------------------ */
/* Renderers                                                           */
/* ------------------------------------------------------------------ */

const csvEsc = (v: any) => {
  const s = v === null || v === undefined ? '' : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function renderCsv(vouchers: AccountingVoucher[]): string {
  const cols = ['Date', 'Voucher Type', 'Voucher No', 'Reference', 'Party', 'Description', 'Account Code', 'Account Name', 'Debit', 'Credit', 'Currency'];
  const rows: any[] = [];
  for (const v of vouchers) {
    for (const l of v.lines) {
      rows.push([v.date, v.type, v.voucherNo, v.reference || '', v.party || '', v.narration || '', l.accountCode, l.accountName, round2(l.debit) || '', round2(l.credit) || '', v.currency]);
    }
  }
  return [cols.join(','), ...rows.map((r) => r.map(csvEsc).join(','))].join('\r\n');
}

const xmlEsc = (v: any) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
const tallyDate = (d: string) => d.replace(/-/g, '');
const TALLY_TYPE: Record<string, string> = { SALES: 'Sales', RECEIPT: 'Receipt', PAYMENT: 'Payment', JOURNAL: 'Journal' };

export function renderTallyXml(vouchers: AccountingVoucher[], opts: { company?: string } = {}): string {
  const messages = vouchers.map((v) => {
    const lines = v.lines.map((l) => {
      const signed = round2(Number(l.debit || 0) - Number(l.credit || 0));
      return `      <ALLLEDGERENTRIES.LIST>
       <LEDGERNAME>${xmlEsc(l.accountName)}</LEDGERNAME>
       <ISDEEMEDPOSITIVE>${signed >= 0 ? 'Yes' : 'No'}</ISDEEMEDPOSITIVE>
       <AMOUNT>${signed.toFixed(2)}</AMOUNT>
      </ALLLEDGERENTRIES.LIST>`;
    }).join('\n');
    return `    <TALLYMESSAGE xmlns:UDF="TallyUDF">
     <VOUCHER VCHTYPE="${TALLY_TYPE[v.type] || 'Journal'}" ACTION="Create" OBJVIEW="Accounting Voucher View">
      <DATE>${tallyDate(v.date)}</DATE>
      <EFFECTIVEDATE>${tallyDate(v.date)}</EFFECTIVEDATE>
      <VOUCHERTYPENAME>${TALLY_TYPE[v.type] || 'Journal'}</VOUCHERTYPENAME>
      <VOUCHERNUMBER>${xmlEsc(v.voucherNo)}</VOUCHERNUMBER>
      ${v.reference ? `<REFERENCE>${xmlEsc(v.reference)}</REFERENCE>` : ''}
      ${v.party ? `<PARTYLEDGERNAME>${xmlEsc(v.party)}</PARTYLEDGERNAME>` : ''}
      ${v.narration ? `<NARRATION>${xmlEsc(v.narration)}</NARRATION>` : ''}
      <PERSISTEDVIEW>Accounting Voucher View</PERSISTEDVIEW>
${lines}
     </VOUCHER>
    </TALLYMESSAGE>`;
  }).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<ENVELOPE>
 <HEADER>
  <TALLYREQUEST>Import Data</TALLYREQUEST>
 </HEADER>
 <BODY>
  <IMPORTDATA>
   <REQUESTDESC>
    <REPORTNAME>Vouchers</REPORTNAME>
    <STATICVARIABLES>
     <SVCURRENTCOMPANY>${xmlEsc(opts.company || '')}</SVCURRENTCOMPANY>
    </STATICVARIABLES>
   </REQUESTDESC>
   <REQUESTDATA>
${messages}
   </REQUESTDATA>
  </IMPORTDATA>
 </BODY>
</ENVELOPE>`;
}

const iifDate = (d: string) => d.replace(/-/g, '');
const IIF_TYPE: Record<string, string> = { SALES: 'INVOICE', RECEIPT: 'RECEIVEC', PAYMENT: 'PAYMENT', JOURNAL: 'GENERAL JOURNAL' };

/** Order lines so the "primary" account is on the TRNS row (A/R for sales, cash/bank for receipts). */
function orderLinesForIif(v: AccountingVoucher): AccountingLine[] {
  const lines = [...v.lines];
  const score = (l: AccountingLine) => {
    if (v.type === 'SALES') return /receivable/i.test(l.accountName) ? -1 : (l.debit > 0 ? 0 : 1);
    return l.debit > 0 ? 0 : 1; // receipts/payments: debit (cash/bank) first
  };
  return lines.map((l, i) => ({ l, i, s: score(l) })).sort((a, b) => a.s - b.s || a.i - b.i).map((x) => x.l);
}

export function renderQuickBooksIif(vouchers: AccountingVoucher[]): string {
  const out: string[] = [];
  out.push('!HDR\tPROD\tVER\tREL\tIIF\tEDT\tTM\tAPPID\tAPPVER');
  out.push('!HDR\tQuickBooks\t7\t0\t1\t20261206\t120000\tIzanDesk\t1.0');
  out.push('!TRNS\tTRNSID\tTRNSTYPE\tDATE\tACCNT\tNAME\tCLASS\tAMOUNT\tDOCNUM\tMEMO\tCLEAR\tTOPRINT');
  out.push('!SPL\tSPLID\tTRNSTYPE\tDATE\tACCNT\tNAME\tCLASS\tAMOUNT\tDOCNUM\tMEMO\tCLEAR');
  out.push('!ENDTRNS');
  let seq = 0;
  for (const v of vouchers) {
    const lines = orderLinesForIif(v);
    if (!lines.length) continue;
    const [first, ...rest] = lines;
    const trnsAmt = round2(Number(first.debit || 0) - Number(first.credit || 0));
    const trnsType = IIF_TYPE[v.type] || 'GENERAL JOURNAL';
    out.push(['TRNS', ++seq, trnsType, iifDate(v.date), first.accountName, v.party || '', '', trnsAmt.toFixed(2), v.voucherNo, v.narration || '', 'Y', 'N'].join('\t'));
    for (const l of rest) {
      const amt = round2(Number(l.debit || 0) - Number(l.credit || 0));
      out.push(['SPL', ++seq, trnsType, iifDate(v.date), l.accountName, '', '', amt.toFixed(2), v.voucherNo, l.memo || '', 'Y'].join('\t'));
    }
    out.push('ENDTRNS');
  }
  return out.join('\r\n');
}
