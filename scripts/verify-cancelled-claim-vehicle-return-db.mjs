// Synthetic PostgreSQL/WASM regression. This script does not connect to Supabase.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const root = new URL("../", import.meta.url);
const runtime = new URL("output/workflow-requirements-db-runtime/node_modules/@electric-sql/pglite/dist/index.js", root);
const { PGlite } = await import(runtime.href);
const db = await PGlite.create();
const query = async (sql, args = []) => (await db.query(sql, args)).rows;
const value = async (sql, args = []) => (await query(sql, args))[0]?.value;
const migration = (name) => readFile(new URL("supabase/migrations/" + name, root), "utf8");
const id = (n) => "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
const tenantA = id(100);
const tenantB = id(200);
const signature = "data:image/png;base64,U1lOVEhFVElDLUNBTkNFTEwtU0lHTkFUVVJF";
const fileUrl = "https://test.invalid/storage/v1/object/public/claims/synthetic-cancellation-proof.pdf";
const call = "select public.create_cancelled_claim_vehicle_return($1::uuid,$2::uuid,$3::text,$4::text,$5::text,$6::text,$7::boolean,$8::numeric,$9::text,$10::boolean,$11::text,$12::timestamptz) as value";
const lookup = "select public.get_cancelled_claim_vehicle_return($1::uuid) as value";

function ddl(source, name, kind) {
  const token = name.replaceAll(".", "\\.");
  const start = source.search(new RegExp("create\\s+(?:or\\s+replace\\s+|if\\s+not\\s+exists\\s+)?" + kind + "\\s+(?:if\\s+not\\s+exists\\s+)?" + token + "\\s*\\(", "i"));
  assert.ok(start >= 0, "Missing " + kind + " " + name);
  const rest = source.slice(start);
  if (kind === "table") {
    const end = rest.search(/\r?\n\);/);
    assert.ok(end > 0);
    return rest.slice(0, rest.indexOf(";", end) + 1);
  }
  const body = /\bas\s+(\$\w*\$)/i.exec(rest);
  assert.ok(body, "Missing function body " + name);
  const end = rest.indexOf(body[1], body.index + body[0].length);
  assert.ok(end > 0);
  return rest.slice(0, rest.indexOf(";", end + body[1].length) + 1);
}

async function load(file, kind, names) {
  const source = await migration(file);
  for (const name of names) await db.exec(ddl(source, name, kind));
}

async function act(n) {
  await db.exec("reset role; select set_config('request.jwt.claim.sub','" + id(n) + "',false); set role authenticated;");
}

async function pass(label, test) {
  await test();
  console.log("PASS " + label);
}

