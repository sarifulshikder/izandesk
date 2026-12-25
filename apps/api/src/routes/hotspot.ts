import { Router } from 'express';
import { pool } from '../db';
import { asyncHandler, ValidationError } from './helpers';
import crypto = require('crypto');
import { auditLog, reqActor } from '../integrations/audit';
import { resellerScope } from './subscriber-scope';
import { hashPortalPin } from '../integrations/hotspot-portal';
import { syncVoucherToRadius } from '../integrations/hotspot-radius';
import { HOTSPOT_PACKAGE_PROFILE } from '../integrations/hotspot-purchase';

const router: Router = Router();

function guard(req:any,res:any, roles=['SUPER_ADMIN','BILLING_OPERATOR','RESELLER']){ if(!roles.includes(String((req as any).user?.role||''))){ res.status(403).json({message:'Forbidden'}); return false;} return true; }
function makeCode(){ return crypto.randomBytes(8).toString('hex').toUpperCase(); }
function isReseller(req:any){ return String((req as any).user?.role || '') === 'RESELLER'; }

/** True when a voucher is unassigned or belongs to the given reseller. */
export function voucherOwnedBy(v:any, resellerUuid:string|null){ return !resellerUuid || !v?.reseller_id || String(v.reseller_id) === String(resellerUuid); }

/** Resolve the caller's reseller UUID (null for unrestricted staff). */
export async function callerResellerUuid(req:any): Promise<string|null> {
  if (String((req as any).user?.role || '') !== 'RESELLER') return null;
  const s = await resellerScope(req);
  return s.uuid;
}

router.get('/vouchers', asyncHandler(async (req,res)=>{
  if(!guard(req,res)) return; const { status, batch_no, q } = req.query as any;
  const where:string[]=[]; const params:any[]=[];
  // Reseller callers only ever see their own vouchers (codes included).
  if (isReseller(req)) {
    const uuid = await callerResellerUuid(req);
    if (!uuid) return res.json({ok:true,data:[]});
    params.push(uuid); where.push(`v.reseller_id=$${params.length}`);
  }
  if(status){ params.push(status); where.push(`v.status=$${params.length}`); }
  if(batch_no){ params.push(batch_no); where.push(`v.batch_no=$${params.length}`); }
  if(q){ params.push(`%${String(q).toLowerCase()}%`); where.push(`(lower(v.code) LIKE $${params.length} OR lower(COALESCE(v.plan_name,'')) LIKE $${params.length})`); }
  const sql=where.length?`WHERE ${where.join(' AND ')}`:'';
  const r=await pool.query(`SELECT v.*, s.full_name as subscriber_name, s.client_code, res.name as reseller_name
    FROM hotspot_vouchers v LEFT JOIN subscribers s ON s.id=v.subscriber_id LEFT JOIN resellers res ON res.id=v.reseller_id
    ${sql} ORDER BY v.created_at DESC LIMIT 2000`, params);
  res.json({ok:true,data:r.rows});
}));

