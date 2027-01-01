import { expect, test, type Page, type Route } from '@playwright/test';

/**
 * UI regression coverage for the subscriber 360° quick actions and the
 * dashboard renewal-queue SMS action. Every `/api/**` request is intercepted,
 * so these checks are deterministic and never touch the database or a real SMS
 * provider.
 */

const STAFF_TOKEN = 'e2e-staff-token';
const STAFF_USER = {
  id: 'staff-1',
  name: 'Test Admin',
  email: 'admin@example.test',
  role: 'SUPER_ADMIN',
  tenantId: 'tenant-1',
  permissions: ['ALL'],
  scopeType: 'ALL',
};

type MockResponse = { status?: number; contentType?: string; body?: any };

type ApiRequestInfo = {
  method: string;
  path: string;
  searchParams: URLSearchParams;
  headers: Record<string, string>;
  json: any;
};

type ApiHandler = (req: ApiRequestInfo) => MockResponse | Promise<MockResponse> | undefined;

async function fulfill(route: Route, res: MockResponse) {
  const contentType = res.contentType || 'application/json';
  const body = res.body === undefined ? '' : typeof res.body === 'string' ? res.body : JSON.stringify(res.body);
  await route.fulfill({ status: res.status ?? 200, contentType, body });
}

function baseSubscriber(overrides: Record<string, any> = {}) {
  return {
    id: 'sub-1',
    full_name: 'Quick Action User',
    client_code: 'QA-1',
    username: 'qa-user',
    phone: '01700000000',
    email: 'qa@example.test',
    address: '123 Test Road',
    status: 'ACTIVE',
    connection_type: 'PPPOE',
    provisioning_mode: 'RADIUS',
    monthly_bill: 800,
    current_due: 0,
    package_name: 'Standard 20M',
    package_info: { id: 'pkg-1', name: 'Standard 20M', price: 800, validity_value: 1, validity_unit: 'CALENDAR_MONTH' },
    expiry_date: '2028-12-01',
    expiry_at: '2028-12-01T05:30:00.000Z',
    router_id: null,
    router_name: null,
    invoices: [],
    kyc_documents: [],
    billing_settings: {},
    ...overrides,
  };
}

async function mockStaffApi(
  page: Page,
  opts: { subscriber?: any; onApi?: ApiHandler } = {},
) {
  await page.addInitScript((token) => {
    localStorage.setItem('izandesk_token', token);
    localStorage.setItem('izandesk_language', 'en');
  }, STAFF_TOKEN);

  const requests: ApiRequestInfo[] = [];
  await page.route('**/api/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname.replace(/^\/api/, '');
    let json: any;
    try { json = req.postDataJSON(); } catch { json = undefined; }
    const info: ApiRequestInfo = {
      method: req.method(),
      path,
      searchParams: url.searchParams,
      headers: req.headers(),
      json,
    };
    requests.push(info);

    const custom = await opts.onApi?.(info);
    if (custom) return fulfill(route, custom);

    const sub = opts.subscriber;
    if (info.method === 'GET' && path === '/auth/me') return fulfill(route, { body: { user: STAFF_USER } });
    if (sub && info.method === 'GET' && path === `/subscribers/${sub.id}`) return fulfill(route, { body: sub });
    if (sub && info.method === 'GET' && path === `/subscribers/${sub.id}/ledger`) {
      return fulfill(route, {
        body: { data: { balance: 0, current_due: sub.current_due ?? 0, excess_amount: 0, entries: [] } },
      });
    }
    if (sub && info.method === 'GET' && path === `/subscribers/${sub.id}/live`) {
      return fulfill(route, { body: { ok: true, onu: { linked: [] } } });
    }
    if (sub && info.method === 'GET' && path === `/subscribers/${sub.id}/diagnostics`) {
      return fulfill(route, { body: { ok: true, session: null } });
    }
    if (sub && info.method === 'GET' && path === `/subscribers/${sub.id}/history`) {
      return fulfill(route, { body: { data: { status_changes: [] } } });
    }
    if (info.method === 'GET' && path === '/settings/general') {
      return fulfill(route, { body: { data: { company_name: 'IzanDesk', timezone: 'Asia/Dhaka' } } });
    }
    if (info.method === 'GET' && path === '/subscribers/sub-1/router-state') {
      return fulfill(route, { body: { ok: true, state: {} } });
    }
    return fulfill(route, { body: { ok: true, data: [] } });
  });
  return requests;
}

