/**
 * Server-issued MCP confirmation tokens.
 *
 * A mutating MCP call used to require only `confirm: true` — a flag the
 * calling agent supplies itself, which proves nothing about human approval.
 * Instead, a human with an interactive session mints a short-lived token via
 * POST /api/mcp/confirm-token (step-up enforced where configured), bound to
 * the exact actor + tool + argument hash. The agent must then present that
 * token with confirm:true. Tampering with any argument, tool, or actor
 * invalidates it, and it expires in 5 minutes.
 */
import crypto = require('crypto');
import jwt = require('jsonwebtoken');
import { getJwtSecret } from '../security/token-secret';

export const MCP_CONFIRM_TTL_SEC = 300;

function canonical(value: any): any {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    const out: Record<string, any> = {};
    for (const k of Object.keys(value).sort()) out[k] = canonical(value[k]);
    return out;
  }
  return value;
}

/** Hash of the tool arguments, excluding the confirm fields themselves. */
export function mcpArgsHash(args: any): string {
  const clean: Record<string, any> = {};
  if (args && typeof args === 'object' && !Array.isArray(args)) {
    for (const [k, v] of Object.entries(args)) {
      if (k === 'confirm' || k === 'confirm_token') continue;
      clean[k] = v;
    }
  }
  return crypto.createHash('sha256').update(JSON.stringify(canonical(clean))).digest('hex');
}

export function issueMcpConfirmToken(opts: { actorId: string; tool: string; args: any; ttlSec?: number }): string {
  return jwt.sign(
    {
      sub: String(opts.actorId || ''),
      purpose: 'mcp_confirm',
      tool: String(opts.tool || ''),
      args_hash: mcpArgsHash(opts.args),
    },
    getJwtSecret(),
    { expiresIn: Number.isFinite(opts.ttlSec) ? Math.floor(opts.ttlSec as number) : MCP_CONFIRM_TTL_SEC },
  );
}

export function verifyMcpConfirmToken(token: string | undefined, opts: { actorId: string; tool: string; args: any }): boolean {
  if (!token) return false;
  try {
    const payload = jwt.verify(token, getJwtSecret()) as any;
    return payload.purpose === 'mcp_confirm'
      && String(payload.sub || '') === String(opts.actorId || '')
      && String(payload.tool || '') === String(opts.tool || '')
      && String(payload.args_hash || '') === mcpArgsHash(opts.args);
  } catch { return false; }
}