router.post('/vouchers/generate', asyncHandler(async (req,res)=>{
  if(!guard(req,res,['SUPER_ADMIN','BILLING_OPERATOR'])) return; const b=req.body||{};
  const count = b.count == null ? 1 : Number(b.count);
  if (!Number.isInteger(count) || count < 1 || count > 1000) throw new ValidationError('count must be an integer between 1 and 1000');
  const price = b.price == null ? 0 : Number(b.price);
  if (!Number.isFinite(price) || price < 0) throw new ValidationError('price must be a non-negative number');
  const durationHours = b.duration_hours == null ? null : Number(b.duration_hours);
  if (durationHours !== null && (!Number.isInteger(durationHours) || durationHours <= 0 || durationHours > 8760)) throw new ValidationError('duration_hours must be an integer between 1 and 8760');
  const dataLimitMb = b.data_limit_mb == null ? null : Number(b.data_limit_mb);
  if (dataLimitMb !== null && (!Number.isInteger(dataLimitMb) || dataLimitMb < 0 || dataLimitMb > 1_000_000_000)) throw new ValidationError('data_limit_mb must be a non-negative integer');
  if (b.prefix != null && (String(b.prefix).trim().length > 32 || !/^[A-Za-z0-9_-]*$/.test(String(b.prefix)))) throw new ValidationError('prefix must be 32 characters or fewer (letters, numbers, _ and -)');
  const rawBatch = b.batch_no == null ? '' : String(b.batch_no).trim();
  if (rawBatch.length > 64 || (rawBatch && /[\r\n]/.test(rawBatch))) throw new ValidationError('batch_no must be 64 characters or fewer');
  const batch = rawBatch || `BATCH-${Date.now()}`;
  const packageName = String(b.package_name||'').trim() || HOTSPOT_PACKAGE_PROFILE;
  const client = await pool.connect();
  const rows:any[]=[];
  try {
    await client.query('BEGIN');
    for(let i=0;i<count;i++){
      let inserted: any = null;
      for (let attempt = 0; attempt < 6 && !inserted; attempt++) {
        const code = b.prefix ? `${b.prefix}${makeCode()}` : makeCode();
        const r = await client.query(
          `INSERT INTO hotspot_vouchers(batch_no,code,plan_name,package_name,price,duration_hours,data_limit_mb,status,reseller_id,notes)
           VALUES($1,$2,$3,$4,$5,$6,$7,'AVAILABLE',$8,$9) ON CONFLICT (code) DO NOTHING RETURNING *`,
          // package_name drives the ROUTER hotspot profile at redeem time. The
          // staff UI has no package field, so default to the hotspot profile —
          // an empty value used to derive the profile from plan_name (e.g.
          // "1 Day") and hard-fail provisioning with "input does not match any
          // value of profile".
          [batch, code, b.plan_name||null, packageName, price, durationHours, dataLimitMb, b.reseller_id||null, b.notes||null],
        );
        if (r.rows[0]) inserted = r.rows[0];
      }
      if (!inserted) throw new Error('Could not generate a unique voucher code');
      rows.push(inserted);
    }
    await client.query('COMMIT');
  } catch (e) {
    try { await client.query('ROLLBACK'); } catch { /* closed */ }
    throw e;
  } finally {
    client.release();
  }
  await auditLog({ ...reqActor(req), action:'HOTSPOT_VOUCHERS_GENERATE', entity_type:'hotspot_batch', entity_id:batch, details:{count,batch} });
  res.status(201).json({ok:true,batch_no:batch,count:rows.length,data:rows});
}));

