// Synthetic PostgreSQL verification. This script only uses in-process PGlite.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const root = new URL("../", import.meta.url);
const runtime = new URL("output/workflow-requirements-db-runtime/node_modules/@electric-sql/pglite/dist/index.js", root);
const { PGlite } = await import(runtime);
const db = await PGlite.create();
const id = (sequence) => "00000000-0000-4000-8000-" + String(sequence).padStart(12, "0");
const tenant = id(100);
const otherTenant = id(101);
const admin = id(200);
const customer = id(201);
const otherAdmin = id(202);
const accountant = id(203);
const disabled = id(204);
const insurance = id(205);
const insurer = id(300);
const correctionReason = "Align repair items with the approved estimate";
const rows = async (sql, values) => (await db.query(sql, values)).rows;
const one = async (sql, values) => (await rows(sql, values))[0];
const migration = async (name) => {
  const sql = await readFile(new URL("supabase/migrations/" + name, root), "utf8");
  await db.transaction((transaction) => transaction.exec(sql));
};

const fixtureItems = [
  { description: "Paint preparation", quantity: 1, unit_price: 86.788 },
  { description: "Door trim repair", quantity: 1, unit_price: 132.665 },
  { description: "Trim clip set", quantity: 1, unit_price: 12.546 },
  { description: "Fitting and alignment", quantity: 1, unit_price: 70.25 },
  { description: "Final quality check", quantity: 1, unit_price: 9.25 },
];
const correctedItems = fixtureItems.map((item, index) =>
  index === 4 ? { ...item, unit_price: 9.251 } : item
);
const fixtureSubtotal = 311.5;
const newItems = [
  { description: "  New fitting work  ", quantity: 0.125, unit_price: 100.004 },
  { description: "Approved replacement materials", quantity: 1, unit_price: 300 },
];
const newSubtotal = 312.501;

async function asUser(user, action, role = "authenticated") {
  await rows("select set_config('request.jwt.claim.sub', $1, false)", [user ?? ""]);
  await db.exec("set role " + role);
  try {
    return await action();
  } finally {
    await db.exec("reset role");
    await rows("select set_config('request.jwt.claim.sub', $1, false)", [admin]);
  }
}

async function seedClaim(claimId) {
  await db.query(`insert into public.insurance_claims (
    id, tenant_id, customer_id, vehicle_id, status, approved_at, delivered_at,
    approved_amount, lpo_number, insurance_company_id, insurance_company
  ) values ($1, $2, $3, $4, 'approved', '2026-11-01', '2026-11-02',
    $5, 'TEST-LPO-1', $6, 'Synthetic Insurer')`,
  [claimId, tenant, id(301), id(302), fixtureSubtotal, insurer]);
}

const invoice = (invoiceId) => one("select * from public.insurance_invoices where id = $1", [invoiceId]);
const context = async (invoiceId) => (await one(
  "select public.get_insurance_invoice_correction_context($1) as result", [invoiceId]
)).result;
const replace = async (original, {
  items = correctedItems,
  reason = correctionReason,
  expected = original.updated_at,
  confirm = true,
} = {}) => (await one("select public.replace_issued_insurance_invoice($1,$2,$3,$4,$5) as result",
  [original.id, expected, reason, JSON.stringify(items), confirm])).result;
const sameNumberContext = async (invoiceId) => (await one(
  "select public.get_insurance_invoice_same_number_context($1) as result", [invoiceId]
)).result;
const correctSameNumber = async ({ original, replacement }, {
  items = correctedItems,
  reason = correctionReason,
  originalVersion = original.updated_at,
  replacementVersion = replacement?.updated_at ?? null,
  confirm = true,
} = {}) => (await one("select public.correct_insurance_invoice_same_number($1,$2,$3,$4,$5,$6) as result",
  [original.id, originalVersion, replacementVersion, reason, JSON.stringify(items), confirm])).result;

async function seedReplacementPair(claimSequence, pdf = null) {
  const original = await seedInvoice([claimSequence], pdf);
  const result = await asUser(admin, () => replace(original));
  return { original: await invoice(original.id), replacement: await invoice(result.id) };
}

async function numberingState() {
  return {
    sequences: await rows("select * from public.invoice_number_sequences order by tenant_id, invoice_year"),
    registry: await rows("select * from public.invoice_number_registry order by tenant_id, invoice_year, sequence_number"),
    allocations: await rows("select * from public.invoice_number_audit_events where event_type = 'allocated' order by id"),
  };
}

const claimRow = (claimId) => one("select * from public.insurance_claims where id = $1", [claimId]);
const invoiceEvidence = (invoiceId) => one(
  "select * from app_private.insurance_invoice_claim_evidence where invoice_id = $1", [invoiceId]
);
const lineSnapshot = (row) => ({
  items: row.items,
  subtotal: Number(row.subtotal),
  vat: Number(row.vat),
  total: Number(row.total),
});
const invoiceIdentity = (row) => [
  row.id, row.tenant_id, row.invoice_number, row.claim_id, row.created_at, row.issued_at,
  row.invoice_date, row.due_date, row.insurance_company_id, row.lpo_number,
];