async function setup() {
  await db.exec(
    "create role anon; create role authenticated; create role service_role; create schema auth; create schema app_private; create schema storage;" +
    "create type public.app_role as enum('admin','manager','insurance','supervisor','technician','accountant');" +
    "create table auth.users(id uuid primary key);" +
    "create table public.tenants(id uuid primary key);" +
    "create table public.profiles(user_id uuid primary key references auth.users(id),tenant_id uuid,role public.app_role,account_status text,disabled_at timestamptz,full_name text);" +
    "create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;" +
    "create function public.get_user_tenant_id() returns uuid language sql stable security definer as $$select tenant_id from public.profiles where user_id=auth.uid() and account_status='active' and disabled_at is null$$;" +
    "create function public.get_user_role() returns public.app_role language sql stable security definer as $$select role from public.profiles where user_id=auth.uid() and account_status='active' and disabled_at is null$$;" +
    "create table public.insurance_companies(id uuid primary key,tenant_id uuid,name text);" +
    "create table public.customers(id uuid primary key default gen_random_uuid(),tenant_id uuid,name text,phone text,address text,id_number text,customer_code text,email text,deleted_at timestamptz);" +
    "create table public.vehicles(id uuid primary key default gen_random_uuid(),tenant_id uuid,customer_id uuid references public.customers(id),plate_number text,plate_letters text,plate_country text,brand text,model text,year integer,color text,vin text,vin_number text,deleted_at timestamptz);" +
    "create table public.vehicle_entries(id uuid primary key default gen_random_uuid(),tenant_id uuid references public.tenants(id),vehicle_id uuid references public.vehicles(id),customer_id uuid references public.customers(id),entry_number text,status text, " +
      "deleted_at timestamptz,arrival_date date,arrival_time time,intake_revision integer default 1,custody_receipt_required boolean default true,vehicle_location text,vehicle_location_bay text,insurance_claim_id uuid,converted_claim_id uuid,work_order_id uuid,converted_work_order_id uuid," +
      "insurance_company_id uuid,arrival_method text,received_by_name text,received_by_user_id uuid,insurance_snapshot jsonb default '{}',vehicle_condition jsonb default '{}',customer_snapshot jsonb default '{}',vehicle_snapshot jsonb default '{}',vehicle_contents jsonb default '{}',damage_map jsonb default '{}',delivered_by jsonb default '{}'," +
      "declaration_ar text,declaration_en text,issued_at timestamptz,issued_by uuid,created_at timestamptz default now(),created_by uuid,updated_at timestamptz default now(),updated_by uuid,unique(tenant_id,entry_number));" +
    "create table public.insurance_claims(id uuid primary key,tenant_id uuid,vehicle_id uuid,customer_id uuid,vehicle_entry_id uuid references public.vehicle_entries(id),claim_number text,status text,deleted_at timestamptz, " +
      "insurance_company text,insurance_company_id uuid,approved_at timestamptz,insurance_approved_at timestamptz,work_started_at timestamptz,work_completed_at timestamptz,delivered_at timestamptz,vehicle_delivered_at timestamptz,receiver_name text,receiver_id_number text,cancelled_handover_signature_data_url text,cancelled_handover_signed_at timestamptz," +
      "rejection_reason text,delivery_notes text,vehicle_presence_status text,repair_stage text,job_order_id uuid,auto_job_order_id uuid,workshop_arrival_date timestamptz,vehicle_received_at timestamptz,vehicle_location_note text,vehicle_location_section text,vehicle_location_bay text,vehicle_location_updated_at timestamptz,vehicle_location_updated_by uuid,updated_at timestamptz default now());" +
    "alter table public.vehicle_entries add foreign key(insurance_claim_id) references public.insurance_claims(id),add foreign key(converted_claim_id) references public.insurance_claims(id);" +
    "create table public.job_orders(id uuid primary key,tenant_id uuid,vehicle_entry_id uuid,claim_id uuid,parent_work_order_id uuid,vehicle_id uuid,status text,work_order_type text,work_started_at timestamptz,work_completed_at timestamptz,vehicle_delivered_at timestamptz,deleted_at timestamptz,vehicle_presence_status text);" +
    "create table public.claim_work_order_operations(id uuid primary key default gen_random_uuid(),tenant_id uuid,claim_id uuid,vehicle_id uuid,work_order_id uuid,vehicle_delivered_at timestamptz,work_started_at timestamptz,work_completed_at timestamptz,vehicle_presence_status text,vehicle_received_at timestamptz,vehicle_location_updated_at timestamptz,vehicle_location_updated_by uuid,vehicle_location_section text,vehicle_location_bay text,vehicle_location_note text,last_changed_from text,last_changed_by uuid,updated_at timestamptz);" +
    "create table public.insurance_invoices(id uuid primary key default gen_random_uuid(),tenant_id uuid,claim_id uuid,work_order_id uuid,status text,deleted_at timestamptz);" +
    "create table public.vehicle_review_returns(id uuid primary key,tenant_id uuid,source_entry_id uuid,return_entry_id uuid,source_handover_id uuid);" +
    "create table public.vehicle_inspection_releases(id uuid primary key,tenant_id uuid,vehicle_entry_id uuid,claim_id uuid,work_order_id uuid,status text,released_at timestamptz,returned_at timestamptz,signature_data_url text,entry_snapshot jsonb);" +
    "create table public.vehicle_handover_records(id uuid primary key,tenant_id uuid,vehicle_entry_id uuid,claim_id uuid,work_order_id uuid,vehicle_id uuid,status text,delivered_at timestamptz,finalized_at timestamptz,finalized_by uuid,signature_data_url text,snapshot_json jsonb);" +
    "create table public.claim_audit_logs(id uuid primary key default gen_random_uuid(),tenant_id uuid,claim_id uuid,action text,category text,details jsonb default '{}',actor_id uuid,user_id uuid,created_at timestamptz default now());" +
    "create table public.vehicle_entry_audit_logs(id uuid primary key default gen_random_uuid(),tenant_id uuid,vehicle_entry_id uuid,user_id uuid,action text,old_value jsonb,new_value jsonb,reason text,created_at timestamptz default now());" +
    "create table public.vehicle_entry_damage_marks(tenant_id uuid,vehicle_entry_id uuid,mark_number integer,damage_type text,vehicle_part text,description text,related_to_incident boolean,expected_action text,notes text,x numeric,y numeric,color text);" +
    "create table public.vehicle_technical_declarations(id uuid primary key default gen_random_uuid(),tenant_id uuid,vehicle_entry_id uuid,form_data jsonb,revision integer default 1);" +
    "create table public.vehicle_entry_signatures(id uuid primary key default gen_random_uuid(),tenant_id uuid,vehicle_entry_id uuid,intake_revision integer,signature_role text,signature_data_url text);" +
    "create table public.vehicle_entry_signed_revisions(id uuid primary key default gen_random_uuid(),tenant_id uuid,vehicle_entry_id uuid,revision integer,signature_id uuid,snapshot jsonb,signed_at timestamptz);" +
    "create table public.vehicle_entry_custody_receipts(id uuid primary key default gen_random_uuid(),tenant_id uuid,vehicle_entry_id uuid,vehicle_id uuid,revision_id uuid,signature_id uuid,receipt_number text,status text,handover_id uuid,cancelled_at timestamptz,cancelled_by uuid,cancellation_reason text);" +
    "create table public.vehicle_entry_custody_audit(tenant_id uuid,vehicle_entry_id uuid,receipt_id uuid,action text,actor_id uuid,details jsonb);" +
    "create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text,name text,metadata jsonb);" +
    "grant usage on schema public,auth to authenticated,anon,service_role;"
  );
  const base = "20261102084428_vehicle_visit_lifecycle_center.sql";
  const receipts = "20261112094812_vehicle_intake_custody_receipts.sql";
  const sequences = "20260725173000_vehicle_entry_receipt.sql";
  await load(base, "table", ["public.vehicle_visit_workflows", "public.vehicle_visit_transitions"]);
  await db.exec("alter table public.vehicle_visit_workflows add column manager_adjustment jsonb not null default '{}'");
  await load(sequences, "table", ["public.vehicle_entry_sequences"]);
  await load(sequences, "function", ["public.next_vehicle_entry_number"]);
  await load(base, "function", ["public.vehicle_visit_stage_rank", "public.vehicle_visit_entry_inserted", "public.vehicle_visit_entry_status_changed", "public.vehicle_visit_source_changed"]);
  await load("20261114131838_review_visit_reuses_prior_workflow.sql", "function", ["public.vehicle_visit_evidence_stage"]);
  await load("20261102111616_vehicle_visit_legacy_conflict_guard.sql", "function", ["public.vehicle_visit_has_conflicting_entry", "public.sync_vehicle_visit_from_source"]);
  await load("20260820120000_claim_vehicle_entry_duplicate_guard.sql", "function", ["public.guard_active_vehicle_entry_per_claim"]);
  await load("20261102092205_vehicle_visit_duplicate_guard_no_legacy_write.sql", "function", ["public.vehicle_visit_entry_duplicate_guard"]);
  await load("20261102095429_vehicle_visit_existing_link_guards.sql", "function", ["public.vehicle_visit_source_duplicate_guard"]);
  await load(receipts, "function", ["public.save_vehicle_entry_intake", "app_private.custody_entry_revision"]);
  const manager = await migration("20261117082245_vehicle_visit_manager_controls.sql");
  const managerBodies = [...manager.matchAll(/execute \$manager_definition\$([\s\S]*?)\$manager_definition\$;/g)].map((match) => match[1]);
  for (const functionName of ["app_private.custody_guard_exit_projection", "public.vehicle_visit_center_resolve_v1"]) {
    const body = managerBodies.find((statement) => statement.includes("FUNCTION " + functionName + "("));
    assert.ok(body, "Missing live function " + functionName);
    await db.exec(body);
  }
  await db.exec(await migration("20260914120000_cancelled_claim_handover_signature.sql"));
  await db.exec(await migration("20261123140431_workflow_requirement_policy.sql"));
  await load("20261123140435_workflow_requirement_lifecycle_gates.sql", "function", ["app_private.workflow_handover_exception"]);
  await load("20261123140433_workflow_requirement_intake_gates.sql", "function", ["app_private.guard_new_intake_running_status"]);
  await db.exec(
    "create unique index vehicle_visit_one_open_per_vehicle on public.vehicle_visit_workflows(tenant_id,vehicle_id) where stage not in ('delivered','cancelled');" +
    "create trigger custody_entry_revision before insert or update on public.vehicle_entries for each row execute function app_private.custody_entry_revision();" +
    "create trigger new_intake_running_status before insert or update of status,delivered_by on public.vehicle_entries for each row execute function app_private.guard_new_intake_running_status();" +
    "create trigger trg_guard_active_vehicle_entry_per_claim before insert or update of tenant_id,insurance_claim_id,deleted_at on public.vehicle_entries for each row execute function public.guard_active_vehicle_entry_per_claim();" +
    "create trigger trg_vehicle_visit_duplicate_guard before insert or update of vehicle_id,deleted_at on public.vehicle_entries for each row execute function public.vehicle_visit_entry_duplicate_guard();" +
    "create trigger trg_vehicle_visit_entry_inserted after insert on public.vehicle_entries for each row execute function public.vehicle_visit_entry_inserted();" +
    "create trigger trg_vehicle_visit_entry_status_changed after update of status on public.vehicle_entries for each row when(old.status is distinct from new.status) execute function public.vehicle_visit_entry_status_changed();" +
    "create trigger trg_vehicle_visit_claim_duplicate_guard before insert or update of vehicle_entry_id,deleted_at on public.insurance_claims for each row execute function public.vehicle_visit_source_duplicate_guard();" +
    "create trigger trg_vehicle_visit_claim_changed after insert or update of status,repair_stage,work_started_at,work_completed_at,vehicle_delivered_at,delivered_at,approved_at,insurance_approved_at,deleted_at on public.insurance_claims for each row execute function public.vehicle_visit_source_changed();" +
    "create trigger zz_custody_guard_exit before update on public.vehicle_entries for each row execute function app_private.custody_guard_exit_projection();" +
    "create trigger zz_custody_guard_exit before update on public.insurance_claims for each row execute function app_private.custody_guard_exit_projection();"
  );
  await query("insert into public.tenants values($1),($2)", [tenantA, tenantB]);
  for (const [n, tenant, role, accountStatus] of [[1, tenantA, "manager", "active"],[2, tenantA, "admin", "active"],[3, tenantA, "supervisor", "active"],[4, tenantB, "manager", "active"],[5, tenantA, "manager", "disabled"]]) {
    await query("insert into auth.users values($1)", [id(n)]);
    await query("insert into public.profiles values($1,$2,$3,$4,case when $4='disabled' then now() end,'Synthetic test actor')", [id(n), tenant, role, accountStatus]);
  }
}