router.post('/vouchers/:id/sell', asyncHandler(async (req,res)=>{
  if(!guard(req,res,['SUPER_ADMIN','BILLING_OPERATOR','RESELLER'])) return; const b=req.body||{};
  const client = await pool.connect();
  let v: any;
  try {
    await client.query('BEGIN');
    let effectiveResellerId = b.reseller_id||null;
    const existing = (await client.query('SELECT * FROM hotspot_vouchers WHERE id=$1 FOR UPDATE',[req.params.id])).rows[0];
    if (!existing) { await client.query('ROLLBACK'); return res.status(404).json({message:'Not found'}); }
    if (isReseller(req)) {
      const uuid = await callerResellerUuid(req);
      if (!uuid) { await client.query('ROLLBACK'); return res.status(403).json({message:'No reseller account is linked to this login'}); }
      if (!voucherOwnedBy(existing, uuid)) { await client.query('ROLLBACK'); return res.status(403).json({message:'Voucher belongs to another reseller'}); }
      if (b.subscriber_id) {
        const sub=(await client.query('SELECT reseller_id FROM subscribers WHERE id=$1',[b.subscriber_id])).rows[0];
        if (sub && sub.reseller_id && String(sub.reseller_id) !== String(uuid)) { await client.query('ROLLBACK'); return res.status(403).json({message:'Subscriber belongs to another reseller'}); }
      }
      effectiveResellerId = uuid;
    } else if (b.subscriber_id) {
      const sub=(await client.query('SELECT id FROM subscribers WHERE id=$1',[b.subscriber_id])).rows[0];
      if (!sub) { await client.query('ROLLBACK'); return res.status(400).json({message:'Subscriber not found'}); }
    }
    const r=await client.query(`UPDATE hotspot_vouchers SET status='SOLD', sold_at=now(), subscriber_id=$2, reseller_id=COALESCE($3,reseller_id), notes=COALESCE($4,notes) WHERE id=$1 AND status='AVAILABLE' RETURNING *`,
      [req.params.id, b.subscriber_id||null, effectiveResellerId, b.notes||null]);
    if(!r.rows[0]) { await client.query('ROLLBACK'); return res.status(400).json({message:'Voucher not available or not found'}); }
    v = r.rows[0];
    if(Number(v.price||0)>0){
      await client.query(`INSERT INTO finance_transactions(txn_date,txn_type,method,amount,currency,reference_type,reference_id,subscriber_id,reseller_id,description,created_by) VALUES(CURRENT_DATE,'INCOME',$1,$2,'BDT','VOUCHER',$3,$4,$5,$6,$7)`,
        [b.method||'CASH', Number(v.price||0), v.id, v.subscriber_id||null, v.reseller_id||null, `Hotspot voucher sold ${v.code}`, (req as any).user?.email||'user']);
    }
    await client.query('COMMIT');
  } catch (e) {
    try { await client.query('ROLLBACK'); } catch { /* closed */ }
    throw e;
  } finally {
    client.release();
  }
  await auditLog({ ...reqActor(req), action:'HOTSPOT_VOUCHER_SELL', entity_type:'hotspot_voucher', entity_id:v.id, details:{code:v.code,price:v.price} });
  res.json({ok:true,data:v});
}));

router.post('/vouchers/:id/activate', asyncHandler(async (req,res)=>{
  if(!guard(req,res)) return; const b=req.body||{};
  const v0=(await pool.query('SELECT * FROM hotspot_vouchers WHERE id=$1',[req.params.id])).rows[0]; if(!v0) return res.status(404).json({message:'Not found'});
  const status0 = String(v0.status || '').toUpperCase();
  if (!['AVAILABLE', 'SOLD'].includes(status0)) {
    return res.status(409).json({message:`Voucher is ${status0 || 'not available'} and cannot be activated; sell a new voucher instead`});
  }
  if (isReseller(req)) {
    const uuid = await callerResellerUuid(req);
    if (!uuid) return res.status(403).json({message:'No reseller account is linked to this login'});
    if (!voucherOwnedBy(v0, uuid)) return res.status(403).json({message:'Voucher belongs to another reseller'});
  }
  const requestedHours = isReseller(req) ? (v0.duration_hours ?? 24) : (b.duration_hours ?? v0.duration_hours ?? 24);
  const hours = Number(requestedHours);
  if (!Number.isFinite(hours) || hours <= 0 || hours > 8760) throw new ValidationError('duration_hours must be greater than 0 and at most 8760');
  const claimResellerId = isReseller(req) ? await callerResellerUuid(req) : null;
  const r=await pool.query(`UPDATE hotspot_vouchers SET status='ACTIVE', activated_at=now(), expires_at=now() + ($2 || ' hours')::interval, subscriber_id=COALESCE($3,subscriber_id), mac_address=COALESCE($4,mac_address), reseller_id=COALESCE($5,reseller_id) WHERE id=$1 AND status IN ('AVAILABLE','SOLD') RETURNING *`,
    [req.params.id, String(hours), b.subscriber_id||null, b.mac_address||null, claimResellerId]);
  if (!r.rows[0]) return res.status(409).json({message:'Voucher state changed — reload and retry'});
  const sync = await syncVoucherToRadius(r.rows[0], true);
  await auditLog({ ...reqActor(req), action:'HOTSPOT_VOUCHER_ACTIVATE', entity_type:'hotspot_voucher', entity_id:req.params.id, details:{hours, radius_sync: sync} });
  res.json({ok:true,data:r.rows[0], sync});
}));