async function seedInvoice(claimSequences, pdf = null) {
  const claimIds = claimSequences.map(id);
  for (const claimId of claimIds) await seedClaim(claimId);
  const count = claimIds.length;
  return one(`insert into public.insurance_invoices (
    tenant_id, claim_id, covered_claim_ids, insurance_company_id, insurance_company_name,
    subtotal, vat, total, items, invoice_number, status, lpo_number, due_date, notes, pdf_url
  ) values ($1, $2, $3, $4, 'Synthetic Insurer', $5, $6, $7, $8, '', 'issued',
    'TEST-LPO-1', '2026-12-20', 'Historical note', $9) returning *`,
  [tenant, claimIds[0], count > 1 ? claimIds : [], insurer,
    fixtureSubtotal * count, 15.575 * count, 327.075 * count, JSON.stringify(fixtureItems), pdf]);
}

let passed = 0;
async function verify(label, action) {
  await action();
  passed++;
  console.log("PASS", label);
}

try {
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role;
    create schema auth;
    create schema app_private;
    grant usage on schema auth, app_private to authenticated, service_role;
    create function auth.uid() returns uuid language sql stable as
      $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    create table public.tenants (id uuid primary key);
    insert into public.tenants values ('${tenant}'), ('${otherTenant}');
    create table public.profiles (user_id uuid primary key, tenant_id uuid, role text, account_status text, disabled_at timestamptz);
    insert into public.profiles values
      ('${admin}', '${tenant}', 'admin', 'active', null),
      ('${customer}', '${tenant}', 'customer', 'active', null),
      ('${otherAdmin}', '${otherTenant}', 'admin', 'active', null),
      ('${accountant}', '${tenant}', 'accountant', 'active', null),
      ('${disabled}', '${tenant}', 'manager', 'active', now()),
      ('${insurance}', '${tenant}', 'insurance', 'active', null);
    create function public.get_user_tenant_id() returns uuid language sql stable as
      $$ select tenant_id from public.profiles where user_id = auth.uid() $$;
    create function public.get_user_role() returns text language sql stable as
      $$ select role from public.profiles where user_id = auth.uid() $$;
    create table public.sales_documents (
      id uuid primary key default gen_random_uuid(), tenant_id uuid not null,
      doc_type text, doc_number text, status text, invoice_status text, date date,
      issued_at timestamptz, issued_by uuid, due_date date, customer_id uuid,
      customer_name text, vehicle_make text, vehicle_model text, vehicle_plate text,
      work_order_id text, subtotal numeric, tax_total numeric, total numeric
    );
    create table public.sales_payments (tenant_id uuid, sales_document_id uuid, amount numeric);
    create table public.job_orders (
      id uuid, tenant_id uuid, order_number text, created_at timestamptz,
      work_order_type text, claim_id uuid, vehicle_id uuid
    );
    create table public.customers (id uuid, tenant_id uuid, name text);
    create function public.reports_classify_business_type(uuid, text, text) returns text
    language sql immutable as $$ select 'cash'::text $$;
    create table public.invoices (
      id uuid primary key, tenant_id uuid, invoice_number text, created_at timestamptz, job_order_id uuid
    );
    create table public.insurance_claims (
      id uuid primary key, tenant_id uuid, customer_id uuid, vehicle_id uuid, status text, deleted_at timestamptz,
      claim_number text, job_order_id uuid,
      approved_at timestamptz, insurance_approved_at timestamptz, delivered_at timestamptz, vehicle_delivered_at timestamptz,
      lpo_number text, lpo_amount numeric, approved_amount numeric, estimated_amount numeric, notes text,
      documents jsonb, created_at timestamptz default now(), updated_at timestamptz, paid_at timestamptz,
      insurance_company_id uuid, insurance_company text
    );
    create table public.claim_audit_logs (tenant_id uuid, claim_id uuid, category text, action text, details jsonb, user_id uuid);
    create table public.vehicle_media (
      tenant_id uuid, claim_id uuid, media_type text, category text, storage_path text,
      uploaded_at timestamptz default now(), deleted_at timestamptz
    );
    create table public.insurance_invoices (
      id uuid primary key default gen_random_uuid(), tenant_id uuid not null, claim_id uuid not null, status text default 'issued',
      invoice_number text not null, total numeric not null, subtotal numeric default 0, vat numeric default 0, items jsonb default '[]'::jsonb,
      insurance_company_id uuid, insurance_company_name text not null, notes text,
      idempotency_key text, issued_at timestamptz default now(), created_at timestamptz default now(), updated_at timestamptz default now(),
      paid_amount numeric default 0, settlement_discount_amount numeric default 0, last_payment_date timestamptz, lpo_number text,
      vehicle_make text, vehicle_model text, vehicle_plate text, vehicle_vin text, invoice_date date, due_date date, pdf_url text
    );
    create type public.claim_payment_method as enum ('bank_transfer');
    create type public.claim_payment_status as enum ('pending', 'cleared', 'cancelled');
    create table public.claim_payments (
      id uuid primary key default gen_random_uuid(), claim_id uuid, tenant_id uuid, amount numeric, status public.claim_payment_status,
      settlement_discount_amount numeric, payment_date date, insurance_company_id uuid, payment_number text,
      payment_method public.claim_payment_method, reference_number text, bank_name text, cheque_due_date date,
      offset_against_invoice_id uuid, notes text, settlement_discount_reason text, settlement_approved_by uuid
    );
    create table public.accounting_journal_entries (id uuid default gen_random_uuid(), tenant_id uuid, status text,
      source_type text, source_identifier text);
    create table public.accounting_source_links (tenant_id uuid, journal_entry_id uuid, source_type text, source_id uuid);
    create table public.accounting_periods (tenant_id uuid, start_date date, end_date date, status text);
    create table public.message_logs (tenant_id uuid, invoice_id text, status text);
    create table public.payment_links (tenant_id uuid, source_type text, source_id uuid);
    grant select on public.profiles, public.insurance_invoices to authenticated;
    grant insert on public.accounting_source_links to authenticated;
    alter table public.insurance_invoices enable row level security;
    create policy tenant_invoice_reads on public.insurance_invoices for select to authenticated
      using (tenant_id = public.get_user_tenant_id());
    select set_config('request.jwt.claim.sub', '${admin}', false);
  `);
  const legacyClaimId = id(420);
  await seedClaim(legacyClaimId);
  const legacyInvoice = await one(`insert into public.insurance_invoices
    (tenant_id,claim_id,invoice_number,insurance_company_name,status,total,subtotal,vat)
    values ($1,$2,'LEGACY-TEST','Synthetic Insurer','issued',327.075,311.500,15.575) returning *`,
  [tenant, legacyClaimId]);

  await migration("20260823100000_unified_invoice_numbering.sql");
  await migration("20260823110000_unified_invoice_numbering_cutover_hardening.sql");
  await migration("20260831100000_unified_invoice_short_year_format.sql");
  await db.query(`insert into public.invoice_numbering_settings (tenant_id, activated_at, cutover_year, first_sequence)
    values ($1, now() - interval '1 day', extract(year from now())::smallint, 501)`, [tenant]);
  await migration("20261129130550_insurance_invoice_claim_eligibility.sql");
  await migration("20261203130157_align_insurance_invoice_vat_evidence.sql");
  await db.exec(`
    create trigger recalc_invoice_on_insert before insert on public.insurance_invoices
      for each row execute function public.recalc_invoice_on_insert();
    create trigger recalc_invoice_on_claim_payment after insert or update or delete on public.claim_payments
      for each row execute function public.recalc_invoice_on_claim_payment();
    create trigger protect_invoice_payment before update of paid_amount, settlement_discount_amount, status, total, claim_id
      on public.insurance_invoices for each row execute function public.protect_insurance_invoice_payment_ssot();
  `);
  await migration("20261205071319_issued_insurance_invoice_line_correction.sql");
  await migration("20261101082501_reports_invoice_settlement_discount_receivables.sql");
  const original = await seedInvoice([401], "https://example.invalid/archive/original.pdf");
  await verify("only an active same-tenant financial role can correct an issued invoice", async () => {
    const read = await asUser(admin, () => context(original.id));
    assert.deepEqual([read.is_locked, read.can_replace, Number(read.subtotal)], [true, true, fixtureSubtotal]);
    for (const rejected of [customer, otherAdmin, disabled, insurance]) {
      const denied = await asUser(rejected, () => context(original.id)).catch(() => null);
      assert.ok(denied === null || (!denied.can_replace && denied.subtotal == null));
      await assert.rejects(asUser(rejected, () => replace(original)), /CORRECTION_(FORBIDDEN|NOT_FOUND)/);
    }
    await assert.rejects(asUser(null, () => replace(original), "anon"), /permission denied/i);
    assert.equal((await asUser(insurance, () => context(original.id))).is_locked, true);
    await assert.rejects(asUser(admin, () =>
      rows("select * from app_private.insurance_invoice_replacements")), /permission denied/i);
    assert.deepEqual(await invoice(original.id), original);
  });

  await verify("legacy invoices retain the legacy edit route", async () => {
    const read = await asUser(admin, () => context(legacyInvoice.id));
    assert.deepEqual([read.is_locked, read.can_replace], [false, false]);
    await db.query("update public.insurance_invoices set lpo_number = 'LEGACY-EDIT-TEST' where id = $1", [legacyInvoice.id]);
    assert.equal((await invoice(legacyInvoice.id)).lpo_number, "LEGACY-EDIT-TEST");
  });

  await verify("stale snapshots, missing confirmation and invalid lines preserve the issued original", async () => {
    await assert.rejects(asUser(admin, () => replace(original, { expected: "2020-01-01T00:00:00Z" })), /CORRECTION_STALE/);
    await assert.rejects(asUser(admin, () => replace(original, { confirm: false })), /CORRECTION_ATTESTATION_REQUIRED/);
    await assert.rejects(asUser(admin, () => replace(original, { reason: " " })), /CORRECTION_REASON_REQUIRED/);
    for (const invalid of [
      [], [{ description: "Missing price", quantity: 1 }],
      [{ description: "Negative price", quantity: 1, unit_price: -1 }],
      [{ description: "Nonfinite input", quantity: 1, unit_price: "NaN" }],
      [{ description: "Excess precision", quantity: 1, unit_price: 311.5001 }],
    ]) await assert.rejects(asUser(admin, () => replace(original, { items: invalid })), /CORRECTION_ITEMS_INVALID/);
    assert.deepEqual(await invoice(original.id), original);
    assert.equal((await rows("select id from public.insurance_invoices where claim_id = $1", [original.claim_id])).length, 1);
  });

  await verify("totals require documented approval and reconcile at three-decimal OMR precision", async () => {
    await assert.rejects(asUser(admin, () => replace(original, { items: fixtureItems })), /AMOUNT_MISMATCH/);
    await assert.rejects(asUser(admin, () => replace(original, { items: newItems })), /AMOUNT_MISMATCH/);
    assert.deepEqual(await invoice(original.id), original);
    await db.query("update public.insurance_claims set lpo_amount = $1 where id = $2", [newSubtotal, original.claim_id]);
    assert.equal(Number((await asUser(admin, () => context(original.id))).subtotal), newSubtotal);
  });

  await verify("an insert failure rolls back cancellation, number allocation and audit", async () => {
    const auditBefore = await one("select count(*)::integer as n from public.invoice_number_audit_events");
    const numberBefore = await one("select count(*)::integer as n from public.invoice_number_registry");
    await db.exec(`
      create function public.test_reject_replacement() returns trigger language plpgsql as
      $$ begin raise exception 'SYNTHETIC_REPLACEMENT_FAILURE'; end $$;
      create trigger zz_test_reject_replacement after insert on public.insurance_invoices
      for each row execute function public.test_reject_replacement();
    `);
    try {
      await assert.rejects(asUser(admin, () => replace(original, { items: newItems })), /SYNTHETIC_REPLACEMENT_FAILURE/);
    } finally {
      await db.exec("drop trigger zz_test_reject_replacement on public.insurance_invoices");
    }
    assert.deepEqual(await invoice(original.id), original);
    assert.deepEqual(await one("select count(*)::integer as n from public.invoice_number_audit_events"), auditBefore);
    assert.deepEqual(await one("select count(*)::integer as n from public.invoice_number_registry"), numberBefore);
  });

  await verify("unavailable official numbering cannot leave a cancelled original or an unnumbered replacement", async () => {
    const setting = await one("select activated_at from public.invoice_numbering_settings where tenant_id = $1", [tenant]);
    const auditBefore = await one("select count(*)::integer as n from public.invoice_number_audit_events");
    const lineageBefore = await one("select count(*)::integer as n from app_private.insurance_invoice_replacements");
    await db.query("update public.invoice_numbering_settings set activated_at = now() + interval '1 day' where tenant_id = $1", [tenant]);
    try {
      await assert.rejects(asUser(admin, () => replace(original, { items: newItems })), /CORRECTION_NOT_CONFIRMED/);
    } finally {
      await db.query("update public.invoice_numbering_settings set activated_at = $2 where tenant_id = $1",
        [tenant, setting.activated_at]);
    }
    assert.deepEqual(await invoice(original.id), original);
    assert.deepEqual(await one("select count(*)::integer as n from public.invoice_number_audit_events"), auditBefore);
    assert.deepEqual(await one("select count(*)::integer as n from app_private.insurance_invoice_replacements"), lineageBefore);
    assert.equal((await rows("select id from public.insurance_invoices where claim_id = $1", [original.claim_id])).length, 1);
  });

  await verify("correction preserves the original PDF and evidence and allocates one audited replacement", async () => {
    const originalEvidence = await one(
      "select * from app_private.insurance_invoice_claim_evidence where invoice_id = $1", [original.id]
    );
    const result = await asUser(accountant, () => replace(original, { items: newItems }));
    assert.equal(result.original_invoice_id, original.id);
    assert.equal(result.original_invoice_number, original.invoice_number);
    assert.notEqual(result.invoice_number, original.invoice_number);
    const retained = await invoice(original.id);
    assert.equal(retained.status, "cancelled");
    assert.deepEqual({ ...retained, status: original.status, updated_at: original.updated_at }, original);
    assert.deepEqual(await one(
      "select * from app_private.insurance_invoice_claim_evidence where invoice_id = $1", [original.id]
    ), originalEvidence);
    const issued = await invoice(result.id);
    assert.deepEqual([issued.claim_id, issued.insurance_company_id, issued.invoice_number, issued.status],
      [original.claim_id, original.insurance_company_id, result.invoice_number, "issued"]);
    assert.deepEqual([Number(issued.subtotal), Number(issued.vat), Number(issued.total)], [312.501, 15.625, 328.126]);
    assert.equal(issued.items[0].description, "New fitting work");
    assert.equal(issued.pdf_url, null);
    assert.equal((await one("select invoice_type from public.invoice_number_registry where source_id = $1",
      [result.id])).invoice_type, "insurance");
    assert.equal((await one("select event_type from public.invoice_number_audit_events where source_id = $1 and event_type = 'cancelled'",
      [original.id])).event_type, "cancelled");
    const audit = await one(
      "select * from public.claim_audit_logs where claim_id = $1 and action = 'insurance_invoice_replaced'", [original.claim_id]
    );
    assert.equal(audit.user_id, accountant);
    assert.deepEqual([audit.details.original_invoice_id, audit.details.replacement_invoice_id, audit.details.reason],
      [original.id, result.id, correctionReason]);
    assert.equal((await one("select count(*)::int as n from public.insurance_invoices where claim_id = $1 and status = 'issued'",
      [original.claim_id])).n, 1);
    const repeated = await asUser(accountant, () => replace(original, { items: newItems })).catch((error) => {
      assert.match(String(error), /CORRECTION_(ALREADY_REPLACED|STATUS|STALE)/);
      return null;
    });
    if (repeated) assert.equal(repeated.id, result.id);
    assert.equal((await rows("select id from public.insurance_invoices where claim_id = $1", [original.claim_id])).length, 2);
    await assert.rejects(db.query("update public.insurance_invoices set items = '[]' where id = $1", [result.id]),
      /BILLING_EVIDENCE_IMMUTABLE/);

    const journal = await one("insert into public.accounting_journal_entries (tenant_id,status) values ($1,'draft') returning id", [tenant]);
    const link = (type, sourceId) => db.query("insert into public.accounting_source_links values ($1,$2,$3,$4)",
      [tenant, journal.id, type, sourceId]);
    await assert.rejects(asUser(accountant, () => link("insurance_invoice", original.id)),
      /ACCOUNTING_ENTRY_HAS_INELIGIBLE_SOURCE/);
    await asUser(accountant, () => link("insurance_invoice", result.id));
    await asUser(accountant, () => link("cash_invoice", original.id));
  });

  await verify("grouped invoices, pending payments, posted accounts and sent invoices stay protected", async () => {
    const group = await seedInvoice([402, 403]);
    const pending = await seedInvoice([404]);
    await db.query("insert into public.claim_payments (claim_id,tenant_id,amount,status) values ($1,$2,10,'pending')",
      [pending.claim_id, tenant]);
    const posted = await seedInvoice([405]);
    const journal = await one("insert into public.accounting_journal_entries (tenant_id,status) values ($1,'posted') returning id", [tenant]);
    await db.query("insert into public.accounting_source_links values ($1,$2,'insurance_invoice',$3)", [tenant, journal.id, posted.id]);
    const shared = await seedInvoice([406]);
    await db.query("insert into public.message_logs values ($1,$2,'sent')", [tenant, shared.id]);
    const paymentLink = await seedInvoice([407]);
    await db.query("insert into public.payment_links values ($1,'insurance_invoice',$2)", [tenant, paymentLink.id]);
    for (const [item, error] of [
      [group, "GROUPED"], [pending, "SETTLEMENT"], [posted, "POSTED"], [shared, "SHARED"], [paymentLink, "SHARED"],
    ]) {
      assert.equal((await asUser(admin, () => context(item.id))).can_replace, false);
      await assert.rejects(asUser(admin, () => replace(item)), new RegExp("CORRECTION_" + error));
      assert.equal((await invoice(item.id)).status, "issued");
    }
  });

  await verify("five corrected lines can preserve the approved total down to the last baisa", async () => {
    const fiveLines = await seedInvoice([408]);
    const journal = await one("insert into public.accounting_journal_entries (tenant_id,status) values ($1,'posted') returning id", [tenant]);
    await db.query("insert into public.accounting_source_links values ($1,$2,'cash_invoice',$3)",
      [tenant, journal.id, fiveLines.id]);
    assert.equal((await asUser(admin, () => context(fiveLines.id))).can_replace, true);
    const result = await asUser(admin, () => replace(fiveLines));
    const issued = await invoice(result.id);
    assert.deepEqual(issued.items, correctedItems);
    assert.equal(Number(issued.subtotal), fixtureSubtotal);
    assert.equal(Number(issued.total), 327.075);
    assert.deepEqual((await invoice(fiveLines.id)).items, fixtureItems);
  });

  await migration("20261205081818_insurance_invoice_same_number_correction.sql");

  await verify("same-number writes stay limited to recorded replacements and private audit tables reject client writes", async () => {
    const original = await seedInvoice([430]);
    const numbers = await numberingState();
    const evidence = await invoiceEvidence(original.id);
    const direct = await asUser(admin, () => sameNumberContext(original.id));
    assert.equal(direct.mode, null);
    assert.equal(direct.replacement, null);
    assert.deepEqual(direct.amendments, []);
    await assert.rejects(asUser(admin, () => correctSameNumber({ original })), /CORRECTION_NOT_ELIGIBLE/);
    assert.deepEqual(await invoice(original.id), original);
    assert.deepEqual(await invoiceEvidence(original.id), evidence);
    assert.deepEqual(await numberingState(), numbers);
    assert.equal((await rows("select id from public.insurance_invoices where claim_id = $1", [original.claim_id])).length, 1);
    assert.equal((await asUser(admin, () => sameNumberContext(legacyInvoice.id))).mode, null);
    for (const table of [
      "insurance_invoice_same_number_amendments",
      "insurance_invoice_replacement_reversals",
      "insurance_invoice_same_number_write_permits",
    ]) {
      const grants = await rows(`
        select candidate_role, privilege
        from unnest(array['anon','authenticated']) as candidate_role
        cross join unnest(array['SELECT','INSERT','UPDATE','DELETE']) as privilege
        where has_table_privilege(candidate_role, $1, privilege)
      `, ["app_private." + table]);
      assert.deepEqual(grants, [], table);
    }
  });

  await verify("reversal restores the original identity and saves amendments without allocating an invoice number", async () => {
    const pair = await seedReplacementPair(431);
    const { original, replacement } = pair;
    const evidence = await invoiceEvidence(original.id);
    const replacementEvidence = await invoiceEvidence(replacement.id);
    const claimBefore = await claimRow(original.claim_id);
    const numbers = await numberingState();
    const initialContext = await asUser(admin, () => sameNumberContext(original.id));
    assert.equal(initialContext.mode, "reverse");
    assert.equal(Number(initialContext.subtotal), fixtureSubtotal);
    assert.equal(initialContext.replacement.id, replacement.id);
    assert.equal(initialContext.replacement.invoice_number, replacement.invoice_number);
    assert.deepEqual(initialContext.replacement.items, replacement.items);
    assert.deepEqual(initialContext.amendments, []);

    const note = "Restore the original invoice and correct the last baisa";
    const result = await asUser(accountant, () => correctSameNumber(pair, { reason: note }));
    assert.deepEqual(
      [result.id, result.invoice_number, result.status, result.claim_id, result.cancelled_replacement_id, result.cancelled_replacement_number],
      [original.id, original.invoice_number, "issued", original.claim_id, replacement.id, replacement.invoice_number],
    );
    const restored = await invoice(original.id);
    const retired = await invoice(replacement.id);
    assert.deepEqual(invoiceIdentity(restored), invoiceIdentity(original));
    assert.deepEqual(lineSnapshot(restored), lineSnapshot(replacement));
    assert.equal(retired.status, "cancelled");
    assert.deepEqual({ ...retired, status: replacement.status, updated_at: replacement.updated_at }, replacement);
    assert.deepEqual(await claimRow(original.claim_id), claimBefore);
    assert.deepEqual(await invoiceEvidence(original.id), evidence);
    assert.deepEqual(await invoiceEvidence(replacement.id), replacementEvidence);
    assert.deepEqual(await numberingState(), numbers);
    assert.equal((await one(`select count(*)::int as n from public.invoice_number_audit_events
      where event_type = 'cancelled' and source_id in ($1,$2)`, [original.id, replacement.id])).n, 2);
    const reversalAudit = await one(`select user_id, details from public.claim_audit_logs
      where claim_id = $1 and action = 'insurance_invoice_replacement_reversed'`, [original.claim_id]);
    assert.equal(reversalAudit.user_id, accountant);
    assert.equal(reversalAudit.details.reason, note);
    assert.equal(reversalAudit.details.invoice_id, original.id);
    assert.equal(reversalAudit.details.replacement_invoice_id, replacement.id);
    assert.equal(reversalAudit.details.confirmed_unshared_unposted_unreported, true);
    assert.deepEqual(lineSnapshot(reversalAudit.details.before), lineSnapshot(original));
    assert.deepEqual(lineSnapshot(reversalAudit.details.after), lineSnapshot(restored));

    await assert.rejects(db.query("update public.insurance_invoices set items = '[]' where id = $1", [restored.id]),
      /BILLING_EVIDENCE_IMMUTABLE/);
    await assert.rejects(db.query("update public.insurance_invoices set status = 'issued' where id = $1", [retired.id]),
      /REACTIVATION|BILLING_EVIDENCE_IMMUTABLE/);
    assert.equal((await asUser(admin, () => sameNumberContext(retired.id))).mode, null);
    await assert.rejects(asUser(admin, () => correctSameNumber(pair)), /CORRECTION_(STALE|NOT_ELIGIBLE)/);

    const beforeAmendment = await asUser(admin, () => sameNumberContext(original.id));
    assert.equal(beforeAmendment.mode, "amend");
    assert.equal(beforeAmendment.replacement, null);
    assert.deepEqual(beforeAmendment.amendments.map((entry) => entry.amendment_number), [result.amendment_number]);
    assert.equal(beforeAmendment.amendments[0].reason, note);
    assert.deepEqual(lineSnapshot(beforeAmendment.amendments[0].before), lineSnapshot(original));
    assert.deepEqual(lineSnapshot(beforeAmendment.amendments[0].after), lineSnapshot(restored));
    await assert.rejects(asUser(admin, () => correctSameNumber({ original: restored })), /CORRECTION_NO_CHANGE/);
    await assert.rejects(asUser(admin, () => correctSameNumber({ original: restored }, { items: newItems })),
      /INSURANCE_INVOICE_(CORRECTION_TOTAL_MISMATCH|AMOUNT_MISMATCH)/);
    await db.query("update public.insurance_claims set lpo_amount = $2 where id = $1", [original.claim_id, newSubtotal]);
    const revisedApproval = await claimRow(original.claim_id);
    const amendment = await asUser(admin, () => correctSameNumber({ original: restored }, {
      items: newItems,
      reason: "Apply the independently revised LPO amount to the repair items",
    }));
    assert.equal(amendment.id, original.id);
    assert.equal(amendment.invoice_number, original.invoice_number);
    assert.equal(amendment.cancelled_replacement_id, null);
    const amended = await invoice(restored.id);
    assert.deepEqual(invoiceIdentity(amended), invoiceIdentity(original));
    assert.deepEqual(await claimRow(original.claim_id), revisedApproval);
    assert.deepEqual(await invoiceEvidence(original.id), evidence);
    assert.deepEqual(await numberingState(), numbers);
    assert.deepEqual([Number(amended.subtotal), Number(amended.vat), Number(amended.total)], [312.501, 15.625, 328.126]);
    assert.equal(amended.items[0].description, "New fitting work");
    const history = (await asUser(admin, () => sameNumberContext(amended.id))).amendments;
    assert.equal(history.length, 2);
    assert.deepEqual(history.find((entry) => entry.amendment_number === result.amendment_number), beforeAmendment.amendments[0]);
    const latest = history.find((entry) => entry.amendment_number === amendment.amendment_number);
    assert.deepEqual(lineSnapshot(latest.before), lineSnapshot(restored));
    assert.deepEqual(lineSnapshot(latest.after), lineSnapshot(amended));
    const amendmentAudit = await one(`select user_id, details from public.claim_audit_logs
      where claim_id = $1 and action = 'insurance_invoice_amended_same_number'`, [original.claim_id]);
    assert.equal(amendmentAudit.user_id, admin);
    assert.equal(amendmentAudit.details.amendment_number, latest.amendment_number);
    assert.deepEqual(lineSnapshot(amendmentAudit.details.before), lineSnapshot(restored));
    assert.deepEqual(lineSnapshot(amendmentAudit.details.after), lineSnapshot(amended));

    const active = await asUser(accountant, () => one("select * from public.get_active_claim_insurance_invoice($1)", [original.claim_id]));
    assert.equal(active.id, original.id);
    assert.equal((await rows("select id from public.insurance_invoices where claim_id = $1", [original.claim_id])).length, 2);
    const finance = () => rows(`select id, business_type, total::float8, vat::float8, paid::float8, outstanding::float8
      from public.reports_invoice_facts_v1 where claim_id = $1`, [original.claim_id]);
    assert.deepEqual(await finance(), [
      { id: original.id, business_type: "insurance", total: 328.126, vat: 15.625, paid: 0, outstanding: 328.126 },
    ]);
    const journal = await one("insert into public.accounting_journal_entries (tenant_id,status) values ($1,'draft') returning id", [tenant]);
    const link = (sourceId) => db.query("insert into public.accounting_source_links values ($1,$2,'insurance_invoice',$3)",
      [tenant, journal.id, sourceId]);
    await assert.rejects(asUser(accountant, () => link(replacement.id)), /ACCOUNTING_ENTRY_HAS_INELIGIBLE_SOURCE/);
    await asUser(accountant, () => link(original.id));
    await db.query(`insert into public.claim_payments (claim_id,tenant_id,amount,status,offset_against_invoice_id)
      values ($1,$2,100,'cleared',$3)`, [original.claim_id, tenant, original.id]);
    assert.deepEqual(await finance(), [
      { id: original.id, business_type: "insurance", total: 328.126, vat: 15.625, paid: 100, outstanding: 228.126 },
    ]);
    assert.deepEqual(await invoice(replacement.id), retired);
  });

  await verify("same-number reversal requires confirmation, current versions and same-tenant financial authority", async () => {
    const pair = await seedReplacementPair(432);
    const { original, replacement } = pair;
    for (const user of [customer, otherAdmin, disabled, insurance]) {
      const denied = await asUser(user, () => sameNumberContext(original.id)).catch(() => null);
      assert.ok(denied === null || (denied.mode == null && denied.subtotal == null && denied.replacement == null));
      await assert.rejects(asUser(user, () => correctSameNumber(pair)), /CORRECTION_(FORBIDDEN|NOT_FOUND)/);
    }
    await assert.rejects(asUser(null, () => correctSameNumber(pair), "anon"), /permission denied/i);
    await assert.rejects(asUser(admin, () => correctSameNumber(pair, { confirm: false })), /CORRECTION_ATTESTATION_REQUIRED/);
    const stale = "2020-01-01T00:00:00Z";
    for (const options of [{ originalVersion: stale }, { replacementVersion: stale }, { replacementVersion: null }]) {
      await assert.rejects(asUser(admin, () => correctSameNumber(pair, options)), /CORRECTION_STALE/);
    }
    assert.deepEqual(await invoice(original.id), original);
    assert.deepEqual(await invoice(replacement.id), replacement);
    assert.deepEqual((await asUser(admin, () => sameNumberContext(original.id))).amendments, []);
  });

  await verify("same-number reversal rolls back both invoices, number audit and amendment history when restoration fails", async () => {
    const pair = await seedReplacementPair(433);
    const { original, replacement } = pair;
    const numbers = await numberingState();
    const audits = await rows("select * from public.claim_audit_logs where claim_id = $1", [original.claim_id]);
    const numberAudits = await rows("select * from public.invoice_number_audit_events where source_id in ($1,$2) order by id",
      [original.id, replacement.id]);
    await db.exec(`
      create function public.fail_test_restoration() returns trigger language plpgsql as $$
      begin raise exception 'SYNTHETIC_RESTORATION_FAILURE'; end $$;
      create trigger zz_fail_test_restoration after update of status on public.insurance_invoices
      for each row when (old.id = '${original.id}' and old.status = 'cancelled' and new.status = 'issued')
      execute function public.fail_test_restoration();
    `);
    try {
      await assert.rejects(asUser(admin, () => correctSameNumber(pair)), /SYNTHETIC_RESTORATION_FAILURE/);
    } finally {
      await db.exec(`
        drop trigger zz_fail_test_restoration on public.insurance_invoices;
        drop function public.fail_test_restoration();
      `);
    }
    assert.deepEqual(await invoice(original.id), original);
    assert.deepEqual(await invoice(replacement.id), replacement);
    assert.deepEqual(await numberingState(), numbers);
    assert.deepEqual(await rows("select * from public.claim_audit_logs where claim_id = $1", [original.claim_id]), audits);
    assert.deepEqual(await rows("select * from public.invoice_number_audit_events where source_id in ($1,$2) order by id",
      [original.id, replacement.id]), numberAudits);
    assert.deepEqual((await asUser(admin, () => sameNumberContext(original.id))).amendments, []);
    const retry = await asUser(admin, () => correctSameNumber(pair));
    assert.equal(retry.id, original.id);
  });

  await verify("same-number reversal rejects changes to the documented LPO number and insurer", async () => {
    const pair = await seedReplacementPair(440);
    const { original, replacement } = pair;
    await db.query("update public.insurance_claims set lpo_number = $2 where id = $1", [original.claim_id, "TEST-LPO-2"]);
    assert.equal((await asUser(admin, () => sameNumberContext(original.id))).mode, null);
    await assert.rejects(asUser(admin, () => correctSameNumber(pair)), /CORRECTION_LPO_CHANGED/);
    await db.query("update public.insurance_claims set lpo_number = $2, insurance_company_id = $3 where id = $1",
      [original.claim_id, original.lpo_number, id(999)]);
    assert.equal((await asUser(admin, () => sameNumberContext(original.id))).mode, null);
    await assert.rejects(asUser(admin, () => correctSameNumber(pair)), /INSURANCE_INVOICE_COMPANY_MISMATCH/);
    assert.deepEqual(await invoice(original.id), original);
    assert.deepEqual(await invoice(replacement.id), replacement);
  });

  await verify("retired replacement references are blocked while the restored invoice can be used", async () => {
    const pair = await seedReplacementPair(441);
    await asUser(admin, () => correctSameNumber(pair));
    const { original, replacement } = pair;
    const queue = (reference) => db.query("insert into public.message_logs values ($1,$2,'queued')", [tenant, reference]);
    const paymentLink = (source, invoiceId) => db.query("insert into public.payment_links values ($1,$2,$3)",
      [tenant, source, invoiceId]);
    const journal = (source, reference) => db.query(
      "insert into public.accounting_journal_entries (tenant_id,status,source_type,source_identifier) values ($1,'draft',$2,$3)",
      [tenant, source, reference],
    );
    for (const reference of [replacement.id, replacement.invoice_number]) {
      await assert.rejects(queue(reference), /CORRECTION_STATUS/);
      await assert.rejects(journal("insurance_invoice", reference), /CORRECTION_STATUS/);
    }
    await assert.rejects(paymentLink("insurance_invoice", replacement.id), /CORRECTION_STATUS/);
    await paymentLink("invoice", replacement.id);
    await journal("cash_invoice", replacement.invoice_number);
    await queue(original.id);
    await paymentLink("insurance_invoice", original.id);
    await journal("insurance_invoice", original.invoice_number);
    assert.equal((await asUser(admin, () => sameNumberContext(original.id))).reason, "INSURANCE_INVOICE_CORRECTION_POSTED");
  });

  await verify("an already paid claim cannot be restored even without a matching payment row", async () => {
    const pair = await seedReplacementPair(442);
    await db.query("update public.insurance_claims set paid_at = now(), status = 'paid' where id = $1", [pair.original.claim_id]);
    assert.equal((await asUser(admin, () => sameNumberContext(pair.original.id))).reason, "INSURANCE_INVOICE_CORRECTION_SETTLEMENT");
    await assert.rejects(asUser(admin, () => correctSameNumber(pair)), /CORRECTION_SETTLEMENT/);
    assert.deepEqual(await invoice(pair.original.id), pair.original);
    assert.deepEqual(await invoice(pair.replacement.id), pair.replacement);
  });

  await verify("settlements, accounting links, sharing, archives and a closed period prohibit reversal", async () => {
    const pending = await seedReplacementPair(434);
    await db.query("insert into public.claim_payments (claim_id,tenant_id,amount,status) values ($1,$2,10,'pending')",
      [pending.original.claim_id, tenant]);
    const posted = await seedReplacementPair(435);
    const journal = await one("insert into public.accounting_journal_entries (tenant_id,status) values ($1,'posted') returning id", [tenant]);
    await db.query("insert into public.accounting_source_links values ($1,$2,'insurance_invoice',$3)",
      [tenant, journal.id, posted.replacement.id]);
    const sent = await seedReplacementPair(436);
    await db.query("insert into public.message_logs values ($1,$2,'sent')", [tenant, sent.original.id]);
    const paymentLink = await seedReplacementPair(437);
    await db.query("insert into public.payment_links values ($1,'insurance_invoice',$2)", [tenant, paymentLink.replacement.id]);
    const archived = await seedReplacementPair(438, "https://example.invalid/archive/same-number.pdf");
    const closed = await seedReplacementPair(439);
    for (const [pair, reason] of [
      [pending, "SETTLEMENT"], [posted, "POSTED"], [sent, "SHARED"], [paymentLink, "SHARED"], [archived, "ARCHIVED"],
    ]) {
      const currentPair = { original: await invoice(pair.original.id), replacement: await invoice(pair.replacement.id) };
      assert.equal((await asUser(admin, () => sameNumberContext(pair.original.id))).mode, null);
      await assert.rejects(asUser(admin, () => correctSameNumber(currentPair)), new RegExp("CORRECTION_" + reason));
      assert.deepEqual(await invoice(pair.original.id), currentPair.original);
      assert.deepEqual(await invoice(pair.replacement.id), currentPair.replacement);
    }
    await db.query(`insert into public.accounting_periods
      select $1, timezone('Asia/Muscat', now())::date, timezone('Asia/Muscat', now())::date, 'locked'`, [tenant]);
    try {
      assert.equal((await asUser(admin, () => sameNumberContext(closed.original.id))).mode, null);
      await assert.rejects(asUser(admin, () => correctSameNumber(closed)), /CORRECTION_POSTED/);
      assert.deepEqual(await invoice(closed.original.id), closed.original);
      assert.deepEqual(await invoice(closed.replacement.id), closed.replacement);
    } finally {
      await db.query("delete from public.accounting_periods where tenant_id = $1 and status = 'locked'", [tenant]);
    }
  });

  await verify("an accounting close prevents replacement of the original or issue into a closed period", async () => {
    const current = await seedInvoice([409]);
    const historic = await seedInvoice([410]);
    await db.query("update public.insurance_invoices set invoice_date = timezone('Asia/Muscat', now())::date - 1 where id = $1", [historic.id]);
    await db.query(`insert into public.accounting_periods
      select $1, timezone('Asia/Muscat', now())::date, timezone('Asia/Muscat', now())::date, 'closed'`, [tenant]);
    for (const item of [current, historic]) {
      const protectedInvoice = await invoice(item.id);
      await assert.rejects(asUser(admin, () => replace(protectedInvoice)), /CORRECTION_POSTED/);
      assert.equal((await invoice(item.id)).status, "issued");
    }
  });

  console.log(passed + " synthetic correction database checks passed");
} finally {
  await db.close();
}