async function fixture(n, { signed = true, archive = true } = {}) {
  await db.exec("reset role");
  const entry = id(n);
  const claim = id(n + 1000);
  const vehicle = id(n + 2000);
  const customer = id(n + 3000);
  await query("insert into public.customers(id,tenant_id,name,phone,customer_code) values($1,$2,'Synthetic customer',$3,$4)", [customer, tenantA, "80000" + n, "TEST-" + n]);
  await query("insert into public.vehicles(id,tenant_id,customer_id,plate_number,plate_letters,plate_country,brand,model) values($1,$2,$3,$4,'QA','OM','Synthetic','Fixture')", [vehicle, tenantA, customer, String(n)]);
  await act(1);
  await db.exec("reset role");
  await query("insert into public.vehicle_entries(id,tenant_id,vehicle_id,customer_id,entry_number,status,arrival_date,arrival_time,vehicle_location,delivered_by,vehicle_condition,vehicle_contents,declaration_en) values($1,$2,$3,$4,$5,'Converted to Claim',current_date-5,'09:40','داخل الورشة','{\"full_name\":\"Old synthetic deliverer\"}','{\"visit_purpose\":\"workshop\",\"running_status\":\"running\",\"arrival_confirmation\":\"confirmed\",\"legacy_marker\":\"KEEP\"}','{\"archived_contents\":\"KEEP\"}','Frozen prior declaration')", [entry, tenantA, vehicle, customer, "QA-OLD-" + n]);
  await query("insert into public.insurance_claims(id,tenant_id,vehicle_id,customer_id,vehicle_entry_id,claim_number,status,vehicle_presence_status,cancelled_handover_signed_at,cancelled_handover_signature_data_url,receiver_name,receiver_id_number) values($1,$2,$3,$4,$5,$6,'pending','in_workshop',case when $7 then now()-interval '3 days' end,case when $7 then $8 end,'Synthetic receiver','QA-ID')", [claim, tenantA, vehicle, customer, entry, "QA-CLAIM-" + n, signed, signature]);
  await query("insert into public.claim_work_order_operations(tenant_id,claim_id,vehicle_id) values($1,$2,$3)", [tenantA, claim, vehicle]);
  await query("update public.vehicle_entries set insurance_claim_id=$2,converted_claim_id=$2 where id=$1", [entry, claim]);
  await query("update public.vehicle_visit_workflows set stage='cancelled',revision=1,review_reason='source_regressed',changed_at=now()-interval '3 days' where entry_id=$1", [entry]);
  await query("insert into public.vehicle_visit_transitions(tenant_id,entry_id,revision,from_stage,to_stage,occurred_at,recorded_at,source) values($1,$2,1,'arrived','cancelled',now()-interval '3 days 1 minute',now()-interval '3 days 1 minute','claim')", [tenantA, entry]);
  await query("insert into public.claim_audit_logs(tenant_id,claim_id,action,category,details,created_at) values($1,$2,'claim_status_changed','workflow','{\"from\":\"pending\",\"to\":\"cancelled\"}',now()-interval '3 days 1 minute'),($1,$2,'claim_reopened','workflow','{\"from\":\"cancelled\",\"to\":\"pending\",\"cancellation_document_preserved\":true}',now()-interval '1 day')", [tenantA, claim]);
  if (signed) await query("insert into public.claim_audit_logs(tenant_id,claim_id,action,category,details,created_at) select $1,$2,'cancelled_claim_handover_prepared','delivery',jsonb_build_object('electronically_signed',true,'signed_at',cancelled_handover_signed_at,'acknowledgement_version','cancelled-claim-handover-v2'),cancelled_handover_signed_at from public.insurance_claims where id=$2", [tenantA, claim]);
  if (archive) {
    const archiveName = "synthetic-cancellation-proof-" + n + ".pdf";
    const archivedUrl = fileUrl.replace("synthetic-cancellation-proof.pdf", archiveName);
    await query("insert into storage.objects(bucket_id,name,metadata) values('claims',$1,'{\"mimetype\":\"application/pdf\"}')", [archiveName]);
    await query("insert into public.claim_audit_logs(tenant_id,claim_id,action,category,details,created_at) select $1,$2,'document_generated','cancelled_delivery_proof',jsonb_build_object('url',$3::text,'electronically_signed',true,'signed_at',cancelled_handover_signed_at,'mime_type','application/pdf','acknowledgement_version','cancelled-claim-handover-v2'),now()-interval '2 days' from public.insurance_claims where id=$2", [tenantA, claim, archivedUrl]);
  }
  return { entry, claim, vehicle, customer, args: [entry, id(n + 4000), "Customer physically returned after recorded cancellation", "Returned for inspection", "New scratch on left panel", "Synthetic current deliverer", true, 123456, "running", true, "Left panel scratch", new Date(Date.now() - 3600000).toISOString()] };
}

