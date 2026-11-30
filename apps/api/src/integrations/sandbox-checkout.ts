/**
 * Public, same-origin sandbox checkout URLs.
 *
 * The old synthetic checkout pointed at `sandbox-payments.izandesk.local`, an
 * internal-only hostname. Public visitors cannot resolve it. Sandbox checkouts
 * now open a page on the customer portal origin; that page asks the API to
 * submit a signed webhook, so no money is marked as received in the browser.
 */

const DEFAULT_PUBLIC_BASE_URL = 'https://izandesk.duckdns.org';

export function publicBaseUrl(overrideOrigin?: string | null): string {
  const candidates = [process.env.PUBLIC_BASE_URL, process.env.PORTAL_URL, process.env.CAPTIVE_PORTAL_BASE_URL, overrideOrigin];
  for (const raw of candidates) {
    if (!raw) continue;
    try {
      const parsed = new URL(String(raw));
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return parsed.origin;
    } catch {
      // Ignore malformed configuration and try the next source.
    }
  }
  return DEFAULT_PUBLIC_BASE_URL;
}

/** Only same-origin relative destinations are allowed after sandbox checkout. */
export function safeReturnTo(value: unknown, overrideOrigin?: string | null): string {
  const fallback = '/portal';
  if (!value) return fallback;
  const raw = String(value).trim();
  if (!raw || raw.includes('\\') || /[\r\n]/.test(raw)) return fallback;
  const allowed = publicBaseUrl(overrideOrigin);
  try {
    const candidate = new URL(raw, allowed);
    if (!['http:', 'https:'].includes(candidate.protocol)) return fallback;
    if (candidate.origin !== allowed) return fallback;
    const dest = `${candidate.pathname}${candidate.search}${candidate.hash}` || fallback;
    return dest.startsWith('/') && !dest.startsWith('//') ? dest : fallback;
  } catch {
    return fallback;
  }
}

export function sandboxCheckoutUrl(paymentRef: string, amount: number, gateway: string, returnTo?: unknown, overrideOrigin?: string | null): string {
  const query = new URLSearchParams({
    payment_ref: String(paymentRef),
    amount: String(amount),
    gateway: String(gateway),
    return_to: safeReturnTo(returnTo, overrideOrigin),
  });
  return `${publicBaseUrl(overrideOrigin)}/portal/sandbox-checkout?${query.toString()}`;
}

export function isSandboxCheckoutUrl(value: unknown): boolean {
  try {
    return new URL(String(value || '')).pathname === '/portal/sandbox-checkout';
  } catch {
    return false;
  }
}
