import { purgeDisposableSubscriber } from './helpers/disposable';
import { expect, test, type APIRequestContext } from '@playwright/test';

/**
 * Opt-in mutation checks for money and lifecycle paths. These deliberately
 * change database state, so they only run with E2E_MUTATIONS=1 against a
 * disposable stack. Throwaway subscriber fixtures are cleaned up directly;
 * the seeded reseller top-up is approved on the disposable stack by design.
 */

const admin = {
  email: process.env.E2E_ADMIN_EMAIL || 'admin@izandesk.com',
  password: process.env.E2E_ADMIN_PASSWORD || 'admin123',
};
const billing = {
  email: process.env.E2E_BILLING_EMAIL || 'billing@izandesk.com',
  password: process.env.E2E_BILLING_PASSWORD || 'billing123',
};
const noc = {
  email: process.env.E2E_NOC_EMAIL || 'noc@izandesk.com',
  password: process.env.E2E_NOC_PASSWORD || 'noc123',
};
const reseller = {
  email: process.env.E2E_RESELLER_EMAIL || 'reseller@cybernet.bd',
  password: process.env.E2E_RESELLER_PASSWORD || 'reseller123',
};

const tokenCache = new Map<string, string>();

async function loginToken(request: APIRequestContext, creds: { email: string; password: string }) {
  const key = `${creds.email}\u0000${creds.password}`;
  const cached = tokenCache.get(key);
  if (cached) return cached;
  const res = await request.post('/api/auth/login', { data: creds });
  expect(res.ok(), `login failed for ${creds.email}: ${res.status()}`).toBeTruthy();
  const body = await res.json();
  expect(body.token).toBeTruthy();
  tokenCache.set(key, body.token);
  return body.token as string;
}

async function authHeaders(request: APIRequestContext, creds: { email: string; password: string }) {
  return { Authorization: `Bearer ${await loginToken(request, creds)}` };
}

