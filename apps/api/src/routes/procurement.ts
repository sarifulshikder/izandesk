import { Router } from 'express';
import { pool } from '../db';
import { asyncHandler, ValidationError } from './helpers';
import { auditLog, reqActor } from '../integrations/audit';
import { getBusinessDateYmd } from '../integrations/settings';
import { isScopedStaffUser } from './subscriber-scope';

const router: Router = Router();
function guard(req:any,res:any, roles=['SUPER_ADMIN','BILLING_OPERATOR']){ if(isScopedStaffUser(req)){ res.status(403).json({message:'Scoped staff accounts cannot access organisation-wide procurement data'}); return false;} if(!roles.includes(String((req as any).user?.role||''))){ res.status(403).json({message:'Forbidden'}); return false;} return true; }

router.get('/vendors', asyncHandler(async (req,res)=>{ if(!guard(req,res,['SUPER_ADMIN','BILLING_OPERATOR','NOC_ENGINEER'])) return; const r=await pool.query('SELECT * FROM vendors ORDER BY created_at DESC'); res.json({ok:true,data:r.rows}); }));
router.post('/vendors', asyncHandler(async (req,res)=>{ if(!guard(req,res)) return; const b=req.body||{}; if(!b.name) return res.status(400).json({message:'name required'}); const r=await pool.query('INSERT INTO vendors(name,company_name,phone,email,address,category,status) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *',[b.name,b.company_name||null,b.phone||null,b.email||null,b.address||null,b.category||null,b.status||'ACTIVE']); await auditLog({ ...reqActor(req), action:'VENDOR_CREATE', entity_type:'vendor', entity_id:r.rows[0].id, details:{name:b.name} }); res.status(201).json({ok:true,data:r.rows[0]}); }));
router.put('/vendors/:id', asyncHandler(async (req,res)=>{ if(!guard(req,res)) return; const b=req.body||{}; const r=await pool.query('UPDATE vendors SET name=COALESCE($1,name),company_name=$2,phone=$3,email=$4,address=$5,category=$6,status=COALESCE($7,status) WHERE id=$8 RETURNING *',[b.name??null,b.company_name??null,b.phone??null,b.email??null,b.address??null,b.category??null,b.status??null,req.params.id]); if(!r.rows[0]) return res.status(404).json({message:'Not found'}); res.json({ok:true,data:r.rows[0]}); }));

