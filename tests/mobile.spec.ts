import { expect, test, type Page } from '@playwright/test';

const admin = {
  email: process.env.E2E_ADMIN_EMAIL || 'admin@izandesk.com',
  password: process.env.E2E_ADMIN_PASSWORD || 'admin123',
};
const reseller = {
  email: process.env.E2E_RESELLER_EMAIL || 'reseller@cybernet.bd',
  password: process.env.E2E_RESELLER_PASSWORD || 'reseller123',
};

async function login(page: Page, creds: { email: string; password: string }) {
  await page.goto('/');
  await expect(page.locator('#login-username')).toBeVisible();
  await page.locator('#login-username').fill(creds.email);
  await page.locator('#login-password').fill(creds.password);
  await page.locator('button[type="submit"]').click();
  await page.waitForFunction(() => Boolean(localStorage.getItem('izandesk_token')), null, { timeout: 30_000 });
  await expect(page.locator('#login-username')).toHaveCount(0, { timeout: 30_000 });
  await expect(page.getByText('Loading workspace…')).toHaveCount(0, { timeout: 30_000 });
}

async function gotoStable(page: Page, url: string) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      return;
    } catch (e: any) {
      const msg = String(e.message);
      const race = msg.includes('ERR_ABORTED') || msg.includes('interrupted by another navigation');
      if (!race || attempt === 2) throw e;
      await page.waitForTimeout(1000);
    }
  }
}

async function expectNoHorizontalOverflow(page: Page, label: string) {
  await expect(page.locator('main')).toBeVisible();
  await page.waitForLoadState('networkidle').catch(() => {});
  await page.waitForTimeout(400);
  const size = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
    innerWidth: window.innerWidth,
  }));
  expect(
    size.scrollWidth,
    `${label} overflows a phone viewport: scrollWidth=${size.scrollWidth}, clientWidth=${size.clientWidth}, innerWidth=${size.innerWidth}`,
  ).toBeLessThanOrEqual(size.clientWidth + 1);
}

test.describe('mobile regression', () => {
  test('login screen fits the phone viewport and signs in', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('#login-username')).toBeVisible();
    const size = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
      innerWidth: window.innerWidth,
    }));
    expect(size.scrollWidth, 'login page horizontal overflow').toBeLessThanOrEqual(size.innerWidth + 1);
    await expect(page.locator('#login-username')).toBeInViewport();
    await expect(page.locator('#login-password')).toBeInViewport();
    await expect(page.getByRole('button', { name: /Sign in/i })).toBeInViewport();

    await login(page, admin);
    const nav = page.locator('nav.lg\\:hidden').first();
    await expect(nav).toBeVisible();
    for (const name of ['Home', 'Clients', 'Billing', 'Network', 'Support']) {
      await expect(nav.getByRole('link', { name })).toBeVisible();
    }
    await expectNoHorizontalOverflow(page, 'dashboard');
  });

  test('admin bottom nav and subscriber wizard work at phone width', async ({ page }) => {
    test.setTimeout(180_000);
    await login(page, admin);
    await gotoStable(page, '/subscribers');
    await expectNoHorizontalOverflow(page, '/subscribers');

    const nav = page.locator('nav.lg\\:hidden').first();
    await nav.getByRole('link', { name: 'Billing' }).click();
    await expect(page).toHaveURL(/\/billing$/);
    await expect(page.getByRole('heading', { level: 1 })).toContainText(/Billing/i);

    await gotoStable(page, '/subscribers?new=1');
    const modal = page.locator('div.fixed.inset-0.z-50').last();
    await expect(modal).toContainText('Add Subscriber');
    await expect(modal).toContainText('Step 1 of 4');
    const box = await modal.boundingBox();
    const viewport = page.viewportSize()!;
    expect(box, 'subscriber wizard modal should have a bounding box').toBeTruthy();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(viewport.width + 1);
    await expectNoHorizontalOverflow(page, 'subscriber wizard');

    await modal.getByRole('button', { name: /Cancel/ }).evaluate((el) => (el as HTMLButtonElement).click());
    await expect(modal).toHaveCount(0);
  });

  test('billing and tickets pages do not overflow horizontally', async ({ page }) => {
    test.setTimeout(240_000);
    await login(page, admin);

    await gotoStable(page, '/billing');
    await expect(page.getByRole('heading', { level: 1 })).toContainText(/Billing/i);
    await expectNoHorizontalOverflow(page, '/billing');
    await expect(page.locator('#billing-invoices')).toBeVisible();

    await gotoStable(page, '/tickets');
    await expect(page.getByRole('heading', { level: 1 })).toContainText(/Ticket/i);
    await expectNoHorizontalOverflow(page, '/tickets');

    await page.getByRole('button', { name: /New Ticket/i }).first().click();
    const modal = page.locator('div.fixed.inset-0.z-50').last();
    await expect(modal).toContainText('Create Ticket');
    const box = await modal.boundingBox();
    const viewport = page.viewportSize()!;
    expect(box).toBeTruthy();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(viewport.width + 1);
    await modal.getByRole('button', { name: /Cancel/i }).evaluate((el) => (el as HTMLButtonElement).click());
    await expect(modal).toHaveCount(0);
  });

  test('reseller portal bottom nav switches tabs without overflow', async ({ page }) => {
    test.setTimeout(180_000);
    await login(page, reseller);
    await gotoStable(page, '/resellers');
    await expect(page.locator('h1')).toContainText('Reseller Portal');
    await expectNoHorizontalOverflow(page, 'reseller portal');

    const nav = page.locator('nav.lg\\:hidden').first();
    await expect(nav.getByRole('link', { name: 'Complaints' })).toBeVisible();
    await expect(nav.getByRole('link', { name: 'Portal' })).toBeVisible();
    await nav.getByRole('link', { name: 'Complaints' }).click();
    await expect(page).toHaveURL(/tab=complaints/);
    await expect(nav.getByRole('link', { name: 'Complaints' })).toHaveClass(/active/);
    await expect(page.locator('main')).toContainText('File Complaint');
    await expectNoHorizontalOverflow(page, 'reseller complaints');

    await nav.getByRole('link', { name: 'Portal' }).evaluate((el) => (el as HTMLElement).click());
    await expect(page).toHaveURL(/\/resellers$/);
    await expect(nav.getByRole('link', { name: 'Portal' })).toHaveClass(/active/);
    const navOverflow = await nav.evaluate((el) => el.scrollWidth > el.clientWidth);
    expect(navOverflow, 'bottom nav should fit a phone viewport').toBe(false);
  });
});
