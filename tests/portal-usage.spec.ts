import { expect, test, type Page } from '@playwright/test';

// Synthetic portal JWT: only the `jti` payload is read by the page (to mark the
// current device). No login, subscriber, payment or session is ever created.
const TOKEN = `header.${Buffer.from(JSON.stringify({ jti: 'e2e-device' })).toString('base64url')}.signature`;
const PACKAGE_ID = 'audit-plan';
const DEVICE_ID = 'e2e-device';

const dailyRows = Array.from({ length: 10 }, (_, i) => {
  const n = i + 1;
  return {
    day: `2026-01-${String(10 + n).padStart(2, '0')}T12:00:00Z`,
    sessions: n,
    session_seconds: n * 3600,
    rx_bytes: n * 1_000_000,
    tx_bytes: n * 500_000,
  };
});

const normalQuota = {
  period: 'ROLLING_30_DAYS',
  cap_gb: 100,
  fup_speed_mbps: 2,
  used_bytes: 42_000_000_000,
  remaining_bytes: 58_000_000_000,
  over_cap: false,
  percent: 42,
  exempt: false,
  throttled: false,
};

type Fixtures = {
  quota: any;
  quotaError?: string;
  usage: any;
  live: any;
};

function baseFixtures(): Fixtures {
  return {
    quota: { ...normalQuota },
    quotaError: undefined,
    usage: { ok: true, sessions: [], daily: dailyRows.map(row => ({ ...row })) },
    live: {
      ok: true,
      session: {
        status: 'UNKNOWN',
        ip_address: '203.0.113.9',
        rx_bytes: 5_000_000,
        tx_bytes: 2_000_000,
        rx_bps: 0,
        tx_bps: 0,
        uptime_seconds: 120,
      },
      t: '2026-01-20T12:00:00Z',
      rate_available: false,
      error: 'rate_unavailable',
    },
  };
}

// Mirrors the page's display formatter so totals are asserted in the same unit
// the user sees (decimal bytes → KB/MB/GB).
function fmtBytes(value: number) {
  const x = Number(value || 0);
  if (x > 1e9) return `${(x / 1e9).toFixed(2)} GB`;
  if (x > 1e6) return `${(x / 1e6).toFixed(2)} MB`;
  if (x > 1e3) return `${(x / 1e3).toFixed(1)} KB`;
  return `${x} B`;
}

const dayTotal = (row: any) => Number(row.rx_bytes || 0) + Number(row.tx_bytes || 0);