router.post('/vouchers/:id/expire', asyncHandler(async (req,res)=>{
  if(!guard(req,res,['SUPER_ADMIN','BILLING_OPERATOR'])) return;
  const r=await pool.query(`UPDATE hotspot_vouchers SET status='EXPIRED', expires_at=now() WHERE id=$1 RETURNING *`, [req.params.id]);
  if(!r.rows[0]) return res.status(404).json({message:'Not found'});
  const sync = await syncVoucherToRadius(r.rows[0], false);
  await auditLog({ ...reqActor(req), action:'HOTSPOT_VOUCHER_EXPIRE', entity_type:'hotspot_voucher', entity_id:req.params.id, details:{radius_sync:sync} });
  res.json({ok:true,data:r.rows[0], sync});
}));

router.post('/vouchers/:id/sync-radius', asyncHandler(async (req,res)=>{
  if(!guard(req,res,['SUPER_ADMIN','BILLING_OPERATOR'])) return;
  const v=(await pool.query('SELECT * FROM hotspot_vouchers WHERE id=$1',[req.params.id])).rows[0];
  if(!v) return res.status(404).json({message:'Not found'});
  const active = ['ACTIVE','SOLD'].includes(String(v.status).toUpperCase());
  const sync = await syncVoucherToRadius(v, active);
  res.json({ok:true,data:v,sync});
}));

router.post('/vouchers/sync-radius/batch', asyncHandler(async (req,res)=>{
  if(!guard(req,res,['SUPER_ADMIN','BILLING_OPERATOR'])) return;
  const b=req.body||{};
  const rows=(await pool.query(`SELECT * FROM hotspot_vouchers WHERE ($1::text IS NULL OR batch_no=$1) ORDER BY created_at DESC LIMIT 1000`, [b.batch_no||null])).rows;
  let ok=0, fail=0;
  for(const v of rows){ const active=['ACTIVE','SOLD'].includes(String(v.status).toUpperCase()); const r=await syncVoucherToRadius(v, active); if(r.ok) ok++; else fail++; }
  res.json({ok:true,synced:ok,failed:fail,total:rows.length});
}));

router.get('/summary', asyncHandler(async (req,res)=>{
  if(!guard(req,res,['SUPER_ADMIN','BILLING_OPERATOR','RESELLER'])) return;
  let where = '';
  const params: any[] = [];
  if (isReseller(req)) {
    const uuid = await callerResellerUuid(req);
    if (!uuid) return res.json({ok:true,data:{total:0,available:0,sold:0,active:0,used:0,expired:0,revenue:0}});
    params.push(uuid); where = 'WHERE reseller_id=$1';
  }
  const r=await pool.query(`SELECT COUNT(*)::int as total, COUNT(*) FILTER (WHERE status='AVAILABLE')::int as available, COUNT(*) FILTER (WHERE status='SOLD')::int as sold,
    COUNT(*) FILTER (WHERE status='ACTIVE')::int as active, COUNT(*) FILTER (WHERE status='USED')::int as used, COUNT(*) FILTER (WHERE status='EXPIRED')::int as expired,
    COALESCE(SUM(price) FILTER (WHERE status IN ('SOLD','ACTIVE','USED')),0)::numeric(14,2) as revenue FROM hotspot_vouchers ${where}`, params);
  res.json({ok:true,data:r.rows[0]});
}));

