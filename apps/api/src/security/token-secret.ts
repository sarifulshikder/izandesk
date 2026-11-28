/**
 * Portal/captive tokens must never fall back to a well-known development
 * secret. Production already fails closed via the startup guard; this makes
 * the token modules themselves fail closed everywhere unless an operator has
 * deliberately supplied JWT_SECRET.
 */
export function getJwtSecret(): string {
  const secret = process.env.JWT_SECRET;
  if (!secret || secret.length < 16) {
    throw new Error('JWT_SECRET must be configured (at least 16 characters) before portal or captive tokens can be issued');
  }
  return secret;
}