async function mockPortal(page: Page, fixtures: Fixtures) {
  await page.addInitScript((token: string) => {
    localStorage.setItem('portal_token', token);
    // Keep a customer language preference across reloads; the toggle changes it.
    if (!localStorage.getItem('izandesk_language')) localStorage.setItem('izandesk_language', 'en');
  }, TOKEN);

  // Every endpoint the client component calls is answered locally: no DB rows,
  // payments, webhooks, sessions or alerts are touched.
  await page.route('**/api/portal/**', async route => {
    const path = new URL(route.request().url()).pathname.replace(/^\/api\/portal\/?/, '');
    const json = (body: unknown) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    switch (path) {
      case 'me':
        return json({
          normalized_state: 'ACTIVE',
          expiry_date: '2027-06-01T00:00:00Z',
          days_remaining: 120,
          quota: fixtures.quota,
          ...(fixtures.quotaError ? { quota_error: fixtures.quotaError } : {}),
          subscriber: {
            full_name: 'Audit Customer',
            client_code: 'AUDIT-1',
            username: 'audit-customer',
            status: 'ACTIVE',
            package_name: 'Audit 100 Mbps',
            bandwidth_mbps: 100,
            connection_type: 'PPPoE',
            provisioning_mode: 'PPPoE',
            monthly_bill: 0,
            current_due: 0,
            phone: '01700000000',
            email: 'audit@example.test',
            address: 'Test address',
            fup_exceeded: false,
          },
        });
      case 'usage':
        return json(fixtures.usage);
      case 'live':
        return json(fixtures.live);
      case 'invoices':
      case 'payments':
      case 'tickets':
      case 'documents':
      case 'payment-methods':
      case 'sessions':
        return json({ data: path === 'sessions' ? [{
          id: DEVICE_ID,
          user_agent: 'Audit Browser',
          ip_address: '203.0.113.9',
          created_at: '2026-01-20T12:00:00Z',
        }] : [], current_id: DEVICE_ID });
      case 'gateways':
        return json({ data: [{ gateway: 'bkash' }] });
      case 'acs/status':
        return json({ configured: false, reachable: false, devices: [] });
      case 'announcements':
        return json({ data: [] });
      case 'packages':
        return json({ data: [{
          id: PACKAGE_ID,
          name: 'Audit 100 Mbps',
          price: 500,
          download_mbps: 100,
          upload_mbps: 100,
          validity_unit: 'DAYS',
          validity_value: 30,
          data_cap_gb: 100,
          fup_speed_mbps: 2,
          description: '',
        }] });
      case 'notifications':
        return json({ announcements: [], messages: [] });
      case 'preferences':
        return json({ preferences: { auto_pay_enabled: false, preferred_gateway: '' } });
      case 'speedtest/download':
        return route.fulfill({ status: 200, contentType: 'application/octet-stream', body: 'audit' });
      case 'speedtest/upload':
        return json({ ok: true });
      default:
        return json({ data: [] });
    }
  });
  await page.route('**/api/health', route => route.fulfill({ status: 200, contentType: 'application/json', body: '{}' }));
}

async function openTab(page: Page, label: string, url: RegExp) {
  await page.locator('aside').getByRole('button', { name: label, exact: true }).click();
  await expect(page).toHaveURL(url);
}

async function expectNoRawKeys(page: Page) {
  const text = await page.locator('body').innerText();
  expect(text, 'untranslated portal.* key reached the UI').not.toMatch(/\bportal\.[A-Za-z][\w.]*/);
}

