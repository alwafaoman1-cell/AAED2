import assert from 'node:assert/strict';

// Extend the local lifecycle verifier rather than create a second model of its
// business rules. Fixtures are synthetic, while the operations use the actual
// migration functions and triggers on the verifier's in-memory database.
export async function verifySignedInsuranceVisitCycle({db, read, loadFunction, actor, value, check, id}) {
  const source = await read('20261102084428_vehicle_visit_lifecycle_center.sql');
  const receipt = await read('20261112094812_vehicle_intake_custody_receipts.sql');
  const intake = await read('20261123140433_workflow_requirement_intake_gates.sql');
  const workOrders = await read('20260623090000_work_order_control_center.sql');
  const primaryOrder = await read('20261021100000_guard_primary_claim_work_order_creation.sql');
  const presence = await read('20261103084741_vehicle_visit_arrival_and_paper_handover.sql');
  const claimPolicies = await read('20261105111622_production_finance_security_inspection_cutover.sql');
  await db.exec(`reset role;
    alter table public.vehicle_entries add column arrival_method text, add column delivered_by jsonb,
      add column received_by_name text, add column declaration_ar text, add column declaration_en text,
      add column vehicle_contents jsonb, add column damage_map jsonb;
    alter table public.insurance_claims add column created_at timestamptz default now(), add column auto_job_order_id uuid,
      add column job_order_id uuid, add column incident_description text, add column insurance_company text,
      add column vehicle_make text, add column vehicle_plate text, add column approved_amount numeric;
    alter table public.job_orders alter column id set default gen_random_uuid(), alter column order_number set default 'WO-LOCAL-CYCLE',
      add column insurance_company text, add column insurance_claim_number text, add column insurance_approved boolean,
      add column archived_at timestamptz, add column labor_cost numeric, add column parts_cost numeric;
    alter table public.vehicle_entry_signatures alter column id set default gen_random_uuid(),
      add column signer_name text, add column signer_phone text, add column signer_title text,
      add column signature_source text, add column signed_by uuid, add column signed_at timestamptz,
      add column public_link_id uuid, add column created_at timestamptz default now();
    create table public.vehicle_entry_signature_links(id uuid, tenant_id uuid, vehicle_entry_id uuid,
      revoked_at timestamptz, expires_at timestamptz, intake_revision integer, created_by uuid);
    create table public.vehicle_entry_damage_marks(vehicle_entry_id uuid, tenant_id uuid, mark_number integer);
    create table public.vehicle_media(vehicle_entry_id uuid, tenant_id uuid, deleted_at timestamptz, media_type text);
    create table public.vehicle_technical_declarations(vehicle_entry_id uuid, tenant_id uuid);
    create table public.claim_audit_logs(tenant_id uuid,claim_id uuid,user_id uuid,action text,details jsonb);
    alter table public.customers add column email text;
    create function public.get_user_email() returns text language sql stable as $$select null::text$$;
    alter table public.insurance_claims enable row level security;
    grant insert on public.vehicle_entry_audit_logs to authenticated;`);
  for (const operation of ['select', 'insert', 'update']) {
    const policy = claimPolicies.match(new RegExp('create policy "rls_insurance_claims_' + operation + '"[\\s\\S]*?;'));
    assert.ok(policy, `Missing deployed claim ${operation} policy`);
    await db.exec(policy[0]);
  }
  for (const [sql, names] of [
    [source, ['public.vehicle_visit_entry_inserted', 'public.vehicle_visit_entry_status_changed']],
    [receipt, ['app_private.custody_entry_revision', 'app_private.custody_signature_bind', 'app_private.custody_issue',
      'app_private.custody_after_signature', 'public.sign_vehicle_entry_revision', 'public.verify_vehicle_intake_receipt']],
    [intake, ['app_private.guard_new_intake_running_status']],
    [workOrders, ['public.enforce_job_order_type', 'public.sync_job_order_claim_link']],
    [primaryOrder, ['app_private.reuse_primary_claim_work_order_on_approval', 'app_private.guard_one_primary_work_order_per_claim']],
    [presence, ['public.vehicle_visit_align_new_source_presence']],
  ]) {
    for (const name of names) await loadFunction(sql, name);
  }
  for (const name of [
    '20261103094500_vehicle_visit_future_claim_order_link.sql',
    '20261103095100_vehicle_visit_uuid_aggregate_fix.sql',
    '20261124143324_defer_claim_order_approval_guard.sql',
    '20261129130503_atomic_claim_approval_visit_link.sql',
    '20261129130846_bind_new_claim_to_explicit_vehicle_visit.sql',
  ]) await db.exec(await read(name));
  await db.exec(`
    create trigger trg_vehicle_visit_entry_inserted after insert on public.vehicle_entries
      for each row execute function public.vehicle_visit_entry_inserted();
    create trigger trg_vehicle_visit_entry_status_changed after update of status on public.vehicle_entries
      for each row when (old.status is distinct from new.status) execute function public.vehicle_visit_entry_status_changed();
    create trigger custody_entry_revision before insert or update on public.vehicle_entries
      for each row execute function app_private.custody_entry_revision();
    create trigger new_intake_running_status before insert or update of status, delivered_by on public.vehicle_entries
      for each row execute function app_private.guard_new_intake_running_status();
    create trigger custody_signature_bind before insert on public.vehicle_entry_signatures
      for each row execute function app_private.custody_signature_bind();
    create trigger custody_issue_after_signature after insert on public.vehicle_entry_signatures
      for each row execute function app_private.custody_after_signature();
    create trigger trg_00_reuse_primary_claim_order before update of status on public.insurance_claims
      for each row execute function app_private.reuse_primary_claim_work_order_on_approval();
    create trigger trg_auto_create_job_order before update on public.insurance_claims
      for each row execute function public.auto_create_job_order_on_approval();
    create trigger trg_sync_job_order_claim_link after insert or update of auto_job_order_id,job_order_id,claim_number,insurance_company
      on public.insurance_claims for each row execute function public.sync_job_order_claim_link();
    create trigger trg_enforce_job_order_type before insert or update of work_order_type,claim_id,insurance_claim_number,insurance_company,status
      on public.job_orders for each row execute function public.enforce_job_order_type();
    create trigger trg_guard_single_primary_claim_order before insert or update on public.job_orders
      for each row execute function app_private.guard_one_primary_work_order_per_claim();
    create trigger trg_vehicle_visit_align_new_order_presence before insert or update of vehicle_entry_id on public.job_orders
      for each row execute function public.vehicle_visit_align_new_source_presence();
    create trigger trg_vehicle_visit_align_new_claim_presence before insert or update of vehicle_entry_id on public.insurance_claims
      for each row execute function public.vehicle_visit_align_new_source_presence();`);
  const tenant = id(101);
  const [entry, vehicle, customer, claim, handover] = [451, 452, 453, 454, 455].map(id);
  const intakeInk = 'data:image/png;base64,SU5UQUtF';
  const exitInk = 'data:image/png;base64,REVMlVJZ';
  const stage = () => value('select to_jsonb(w) as value from public.vehicle_visit_workflows w where entry_id=$1', [entry]);
  await db.query('insert into public.vehicles(id,tenant_id,brand,plate_number) values($1,$2,$3,$4)', [vehicle, tenant, 'Local test car', 'QA-451']);
  await db.query('insert into public.customers(id,tenant_id,name) values($1,$2,$3)', [customer, tenant, 'Local test customer']);
  await actor();
  let voucher;
  let frozen;
  let order;
  await check('strict signed cycle creates intake, binds the new pending claim, and actually signs and issues the receipt', async () => {
    await db.query(`insert into public.vehicle_entries(id,tenant_id,vehicle_id,customer_id,entry_number,vehicle_condition,delivered_by)
      values($1,$2,$3,$4,'ENT-LOCAL-CYCLE','{"running_status":"running"}','{"full_name":"Intake signer"}')`,
    [entry, tenant, vehicle, customer]);
    assert.equal((await stage()).stage, 'arrived');
    await db.query(`insert into public.insurance_claims(id,tenant_id,vehicle_id,customer_id,vehicle_entry_id,status,claim_number,estimated_amount,estimate_date,vehicle_model)
      values($1,$2,$3,$4,$5,'pending','CLAIM-LOCAL-CYCLE',100,current_date,'Local model')`,
    [claim, tenant, vehicle, customer, entry]);
    const links = await value('select jsonb_build_array(insurance_claim_id,converted_claim_id,work_order_id) as value from public.vehicle_entries where id=$1', [entry]);
    assert.deepEqual(links, [claim, claim, null]);
    const signed = await value('select public.sign_vehicle_entry_revision($1,1,$2,$3) as value', [entry, intakeInk, 'Intake signer']);
    assert.equal(signed.signature_data_url, intakeInk);
    voucher = await value('select to_jsonb(r) as value from public.vehicle_entry_custody_receipts r where signature_id=$1', [signed.id]);
    assert.equal(voucher.status, 'issued');
    frozen = await value('select snapshot as value from public.vehicle_entry_signed_revisions where id=$1', [voucher.revision_id]);
    assert.equal(frozen.vehicle_location, 'داخل الورشة');
  });
  const approveClaim = `update public.insurance_claims set status='approved',approved_at=clock_timestamp(),approved_amount=100
    where id=$1 and tenant_id=$2 and status='pending' returning status,approved_amount`;
  await check('existing claim update policy excludes an outside supervisor, disabled supervisor and a technician', async () => {
    for (const actorId of [6, 7, 3]) {
      await actor(actorId);
      assert.equal((await db.query(approveClaim, [claim, tenant])).affectedRows, 0);
    }
    await actor();
    assert.equal(await value('select status as value from public.insurance_claims where id=$1', [claim]), 'pending');
  });
  await check('supervisor claim approval persists one order, both visit links, and workshop custody on the three records', async () => {
    await actor(5);
    assert.deepEqual((await db.query(approveClaim, [claim, tenant])).rows, [{status:'approved',approved_amount:'100'}]);
    order = await value('select auto_job_order_id as value from public.insurance_claims where id=$1', [claim]);
    const links = await value(`select jsonb_build_array(c.vehicle_entry_id,c.job_order_id,j.vehicle_entry_id,j.claim_id,e.work_order_id,
      c.vehicle_presence_status,j.vehicle_presence_status,e.vehicle_location) as value
      from public.insurance_claims c join public.job_orders j on j.id=c.auto_job_order_id
      join public.vehicle_entries e on e.id=c.vehicle_entry_id where c.id=$1`, [claim]);
    assert.deepEqual(links, [entry, order, entry, claim, order, 'in_workshop', 'in_workshop', 'داخل الورشة']);
    assert.equal((await stage()).stage, 'approved');
    assert.equal(await value('select count(*)::integer as value from public.job_orders where claim_id=$1',[claim]),1);
    assert.equal((await db.query(approveClaim, [claim, tenant])).affectedRows, 0);
    await actor();
  });
  await check('approved visit advances through actual repair and persisted order completion to ready', async () => {
    const before = await stage();
    await value(`select to_jsonb(public.advance_vehicle_visit($1,$2,'in_progress',clock_timestamp(),null,null,null,'{}')) as value`, [entry, before.revision]);
    assert.equal((await stage()).stage, 'in_progress');
    assert.equal(await value('select status as value from public.job_orders where id=$1',[order]),'in_progress');
    await db.query("update public.job_orders set status='completed',work_completed_at=clock_timestamp() where id=$1", [order]);
    assert.equal((await stage()).stage, 'ready');
  });
  await check('strict final delivery verifies the exact receipt, consumes it once, and keeps the intake snapshot', async () => {
    const proof = await value('select public.verify_vehicle_intake_receipt($1,$2) as value', [entry, voucher.verification_token]);
    assert.equal(proof.id, voucher.id);
    await db.query(`insert into public.vehicle_handover_records(id,tenant_id,work_order_id,claim_id,vehicle_id,customer_id,vehicle_entry_id,recipient_name,signature_data_url,snapshot_json)
      values($1,$2,$3,$4,$5,$6,$7,'Local exit recipient',$8,$9::jsonb)`, [handover, tenant, order, claim, vehicle, customer, entry, exitInk, JSON.stringify({custodyReceiptId:voucher.id})]);
    // Two independent requests are submitted together. PGlite processes its
    // connection serially, verifying the retry outcome, not parallel locking.
    const finals = await Promise.all([1,2].map(() => value('select to_jsonb(public.finalize_vehicle_handover($1)) as value', [handover])));
    assert.equal(finals[0].status, 'finalized');
    assert.equal(finals[0].signature_data_url, exitInk);
    assert.equal(finals[0].receipt_number, finals[1].receipt_number);
    assert.equal(finals[0].snapshot_json.documentSnapshot.plateNumber, 'QA-451');
    assert.equal((await stage()).stage, 'delivered');
    const saved = await value(`select jsonb_build_array(h.vehicle_entry_id,r.status,r.handover_id,e.vehicle_location,
      j.status,j.vehicle_presence_status,c.status,c.vehicle_presence_status,c.delivered_at is not null) as value
      from public.vehicle_handover_records h join public.vehicle_entry_custody_receipts r on r.handover_id=h.id
      join public.vehicle_entries e on e.id=h.vehicle_entry_id join public.job_orders j on j.id=h.work_order_id
      join public.insurance_claims c on c.id=h.claim_id where h.id=$1`, [handover]);
    assert.deepEqual(saved, [entry,'used',handover,'مع العميل','delivered','with_customer','approved','with_customer',true]);
    assert.deepEqual(await value('select snapshot as value from public.vehicle_entry_signed_revisions where id=$1',[voucher.revision_id]),frozen);
    await assert.rejects(value('select public.verify_vehicle_intake_receipt($1,$2) as value', [entry, voucher.verification_token]), /CUSTODY_NOT_VALID/);
    assert.equal(await value("select count(*)::integer as value from public.vehicle_entry_custody_audit where receipt_id=$1 and action='used'",[voucher.id]),1);
  });
}
