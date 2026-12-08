import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";

const root = new URL("../", import.meta.url);
const migration = (name) => readFile(new URL("supabase/migrations/" + name, root), "utf8");
const { PGlite } = await import(new URL("output/workflow-requirements-db-runtime/node_modules/@electric-sql/pglite/dist/index.js", root));
const db = await PGlite.create();
const id = (n) => "10000000-0000-4000-8000-" + String(n).padStart(12, "0");
const tenant = id(1), otherTenant = id(2), supervisor = id(3), manager = id(4), otherSupervisor = id(5),
  disabledSupervisor = id(6), first = id(8), other = id(9), fresh = id(10), expense = id(11);
const checked = [];
const check = async (label, run) => { await run(); checked.push(label); console.log("PASS", label); };
const actor = (userId) => db.query("select set_config('app.fixture_actor',$1,false)", [userId]);
const queryLogs = () => db.query("select action, user_id, job_order_id, tenant_id, details, created_at from public.job_order_logs order by action, created_at, id")
  .then((result) => result.rows);
const photo = (name, token = "PRIVATE_TOKEN") => ({ id: name, storagePath: "private/path/" + name, dataUrl: "https://example.test/signed?token=" + token, caption: "PRIVATE_CAPTION" });

try {
  await db.exec(
    "create role authenticated; create role anon; create role service_role; create schema auth; create schema app_private; " +
    "create type public.job_status as enum ('received','in_progress','completed'); " +
    "create table public.profiles(user_id uuid primary key, tenant_id uuid not null, role text, account_status text, disabled_at timestamptz); " +
    "create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('app.fixture_actor',true),'')::uuid$$; " +
    "create function public.get_user_tenant_id() returns uuid language sql stable security definer as $$select tenant_id from public.profiles where user_id=auth.uid() and account_status='active' and disabled_at is null$$; " +
    "create table public.job_orders(id uuid primary key, tenant_id uuid not null, parts_needed jsonb, status public.job_status, technician_id uuid, " +
    "technician_name text, description text, diagnosis text, diagnosis_notes text, notes text, service_type text, metadata jsonb, photos jsonb); " +
    "create table public.job_order_logs(id uuid primary key default gen_random_uuid(),tenant_id uuid not null,job_order_id uuid not null references public.job_orders(id) on delete cascade, user_id uuid,action text not null,details jsonb,created_at timestamptz not null default now()); " +
    "alter table public.job_orders enable row level security; alter table public.job_order_logs enable row level security; " +
    "create policy orders_tenant on public.job_orders for all to authenticated using(tenant_id=public.get_user_tenant_id()) with check(tenant_id=public.get_user_tenant_id()); " +
    "create policy \"Tenant access logs\" on public.job_order_logs for select to authenticated using(tenant_id=public.get_user_tenant_id()); " +
    "create policy \"System insert logs\" on public.job_order_logs for insert to authenticated with check(tenant_id=public.get_user_tenant_id()); " +
    "create table public.expenses(id uuid primary key, tenant_id uuid not null, deleted_at timestamptz, " +
    "description text, notes text, date date, category_id uuid, subcategory_id uuid, amount numeric, subtotal numeric, total numeric, vat_amount numeric, " +
    "beneficiary text, payment_method text, cashbox_id uuid, supplier_id uuid, supplier_invoice_number text, reference_number text, attachments jsonb); " +
    "create table public.operational_audit_log(id uuid primary key default gen_random_uuid(), tenant_id uuid, user_id uuid, action text not null, " +
    "entity_type text, entity_id text, reason text, before_snapshot jsonb, after_snapshot jsonb); " +
    "alter table public.expenses enable row level security; alter table public.operational_audit_log enable row level security; " +
    "create policy expenses_tenant on public.expenses for all to authenticated using(tenant_id=public.get_user_tenant_id()) with check(tenant_id=public.get_user_tenant_id()); " +
    "create policy operational_tenant on public.operational_audit_log for all to authenticated using(tenant_id=public.get_user_tenant_id()) with check(tenant_id=public.get_user_tenant_id()); " +
    "grant usage on schema auth to authenticated, anon; " +
    "grant select,insert,update on public.job_orders,public.expenses to authenticated; grant select,insert on public.job_order_logs,public.operational_audit_log to authenticated"
  );
  for (const row of [[supervisor,tenant,"supervisor","active",null],[manager,tenant,"manager","active",null],[otherSupervisor,otherTenant,"supervisor","active",null],[disabledSupervisor,tenant,"supervisor","active","2026-12-08 00:00Z"]]) {
    await db.query("insert into public.profiles values ($1,$2,$3,$4,$5)", row);
  }
  await db.query("insert into public.job_orders(id,tenant_id,status,parts_needed,photos) values ($1,$2,'received','[]',$3),($4,$5,'received','[]','[]')", [
    first, tenant, JSON.stringify([photo("unchanged"), photo("removed")]), other, otherTenant,
  ]);
  await db.query("insert into public.expenses(id,tenant_id,amount,description) values ($1,$2,42,'Original description')", [expense, tenant]);
  const workOrderCapture = await migration("20261208134459_supervisor_work_order_activity_capture.sql");
  const expenseCapture = await migration("20261208134458_supervisor_expense_activity_capture.sql");
  await db.exec(workOrderCapture);
  await db.exec(workOrderCapture); // Reapplying leaves one trigger and one policy.
  await db.exec(expenseCapture);

  await check("supervisor's confirmed create persists only the authenticated actor and work-order reference", async () => {
    await actor(supervisor);
    await db.exec("set role authenticated");
    await db.query("insert into public.job_orders(id,tenant_id,status,parts_needed,photos) values($1,$2,'received','[]','[]')", [fresh, tenant]);
    assert.deepEqual(await queryLogs(), []);
    await db.exec("reset role");
    const rows = await queryLogs();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].action, "supervisor_activity.work_order_created");
    assert.equal(rows[0].user_id, supervisor);
    assert.equal(rows[0].job_order_id, fresh);
    assert.equal(rows[0].tenant_id, tenant);
    assert.equal(rows[0].details, null);
  });

  await check("one authenticated write captures parts, status, technician, edit and photo add/remove with no private values", async () => {
    await db.exec("set role authenticated");
    await db.query("update public.job_orders set parts_needed=$1,status='in_progress',technician_id=$2,technician_name=$3,description=$4,metadata=$5,photos=$6 where id=$7", [
      JSON.stringify([{ name: "PRIVATE_PART", quantity: 1 }]), id(50), "PRIVATE_TECH", "PRIVATE_DESCRIPTION", JSON.stringify({closingReview: {note:"PRIVATE_NOTE"}}),
      JSON.stringify([photo("unchanged", "NEW_TOKEN"), photo("added")]), first,
    ]);
    await db.exec("reset role");
    const rows = (await queryLogs()).filter(row => row.job_order_id === first);
    assert.equal(rows.length, 6);
    assert.ok(rows.every(row => row.user_id === supervisor && row.tenant_id === tenant && row.created_at));
    assert.deepEqual(Object.fromEntries(rows.map(row => [row.action.replace("supervisor_activity.", ""), row.details])), {
      parts_changed: null, technician_changed: null, work_order_edited: null, work_order_photos_added: { count: 1 },
      work_order_photos_removed: { count: 1 }, work_order_status_changed: { from: "received", to: "in_progress" },
    });
    assert.doesNotMatch(JSON.stringify(rows), /PRIVATE|NEW_TOKEN|example.test|private.path/);
  });

  await check("identical retry and a changed URL or caption for the same photo do not create extra events", async () => {
    await db.exec("set role authenticated");
    await db.query("update public.job_orders set parts_needed=parts_needed, status=status, technician_name=technician_name, description=description, photos=photos where id=$1", [first]);
    await db.query("update public.job_orders set photos=$2 where id=$1", [first, JSON.stringify([photo("unchanged", "REFRESHED_TOKEN"), {...photo("added"),caption:"Updated caption"}])]);
    await db.exec("reset role");
    assert.equal((await queryLogs()).length, 7);
  });

  await check("rolling back the business update also rolls back capture", async () => {
    await db.exec("set role authenticated; begin");
    await db.query("update public.job_orders set status='completed' where id=$1", [first]);
    await db.exec("rollback; reset role");
    assert.equal((await queryLogs()).length, 7);
    assert.equal((await db.query("select status from public.job_orders where id=$1", [first])).rows[0].status, "in_progress");
  });

  await check("manager work, disabled or unset actors, and cross-tenant writes never create supervisor events", async () => {
    await actor(manager);
    await db.exec("set role authenticated");
    await db.query("update public.job_orders set technician_name='manager edited' where id=$1", [first]);
    await db.exec("reset role");
    await actor(disabledSupervisor);
    await db.query("update public.job_orders set technician_name='disabled edit simulated as owner' where id=$1", [first]);
    await actor("");
    await db.query("update public.job_orders set technician_name='system edited' where id=$1", [first]);
    await actor(otherSupervisor);
    await db.exec("set role authenticated");
    const blocked = await db.query("update public.job_orders set notes='wrong tenant' where id=$1 returning id", [first]);
    assert.deepEqual(blocked.rows, []);
    await db.exec("reset role");
    await db.query("update public.job_orders set technician_name='cross-tenant simulated as owner' where id=$1", [first]);
    assert.equal((await queryLogs()).length, 7);
  });

  await check("authenticated actors cannot spoof reserved codes or read capture directly, while ordinary logs persist", async () => {
    await actor(supervisor);
    await db.exec("set role authenticated");
    await assert.rejects(db.query("insert into public.job_order_logs(tenant_id,job_order_id,user_id,action) values($1,$2,$3,'supervisor_activity.parts_changed')", [tenant, first, manager]),
      (error) => error.code === "42501");
    await db.query("insert into public.job_order_logs(tenant_id,job_order_id,user_id,action) values($1,$2,$3,'ordinary.note')", [tenant, first, supervisor]);
    assert.deepEqual((await queryLogs()).map(row => row.action), ["ordinary.note"]);
    await actor(manager);
    assert.deepEqual((await queryLogs()).map(row => row.action), ["ordinary.note"]);
    await db.exec("reset role");
    assert.equal((await db.query("select has_function_privilege('authenticated','app_private.capture_supervisor_work_order_activity()','execute') as value")).rows[0].value, false);
    await db.exec("set role anon");
    await assert.rejects(queryLogs(), (error) => error.code === "42501");
    await db.exec("reset role");
    assert.equal((await queryLogs()).length, 8);
  });
  await check("expense edit keeps an authenticated action without copying values or adding an event on retry", async () => {
    await actor(supervisor);
    await db.exec("set role authenticated");
    const patch = "update public.expenses set amount=125.500,description=$2,attachments=$3 where id=$1";
    const params = [expense, "PRIVATE_EXPENSE_DESCRIPTION", JSON.stringify([{ url: "https://example.test/token=PRIVATE_EXPENSE" }])];
    await db.query(patch, params);
    await db.query(patch, params);
    await assert.rejects(db.query("insert into public.operational_audit_log(tenant_id, user_id, action, entity_type, entity_id) values($1,$2,'supervisor_activity.expense_edited','expense',$3)", [tenant, supervisor, expense]), (error) => error.code === "42501");
    assert.deepEqual((await db.query("select action from public.operational_audit_log")).rows, []);
    await db.exec("reset role");
    const { rows } = await db.query("select tenant_id,user_id,action,entity_type,entity_id,reason,before_snapshot,after_snapshot from public.operational_audit_log");
    assert.deepEqual(rows, [{
      tenant_id: tenant, user_id: supervisor, action: "supervisor_activity.expense_edited",
      entity_type: "expense", entity_id: expense, reason: null, before_snapshot: null, after_snapshot: null,
    }]);
    assert.equal((await db.query("select amount from public.expenses where id=$1", [expense])).rows[0].amount, "125.500");
  });
} finally {
  await db.close();
}
console.log(checked.length + " DB checks passed on synthetic PostgreSQL.");