router.get('/purchases', asyncHandler(async (req,res)=>{
  if(!guard(req,res,['SUPER_ADMIN','BILLING_OPERATOR','NOC_ENGINEER'])) return;
  const r=await pool.query(`SELECT p.*, v.name as vendor_name, w.name as warehouse_name FROM purchases p LEFT JOIN vendors v ON v.id=p.vendor_id LEFT JOIN inventory_warehouses w ON w.id=p.warehouse_id ORDER BY p.purchase_date DESC, p.created_at DESC LIMIT 500`);
  res.json({ok:true,data:r.rows});
}));
router.get('/purchases/:id', asyncHandler(async (req,res)=>{
  if(!guard(req,res,['SUPER_ADMIN','BILLING_OPERATOR','NOC_ENGINEER'])) return;
  const p=(await pool.query('SELECT * FROM purchases WHERE id=$1',[req.params.id])).rows[0]; if(!p) return res.status(404).json({message:'Not found'});
  const items=await pool.query('SELECT * FROM purchase_items WHERE purchase_id=$1 ORDER BY id',[p.id]);
  res.json({ok:true,data:{...p, items: items.rows}});
}));
router.post('/purchases', asyncHandler(async (req,res)=>{
  if(!guard(req,res)) return; const b=req.body||{}; const items=Array.isArray(b.items)?b.items:[]; if(!items.length) return res.status(400).json({message:'items required'});
  const purchaseNo=b.purchase_no || `PO-${Date.now()}-${Math.random().toString(36).slice(2,5).toUpperCase()}`;
  let subtotal=0;
  const normalizedItems:any[]=[];
  for(const it of items){
    if (!it || typeof it !== 'object' || Array.isArray(it)) throw new ValidationError('each item must be an object');
    const qty=Number(it.qty);
    const unitCost=Number(it.unit_cost);
    if (!Number.isInteger(qty) || qty < 1) throw new ValidationError('item qty must be a positive integer');
    if (!Number.isFinite(unitCost) || unitCost < 0) throw new ValidationError('item unit_cost must be a non-negative number');
    normalizedItems.push({ ...it, qty, unit_cost: unitCost });
    subtotal += qty * unitCost;
  }
  const tax=Number(b.tax||0);
  if (!Number.isFinite(tax) || tax < 0) throw new ValidationError('tax must be a non-negative number');
  const total=subtotal+tax;
  const db=await pool.connect();
  let purchase:any;
  try{
    await db.query('BEGIN');
    purchase=(await db.query(`INSERT INTO purchases(purchase_no,vendor_id,warehouse_id,purchase_date,status,subtotal,tax,total,notes,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
      [purchaseNo,b.vendor_id||null,b.warehouse_id||null,b.purchase_date||new Date(),b.status||'DRAFT',subtotal,tax,total,b.notes||null,(req as any).user?.email||'user'])).rows[0];
    for(const it of normalizedItems) await db.query(`INSERT INTO purchase_items(purchase_id,item_name,category,sku,qty,unit_cost,total_cost,inventory_item_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8)`, [purchase.id,it.item_name||'Item',it.category||null,it.sku||null,it.qty,it.unit_cost,it.qty*it.unit_cost,it.inventory_item_id||null]);
    await db.query('COMMIT');
  }catch(e){ await db.query('ROLLBACK').catch(()=>{}); throw e; }
  finally{ db.release(); }
  await auditLog({ ...reqActor(req), action:'PURCHASE_CREATE', entity_type:'purchase', entity_id:purchase.id, details:{purchase_no:purchaseNo,total} });
  res.status(201).json({ok:true,data:purchase});
}));

router.post('/purchases/:id/receive', asyncHandler(async (req,res)=>{
  if(!guard(req,res)) return;
  const db=await pool.connect();
  let p:any, items:any[], received:any, duplicate=false;
  try{
    await db.query('BEGIN');
    p=(await db.query('SELECT * FROM purchases WHERE id=$1 FOR UPDATE',[req.params.id])).rows[0];
    if(!p){ await db.query('ROLLBACK'); return res.status(404).json({message:'Not found'}); }
    if(String(p.status).toUpperCase()==='RECEIVED'){ duplicate=true; received=p; await db.query('COMMIT'); }
    else {
      if(String(p.status).toUpperCase()==='CANCELLED'){ await db.query('ROLLBACK'); return res.status(400).json({message:'Cancelled purchase cannot be received'}); }
      items=(await db.query('SELECT * FROM purchase_items WHERE purchase_id=$1 ORDER BY id',[p.id])).rows;
      for(const it of items){
        const qty=Math.max(0,Math.floor(Number(it.qty||0)));
        if(it.inventory_item_id&&qty>0) for(let i=0;i<qty;i++){
          await db.query(`INSERT INTO inventory_serials(item_id,warehouse_id,serial_number,status,notes) VALUES($1,$2,$3,'IN_STOCK',$4)`,
            [it.inventory_item_id,p.warehouse_id||null,`${p.purchase_no}-${it.id}-${i+1}-${Math.random().toString(36).slice(2,5).toUpperCase()}`,`Received from purchase ${p.purchase_no}`]);
        }
      }
      received=(await db.query(`UPDATE purchases SET status='RECEIVED' WHERE id=$1 RETURNING *`,[p.id])).rows[0];
      await db.query(`INSERT INTO finance_transactions(txn_date,txn_type,amount,currency,reference_type,reference_id,vendor_id,description,created_by) VALUES(CURRENT_DATE,'EXPENSE',$1,'BDT','PURCHASE',$2,$3,$4,$5)`,
        [Number(received.total||0),received.id,received.vendor_id||null,`Purchase received ${received.purchase_no}`,(req as any).user?.email||'user']);
      await db.query('COMMIT');
    }
  }catch(e){ await db.query('ROLLBACK').catch(()=>{}); throw e; }
  finally{ db.release(); }
  if(duplicate) return res.json({ok:true,data:received,duplicate:true});
  await auditLog({ ...reqActor(req), action:'PURCHASE_RECEIVE', entity_type:'purchase', entity_id:received.id, details:{purchase_no:received.purchase_no,stocked:items.length} });
  res.json({ok:true,data:received});
}));

router.get('/assets', asyncHandler(async (req,res)=>{ if(!guard(req,res,['SUPER_ADMIN','BILLING_OPERATOR','NOC_ENGINEER'])) return; const r=await pool.query(`SELECT a.*, v.name as vendor_name, e.full_name as assigned_employee_name FROM assets a LEFT JOIN vendors v ON v.id=a.vendor_id LEFT JOIN hr_employees e ON e.id=a.assigned_to_employee_id ORDER BY a.created_at DESC`); res.json({ok:true,data:r.rows}); }));
router.post('/assets', asyncHandler(async (req,res)=>{ if(!guard(req,res)) return; const b=req.body||{}; if(!b.name) return res.status(400).json({message:'name required'}); const tag=b.asset_tag||`AST-${Date.now().toString().slice(-6)}`; const cost=Number(b.cost||0); const currentValue=b.current_value!=null?Number(b.current_value):cost; const depreciationRate=Number(b.depreciation_rate||0); if(!Number.isFinite(cost)||cost<0) throw new ValidationError('cost must be a non-negative number'); if(!Number.isFinite(currentValue)||currentValue<0) throw new ValidationError('current_value must be a non-negative number'); if(!Number.isFinite(depreciationRate)||depreciationRate<0||depreciationRate>100) throw new ValidationError('depreciation_rate must be between 0 and 100'); const r=await pool.query(`INSERT INTO assets(asset_tag,name,category,vendor_id,purchase_id,purchase_date,cost,current_value,status,location,assigned_to_employee_id,notes,depreciation_rate) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *`,
  [tag,b.name,b.category||null,b.vendor_id||null,b.purchase_id||null,b.purchase_date||null,cost,currentValue,b.status||'ACTIVE',b.location||null,b.assigned_to_employee_id||null,b.notes||null,depreciationRate]); await auditLog({ ...reqActor(req), action:'ASSET_CREATE', entity_type:'asset', entity_id:r.rows[0].id, details:{tag,name:b.name} }); res.status(201).json({ok:true,data:r.rows[0]}); }));
router.put('/assets/:id', asyncHandler(async (req,res)=>{ if(!guard(req,res)) return; const b=req.body||{};
  const currentValue=b.current_value!=null?Number(b.current_value):null;
  const depreciationRate=b.depreciation_rate!=null?Number(b.depreciation_rate):null;
  if(currentValue!==null&&(!Number.isFinite(currentValue)||currentValue<0)) throw new ValidationError('current_value must be a non-negative number');
  if(depreciationRate!==null&&(!Number.isFinite(depreciationRate)||depreciationRate<0||depreciationRate>100)) throw new ValidationError('depreciation_rate must be between 0 and 100');
  const r=await pool.query(`UPDATE assets SET name=COALESCE($1,name),category=$2,status=COALESCE($3,status),location=$4,current_value=COALESCE($5,current_value),assigned_to_employee_id=$6,notes=$7,depreciation_rate=COALESCE($8,depreciation_rate) WHERE id=$9 RETURNING *`, [b.name??null,b.category??null,b.status??null,b.location??null,currentValue,b.assigned_to_employee_id??null,b.notes??null,depreciationRate,req.params.id]); if(!r.rows[0]) return res.status(404).json({message:'Not found'}); res.json({ok:true,data:r.rows[0]}); }));

router.post('/assets/depreciate/run', asyncHandler(async (req,res)=>{
  if(!guard(req,res,['SUPER_ADMIN'])) return;
  const period = String((req.body||{}).period_month || (await getBusinessDateYmd()).slice(0,7));
  if(!/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) throw new ValidationError('period_month must use YYYY-MM format');
  const db=await pool.connect();
  let updated=0, totalDep=0, duplicate=false;
  try{
    await db.query('BEGIN');
    await db.query("SELECT pg_advisory_xact_lock(hashtext('asset-depreciation'),hashtext($1))",[period]);
    const already=(await db.query("SELECT id FROM finance_transactions WHERE reference_type='DEPRECIATION' AND reference_id=$1 LIMIT 1",[period])).rows[0];
    if(already){ duplicate=true; await db.query('COMMIT'); }
    else {
      const assets=await db.query(`SELECT * FROM assets WHERE status='ACTIVE' AND COALESCE(depreciation_rate,0)>0 AND cost>0 FOR UPDATE`);
      for(const a of assets.rows){
        const rate=Number(a.depreciation_rate||0)/100/12;
        const dep=Math.round(Math.max(0,Math.min(Number(a.current_value||0),Number(a.cost||0)*rate))*100)/100;
        if(!(dep>0)) continue;
        const newVal=Math.max(0,Number(a.current_value||0)-dep);
        const acc=Number(a.accumulated_depreciation||0)+dep;
        await db.query(`UPDATE assets SET current_value=$2, accumulated_depreciation=$3, last_depreciated_at=now() WHERE id=$1`,[a.id,newVal,acc]);
        updated++; totalDep+=dep;
      }
      if(totalDep>0) await db.query(`INSERT INTO finance_transactions(txn_date,txn_type,amount,currency,reference_type,reference_id,description,created_by) VALUES(CURRENT_DATE,'EXPENSE',$1,'BDT','DEPRECIATION',$2,$3,$4)`,
        [totalDep,period,`Asset depreciation ${period} (${updated} assets)`,(req as any).user?.email||'user']);
      await db.query('COMMIT');
    }
  }catch(e){ await db.query('ROLLBACK').catch(()=>{}); throw e; }
  finally{ db.release(); }
  if(duplicate) return res.json({ok:true,period,updated:0,total_depreciation:0,duplicate:true});
  await auditLog({ ...reqActor(req), action:'ASSET_DEPRECIATION_RUN', entity_type:'assets', details:{period,updated,total:totalDep} });
  res.json({ok:true,period,updated,total_depreciation:totalDep});
}));

export default router;
