'use strict';
/* Accounting export renderers: balanced voucher summaries, CSV/Tally/IIF output.
 * Run: node tests/accounting-export.test.cjs (requires: pnpm --filter api build first) */
const acc = require('../dist/integrations/accounting-export.js');

let pass = 0, fail = 0;
function check(name, cond) { if (cond) { pass++; } else { fail++; console.log('FAIL:', name); } }

const sales = {
  id: 'v1', date: '2026-12-06', type: 'SALES', voucherNo: 'INV-0001', reference: 'IZN-00001', party: 'A, B', narration: 'Sales <test> & more', currency: 'BDT',
  lines: [
    { accountCode: '1100', accountName: 'Accounts Receivable', debit: 500, credit: 0 },
    { accountCode: '4000', accountName: 'Service Revenue', debit: 0, credit: 450 },
    { accountCode: '2100', accountName: 'VAT Payable', debit: 0, credit: 50 },
  ],
};
const receipt = {
  id: 'v2', date: '2026-12-06', type: 'RECEIPT', voucherNo: 'PAY-1', party: 'A', currency: 'BDT',
  lines: [
    { accountCode: '1020', accountName: 'bKash/MFS', debit: 500, credit: 0 },
    { accountCode: '1100', accountName: 'Accounts Receivable', debit: 0, credit: 500 },
  ],
};

const sum = acc.summarizeVouchers([sales, receipt]);
check('summary counts', sum.vouchers === 2 && sum.lines === 5);
check('summary totals', sum.debit_total === 1000 && sum.credit_total === 1000);
check('summary balanced', sum.balanced === true && sum.unbalanced.length === 0);
check('summary by type', sum.by_type.SALES.count === 1 && sum.by_type.SALES.amount === 500);

const bad = { ...sales, id: 'v3', lines: [{ accountCode: '1100', accountName: 'AR', debit: 100, credit: 0 }, { accountCode: '4000', accountName: 'Rev', debit: 0, credit: 90 }] };
check('summary detects unbalanced', acc.summarizeVouchers([bad]).balanced === false);

const csv = acc.renderCsv([sales]);
const csvLines = csv.split('\r\n');
check('csv header', csvLines[0].startsWith('Date,Voucher Type,Voucher No'));
check('csv one row per line', csvLines.length === 4);
check('csv quotes commas', csv.includes('"A, B"'));
check('csv escapes quotes', acc.renderCsv([{ ...sales, party: 'He said "hi"' }]).includes('"He said ""hi"""'));

const xml = acc.renderTallyXml([sales], { company: 'Royalnet & Co' });
check('tally xml envelope', xml.startsWith('<?xml') && xml.includes('<ENVELOPE>') && xml.includes('</ENVELOPE>'));
check('tally date', xml.includes('<DATE>20261206</DATE>'));
check('tally voucher type', xml.includes('VCHTYPE="Sales"'));
check('tally company escaped', xml.includes('Royalnet &amp; Co'));
check('tally debit positive', xml.includes('<ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE>\n       <AMOUNT>500.00</AMOUNT>'));
check('tally credit negative', xml.includes('<ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE>\n       <AMOUNT>-450.00</AMOUNT>'));
check('tally narration escaped', xml.includes('Sales &lt;test&gt; &amp; more'));

const iif = acc.renderQuickBooksIif([sales]);
const iifLines = iif.split('\r\n');
check('iif headers', iifLines.some(l => l.startsWith('!TRNS\t')) && iifLines.some(l => l.startsWith('!SPL\t')) && iifLines.includes('!ENDTRNS'));
const trns = iifLines.find(l => l.startsWith('TRNS\t'));
const spls = iifLines.filter(l => l.startsWith('SPL\t'));
check('iif trns is receivable first', trns && trns.includes('INVOICE') && trns.includes('Accounts Receivable') && trns.endsWith('500.00\tINV-0001\tSales <test> & more\tY\tN'));
check('iif spl count', spls.length === 2);
const splSum = spls.reduce((a, l) => a + Number(l.split('\t')[7] || 0), 0);
check('iif spl balances trns', Math.abs(splSum + 500) < 0.001);
check('iif ends', iifLines[iifLines.length - 1] === 'ENDTRNS');

console.log(`accounting export: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
