// Local-only regression verification. No credentials, hosted clients or row copies.
import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const {PGlite}=await import(pathToFileURL(path.join(root,'output/workflow-requirements-db-runtime/node_modules/@electric-sql/pglite/dist/index.js')).href);
const db=await PGlite.create();
const id=n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const read=name=>fs.readFile(path.join(root,'supabase/migrations',name),'utf8');
function fn(source,name){const re=new RegExp(`create\\s+(?:or\\s+replace\\s+)?function\\s+${name.replaceAll('.','\\.')}\\s*\\(`,'ig');const match=[...source.matchAll(re)].at(-1);assert.ok(match);const rest=source.slice(match.index);const body=/\bas\s+(\$[a-zA-Z_]*\$)/i.exec(rest);const end=rest.indexOf(body[1],body.index+body[0].length);return rest.slice(0,rest.indexOf(';',end+body[1].length)+1);}
const migrationFile='20261124143324_defer_claim_order_approval_guard.sql';
const visitMigrationFile='20261129130503_atomic_claim_approval_visit_link.sql';
const claimCreationMigrationFile='20261129130846_bind_new_claim_to_explicit_vehicle_visit.sql';
const result={engine:'PGlite 0.6.0 (local PostgreSQL/WASM)',scope:'Synthetic support schema with the actual approval, policy, link, entry revision and presence functions. No hosted connection.',migrationFile,visitMigrationFile,claimCreationMigrationFile,checks:[],productionWrites:0,
 limitations:['Synthetic support tables omit unrelated historical RLS, accounting, Storage and lifecycle triggers; this isolates the real approval/order guard interaction.','No hosted Development or Production connections. Local WASM runtime is an existing temporary dependency under output/workflow-requirements-db-runtime.']};