try {
  await setup();
  await pass("focused migration applies against real save and visit guards", async () => {
    await db.exec(await migration("20261206090000_cancelled_claim_vehicle_return.sql"));
  });
  const initial = await fixture(310);
  const noSignature = await fixture(320, { signed: false, archive: false });
  const guarded = await fixture(330);
  const before = await value("select to_jsonb(e) as value from public.vehicle_entries e where id=$1", [initial.entry]);
  const archiveBefore = await value("select details as value from public.claim_audit_logs where claim_id=$1 and category='cancelled_delivery_proof'", [initial.claim]);

  await pass("only active authorized tenant staff can register the return", async () => {
    for (const n of [3, 4, 5]) {
      await act(n);
      await assert.rejects(value(call, initial.args), /return|permission|forbidden|not.found/i);
    }
    await db.exec("reset role; set role anon;");
    await assert.rejects(value(call, initial.args), /permission denied/i);
  });
  await pass("missing physical confirmation, a date before signed exit, and missing archived signature are rejected", async () => {
    await act(1);
    const notConfirmed = initial.args.with(6, false);
    const beforeExit = initial.args.with(11, new Date(Date.now() - 4 * 86400000).toISOString());
    await assert.rejects(value(call, notConfirmed), /return|arrival|confirm|evidence|invalid/i);
    await assert.rejects(value(call, beforeExit), /return|date|time|evidence|invalid/i);
    await assert.rejects(value(call, noSignature.args), /return|signed|signature|evidence|required/i);
  });
  await pass("an existing ordinary work order prevents special relinking", async () => {
    await db.exec("reset role");
    await query("insert into public.job_orders(id,tenant_id,vehicle_entry_id,claim_id,vehicle_id,status,work_order_type) values($1,$2,$3,$4,$5,'received','insurance')", [id(810), tenantA, guarded.entry, guarded.claim, guarded.vehicle]);
    await act(1);
    await assert.rejects(value(call, guarded.args), /return|order|conflict|review/i);
    await db.exec("reset role");
    assert.equal(await value("select vehicle_entry_id as value from public.insurance_claims where id=$1", [guarded.claim]), guarded.entry);
  });

  await pass("existing finalized handover, unused receipt, signed inspection release, invoice or work history blocks the special return", async () => {
    const variants = [
      ["insert into public.vehicle_handover_records(id,tenant_id,vehicle_entry_id,claim_id,vehicle_id,status) values($1,$2,$3,$4,$5,'finalized')", (id, row) => [id, tenantA, row.entry, row.claim, row.vehicle]],
      ["insert into public.vehicle_entry_custody_receipts(id,tenant_id,vehicle_entry_id,vehicle_id,status) values($1,$2,$3,$4,'issued')", (id, row) => [id, tenantA, row.entry, row.vehicle]],
      ["insert into public.vehicle_inspection_releases(id,tenant_id,vehicle_entry_id,claim_id,status) values($1,$2,$3,$4,'signed')", (id, row) => [id, tenantA, row.entry, row.claim]],
      ["insert into public.insurance_invoices(id,tenant_id,claim_id,status) values($1,$2,$3,'issued')", (id, row) => [id, tenantA, row.claim]],
      ["update public.claim_work_order_operations set work_started_at=now() where tenant_id=$1 and claim_id=$2", (_, row) => [tenantA, row.claim]],
    ];
    for (const [i, [sql, args]] of variants.entries()) {
      const row = await fixture(350 + i * 10);
      await query(sql, args(id(950 + i), row));
      await act(1);
      await assert.rejects(value(call, row.args), /CANCELLED_CLAIM_RETURN_SOURCE_INVALID/);
      await db.exec("reset role");
      assert.equal(await value("select count(*)::int as value from public.vehicle_entries where vehicle_id=$1", [row.vehicle]), 1);
    }
  });

  await pass("location status can only cross the existing custody guard inside the authorized return", async () => {
    await act(1);
    await db.exec("reset role");
    await assert.rejects(query("update public.vehicle_entries set status='Cancelled',vehicle_location='مع العميل',insurance_claim_id=null,converted_claim_id=null where id=$1", [initial.entry]), /CUSTODY_RECEIPT_REQUIRED/);
    assert.equal(await value("select current_value as value from public.vehicle_entry_sequences"), undefined);
  });

  let savedId;
  await pass("return creates exactly one new intake and retains the old signed proof and workflow", async () => {
    await act(1);
    const result = await value(call, initial.args);
    assert.ok(result.entry_id);
    assert.notEqual(result.entry_id, initial.entry);
    assert.equal(result.existing, false);
    savedId = result.entry_id;
    await db.exec("reset role");
    const old = await value("select to_jsonb(e) as value from public.vehicle_entries e where id=$1", [initial.entry]);
    const saved = await value("select to_jsonb(e) as value from public.vehicle_entries e where id=$1", [savedId]);
    const claim = await value("select to_jsonb(c) as value from public.insurance_claims c where id=$1", [initial.claim]);
    assert.equal(old.status, "Cancelled");
    assert.equal(old.vehicle_location, "مع العميل");
    assert.equal(old.insurance_claim_id, null);
    assert.equal(old.converted_claim_id, null);
    for (const key of ["vehicle_condition", "vehicle_contents", "declaration_en", "intake_revision", "delivered_by"]) assert.deepEqual(old[key], before[key], key);
    assert.equal(saved.vehicle_id, initial.vehicle);
    assert.equal(saved.customer_id, initial.customer);
    assert.equal(saved.vehicle_location, "داخل الورشة");
    assert.equal(saved.insurance_claim_id, initial.claim);
    assert.equal(saved.custody_receipt_required, true);
    assert.equal(saved.delivered_by.full_name, "Synthetic current deliverer");
    assert.equal(saved.vehicle_condition.running_status, "running");
    assert.equal(saved.vehicle_condition.new_damage, true);
    assert.equal(saved.vehicle_condition.new_damage_notes, "Left panel scratch");
    assert.equal(saved.vehicle_condition.cancelled_claim_return.source_entry_id, initial.entry);
    assert.equal(saved.vehicle_snapshot.mileage, 123456);
    assert.equal(claim.status, "pending");
    assert.equal(claim.vehicle_entry_id, savedId);
    assert.equal(claim.cancelled_handover_signature_data_url, signature);
    assert.ok(claim.cancelled_handover_signed_at);
    assert.equal(claim.receiver_name, "Synthetic receiver");
    assert.deepEqual(await value("select details as value from public.claim_audit_logs where claim_id=$1 and category='cancelled_delivery_proof'", [initial.claim]), archiveBefore);
    assert.equal(await value("select count(*)::int as value from storage.objects where bucket_id='claims' and name='synthetic-cancellation-proof-310.pdf'"), 1);
    const operation = await value("select to_jsonb(op) as value from public.claim_work_order_operations op where claim_id=$1", [initial.claim]);
    assert.equal(operation.vehicle_presence_status, "in_workshop");
    assert.equal(new Date(operation.vehicle_received_at).toISOString(), initial.args[11]);
    assert.equal(new Date(claim.vehicle_received_at).toISOString(), initial.args[11]);
    assert.deepEqual(await query("select stage,revision from public.vehicle_visit_workflows where entry_id in($1,$2) order by revision", [initial.entry, savedId]), [{stage:"arrived", revision:0},{stage:"cancelled", revision:1}]);
    assert.equal(await value("select count(*)::int as value from public.vehicle_visit_transitions where entry_id=$1", [initial.entry]), 2);
    const priorWorkflow = await value("select to_jsonb(w) as value from public.vehicle_visit_workflows w where entry_id=$1", [initial.entry]);
    assert.equal(priorWorkflow.cancelled_claim_return_entry_id, savedId);
    const project = "select public.vehicle_visit_center_resolve_v1($1::jsonb,$2::jsonb,false,false,'cancelled') as value";
    const historical = await value(project, [old, priorWorkflow]);
    assert.equal(historical.stage, "cancelled");
    assert.equal(historical.centerTab, "cancelled");
    assert.equal(historical.reviewReason, null);
    for (const changedWorkflow of [
      { ...priorWorkflow, cancelled_claim_return_entry_id: null },
      { ...priorWorkflow, cancelled_claim_return_entry_id: initial.entry },
      { ...priorWorkflow, tenant_id: tenantB },
    ]) {
      const rejected = await value(project, [old, changedWorkflow]);
      assert.equal(rejected.reviewReason, "exit_without_signed_release");
    }
    assert.equal(await value("select public.vehicle_visit_has_conflicting_entry($1) as value", [savedId]), false);
    assert.equal(await value("select count(*)::int as value from public.vehicle_entries where vehicle_id=$1", [initial.vehicle]), 2);
    assert.equal(await value("select count(*)::int as value from public.vehicle_entry_signatures where vehicle_entry_id=$1", [savedId]), 0);
    assert.equal(await value("select count(*)::int as value from public.vehicle_entry_audit_logs where vehicle_entry_id=$1 and action='vehicle_entry.cancelled_claim_return_closed' and reason=$2", [initial.entry, initial.args[2]]), 1);
    assert.equal(await value("select count(*)::int as value from public.vehicle_entry_audit_logs where vehicle_entry_id=$1 and action='vehicle_entry.cancelled_claim_return_created'", [savedId]), 1);
  });

  await pass("retry reuses the same new visit and authorized read-back finds the audited relation", async () => {
    await act(1);
    const retried = await value(call, initial.args);
    assert.equal(retried.entry_id, savedId);
    assert.equal(retried.existing, true);
    const relation = await value(lookup, [initial.entry]);
    assert.equal(relation.entry_id, savedId);
    assert.equal(relation.source_claim_id, initial.claim);
    assert.ok(relation.arrived_at);
    await db.exec("reset role");
    assert.equal(await value("select count(*)::int as value from public.vehicle_entries where vehicle_id=$1", [initial.vehicle]), 2);
  });
  await pass("the new and historical visits keep their normal duplicate and archive protections", async () => {
    for (const n of [4,5]) {
      await act(n);
      assert.equal(await value(lookup, [initial.entry]), null);
    }
    await act(3);
    assert.equal((await value(lookup, [initial.entry])).entry_id, savedId);
    await assert.rejects(query("select * from app_private.cancelled_claim_vehicle_returns"), /permission denied/);
    await db.exec("reset role");
    await assert.rejects(query("update public.vehicle_entries set vehicle_condition=vehicle_condition-'cancelled_claim_return' where id=$1", [savedId]), /CANCELLED_CLAIM_RETURN_CONTEXT_IMMUTABLE/);
    await assert.rejects(query("insert into public.vehicle_entries(tenant_id,vehicle_id,customer_id,entry_number,status,arrival_date,arrival_time,vehicle_location,delivered_by,vehicle_condition) values($1,$2,$3,'DUPLICATE-NEW','Issued',current_date,'10:00','داخل الورشة','{\"full_name\":\"Synthetic worker\"}','{\"running_status\":\"running\"}')", [tenantA, initial.vehicle, initial.customer]), /VEHICLE_VISIT_ALREADY_OPEN/);
  });
} catch (error) {
  console.error(error.message, error.code || '', error.where || '', error.internalQuery || '');
  process.exitCode = 1;
} finally {
  await db.close();
}