test.describe('portal usage audit (read-only, intercepted)', () => {
  test('chart uses the newest seven ascending days and a seven-day total', async ({ page }) => {
    const fixtures = baseFixtures();
    await mockPortal(page, fixtures);
    await page.goto('/portal/usage');

    await openTab(page, 'Overview', /\/portal$/);
    const bars = page.getByTestId('portal-usage-chart-bar');
    await expect(bars).toHaveCount(7);
    const shownDays = await bars.evaluateAll(nodes => nodes.map(node => (node as HTMLElement).dataset.day));
    expect(shownDays).toEqual(fixtures.usage.daily.slice(3).map((row: any) => row.day));

    const newestFirst = fixtures.usage.daily[3];
    await expect(bars.first().locator('[title]')).toHaveAttribute('title', fmtBytes(dayTotal(newestFirst)));
    await expect(bars.first()).toContainText(String(new Date(newestFirst.day).getUTCDate()));
    await expect(bars.first()).not.toContainText(String(new Date(fixtures.usage.daily[0].day).getUTCDate()));

    const sevenDayTotal = fmtBytes(fixtures.usage.daily.slice(3).reduce((sum: number, row: any) => sum + dayTotal(row), 0));
    await expect(page.getByTestId('portal-chart-total')).toContainText(`Last 7 days • ${sevenDayTotal}`);

    // The KPI still reflects the whole available window, with honest copy.
    const windowRx = fmtBytes(fixtures.usage.daily.reduce((sum: number, row: any) => sum + Number(row.rx_bytes), 0));
    const windowTx = fmtBytes(fixtures.usage.daily.reduce((sum: number, row: any) => sum + Number(row.tx_bytes), 0));
    await expect(page.getByTestId('portal-kpi-usage')).toContainText(windowRx);
    await expect(page.getByTestId('portal-kpi-usage')).toContainText(windowTx);
    await expect(page.getByTestId('portal-chart-total')).not.toContainText(windowRx);
    await expect(page.getByText(/session hours in the selected usage window/)).toBeVisible();
    await expect(page.getByText(/this month/i)).toHaveCount(0);
  });

  test('FUP alert respects exempt, over-cap and quota-error states', async ({ page }) => {
    const fixtures = baseFixtures();
    fixtures.quota = { ...normalQuota, exempt: true, percent: 90 };
    await mockPortal(page, fixtures);
    await page.goto('/portal/usage');

    await expect(page.getByTestId('portal-quota-exempt')).toContainText('Unlimited usage');
    await expect(page.getByText('Within cap')).toHaveCount(0);
    await expect(page.getByText('Cap exceeded')).toHaveCount(0);
    await openTab(page, 'Overview', /\/portal$/);
    await expect(page.getByText('Usage alert')).toHaveCount(0);

    await page.goto('/portal/usage');
    fixtures.quota = { ...normalQuota, over_cap: true, percent: 105, used_bytes: 105_000_000_000, throttled: true };
    await page.reload();
    await expect(page.getByText('Cap exceeded')).toBeVisible();
    await expect(page.getByText('Speed currently reduced')).toBeVisible();
    await expect(page.getByText('105.00 GB used of 100 GB cap')).toBeVisible();
    await openTab(page, 'Overview', /\/portal$/);
    await expect(page.getByText('Usage alert')).toBeVisible();

    fixtures.quotaError = 'quota_unavailable';
    await page.goto('/portal/usage');
    await page.reload();
    await expect(page.getByTestId('portal-quota-unavailable')).toContainText('Usage data is temporarily unavailable');
    await expect(page.getByText('Within cap')).toHaveCount(0);
    await expect(page.getByText('Cap exceeded')).toHaveCount(0);
    await openTab(page, 'Overview', /\/portal$/);
    await expect(page.getByText('Usage alert')).toHaveCount(0);

    fixtures.quotaError = undefined;
    fixtures.quota = { ...normalQuota, error: 'quota_unavailable' };
    await page.goto('/portal/usage');
    await page.reload();
    await expect(page.getByTestId('portal-quota-unavailable')).toBeVisible();
  });

  test('unavailable live rate shows translated copy without fake zero-rate bars', async ({ page }) => {
    const fixtures = baseFixtures();
    await mockPortal(page, fixtures);
    await page.goto('/portal/usage');
    await openTab(page, 'Overview', /\/portal$/);

    const live = page.getByTestId('portal-live-traffic');
    await expect(live).toContainText('Live rate unavailable');
    await expect(live).not.toContainText('0 kbps');
    await expect(live).toContainText('Status unknown');
    await expect(live).not.toContainText('UNKNOWN');
    await expect(live).toContainText('203.0.113.9');
    await expect(live).toContainText(fmtBytes(fixtures.live.session.rx_bytes));
    await expect(live).toContainText(fmtBytes(fixtures.live.session.tx_bytes));

    fixtures.live = { ...fixtures.live, rate_available: true, error: 'live_unavailable' };
    await page.reload();
    await expect(page.getByTestId('portal-live-traffic')).toContainText('Live rate unavailable');
  });

  test('usage errors are visible instead of looking like an empty account', async ({ page }) => {
    const fixtures = baseFixtures();
    fixtures.usage = { ok: false, sessions: [], daily: [], error: 'usage_unavailable' };
    await mockPortal(page, fixtures);
    await page.goto('/portal/usage');

    await expect(page.getByTestId('portal-usage-unavailable')).toContainText('Usage data is temporarily unavailable');
    const main = page.locator('main');
    await expect(main.getByText('No daily usage yet.')).toHaveCount(0);
    await expect(main.getByText('No sessions recorded.')).toHaveCount(0);
    expect(await main.getByText('Usage data is temporarily unavailable. Try refreshing the page.').count()).toBeGreaterThanOrEqual(2);

    await openTab(page, 'Overview', /\/portal$/);
    await expect(page.getByTestId('portal-overview-usage-unavailable')).toBeVisible();
    await expect(page.getByTestId('portal-kpi-usage')).toHaveText('—');
    await expect(page.getByTestId('portal-chart-total')).toContainText('—');
    await expect(page.getByTestId('portal-usage-chart-bar')).toHaveCount(0);
  });

  test('new copy resolves in en and bn and frozen portal contracts remain', async ({ page }) => {
    const fixtures = baseFixtures();
    await mockPortal(page, fixtures);
    await page.goto('/portal/usage');

    await expect(page.getByText(/rolling 30 days/)).toBeVisible();
    await expectNoRawKeys(page);

    await openTab(page, 'Overview', /\/portal$/);
    await expect(page.getByText('Live rate unavailable')).toBeVisible();
    await expect(page.getByText('Status unknown')).toBeVisible();
    await expect(page.getByText(/session hours in the selected usage window/)).toBeVisible();
    await expect(page.getByTestId('portal-status-banner')).toBeVisible();
    await expect(page.getByTestId('portal-buy-cta')).toBeVisible();
    await expect(page.getByText('Quick actions')).toBeVisible();
    await expect(page.getByRole('button', { name: /Pay now/i }).first()).toBeVisible();
    const aside = page.locator('aside');
    await expect(aside.getByRole('button', { name: 'Profile', exact: true })).toBeVisible();
    await expect(aside.getByRole('button', { name: 'Logout', exact: true })).toBeVisible();
    await expectNoRawKeys(page);

    await openTab(page, 'Speed Test', /\/portal\/speed-test$/);
    await expect(page.getByRole('button', { name: 'Run speed test', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Run speed test', exact: true }).click();
    await expect(page.getByText(/Measured/)).toBeVisible();
    await expect(page.getByText('Download', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('Upload', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('Ping', { exact: true })).toBeVisible();
    await expectNoRawKeys(page);

    await openTab(page, 'Plans', /\/portal\/plans$/);
    await expect(page.getByTestId(`portal-plan-${PACKAGE_ID}`)).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Buy or renew a package' })).toBeVisible();

    await openTab(page, 'Profile', /\/portal\/profile$/);
    await expect(page.getByText('Active sessions')).toBeVisible();
    await expect(page.getByText('This device').first()).toBeVisible();

    // Language preference is client-side, so the toggle must re-resolve every
    // new key without a server round trip or a route change.
    await page.getByTestId('language-toggle').click();
    await expect(page.locator('html')).toHaveAttribute('lang', 'bn');
    await page.goto('/portal');
    const liveBn = page.getByTestId('portal-live-traffic');
    await expect(liveBn).toContainText('লাইভ হার পাওয়া যাচ্ছে না');
    await expect(liveBn).toContainText('স্ট্যাটাস অজানা');
    await expect(liveBn).toContainText('ডাউনলোড');
    await expect(liveBn).toContainText('আপলোড');
    await expect(page.getByText(/নির্বাচিত ব্যবহার সময়কালে/)).toBeVisible();
    await expect(page.getByText(/দ্রুত পদক্ষেপ/)).toBeVisible();
    await expectNoRawKeys(page);

    await page.goto('/portal/usage');
    await expect(page.getByText(/গত ৩০ দিন/)).toBeVisible();
    await expect(page.getByText(/দৈনিক ব্যবহার/)).toBeVisible();
    await expectNoRawKeys(page);

    await page.goto('/portal/speed-test');
    await page.getByRole('button', { name: 'স্পিডটেস্ট চালান', exact: true }).click();
    await expect(page.getByText(/পরিমাপ/)).toBeVisible();
    await expect(page.getByText('পিং', { exact: true })).toBeVisible();
    await expectNoRawKeys(page);
  });

  test('customer tab on / still switches to the self-care login form', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('tab', { name: /Customer Portal/i }).click();
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByLabel('Client code / username / phone')).toBeVisible();
    await expect(page.locator('#customer-password')).toBeVisible();
    await expect(page.getByRole('button', { name: /Sign in to self-care/i })).toBeVisible();
  });
});