function smsProviderResponse(mode: 'failed' | 'simulated' | 'sent') {
  if (mode === 'failed') {
    return {
      ok: false,
      result: { ok: false, status: 'FAILED', error: 'Gateway rejected the message' },
      log: { status: 'FAILED', error_message: 'Gateway rejected the message' },
    };
  }
  if (mode === 'simulated') {
    return {
      ok: true,
      result: { ok: true, status: 'SIMULATED', mode: 'simulated', note: 'Provider dispatch simulated.' },
      log: { status: 'SIMULATED' },
    };
  }
  return { ok: true, result: { ok: true, status: 'SENT' }, log: { status: 'SENT' } };
}

function futureDhakaNoon() {
  // 11:30 Asia/Dhaka (UTC+6, no DST) on the 15th of next month.
  const dhakaNow = new Date(Date.now() + 6 * 3600_000);
  const totalMonths = dhakaNow.getUTCFullYear() * 12 + dhakaNow.getUTCMonth() + 1;
  const year = Math.floor(totalMonths / 12);
  const month = totalMonths % 12;
  const dhakaDate = `${year}-${String(month + 1).padStart(2, '0')}-15`;
  const expiryAt = new Date(Date.UTC(year, month, 15, 5, 30, 0));

  const nextMonths = year * 12 + month + 1;
  const nextYear = Math.floor(nextMonths / 12);
  const nextMonth = nextMonths % 12;
  const expectedPreview = `15-${String(nextMonth + 1).padStart(2, '0')}-${nextYear}, 11:30`;
  return { dhakaDate, expiryAt: expiryAt.toISOString(), expectedPreview };
}