const check=async(name,run)=>{await run();result.checks.push({name,passed:true});console.log('PASS',name);};
const rows=async(sql,args=[]) => (await db.query(sql,args)).rows;
const count=async(n)=>(await rows('select count(*)::int n from public.job_orders where claim_id=$1',[id(n)]))[0].n;
async function expectFailure(sql,args,pattern){await assert.rejects(db.query(sql,args),pattern);}
async function claim(n,{tenant=100,status='pending',deleted=null}={}){await db.query("insert into public.insurance_claims(id,tenant_id,customer_id,vehicle_id,claim_number,status,estimated_amount,estimate_date,vehicle_model,deleted_at) values($1,$2,$3,$4,$5,$6,100,current_date,'Accord',$7)",[id(n),id(tenant),id(200),id(300),'CLAIM-'+n,status,deleted]);}
async function approve(n){await db.query("update public.insurance_claims set status='approved',approved_amount=100 where id=$1",[id(n)]);}
async function createOrder(n,{tenant=100,status='received'}={}){return (await rows("insert into public.job_orders(tenant_id,claim_id,status,work_order_type) values($1,$2,$3,'insurance') returning id",[id(tenant),id(n),status]))[0].id;}
async function policy(enabled,reason){const current=(await rows('select public.get_workflow_requirement_policy() p'))[0].p;return (await rows('select public.set_workflow_requirement_policy($1,$2,$3) p',[enabled,reason,current.revision]))[0].p;}
try {
 await db.exec(`create role anon;create role authenticated;create role service_role;create schema auth;create schema app_private;
 create table public.tenants(id uuid primary key);
 create table public.profiles(user_id uuid primary key,tenant_id uuid,role text,account_status text,disabled_at timestamptz,full_name text);
 create function auth.uid() returns uuid language sql stable as $$select '${id(1)}'::uuid$$;
 create function public.get_user_tenant_id() returns uuid language sql stable as $$select '${id(100)}'::uuid$$;
 insert into public.tenants values('${id(100)}'),('${id(102)}');insert into public.profiles values('${id(1)}','${id(100)}','admin','active',null,'Synthetic administrator');
 create type public.job_status as enum('received','inspection','waiting_parts','in_progress','completed','delivered');
 create table public.insurance_claims(id uuid primary key,tenant_id uuid,customer_id uuid,vehicle_id uuid,claim_number text,status text default 'pending',auto_job_order_id uuid,job_order_id uuid,incident_description text,insurance_company text,vehicle_make text,vehicle_model text,vehicle_plate text,approved_amount numeric,estimated_amount numeric,estimate_date date,deleted_at timestamptz,created_at timestamptz default now());
 create table public.job_orders(id uuid primary key default gen_random_uuid(),tenant_id uuid,customer_id uuid,vehicle_id uuid,claim_id uuid references public.insurance_claims(id),description text,diagnosis text,labor_cost numeric,parts_cost numeric,status public.job_status,insurance_claim_number text,insurance_company text,insurance_approved boolean,work_order_type text,archived_at timestamptz,deleted_at timestamptz,parent_work_order_id uuid);
 create table public.claim_audit_logs(tenant_id uuid,claim_id uuid,user_id uuid,action text,details jsonb);`);
 await db.exec(await read('20261123140431_workflow_requirement_policy.sql'));
 await db.exec(fn(await read('20260701170000_fix_auto_job_order_approved_amount_classification.sql'),'public.auto_create_job_order_on_approval'));
 await db.exec(fn(await read('20260623090000_work_order_control_center.sql'),'public.enforce_job_order_type'));
 const primarySource=await read('20261021100000_guard_primary_claim_work_order_creation.sql');
 for(const name of ['app_private.reuse_primary_claim_work_order_on_approval','app_private.guard_one_primary_work_order_per_claim']) await db.exec(fn(primarySource,name));
 await db.exec(`create trigger trg_auto_create_job_order before update on public.insurance_claims for each row execute function public.auto_create_job_order_on_approval();
 create trigger trg_00_reuse_primary_claim_order before update of status on public.insurance_claims for each row execute function app_private.reuse_primary_claim_work_order_on_approval();
 create trigger trg_enforce_job_order_type before insert or update of work_order_type,claim_id,insurance_claim_number,insurance_company,status on public.job_orders for each row execute function public.enforce_job_order_type();
 create trigger trg_guard_single_primary_claim_order before insert or update of tenant_id,claim_id,insurance_claim_number,work_order_type,parent_work_order_id,deleted_at,status on public.job_orders for each row execute function app_private.guard_one_primary_work_order_per_claim();`);
 await check('baseline real BEFORE approval creates exactly one primary order',async()=>{await claim(10);await approve(10);assert.equal(await count(10),1);});
 await db.exec(await read('20261123141053_workflow_requirement_claim_gates.sql'));
 await check('regression: immediate AFTER guard rejects automatic order and atomically rolls claim approval back',async()=>{
  await claim(11);await assert.rejects(approve(11),/VEHICLE_VISIT_CLAIM_APPROVAL_REQUIRED/);
  assert.deepEqual((await rows('select status,auto_job_order_id,job_order_id from public.insurance_claims where id=$1',[id(11)]))[0],{status:'pending',auto_job_order_id:null,job_order_id:null});assert.equal(await count(11),0);
 });
 const beforeFunction=(await rows("select pg_get_functiondef('app_private.guard_workflow_claim_order_requirements()'::regprocedure) body"))[0].body;
 await db.exec(await read(migrationFile));
 await check('candidate changes only trigger timing and retains the exact check function',async()=>{
  const trigger=(await rows("select tgdeferrable,tginitdeferred from pg_trigger where tgname='job_order_workflow_claim_requirements'"))[0];
  assert.equal(trigger.tgdeferrable,true);assert.equal(trigger.tginitdeferred,true);
  assert.equal((await rows("select pg_get_functiondef('app_private.guard_workflow_claim_order_requirements()'::regprocedure) body"))[0].body,beforeFunction);
 });
 await check('candidate strict approval persists claim, both order pointers and exactly one inferred insurance primary order together',async()=>{
  await approve(11);const saved=(await rows('select * from public.insurance_claims where id=$1',[id(11)]))[0];
  assert.equal(saved.status,'approved');assert.ok(saved.auto_job_order_id);assert.equal(saved.auto_job_order_id,saved.job_order_id);assert.equal(await count(11),1);
  const order=(await rows('select * from public.job_orders where id=$1',[saved.auto_job_order_id]))[0];assert.equal(order.work_order_type,'insurance');assert.equal(order.claim_id,id(11));assert.equal(order.insurance_approved,true);assert.equal(Number(order.labor_cost),0);assert.equal(Number(order.parts_cost),0);
 });
 await check('candidate still rolls back a direct order insert for an unapproved claim at commit',async()=>{await claim(12);await assert.rejects(createOrder(12),/VEHICLE_VISIT_CLAIM_APPROVAL_REQUIRED/);assert.equal(await count(12),0);});
 await check('candidate still rejects cancelled and rejected claims, deleted claims and cross-tenant links',async()=>{
  await claim(13,{status:'cancelled'});await claim(14,{status:'rejected'});await claim(15,{deleted:'2026-11-24T00:00:00Z'});await claim(16,{tenant:102});
  for(const n of [13,14]) await assert.rejects(createOrder(n),/WORKFLOW_CLAIM_CLOSED/);
  for(const n of [15,16]) await assert.rejects(createOrder(n),/WORKFLOW_CLAIM_IDENTITY_REQUIRED/);
  for(const n of [13,14,15,16]) assert.equal(await count(n),0);
 });
 await check('candidate reapproval is idempotent and does not create duplicate orders or extra automatic-order audit',async()=>{
  await approve(11);await db.query("update public.insurance_claims set status='pending' where id=$1",[id(11)]);await approve(11);
  assert.equal(await count(11),1);assert.equal((await rows("select count(*)::int n from public.claim_audit_logs where claim_id=$1 and action='job_order_created'",[id(11)]))[0].n,1);
 });
 let relaxedOrder;
 await check('candidate relaxed mode preserves canonical exception actor, reason and revision for real unapproved-order creation',async()=>{
  const p=await policy(false,'Synthetic documented unapproved-order creation');await claim(17);relaxedOrder=await createOrder(17);
  const audits=await rows("select * from public.workflow_requirement_audit where entity_id=$1 and action='create_order_without_claim_approval'",[relaxedOrder]);assert.equal(audits.length,1);assert.equal(audits[0].actor_id,id(1));assert.equal(audits[0].reason,p.reason);assert.equal(audits[0].policy_revision,p.revision);assert.equal(audits[0].details.claim_status,'pending');
 });
 await check('candidate strict mode blocks advancing an existing relaxed pending-claim order and rolls its status back',async()=>{
  await policy(true,'Synthetic strict controls restored');
  await expectFailure("update public.job_orders set status='in_progress' where id=$1",[relaxedOrder],/VEHICLE_VISIT_CLAIM_APPROVAL_REQUIRED/);
  assert.equal((await rows('select status from public.job_orders where id=$1',[relaxedOrder]))[0].status,'received');
  assert.equal((await rows("select count(*)::int n from public.workflow_requirement_audit where entity_id=$1 and action='advance_order_without_claim_approval'",[relaxedOrder]))[0].n,0);
 });
 await check('candidate unchanged-status historical metadata edits stay permitted without new overrides',async()=>{
  await db.query("update public.job_orders set description='Local unchanged-status edit' where id=$1",[relaxedOrder]);
  assert.equal((await rows('select description from public.job_orders where id=$1',[relaxedOrder]))[0].description,'Local unchanged-status edit');
 });
 await check('candidate approval reuses the existing relaxed primary order without a duplicate',async()=>{
  await approve(17);assert.equal(await count(17),1);assert.equal((await rows('select auto_job_order_id from public.insurance_claims where id=$1',[id(17)]))[0].auto_job_order_id,relaxedOrder);
 });
 await check('candidate deferred commit rejects a transaction that creates an order then returns the claim to pending',async()=>{
  await claim(18);await db.exec('begin');await approve(18);await db.query("update public.insurance_claims set status='pending' where id=$1",[id(18)]);
  await assert.rejects(db.exec('commit'),/VEHICLE_VISIT_CLAIM_APPROVAL_REQUIRED/);
  assert.equal(await count(18),0);assert.equal((await rows('select status from public.insurance_claims where id=$1',[id(18)]))[0].status,'pending');
 });
 await check('candidate legitimate approval in relaxed mode has no spurious before-approval override',async()=>{
  await policy(false,'Synthetic optional controls');await claim(19);await approve(19);
  const order=(await rows('select auto_job_order_id from public.insurance_claims where id=$1',[id(19)]))[0].auto_job_order_id;
  assert.equal(await count(19),1);assert.equal((await rows("select count(*)::int n from public.workflow_requirement_audit where entity_id=$1 and action='create_order_without_claim_approval'",[order]))[0].n,0);
  await assert.rejects(createOrder(13),/WORKFLOW_CLAIM_CLOSED/);
 });
 await policy(true,'Synthetic strict controls restored before linking checks');
 await db.exec(`
  alter table public.insurance_claims add column vehicle_entry_id uuid, add column vehicle_delivered_at timestamptz,
    add column delivered_at timestamptz, add column vehicle_presence_status text default 'with_customer';
  alter table public.job_orders add column vehicle_entry_id uuid, add column vehicle_delivered_at timestamptz,
    add column vehicle_presence_status text default 'with_customer', add column updated_at timestamptz default now();
  create table public.vehicle_entries(
    id uuid primary key, tenant_id uuid, vehicle_id uuid, deleted_at timestamptz, status text,
    insurance_claim_id uuid, converted_claim_id uuid, work_order_id uuid, converted_work_order_id uuid,
    vehicle_location text, vehicle_condition jsonb default '{}', customer_id uuid, entry_number text,
    arrival_date date, arrival_time time, arrival_method text, delivered_by jsonb, customer_snapshot jsonb,
    vehicle_snapshot jsonb, received_by_name text, declaration_ar text, declaration_en text,
    insurance_snapshot jsonb, vehicle_contents jsonb, damage_map jsonb, intake_revision integer,
    custody_receipt_required boolean);
  create table public.vehicle_visit_workflows(entry_id uuid primary key, tenant_id uuid, stage text, review_reason text);
  create table public.vehicle_review_returns(return_entry_id uuid, tenant_id uuid);
  create table public.vehicle_handover_records(vehicle_entry_id uuid, tenant_id uuid, status text);
  create table public.vehicle_entry_signed_revisions(vehicle_entry_id uuid, snapshot jsonb);
  create table public.vehicle_entry_custody_receipts(id uuid primary key default gen_random_uuid(), vehicle_entry_id uuid,
    tenant_id uuid, status text, cancelled_at timestamptz, cancelled_by uuid, cancellation_reason text);
  create table public.vehicle_entry_custody_audit(tenant_id uuid, vehicle_entry_id uuid, receipt_id uuid,
    action text, actor_id uuid, details jsonb);`);
 await db.exec(await read('20261103094500_vehicle_visit_future_claim_order_link.sql'));
 await db.exec(await read('20261103095100_vehicle_visit_uuid_aggregate_fix.sql'));
 const presenceSource=await read('20261103084741_vehicle_visit_arrival_and_paper_handover.sql');
 const custodySource=await read('20261112094812_vehicle_intake_custody_receipts.sql');
 await db.exec(fn(presenceSource,'public.vehicle_visit_align_new_source_presence'));
 await db.exec(fn(custodySource,'app_private.custody_entry_revision'));
 await db.exec(fn(custodySource,'app_private.custody_immutable'));
 await db.exec(fn(await read('20260623090000_work_order_control_center.sql'),'public.sync_job_order_claim_link'));
 await db.exec(`
  create trigger trg_vehicle_visit_align_new_order_presence before insert or update of vehicle_entry_id on public.job_orders
    for each row execute function public.vehicle_visit_align_new_source_presence();
  create trigger trg_vehicle_visit_align_new_claim_presence before insert or update of vehicle_entry_id on public.insurance_claims
    for each row execute function public.vehicle_visit_align_new_source_presence();
  create trigger custody_entry_revision before insert or update on public.vehicle_entries
    for each row execute function app_private.custody_entry_revision();
  create trigger custody_revision_immutable before update or delete on public.vehicle_entry_signed_revisions
    for each row execute function app_private.custody_immutable();
  create trigger trg_sync_job_order_claim_link after insert or update of auto_job_order_id,job_order_id,claim_number,insurance_company
    on public.insurance_claims for each row execute function public.sync_job_order_claim_link();`);

 const visitId=n=>id(1000+n);
 async function visitClaim(n,{link=true,location='داخل الورشة',status='Converted to Claim',vehicle=300,condition={}}={}){
  await claim(n);
  await db.query(`insert into public.vehicle_entries(id,tenant_id,vehicle_id,status,insurance_claim_id,vehicle_location,vehicle_condition)
    values($1,$2,$3,$4,$5,$6,$7::jsonb)`,[visitId(n),id(100),id(vehicle),status,id(n),location,JSON.stringify(condition)]);
  if(link) await db.query('update public.insurance_claims set vehicle_entry_id=$2 where id=$1',[id(n),visitId(n)]);
 }
 async function linkedApproval(n) {
  return (await rows(`select c.status,c.vehicle_presence_status claim_custody,j.vehicle_presence_status order_custody,
    c.job_order_id=j.id and c.auto_job_order_id=j.id as same_order,e.work_order_id=j.id as visit_links_order,
    j.vehicle_entry_id=e.id as order_links_visit,c.vehicle_entry_id=e.id as claim_links_visit,j.id as order_id
    from public.insurance_claims c join public.vehicle_entries e on e.tenant_id=c.tenant_id and e.insurance_claim_id=c.id
    join public.job_orders j on j.tenant_id=c.tenant_id and j.claim_id=c.id where c.id=$1`,[id(n)]))[0];
 }
 async function assertAtomicApproval(n,custody){
  const saved=await linkedApproval(n);
  assert.equal(saved.status,'approved');
  assert.equal(saved.claim_custody,custody);
  assert.equal(saved.order_custody,custody);
  for(const property of ['same_order','visit_links_order','order_links_visit','claim_links_visit']) assert.equal(saved[property],true,property);
  assert.equal(await count(n),1);
  return saved.order_id;
 }

 await check('old approval reproduces the order outside with neither visit link',async()=>{
  await visitClaim(30);
  await approve(30);
  const saved=await linkedApproval(30);
  assert.equal(saved.status,'approved');
  assert.equal(saved.claim_custody,'in_workshop');
  assert.equal(saved.order_custody,'with_customer');
  assert.equal(saved.visit_links_order,null);
  assert.equal(saved.order_links_visit,null);
 });
 await db.exec(await read(visitMigrationFile));
 await check('new approval writes both visit links and actual workshop custody without changing signed intake',async()=>{
  await visitClaim(31,{link:false});
  const frozen={vehicle_location:'داخل الورشة',signed:'original'};
  await db.query('insert into public.vehicle_entry_signed_revisions values($1,$2::jsonb)',[visitId(31),JSON.stringify(frozen)]);
  await db.query("insert into public.vehicle_entry_custody_receipts(tenant_id,vehicle_entry_id,status) values($1,$2,'issued')",[id(100),visitId(31)]);
  await approve(31);
  const orderId=await assertAtomicApproval(31,'in_workshop');
  await approve(31);
  assert.equal(await assertAtomicApproval(31,'in_workshop'),orderId);
  assert.equal((await rows("select count(*)::int n from public.claim_audit_logs where claim_id=$1 and action='job_order_created'",[id(31)]))[0].n,1);
  assert.deepEqual((await rows('select snapshot from public.vehicle_entry_signed_revisions where vehicle_entry_id=$1',[visitId(31)]))[0].snapshot,frozen);
  assert.equal((await rows('select intake_revision from public.vehicle_entries where id=$1',[visitId(31)]))[0].intake_revision,1);
  assert.equal((await rows('select status from public.vehicle_entry_custody_receipts where vehicle_entry_id=$1',[visitId(31)]))[0].status,'issued');
 });
 await check('approval before arrival preserves the prepared outside visit and never fabricates arrival',async()=>{
  const condition={arrival_confirmation:'pending',visit_purpose:'inspection'};
  await visitClaim(32,{location:'مع العميل',status:'Draft',condition});
  await approve(32);
  await assertAtomicApproval(32,'with_customer');
  assert.deepEqual((await rows('select vehicle_condition from public.vehicle_entries where id=$1',[visitId(32)]))[0].vehicle_condition,condition);
 });
 await check('standalone approval creates an insurance order while preserving the existing location and no visit',async()=>{
  await claim(33);
  await db.query("update public.insurance_claims set vehicle_presence_status='in_workshop' where id=$1",[id(33)]);
  await approve(33);
  const order=(await rows('select claim_id,work_order_type,vehicle_entry_id,vehicle_presence_status from public.job_orders where claim_id=$1',[id(33)]))[0];
  assert.deepEqual(order,{claim_id:id(33),work_order_type:'insurance',vehicle_entry_id:null,vehicle_presence_status:'in_workshop'});
 });
 await check('approval reuses one exact, already-linked order and synchronizes its existing visit custody',async()=>{
  await policy(false,'Synthetic prior linked order');
  await visitClaim(34);
  const order=(await rows(`insert into public.job_orders(tenant_id,vehicle_id,claim_id,status,work_order_type)
    values($1,$2,$3,'received','insurance') returning id`,[id(100),id(300),id(34)]))[0].id;
  await db.query("update public.job_orders set vehicle_presence_status='with_customer' where id=$1",[order]);
  await policy(true,'Synthetic prerequisites restored');
  await approve(34);
  assert.equal(await assertAtomicApproval(34,'in_workshop'),order);
 });
 await check('approval rejects an ambiguous, draft, cross-vehicle, terminal or review visit without a partial write',async()=>{
  await visitClaim(35);
  await db.query("insert into public.vehicle_entries(id,tenant_id,vehicle_id,status,insurance_claim_id,vehicle_location) values($1,$2,$3,'Received',$4,'داخل الورشة')",[id(2035),id(100),id(300),id(35)]);
  await visitClaim(36,{status:'Draft'});
  await visitClaim(37,{vehicle:301});
  await visitClaim(38);
  await db.query("insert into public.vehicle_handover_records values($1,$2,'finalized')",[visitId(38),id(100)]);
  await visitClaim(39);
  await db.query('insert into public.vehicle_review_returns values($1,$2)',[visitId(39),id(100)]);
  await visitClaim(40,{link:false});
  await db.query('update public.vehicle_entries set tenant_id=$2 where id=$1',[visitId(40),id(102)]);
  await db.query('update public.insurance_claims set vehicle_entry_id=$2 where id=$1',[id(40),visitId(40)]);
  for(const n of [35,36,37,38,39,40]){
   await assert.rejects(approve(n),/VEHICLE_VISIT_LINK_REVIEW_REQUIRED/);
   assert.equal(await count(n),0);
   assert.equal((await rows('select status from public.insurance_claims where id=$1',[id(n)]))[0].status,'pending');
  }
 });
 await check('historical unlinked order requires a reviewed correction even after a new approval attempt',async()=>{
  await db.query("update public.insurance_claims set status='pending' where id=$1",[id(30)]);
  await assert.rejects(approve(30),/VEHICLE_VISIT_LINK_REVIEW_REQUIRED/);
  const history=await linkedApproval(30);
  assert.equal(history.status,'pending');
  assert.equal(history.order_links_visit,null);
  assert.equal(history.visit_links_order,null);
  assert.equal(history.order_custody,'with_customer');
  assert.equal(await count(30),1);
 });
 await check('deferred approval failure rolls back the order, visit backlink and audit together',async()=>{
  await visitClaim(41);
  await db.exec('begin');
  await approve(41);
  await assertAtomicApproval(41,'in_workshop');
  await db.query("update public.insurance_claims set status='pending' where id=$1",[id(41)]);
  await assert.rejects(db.exec('commit'),/VEHICLE_VISIT_CLAIM_APPROVAL_REQUIRED/);
  assert.equal(await count(41),0);
  assert.equal((await rows('select work_order_id from public.vehicle_entries where id=$1',[visitId(41)]))[0].work_order_id,null);
  assert.equal((await rows('select count(*)::int n from public.claim_audit_logs where claim_id=$1',[id(41)]))[0].n,0);
 });
 await db.exec(`
  create table public.vehicle_entry_audit_logs(tenant_id uuid, vehicle_entry_id uuid, user_id uuid, action text, new_value jsonb);
  grant usage on schema auth to authenticated;
  grant select, insert, update on public.insurance_claims to authenticated;
  grant select, update on public.vehicle_entries to authenticated;
  grant select on public.vehicle_visit_workflows, public.vehicle_handover_records, public.vehicle_review_returns to authenticated;
  grant insert on public.vehicle_entry_audit_logs to authenticated;
  alter table public.insurance_claims enable row level security;
  alter table public.vehicle_entries enable row level security;
  alter table public.vehicle_entry_audit_logs enable row level security;
  create policy test_claim_tenant on public.insurance_claims for all to authenticated
    using (tenant_id = public.get_user_tenant_id()) with check (tenant_id = public.get_user_tenant_id());
  create policy test_visit_tenant_read on public.vehicle_entries for select to authenticated
    using (tenant_id = public.get_user_tenant_id());
  create policy test_visit_tenant_update on public.vehicle_entries for update to authenticated
    using (tenant_id = public.get_user_tenant_id() and current_setting('test.claim_can_update_visit',true) = 'yes');
  create policy test_visit_audit_tenant on public.vehicle_entry_audit_logs for insert to authenticated
    with check (tenant_id = public.get_user_tenant_id() and user_id = auth.uid());`);
 await db.exec(await read(claimCreationMigrationFile));
 async function prepareIntake(n,tenant=100){
  await db.query(`insert into public.vehicle_entries(id,tenant_id,vehicle_id,status,vehicle_location,vehicle_condition,delivered_by)
    values($1,$2,$3,'Received','داخل الورشة','{"running_status":"running"}','{"full_name":"Synthetic signer"}')`,
    [visitId(n),id(tenant),id(300)]);
 }
 async function createLinkedClaim(n){
  return db.query(`insert into public.insurance_claims(id,tenant_id,customer_id,vehicle_id,vehicle_entry_id,claim_number,
    status,estimated_amount,estimate_date,vehicle_model) values($1,$2,$3,$4,$5,$6,'pending',100,current_date,'Accord')`,
    [id(n),id(100),id(200),id(300),visitId(n),'CLAIM-'+n]);
 }
 await check('normal caller creates a claim from intake and approves it through the real link and approval triggers',async()=>{
  await prepareIntake(42);
  await db.exec("set role authenticated; set test.claim_can_update_visit = 'yes'");
  try{
   await createLinkedClaim(42);
   const visit=(await rows('select status,insurance_claim_id,converted_claim_id from public.vehicle_entries where id=$1',[visitId(42)]))[0];
   assert.deepEqual(visit,{status:'Converted to Claim',insurance_claim_id:id(42),converted_claim_id:id(42)});
   await approve(42);
  }finally{await db.exec('reset role');}
  await assertAtomicApproval(42,'in_workshop');
  const audit=(await rows('select action,user_id,new_value from public.vehicle_entry_audit_logs where vehicle_entry_id=$1',[visitId(42)]))[0];
  assert.equal(audit.action,'vehicle_entry.claim_created');
  assert.equal(audit.user_id,id(1));
  assert.equal(audit.new_value.id,id(42));
 });
 await check('claim insertion cannot bypass missing visit update permission or attach to another tenant',async()=>{
  await prepareIntake(43);
  await prepareIntake(44,102);
  await db.exec("set role authenticated; set test.claim_can_update_visit = 'no'");
  try{
   await assert.rejects(createLinkedClaim(43),/VEHICLE_VISIT_LINK_REVIEW_REQUIRED/);
   await db.exec("set test.claim_can_update_visit = 'yes'");
   await assert.rejects(createLinkedClaim(44),/VEHICLE_VISIT_LINK_REVIEW_REQUIRED/);
  }finally{await db.exec('reset role');}
  for(const n of [43,44]){
   assert.equal((await rows('select id from public.insurance_claims where id=$1',[id(n)])).length,0);
   assert.equal((await rows('select insurance_claim_id from public.vehicle_entries where id=$1',[visitId(n)]))[0].insurance_claim_id,null);
   assert.equal((await rows('select action from public.vehicle_entry_audit_logs where vehicle_entry_id=$1',[visitId(n)])).length,0);
  }
 });
 await check('claim insertion leaves finalized visits and their custody evidence untouched',async()=>{
  await prepareIntake(45);
  await db.query("insert into public.vehicle_visit_workflows(entry_id,tenant_id,stage) values($1,$2,'delivered')",[visitId(45),id(100)]);
  await db.query("insert into public.vehicle_handover_records values($1,$2,'finalized')",[visitId(45),id(100)]);
  await db.exec("set role authenticated; set test.claim_can_update_visit = 'yes'");
  try{await assert.rejects(createLinkedClaim(45),/VEHICLE_VISIT_LINK_REVIEW_REQUIRED/);}
  finally{await db.exec('reset role');}
  assert.equal((await rows('select id from public.insurance_claims where id=$1',[id(45)])).length,0);
  assert.equal((await rows('select insurance_claim_id from public.vehicle_entries where id=$1',[visitId(45)]))[0].insurance_claim_id,null);
  assert.equal((await rows('select status from public.vehicle_handover_records where vehicle_entry_id=$1',[visitId(45)]))[0].status,'finalized');
 });
 result.passed=result.checks.length;result.failed=0;
 const out=path.join(root,'output/claim-approval');await fs.mkdir(out,{recursive:true});
 await fs.writeFile(path.join(out,'database-verification.json'),JSON.stringify(result,null,2));
 console.log(JSON.stringify({passed:result.passed,failed:0,productionWrites:0,receipt:'output/claim-approval/database-verification.json',migrationFile,visitMigrationFile,claimCreationMigrationFile},null,2));
} finally {await db.close();}
