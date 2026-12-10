import { pool } from '../db';

export interface ResellerScope {
  restricted: boolean;
  uuid: string | null;
}

export type ClientScopeType = 'ALL' | 'AREA' | 'ZONE' | 'RESELLER';

export interface ClientScope {
  restricted: boolean;
  /** True when the caller is restricted but the scope cannot be resolved. */
  empty: boolean;
  scopeType: ClientScopeType;
  scopeId: string | null;
  resellerUuid: string | null;
}

/** Resolve the caller's reseller ownership. Never trusts a client-supplied id. */
export async function resellerScope(req: any): Promise<ResellerScope> {
  const user = req.user || {};
  if (user.role !== 'RESELLER') return { restricted: false, uuid: null };
  const code = String(user.resellerId ?? '').trim();
  if (!code) return { restricted: true, uuid: null };
  const r = await pool.query(
    'SELECT id FROM resellers WHERE id::text=$1 OR lower(code)=lower($1) OR lower(subdomain)=lower($1) LIMIT 1',
    [code],
  );
  return { restricted: true, uuid: r.rows[0]?.id || null };
}

/**
 * Unified subscriber access scope for staff client scoping and reseller
 * ownership. Staff scope is stored on `staff_users.scope_type/scope_id` and is
 * refreshed from the database on every authenticated request.
 */
export async function clientScope(req: any): Promise<ClientScope> {
  const user = req.user || {};
  if (user.role === 'RESELLER') {
    const scope = await resellerScope(req);
    return {
      restricted: true,
      empty: !scope.uuid,
      scopeType: 'RESELLER',
      scopeId: scope.uuid,
      resellerUuid: scope.uuid,
    };
  }
  const rawType = String(user.scopeType || 'ALL').toUpperCase();
  const scopeType: ClientScopeType = rawType === 'AREA' || rawType === 'ZONE' || rawType === 'RESELLER' ? rawType : 'ALL';
  const scopeId = user.scopeId ? String(user.scopeId) : null;
  if (scopeType === 'ALL') {
    return { restricted: false, empty: false, scopeType, scopeId: null, resellerUuid: null };
  }
  return {
    restricted: true,
    empty: !scopeId,
    scopeType,
    scopeId,
    resellerUuid: scopeType === 'RESELLER' ? scopeId : null,
  };
}

/**
 * True for staff accounts restricted to an area/zone/reseller client scope.
 * Org-wide modules (finance, HR, payroll-heavy reports) must deny these
 * accounts outright — their queries have no per-area dimension to filter by.
 * SUPER_ADMIN is never scoped here (super admins are not client-scoped).
 */
export function isScopedStaffUser(req: any): boolean {
  const user = req?.user || {};
  if (user.role === 'SUPER_ADMIN') return false;
  const t = String(user.scopeType || 'ALL').toUpperCase();
  return t === 'AREA' || t === 'ZONE' || t === 'RESELLER';
}

/**
 * Append a scope predicate to an existing WHERE clause. Params are mutated so
 * callers can keep using positional placeholders. Returns an empty string when
 * the caller is unrestricted.
 */
export function scopeWhere(scope: ClientScope, alias = 's', params: any[] = []): string {
  if (!scope || !scope.restricted) return '';
  if (scope.empty || !scope.scopeId) return 'FALSE';
  if (scope.scopeType === 'AREA') {
    params.push(scope.scopeId);
    const p = `$${params.length}`;
    return `(${alias}.area_id=${p} OR ${alias}.zone_id IN (SELECT z.id FROM zones z WHERE z.area_id=${p}))`;
  }
  if (scope.scopeType === 'ZONE') {
    params.push(scope.scopeId);
    return `${alias}.zone_id=$${params.length}`;
  }
  params.push(scope.scopeId);
  return `${alias}.reseller_id=$${params.length}`;
}

/** Combine a scope predicate with an existing (possibly empty) WHERE clause. */
export function addScope(whereSql: string, scope: ClientScope, alias = 's', params: any[] = []): string {
  const predicate = scopeWhere(scope, alias, params);
  if (!predicate) return whereSql;
  return whereSql ? `${whereSql} AND ${predicate}` : `WHERE ${predicate}`;
}

/**
 * Restrict a table that only carries a subscriber id (payments, invoices,
 * suspension logs) by resolving it through `subscribers`. `idExpr` is the
 * fully-qualified subscriber-id column, e.g. `p.subscriber_id`.
 */
export function subscriberIdScope(scope: ClientScope, idExpr: string, params: any[] = []): string {
  if (!scope || !scope.restricted) return '';
  if (scope.empty || !scope.scopeId) return 'FALSE';
  const predicate = scopeWhere(scope, 'ss', params);
  return `${idExpr} IN (SELECT ss.id FROM subscribers ss WHERE ${predicate})`;
}

/**
 * Fail closed for scoped users: an unresolvable scope is denied, and a
 * subscriber outside the caller's area/zone/reseller is treated as missing.
 * Sends the response and returns false when access must be blocked.
 */
export async function assertSubscriberOwnership(req: any, res: any, subscriberId: string): Promise<boolean> {
  const scope = await clientScope(req);
  if (!scope.restricted) return true;
  if (scope.empty || !subscriberId) {
    res.status(403).json({ message: 'No client scope is linked to this login' });
    return false;
  }
  const params: any[] = [subscriberId];
  const predicate = scopeWhere(scope, 's', params);
  const r = await pool.query(`SELECT s.id FROM subscribers s WHERE s.id=$1 AND ${predicate}`, params);
  if (!r.rows[0]) {
    res.status(404).json({ message: 'Subscriber not found' });
    return false;
  }
  return true;
}