test.describe('subscriber 360 quick actions (intercepted API, no mutations)', () => {
  test('invoice download obtains a signed share link before fetching the PDF', async ({ page }) => {
    const subscriber = baseSubscriber({
      invoices: [{
        id: 'inv-1',
        invoice_number: 'INV-2027-0001',
        bill_month: '2027-01',
        total_amount: 800,
        due_amount: 0,
        status: 'PAID',
      }],
    });
    const requests = await mockStaffApi(page, {
      subscriber,
      onApi: (req) => {
        if (req.method === 'GET' && req.path === '/billing/invoices/inv-1/share') {
          if (req.headers.authorization !== `Bearer ${STAFF_TOKEN}`) {
            return { status: 401, body: { message: 'Authentication required' } };
          }
          return {
            body: {
              ok: true,
              invoice_id: 'inv-1',
              invoice_number: 'INV-2027-0001',
              pdf_url: 'http://localhost:3000/api/billing/invoices/inv-1/pdf?token=signed-token-123',
            },
          };
        }
        if (req.method === 'GET' && req.path === '/billing/invoices/inv-1/pdf') {
          if (req.searchParams.get('token') !== 'signed-token-123') {
            return { status: 401, body: { message: 'Invalid or expired invoice link' } };
          }
          return { status: 200, contentType: 'application/pdf', body: '%PDF-1.4 test invoice' };
        }
        return undefined;
      },
    });

    await page.goto('/subscribers/sub-1');
    await expect(page.getByRole('heading', { name: /Quick Action User/ })).toBeVisible();

    const downloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: /INV-2027-0001/ }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toContain('INV-2027-0001');
    await expect(page.getByText('Invoice PDF downloaded')).toBeVisible();

    const invoiceRequests = requests.filter((r) => r.path.startsWith('/billing/invoices/inv-1'));
    expect(invoiceRequests.map((r) => r.path)).toEqual([
      '/billing/invoices/inv-1/share',
      '/billing/invoices/inv-1/pdf',
    ]);
    expect(invoiceRequests[0].headers.authorization).toBe(`Bearer ${STAFF_TOKEN}`);
    expect(invoiceRequests[1].searchParams.get('token')).toBe('signed-token-123');
  });

  test('SMS quick action reports provider failure, simulated dispatch and real sends without false logs', async ({ page }) => {
    const subscriber = baseSubscriber();
    let smsMode: 'failed' | 'simulated' | 'sent' = 'failed';
    const requests = await mockStaffApi(page, {
      subscriber,
      onApi: (req) => {
        if (req.method === 'POST' && req.path === '/messaging/send') {
          return { body: smsProviderResponse(smsMode) };
        }
        if (req.method === 'POST' && req.path === '/subscriber-communications/log-sms') {
          return { body: { ok: true, data: {} } };
        }
        return undefined;
      },
    });

    await page.goto('/subscribers/sub-1');
    await expect(page.getByRole('heading', { name: /Quick Action User/ })).toBeVisible();

    const openSendDialog = async () => {
      await page.getByRole('button', { name: 'Send SMS', exact: true }).click();
      const dialog = page.getByRole('dialog');
      await expect(dialog).toBeVisible();
      return dialog;
    };
    const submitSend = async (dialog: ReturnType<Page['getByRole']>, text: string) => {
      await dialog.locator('textarea').fill(text);
      await dialog.getByRole('button', { name: 'Send SMS', exact: true }).click();
    };

    // Provider rejection returned as HTTP 200 with ok:false must surface an
    // error and must not create a subscriber communication log entry.
    let dialog = await openSendDialog();
    await submitSend(dialog, 'First failed reminder');
    await expect(page.getByText('Gateway rejected the message').first()).toBeVisible();
    await expect(page.getByRole('button', { name: 'Send SMS', exact: true })).toBeEnabled();
    expect(requests.filter((r) => r.method === 'POST' && r.path === '/subscriber-communications/log-sms')).toHaveLength(0);
    expect(requests.filter((r) => r.method === 'POST' && r.path === '/messaging/send')).toHaveLength(1);

    // Simulated dispatch is called out distinctly and is not logged as sent.
    smsMode = 'simulated';
    dialog = await openSendDialog();
    await submitSend(dialog, 'Second simulated reminder');
    await expect(page.getByText(/SMS simulated to 01700000000 — provider is not configured, nothing was sent\./).first()).toBeVisible();
    await expect(page.getByText('SMS sent to 01700000000.').first()).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Send SMS', exact: true })).toBeEnabled();
    expect(requests.filter((r) => r.method === 'POST' && r.path === '/subscriber-communications/log-sms')).toHaveLength(0);

    // Real delivery logs the SMS once.
    smsMode = 'sent';
    dialog = await openSendDialog();
    await submitSend(dialog, 'Third real reminder');
    await expect(page.getByText('SMS sent to 01700000000.').first()).toBeVisible();
    await expect.poll(() => requests.filter((r) => r.method === 'POST' && r.path === '/subscriber-communications/log-sms').length).toBe(1);
    const logReq = requests.find((r) => r.method === 'POST' && r.path === '/subscriber-communications/log-sms');
    expect(logReq?.json).toMatchObject({
      subscriber_id: 'sub-1',
      body: 'Third real reminder',
      contact_phone: '01700000000',
    });
    const sendReqs = requests.filter((r) => r.method === 'POST' && r.path === '/messaging/send');
    expect(sendReqs).toHaveLength(3);
    expect(sendReqs[2].json).toMatchObject({
      channel_type: 'SMS',
      to: '01700000000',
      body: 'Third real reminder',
      related_type: 'SUBSCRIBER',
      related_id: 'sub-1',
      requireEnabled: true,
    });
  });

  test('renew preview preserves exact expiry wall-clock in the business timezone', async ({ page }) => {
    const future = futureDhakaNoon();
    const subscriber = baseSubscriber({
      expiry_date: future.dhakaDate,
      expiry_at: future.expiryAt,
    });
    await mockStaffApi(page, { subscriber });

    await page.goto('/subscribers/sub-1');
    await page.getByRole('button', { name: 'Renew', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText(future.expectedPreview);
    await expect(dialog).toContainText('+1 calendar month');
  });

  test('created-EXPIRED renew fixes the package price, disables extend-days and ignores stale expiry', async ({ page }) => {
    const subscriber = baseSubscriber({
      id: 'sub-ce',
      full_name: 'Created Expired User',
      client_code: 'CE-1',
      username: 'ce-user',
      status: 'EXPIRED',
      suspension_source: 'CREATION',
      expiry_date: '2026-01-01',
      expiry_at: '2026-01-01T05:30:00.000Z',
      monthly_bill: 800,
      package_name: 'Premium 50M',
      package_info: { id: 'pkg-50', name: 'Premium 50M', price: 1200, validity_value: 1, validity_unit: 'CALENDAR_MONTH' },
    });
    let renewPayload: any;
    await mockStaffApi(page, {
      subscriber,
      onApi: (req) => {
        if (req.method === 'POST' && req.path === '/subscribers/sub-ce/renew') {
          renewPayload = req.json;
          return {
            body: {
              ok: true,
              amount: 1200,
              method: 'CASH',
              expiry_date: '2028-02-01',
              expiry_at: '2028-02-01T05:30:00.000Z',
              extend: '+1 calendar month',
              due: 0,
            },
          };
        }
        if (req.method === 'GET' && req.path === '/subscribers/sub-ce/router-state') {
          return { body: { ok: true, state: {} } };
        }
        return undefined;
      },
    });

    await page.goto('/subscribers/sub-ce');
    await expect(page.getByRole('heading', { name: /Created Expired User/ })).toBeVisible();
    await page.getByRole('button', { name: 'Renew', exact: true }).click();

    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText('Package Price (৳) — fixed')).toBeVisible();

    const priceInput = dialog.locator('label', { hasText: 'Package Price (৳) — fixed' }).locator('input');
    await expect(priceInput).toHaveValue('1200');
    await expect(priceInput).toBeDisabled();

    const extendInput = dialog.locator('label', { hasText: 'Extend days (optional)' }).locator('input');
    await expect(extendInput).toBeDisabled();
    await expect(extendInput).toHaveAttribute('placeholder', 'Package validity (fixed)');
    await expect(dialog.locator('input[type="checkbox"]')).toBeDisabled();
    await expect(dialog).toContainText('৳1,200.00');
    const newExpiryCell = dialog.getByText('New Expiry', { exact: true }).locator('xpath=..');
    await expect(newExpiryCell).toContainText('+1 calendar month');
    await expect(newExpiryCell).toContainText(/\d{2}-\d{2}-\d{4}, \d{2}:\d{2}/);
    await expect(newExpiryCell).not.toContainText('01-01-2026');

    await dialog.getByRole('button', { name: 'Renew', exact: true }).click();
    await expect(page.getByText('Subscriber renewed').first()).toBeVisible();
    expect(renewPayload).toMatchObject({ amount: 1200, method: 'CASH' });
    expect(renewPayload.extend_days).toBeUndefined();
  });
});