test.describe('money and subscriber lifecycle mutations (opt-in)', () => {
  test.skip(!process.env.E2E_MUTATIONS, 'set E2E_MUTATIONS=1 to run data-mutating checks');

  test('invoice adjustments, waivers and recorded payments are bounded and idempotent', async ({ request }) => {
    const adminHeaders = await authHeaders(request, admin);
    const nocHeaders = await authHeaders(request, noc);
    const code = `SC-E2E-${Date.now().toString().slice(-6)}inv`;
    let subscriberId = '';

    try {
      const created = await request.post('/api/subscribers', {
        headers: adminHeaders,
        data: { full_name: 'Invoice Mutation Fixture', client_code: code, username: code, password: 'Mutation@123' },
      });
      expect(created.ok(), `create subscriber: ${(await created.text()).slice(0, 200)}`).toBeTruthy();
      subscriberId = (await created.json()).id;

      const activated = await request.put(`/api/subscribers/${subscriberId}`, {
        headers: adminHeaders,
        data: { status: 'ACTIVE', monthly_bill: 500 },
      });
      expect(activated.ok(), `activate fixture: ${(await activated.text()).slice(0, 200)}`).toBeTruthy();

      const generated = await request.post('/api/billing/invoices/generate', {
        headers: adminHeaders,
        data: { subscriber_id: subscriberId, force: true },
      });
      expect(generated.ok(), `generate invoice: ${(await generated.text()).slice(0, 200)}`).toBeTruthy();
      const generatedBody = await generated.json();
      const invoiceId = generatedBody.invoice?.id;
      expect(invoiceId).toBeTruthy();
      expect(Number(generatedBody.invoice.due_amount)).toBe(500);

      const invoice = async () => {
        const res = await request.get(`/api/billing/invoices/${invoiceId}`, { headers: adminHeaders });
        expect(res.ok()).toBeTruthy();
        return (await res.json()).invoice;
      };

      // Read-only NOC engineers and resellers cannot move invoice balances.
      const resellerHeaders = await authHeaders(request, reseller);
      for (const headers of [nocHeaders, resellerHeaders]) {
        expect((await request.post(`/api/billing/invoices/${invoiceId}/adjust`, {
          headers, data: { amount: 10, reason: 'unauthorized' },
        })).status()).toBe(403);
        expect((await request.post(`/api/billing/invoices/${invoiceId}/waive`, {
          headers, data: { amount: 10, reason: 'unauthorized' },
        })).status()).toBe(403);
      }
      expect((await request.post(`/api/billing/invoices/${invoiceId}/adjust`, {
        headers: adminHeaders, data: { amount: 0, reason: 'invalid' },
      })).status()).toBe(400);

      const adjusted = await request.post(`/api/billing/invoices/${invoiceId}/adjust`, {
        headers: adminHeaders, data: { amount: 50, reason: 'E2E adjustment' },
      });
      expect(adjusted.ok()).toBeTruthy();
      const adjustedBody = await adjusted.json();
      expect(Number(adjustedBody.adjustment.previous_due)).toBe(500);
      expect(Number(adjustedBody.adjustment.new_due)).toBe(450);
      expect(Number((await invoice()).due_amount)).toBe(450);

      const trx = `E2E-PAY-${Date.now()}`;
      const paymentRequest = {
        identifier: code,
        amount: 100,
        gateway: 'E2E_MUTATION',
        method: 'E2E',
        trx_id: trx,
      };
      const firstPayment = await request.post('/api/billing/payments/record', {
        headers: adminHeaders, data: paymentRequest,
      });
      expect(firstPayment.ok(), `record payment: ${(await firstPayment.text()).slice(0, 200)}`).toBeTruthy();
      const firstBody = await firstPayment.json();
      expect(firstBody.duplicate).toBe(false);
      expect(firstBody.data?.payment?.id).toBeTruthy();
      const afterPayment = await invoice();
      expect(Number(afterPayment.due_amount)).toBe(350);
      expect(afterPayment.status).toBe('PARTIAL');

      // Replaying the same gateway transaction id must return the original
      // payment and leave both the invoice and ledger untouched.
      const duplicate = await request.post('/api/billing/payments/record', {
        headers: adminHeaders, data: paymentRequest,
      });
      expect(duplicate.ok()).toBeTruthy();
      const duplicateBody = await duplicate.json();
      expect(duplicateBody.duplicate).toBe(true);
      expect(duplicateBody.data.payment.id).toBe(firstBody.data.payment.id);
      expect(Number((await invoice()).due_amount)).toBe(350);
      const paymentsRes = await request.get(`/api/billing/payments?subscriber_id=${subscriberId}`, { headers: adminHeaders });
      expect(paymentsRes.ok()).toBeTruthy();
      const payments = ((await paymentsRes.json()).data || []).filter((p: any) => p.trx_id === trx);
      expect(payments).toHaveLength(1);

      // An adjustment cannot push an invoice below zero.
      const excessAdjust = await request.post(`/api/billing/invoices/${invoiceId}/adjust`, {
        headers: adminHeaders, data: { amount: 9999, reason: 'too much' },
      });
      expect(excessAdjust.ok()).toBe(false);
      expect(Number((await invoice()).due_amount)).toBe(350);

      const waived = await request.post(`/api/billing/invoices/${invoiceId}/waive`, {
        headers: adminHeaders, data: { amount: 350, reason: 'E2E waiver' },
      });
      expect(waived.ok()).toBeTruthy();
      const waivedBody = await waived.json();
      expect(Number(waivedBody.adjustment.new_due)).toBe(0);
      const waivedInvoice = await invoice();
      expect(Number(waivedInvoice.due_amount)).toBe(0);
      expect(waivedInvoice.status).toBe('PAID');

      // Paying after a waiver must not recreate the waived due balance; the
      // unallocated tender becomes advance credit, once even if replayed.
      const creditTrx = `E2E-CREDIT-${Date.now()}`;
      const afterWaiverPayment = await request.post('/api/billing/payments/record', {
        headers: adminHeaders,
        data: { identifier: code, amount: 25, gateway: 'E2E_MUTATION', method: 'E2E', trx_id: creditTrx },
      });
      expect(afterWaiverPayment.ok()).toBeTruthy();
      const afterWaiverBody = await afterWaiverPayment.json();
      expect(afterWaiverBody.duplicate).toBe(false);
      expect(Number(afterWaiverBody.data.due_left)).toBe(0);
      expect(Number((await invoice()).due_amount)).toBe(0);

      const subRes = await request.get(`/api/subscribers/${subscriberId}`, { headers: adminHeaders });
      expect(subRes.ok()).toBeTruthy();
      expect(Number((await subRes.json()).excess_amount)).toBe(25);

      const repeatedCredit = await request.post('/api/billing/payments/record', {
        headers: adminHeaders,
        data: { identifier: code, amount: 25, gateway: 'E2E_MUTATION', method: 'E2E', trx_id: creditTrx },
      });
      expect(repeatedCredit.ok()).toBeTruthy();
      expect((await repeatedCredit.json()).duplicate).toBe(true);
      const subAfterReplay = await request.get(`/api/subscribers/${subscriberId}`, { headers: adminHeaders });
      expect(subAfterReplay.ok()).toBeTruthy();
      expect(Number((await subAfterReplay.json()).excess_amount)).toBe(25);
    } finally {
      if (subscriberId) {
        // Invoices/payments block the API hard-delete path; purge the fixture
        // directly, exactly like the other disposable billing tests.
        purgeDisposableSubscriber(code);
      }
    }
  });

  test('reseller wallet top-up approval is bound to the reseller and credits once', async ({ request }) => {
    const adminHeaders = await authHeaders(request, admin);
    const nocHeaders = await authHeaders(request, noc);
    const resellerHeaders = await authHeaders(request, reseller);

    const resellers = ((await (await request.get('/api/resellers', { headers: adminHeaders })).json()).data || []);
    const partner = resellers.find((r: any) => r.email === reseller.email) || resellers[0];
    const other = resellers.find((r: any) => r.id !== partner?.id);
    test.skip(!partner || !other, 'need two resellers for top-up binding test');

    const wallet = async () => {
      const res = await request.get(`/api/resellers/${partner.id}/wallet`, { headers: adminHeaders });
      expect(res.ok()).toBeTruthy();
      return (await res.json()).data;
    };
    const before = Number((await wallet()).balance);

    const submitted = await request.post(`/api/resellers/${partner.id}/wallet/topups`, {
      headers: resellerHeaders,
      data: { amount: 25, gateway: 'BKASH', trx_id: `E2E-TOPUP-${Date.now()}`, terms_accepted: true },
    });
    expect(submitted.ok(), `submit top-up: ${(await submitted.text()).slice(0, 200)}`).toBeTruthy();
    const topupId = (await submitted.json()).data.id;
    expect(topupId).toBeTruthy();

    try {
      // Approving through another reseller's URL must not find the request.
      expect((await request.post(`/api/resellers/${other.id}/wallet/topups/${topupId}/approve`, {
        headers: adminHeaders,
      })).status()).toBe(404);
      expect(Number((await wallet()).balance)).toBe(before);

      // NOC cannot approve money movement.
      expect((await request.post(`/api/resellers/${partner.id}/wallet/topups/${topupId}/approve`, {
        headers: nocHeaders,
      })).status()).toBe(403);
      expect(Number((await wallet()).balance)).toBe(before);

      const approved = await request.post(`/api/resellers/${partner.id}/wallet/topups/${topupId}/approve`, {
        headers: adminHeaders,
      });
      expect(approved.ok(), `approve top-up: ${(await approved.text()).slice(0, 200)}`).toBeTruthy();
      const after = await wallet();
      expect(Number(after.balance)).toBe(before + 25);
      const topupLedger = (after.transactions || []).filter((tx: any) =>
        String(tx.reference_type) === 'TOPUP' && String(tx.reference_id) === String(topupId));
      expect(topupLedger).toHaveLength(1);
      expect(Number(topupLedger[0].amount)).toBe(25);

      // A second approval must not double-credit the wallet.
      const again = await request.post(`/api/resellers/${partner.id}/wallet/topups/${topupId}/approve`, {
        headers: adminHeaders,
      });
      expect(again.status()).toBe(400);
      const afterReplay = await wallet();
      expect(Number(afterReplay.balance)).toBe(before + 25);
      expect((afterReplay.transactions || []).filter((tx: any) =>
        String(tx.reference_type) === 'TOPUP' && String(tx.reference_id) === String(topupId))).toHaveLength(1);
    } finally {
      // If an assertion failed before approval, reject so no pending request
      // is left on the disposable stack.
      await request.post(`/api/resellers/${partner.id}/wallet/topups/${topupId}/reject`, {
        headers: adminHeaders, data: { reason: 'E2E cleanup' },
      }).catch(() => {});
    }
  });

  test('subscriber mark-left, undo-left, trash/restore and RBAC guards', async ({ request }) => {
    const adminHeaders = await authHeaders(request, admin);
    const billingHeaders = await authHeaders(request, billing);
    const nocHeaders = await authHeaders(request, noc);
    const resellerHeaders = await authHeaders(request, reseller);
    const code = `SC-E2E-${Date.now().toString().slice(-6)}life`;
    let subscriberId = '';
    let permanentlyDeleted = false;

    const trashAndDelete = async () => {
      if (!subscriberId || permanentlyDeleted) return;
      const trashed = await request.delete(`/api/subscribers/${subscriberId}`, { headers: adminHeaders });
      if (!trashed.ok()) {
        const list = await request.get(`/api/subscribers?trash=1&limit=100&q=${encodeURIComponent(code)}`, { headers: adminHeaders });
        if (list.ok()) {
          const row = ((await list.json()).data || []).find((s: any) => String(s.id) === String(subscriberId));
          if (!row) return;
        }
      }
      const hard = await request.delete(`/api/subscribers/${subscriberId}`, { headers: adminHeaders });
      if (hard.ok()) permanentlyDeleted = true;
    };

    try {
      const created = await request.post('/api/subscribers', {
        headers: adminHeaders,
        data: { full_name: 'Lifecycle Mutation Fixture', client_code: code, username: code, password: 'Mutation@123' },
      });
      expect(created.ok(), `create subscriber: ${(await created.text()).slice(0, 200)}`).toBeTruthy();
      subscriberId = (await created.json()).id;

      // Only Super Admin / Billing Operator may mark a customer left or undo it.
      for (const headers of [nocHeaders, resellerHeaders]) {
        expect((await request.post(`/api/subscribers/${subscriberId}/mark-left`, { headers })).status()).toBe(403);
        expect((await request.post(`/api/subscribers/${subscriberId}/undo-left`, { headers })).status()).toBe(403);
        expect((await request.post(`/api/subscribers/${subscriberId}/restore`, { headers })).status()).toBe(403);
      }
      // NOC cannot delete; a reseller cannot delete a subscriber it does not own
      // (ownership is treated as 404 so foreign ids are not confirmed).
      expect((await request.delete(`/api/subscribers/${subscriberId}`, { headers: nocHeaders })).status()).toBe(403);
      expect((await request.delete(`/api/subscribers/${subscriberId}`, { headers: resellerHeaders })).status()).toBe(404);

      const left = await request.post(`/api/subscribers/${subscriberId}/mark-left`, { headers: adminHeaders });
      expect(left.ok(), `mark-left: ${(await left.text()).slice(0, 200)}`).toBeTruthy();
      const leftSub = await left.json();
      expect(leftSub.subscriber.status).toBe('LEFT');
      expect(leftSub.subscriber.left_at).toBeTruthy();
      expect(leftSub.subscriber.suspension_stage).toBe('ISOLATED');
      expect(leftSub.subscriber.suspension_source).toBe('POLICY');

      const undo = await request.post(`/api/subscribers/${subscriberId}/undo-left`, { headers: billingHeaders });
      expect(undo.ok(), `undo-left: ${(await undo.text()).slice(0, 200)}`).toBeTruthy();
      const undoneSub = await undo.json();
      expect(undoneSub.subscriber.status).toBe('PENDING');
      expect(undoneSub.subscriber.left_at).toBeNull();
      expect(undoneSub.subscriber.suspension_stage).toBe('NONE');
      expect(undoneSub.subscriber.suspension_source).toBe('NONE');

      // First DELETE moves the subscriber to Trash; normal listing hides it.
      const trashed = await request.delete(`/api/subscribers/${subscriberId}`, { headers: billingHeaders });
      expect(trashed.ok(), `trash subscriber: ${(await trashed.text()).slice(0, 200)}`).toBeTruthy();
      expect((await trashed.json()).trashed).toBe(true);

      const visible = await request.get(`/api/subscribers?limit=100&q=${encodeURIComponent(code)}`, { headers: adminHeaders });
      expect(visible.ok()).toBeTruthy();
      expect(((await visible.json()).data || []).some((s: any) => String(s.id) === String(subscriberId))).toBe(false);

      const trashList = await request.get(`/api/subscribers?trash=1&limit=100&q=${encodeURIComponent(code)}`, { headers: adminHeaders });
      expect(trashList.ok()).toBeTruthy();
      expect(((await trashList.json()).data || []).some((s: any) => String(s.id) === String(subscriberId))).toBe(true);

      // Permanent delete of a trashed subscriber is Super Admin only.
      expect((await request.delete(`/api/subscribers/${subscriberId}`, { headers: billingHeaders })).status()).toBe(403);
      expect((await request.post(`/api/subscribers/${subscriberId}/restore`, { headers: nocHeaders })).status()).toBe(403);

      const restored = await request.post(`/api/subscribers/${subscriberId}/restore`, { headers: billingHeaders });
      expect(restored.ok(), `restore subscriber: ${(await restored.text()).slice(0, 200)}`).toBeTruthy();
      expect((await restored.json()).subscriber.deleted_at ?? null).toBeNull();

      const visibleAgain = await request.get(`/api/subscribers?limit=100&q=${encodeURIComponent(code)}`, { headers: adminHeaders });
      expect(visibleAgain.ok()).toBeTruthy();
      expect(((await visibleAgain.json()).data || []).some((s: any) => String(s.id) === String(subscriberId))).toBe(true);

      // Trash again, then Super Admin can hard-delete a subscriber with no
      // invoices or payments.
      expect((await request.delete(`/api/subscribers/${subscriberId}`, { headers: adminHeaders })).ok()).toBeTruthy();
      const hardDeleted = await request.delete(`/api/subscribers/${subscriberId}`, { headers: adminHeaders });
      expect(hardDeleted.ok(), `hard delete: ${(await hardDeleted.text()).slice(0, 200)}`).toBeTruthy();
      expect((await hardDeleted.json()).deleted).toBe(true);
      permanentlyDeleted = true;
    } finally {
      await trashAndDelete().catch(() => {});
    }
  });
});
