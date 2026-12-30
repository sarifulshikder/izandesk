import AxeBuilder from '@axe-core/playwright';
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

async function expectNoViolations(page: Page, label: string) {
  // Let the page settle past route transitions and initial API paint.
  await expect(page.locator('main')).toBeVisible();
  await page.waitForLoadState('networkidle').catch(() => {});
  await page.waitForTimeout(500);

  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();

  const details = results.violations.map((v) => {
    const nodes = v.nodes.slice(0, 5).map((n) => {
      const target = Array.isArray(n.target) ? n.target.join(' ') : String(n.target);
      return `    ${target}: ${n.failureSummary?.replace(/\n/g, ' ') || ''}`;
    });
    return `  [${v.impact}] ${v.id}: ${v.help}\n${nodes.join('\n')}`;
  });
  expect(results.violations, `${label} accessibility violations:\n${details.join('\n')}`).toEqual([]);
}

test.describe('accessibility', () => {
  test('login screen has no WCAG A/AA violations', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('#login-username')).toBeVisible();
    await expectNoViolations(page, 'login');

    // Primary sign-in controls are labelled and reachable from the keyboard.
    await expect(page.locator('#login-username')).toHaveAttribute('aria-invalid', 'false');
    await page.locator('#login-username').focus();
    await page.keyboard.press('Tab');
    await expect(page.getByRole('link', { name: /Forgot password/i })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.locator('#login-password')).toBeFocused();
  });

  test('staff workspace exposes a working skip link and accessible landmarks', async ({ page }) => {
    await login(page, admin);
    await gotoStable(page, '/');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();

    const skip = page.getByRole('link', { name: /Skip to main content/i });
    await expect(skip).toHaveAttribute('href', '#main-content');
    await skip.evaluate((el) => (el as HTMLElement).focus());
    await expect(skip).toBeFocused();
    expect(await skip.evaluate((el) => getComputedStyle(el).top)).not.toBe('-100vh');
    await skip.press('Enter');
    await expect(page.locator('#main-content')).toBeFocused();

    await expect(page.getByRole('navigation', { name: 'Primary navigation' })).toBeVisible();
    await expect(page.getByRole('main')).toBeVisible();
    await expectNoViolations(page, 'dashboard');
  });

  test('subscribers, billing and tickets pages have no WCAG A/AA violations', async ({ page }) => {
    test.setTimeout(240_000);
    await login(page, admin);
    for (const [path, heading] of [
      ['/subscribers', /Subscriber/i],
      ['/billing', /Billing/i],
      ['/tickets', /Ticket/i],
    ] as const) {
      await gotoStable(page, path);
      await expect(page.getByRole('heading', { level: 1 })).toContainText(heading);
      await expectNoViolations(page, path);
    }
  });

  test('reseller portal has no WCAG A/AA violations', async ({ page }) => {
    test.setTimeout(240_000);
    await login(page, reseller);
    await gotoStable(page, '/resellers');
    await expect(page.locator('h1')).toContainText('Reseller Portal');
    await expectNoViolations(page, 'reseller portal');
  });

  test('keyboard users can open and close the command palette', async ({ page }) => {
    await login(page, admin);
    await gotoStable(page, '/');
    await expect(page.getByRole('main')).toBeVisible();

    await page.keyboard.press('Control+K');
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('textbox', { name: /Jump to page or action/i })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole('main')).toBeVisible();
  });
});