test.describe('dashboard renewal queue SMS action (intercepted API, no mutations)', () => {
  test('provider failure and simulated states no longer report "Reminder SMS sent"', async ({ page }) => {
    let smsMode: 'failed' | 'simulated' | 'sent' = 'failed';
    const requests = await mockStaffApi(page, {
      onApi: (req) => {
        if (req.method === 'GET' && req.path === '/subscribers/renewals') {
          return {
            body: {
              data: [{
                id: 'sub-r1',
                full_name: 'Renewal Reminder User',
                client_code: 'RR-1',
                username: 'rr-user',
                phone: '01711111111',
                package_name: 'Standard 20M',
                monthly_bill: 800,
                expiry_date: '2027-12-30',
                days_left: 2,
              }],
              total: 1,
              days: 7,
            },
          };
        }
        if (req.method === 'POST' && req.path === '/messaging/send') {
          return { body: smsProviderResponse(smsMode) };
        }
        return undefined;
      },
    });

    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Renewal Queue' })).toBeVisible();
    await page.getByTitle('Send reminder SMS').first().click();

    let dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Send SMS', exact: true }).click();
    await expect(page.getByText('Gateway rejected the message').first()).toBeVisible();
    await expect(page.getByText('Reminder SMS sent')).toHaveCount(0);
    await expect(dialog).toBeVisible(); // stays open on failure so the user can retry

    // Clear the error area by retrying with a simulated dispatch.
    smsMode = 'simulated';
    await dialog.getByRole('button', { name: 'Send SMS', exact: true }).click();
    await expect(page.getByText(/Reminder SMS simulated/).first()).toBeVisible();
    await expect(page.getByText('Reminder SMS sent')).toHaveCount(0);
    await expect(dialog).toHaveCount(0);

    smsMode = 'sent';
    await page.getByTitle('Send reminder SMS').first().click();
    dialog = page.getByRole('dialog');
    await dialog.getByRole('button', { name: 'Send SMS', exact: true }).click();
    await expect(page.getByText('Reminder SMS sent').first()).toBeVisible();

    const sendReqs = requests.filter((r) => r.method === 'POST' && r.path === '/messaging/send');
    expect(sendReqs).toHaveLength(3);
    expect(sendReqs[0].json).toMatchObject({
      channel_type: 'SMS',
      to: '01711111111',
      related_type: 'SUBSCRIBER',
      related_id: 'sub-r1',
    });
  });
});