router.get('/reconciliation', asyncHandler(async (req,res)=>{
  if(!guard(req,res,['SUPER_ADMIN','BILLING_OPERATOR','RESELLER'])) return;
  let where = '';
  let fwhere = '';
  const params: any[] = [];
  if (isReseller(req)) {
    const uuid = await callerResellerUuid(req);
    if (!uuid) return res.json({ok:true,data:{summary:null,finance_voucher_income:0,batches:[]}});
    params.push(uuid); where = 'WHERE reseller_id=$1'; fwhere = ' AND reseller_id=$1';
  }
  const [sum, byBatch, finance] = await Promise.all([
    pool.query(`SELECT COUNT(*)::int total, COALESCE(SUM(price) FILTER (WHERE status IN ('SOLD','ACTIVE','USED')),0)::numeric(14,2) sold_value FROM hotspot_vouchers ${where}`, params),
    pool.query(`SELECT batch_no, COUNT(*)::int count, COALESCE(SUM(price) FILTER (WHERE status IN ('SOLD','ACTIVE','USED')),0)::numeric(14,2) sold_value FROM hotspot_vouchers ${where} GROUP BY batch_no ORDER BY MIN(created_at) DESC LIMIT 50`, params),
    pool.query(`SELECT COALESCE(SUM(amount),0)::numeric(14,2) as income FROM finance_transactions WHERE reference_type='VOUCHER' AND txn_type='INCOME'${fwhere}`, params),
  ]);
  res.json({ok:true,data:{ summary:sum.rows[0], finance_voucher_income:finance.rows[0]?.income||0, batches:byBatch.rows }});
}));

// ---- Hotspot portal user registry (mobile number + static PIN) ----
// Separate from PPPoE subscribers: Wi-Fi hotspot accounts. PIN is stored only as
// a bcrypt hash and is never returned (only a has_pin flag / last-used metadata).
const REGISTRY_ROLES = ['SUPER_ADMIN','BILLING_OPERATOR','NOC_ENGINEER'];
const REGISTRY_WRITE_ROLES = ['SUPER_ADMIN','BILLING_OPERATOR'];
const PORTAL_USER_STATUSES = ['ACTIVE', 'SUSPENDED'];
function normalizePhone(p:any){ return String(p||'').trim().replace(/[\s-]/g,''); }
function validPhone(p:any){ return /^\+?\d{10,15}$/.test(String(p||'')); }
function validPin(p:any){ const s=String(p||''); return s.length>=6 && s.length<=32; }
function cleanProfile(p:any, fallback = HOTSPOT_PACKAGE_PROFILE){ const s=String(p ?? '').trim(); return /^[A-Za-z0-9_.-]{1,64}$/.test(s) ? s : fallback; }

router.get('/users', asyncHandler(async (req,res)=>{
  if(!guard(req,res,REGISTRY_ROLES)) return;
  const { q, status } = req.query as any;
  const where:string[]=[]; const params:any[]=[];
  if(q){ params.push(`%${String(q).toLowerCase()}%`); where.push(`(lower(u.phone) LIKE $${params.length} OR lower(COALESCE(u.name,'')) LIKE $${params.length})`); }
  if(status){ params.push(status); where.push(`u.status=$${params.length}`); }
  const sql=where.length?`WHERE ${where.join(' AND ')}`:'';
  const r=await pool.query(`SELECT u.id,u.phone,u.name,u.profile,u.plan_name,u.status,u.valid_until,u.notes,
      u.last_login_at,u.last_mac,u.last_ip,u.created_at,u.updated_at,
      (SELECT count(*)::int FROM hotspot_sessions s WHERE s.portal_user_id=u.id AND s.status='ACTIVE') AS active_sessions
    FROM hotspot_portal_users u ${sql} ORDER BY u.created_at DESC LIMIT 2000`, params);
  res.json({ok:true,data:r.rows,package_profile:HOTSPOT_PACKAGE_PROFILE});
}));

router.post('/users', asyncHandler(async (req,res)=>{
  if(!guard(req,res,REGISTRY_WRITE_ROLES)) return;
  const b=req.body||{};
  const phone=normalizePhone(b.phone);
  if(!phone) return res.status(400).json({message:'phone is required'});
  if(!validPhone(phone)) return res.status(400).json({message:'phone must be a valid mobile number (10-15 digits)'});
  if(!validPin(b.pin)) return res.status(400).json({message:'PIN must be 6-32 characters'});
  const status = String(b.status||'ACTIVE').toUpperCase();
  if (!PORTAL_USER_STATUSES.includes(status)) return res.status(400).json({message:`status must be one of: ${PORTAL_USER_STATUSES.join(', ')}`});
  const dup=await pool.query('SELECT id FROM hotspot_portal_users WHERE phone=$1',[phone]);
  if(dup.rows[0]) return res.status(409).json({message:'A hotspot user with this phone already exists'});
  const pin_hash=await hashPortalPin(String(b.pin));
  const r=await pool.query(`INSERT INTO hotspot_portal_users(phone,pin_hash,name,profile,plan_name,status,valid_until,notes)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id,phone,name,profile,plan_name,status,valid_until,notes,created_at`,
    [phone,pin_hash,b.name||null,cleanProfile(b.profile),b.plan_name||null,status,b.valid_until||null,b.notes||null]);
  await auditLog({ ...reqActor(req), action:'HOTSPOT_PORTAL_USER_CREATE', entity_type:'hotspot_portal_user', entity_id:r.rows[0].id, details:{ phone } });
  res.status(201).json({ok:true,data:r.rows[0]});
}));

router.put('/users/:id', asyncHandler(async (req,res)=>{
  if(!guard(req,res,REGISTRY_WRITE_ROLES)) return;
  const b=req.body||{};
  const existing=(await pool.query('SELECT * FROM hotspot_portal_users WHERE id=$1',[req.params.id])).rows[0];
  if(!existing) return res.status(404).json({message:'Not found'});
  const sets:string[]=[]; const params:any[]=[req.params.id];
  const push=(col:string,val:any)=>{ params.push(val); sets.push(`${col}=$${params.length}`); };
  if(b.phone!==undefined){ const p=normalizePhone(b.phone); if(!p) return res.status(400).json({message:'phone cannot be empty'});
    if(!validPhone(p)) return res.status(400).json({message:'phone must be a valid mobile number (10-15 digits)'});
    const dup=await pool.query('SELECT id FROM hotspot_portal_users WHERE phone=$1 AND id<>$2',[p,req.params.id]);
    if(dup.rows[0]) return res.status(409).json({message:'Another hotspot user already uses this phone'}); push('phone',p); }
  if(b.pin!==undefined && String(b.pin)!==''){ if(!validPin(b.pin)) return res.status(400).json({message:'PIN must be 6-32 characters'}); push('pin_hash',await hashPortalPin(String(b.pin))); }
  if(b.name!==undefined) push('name',b.name||null);
  if(b.profile!==undefined) push('profile',cleanProfile(b.profile));
  if(b.plan_name!==undefined) push('plan_name',b.plan_name||null);
  if(b.status!==undefined){ const st=String(b.status||'').toUpperCase(); if(!PORTAL_USER_STATUSES.includes(st)) return res.status(400).json({message:`status must be one of: ${PORTAL_USER_STATUSES.join(', ')}`}); push('status',st); }
  if(b.valid_until!==undefined) push('valid_until',b.valid_until||null);
  if(b.notes!==undefined) push('notes',b.notes||null);
  if(!sets.length) return res.status(400).json({message:'No fields to update'});
  sets.push('updated_at=now()');
  const r=await pool.query(`UPDATE hotspot_portal_users SET ${sets.join(',')} WHERE id=$1 RETURNING id,phone,name,profile,plan_name,status,valid_until,notes,updated_at`,params);
  await auditLog({ ...reqActor(req), action:'HOTSPOT_PORTAL_USER_UPDATE', entity_type:'hotspot_portal_user', entity_id:req.params.id, details:{ fields:Object.keys(b).filter(k=>k!=='pin') } });
  res.json({ok:true,data:r.rows[0]});
}));

router.delete('/users/:id', asyncHandler(async (req,res)=>{
  if(!guard(req,res,REGISTRY_WRITE_ROLES)) return;
  const existing=(await pool.query('SELECT id,phone FROM hotspot_portal_users WHERE id=$1',[req.params.id])).rows[0];
  if(!existing) return res.status(404).json({message:'Not found'});
  await pool.query('DELETE FROM hotspot_portal_users WHERE id=$1',[req.params.id]);
  await auditLog({ ...reqActor(req), action:'HOTSPOT_PORTAL_USER_DELETE', entity_type:'hotspot_portal_user', entity_id:req.params.id, details:{ phone:existing.phone } });
  res.json({ok:true});
}));

export default router;
