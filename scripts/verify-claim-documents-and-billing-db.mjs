// Synthetic, in-process PostgreSQL verification. No hosted connections.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { fileURLToPath } from "node:url";

const root = new URL("../", import.meta.url);
const runtime = new URL("output/workflow-requirements-db-runtime/node_modules/@electric-sql/pglite/dist/index.js", root);
const { PGlite } = await import(runtime);
const db = await PGlite.create();
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const tenant = id(100);
const payer = id(101);
const query = async (sql, args) => (await db.query(sql, args)).rows;
const one = async (sql, args) => (await query(sql, args))[0];
const checks = [];
async function verify(name, action) {
  await action();
  checks.push(name);
  console.log("PASS", name);
}

async function seedClaim(n, { scope = tenant, status = "approved", delivered = true, lpo = "LPO-1", amount = 105, number = null } = {}) {
  await db.query(`insert into public.insurance_claims
      (id, tenant_id, customer_id, vehicle_id, status, approved_at, delivered_at, lpo_number, approved_amount,
      estimated_amount, estimate_date, insurance_company_id, insurance_company, claim_estimate_number)
    values ($1, $2, $3, $4, $5, '2026-11-01', $6, $7, $8, 123, '2026-11-02', $9, 'Test Insurer', $10)`,
  [id(n), scope, id(102), id(103), status, delivered ? "2026-11-03" : null, lpo, amount, payer, number]);
}

async function insertInvoice(n, { subtotal, vat, total }, { claims = [], scope = tenant, company = payer, number = id(n), requestKey = null } = {}) {
  return one(`insert into public.insurance_invoices
    (tenant_id, claim_id, covered_claim_ids, insurance_company_id, insurance_company_name, subtotal, vat, total, invoice_number, idempotency_key)
    values ($1,$2,$3,$4,'Test Insurer',$5,$6,$7,$8,$9) returning *`,
  [scope, id(n), claims.map(id), company, subtotal, vat, total, number, requestKey]);
}

const standardAmounts = { subtotal: 105, vat: 5.25, total: 110.25 };
const standardGroupAmounts = { subtotal: 210, vat: 10.5, total: 220.5 };
const readEvidence = async (n) => (await one("select public.get_claim_insurance_billing_evidence($1) as result", [id(n)])).result;
const assertInvoiceAmounts = (invoice, { subtotal, vat, total }) => {
  assert.deepEqual([Number(invoice.subtotal), Number(invoice.vat), Number(invoice.total)], [subtotal, vat, total]);
};

try {
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role;
    create schema auth;
    create schema app_private;
    create function auth.uid() returns uuid language sql stable as
      $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    create table public.profiles (user_id uuid primary key, tenant_id uuid, role text, account_status text, disabled_at timestamptz);
    insert into public.profiles values ('${id(1)}', '${tenant}', 'admin', 'active', null),
      ('${id(2)}', '${tenant}', 'customer', 'active', null), ('${id(3)}', '${id(200)}', 'admin', 'active', null);
    create function public.get_user_tenant_id() returns uuid language sql stable as
      $$ select tenant_id from public.profiles where user_id = auth.uid() $$;
    create function public.get_user_role() returns text language sql stable as
      $$ select role from public.profiles where user_id = auth.uid() $$;
    create table public.insurance_claims (
      id uuid primary key, tenant_id uuid, customer_id uuid, vehicle_id uuid, status text, deleted_at timestamptz,
      approved_at timestamptz, insurance_approved_at timestamptz, delivered_at timestamptz, vehicle_delivered_at timestamptz,
      lpo_number text, lpo_amount numeric, approved_amount numeric, estimated_amount numeric, notes text,
      documents jsonb, estimate_date date, created_at timestamptz default now(), updated_at timestamptz, paid_at timestamptz,
      insurance_company_id uuid, insurance_company text, claim_estimate_number text, claim_estimate_generated_at timestamptz
    );
    create table public.claim_audit_logs (tenant_id uuid, claim_id uuid, category text, action text, details jsonb, user_id uuid);
    create table public.vehicle_media (tenant_id uuid, claim_id uuid, media_type text, category text, storage_path text,
      uploaded_at timestamptz default now(), deleted_at timestamptz);
    create table public.insurance_invoices (
      id uuid primary key default gen_random_uuid(), tenant_id uuid not null, claim_id uuid not null, status text default 'issued',
      invoice_number text not null, total numeric not null, subtotal numeric default 0, vat numeric default 0, items jsonb default '[]'::jsonb,
      insurance_company_id uuid, insurance_company_name text not null, notes text,
      idempotency_key text, issued_at timestamptz default now(), created_at timestamptz default now(), updated_at timestamptz,
      paid_amount numeric default 0, settlement_discount_amount numeric default 0, last_payment_date timestamptz, lpo_number text
    );
    create type public.claim_payment_method as enum ('bank_transfer');
    create type public.claim_payment_status as enum ('pending', 'cleared');
    create table public.claim_payments (
      id uuid primary key, claim_id uuid, tenant_id uuid, amount numeric, status public.claim_payment_status, settlement_discount_amount numeric,
      payment_date date, insurance_company_id uuid, payment_number text, payment_method public.claim_payment_method,
      reference_number text, bank_name text, cheque_due_date date, offset_against_invoice_id uuid, notes text,
      settlement_discount_reason text, settlement_approved_by uuid
    );
    select set_config('request.jwt.claim.sub', '${id(1)}', false);
    grant usage on schema auth to authenticated;
    grant select on public.profiles, public.insurance_invoices to authenticated;
    alter table public.insurance_invoices enable row level security;
    create policy tenant_invoice_reads on public.insurance_invoices for select to authenticated
      using (tenant_id = public.get_user_tenant_id());
  `);

  await seedClaim(10, { number: "ALW-26-00141" });
  await seedClaim(11, { number: " alw-26-00141 " });
  await seedClaim(12, { number: "ALW-26-01000", scope: id(200) });
  await seedClaim(13, { status: "pending" });
  await seedClaim(14, { delivered: false });
  await seedClaim(15, { lpo: null });
  await seedClaim(16, { lpo: null });
  await seedClaim(17, { amount: 0 });
  await seedClaim(18, { amount: 210 });
  await seedClaim(19, { lpo: null });
  await seedClaim(20);
  await seedClaim(21);
  await seedClaim(22);
  await seedClaim(23);
  await seedClaim(24);
  await seedClaim(25);
  await seedClaim(26);
  await seedClaim(27, { amount: 100.010 });
  await seedClaim(28, { amount: 200.010 });
  await db.exec(`insert into public.claim_audit_logs (tenant_id, claim_id, category, details) values
    ('${tenant}', '${id(10)}', 'claim_estimate', '{"estimate_number":"ALW-26-00149"}');
    insert into public.vehicle_media (tenant_id, claim_id, media_type, category, storage_path)
      values ('${tenant}', '${id(16)}', 'document', 'lpo', '${tenant}/lpo.pdf');
    insert into public.vehicle_media (tenant_id, claim_id, media_type, category, storage_path, deleted_at)
      values ('${tenant}', '${id(15)}', 'document', 'lpo', '${tenant}/archived-lpo.pdf', now());
    insert into public.insurance_invoices(tenant_id, claim_id, insurance_company_id, insurance_company_name, total, invoice_number, idempotency_key)
      values ('${tenant}', '${id(24)}', '${payer}', 'Test Insurer', 210, 'HISTORIC-GROUP', 'group:old:${id(24)},${id(25)}');
    update public.insurance_claims set notes = '[LPO:LEGACY-7] [LPO_AMOUNT:157.500]' where id = '${id(19)}';
    update public.insurance_claims set notes = '[LPO_AMOUNT:157.500]', lpo_amount = 130.011 where id = '${id(26)}';
    update public.insurance_claims set insurance_company_id = '${id(700)}' where id = '${id(23)}';
  `);

  for (const name of ["20261129130547_fixed_claim_estimate_numbers.sql", "20261129130550_insurance_invoice_claim_eligibility.sql"]) {
    await db.exec(await fs.readFile(new URL(`supabase/migrations/${name}`, root), "utf8"));
  }
  await db.exec(`create trigger recalc_invoice_on_insert before insert on public.insurance_invoices
      for each row execute function public.recalc_invoice_on_insert();
    create trigger recalc_invoice_on_claim_payment after insert or update or delete on public.claim_payments
      for each row execute function public.recalc_invoice_on_claim_payment();
    create trigger protect_invoice_payment before update of paid_amount, settlement_discount_amount, status, total, claim_id
      on public.insurance_invoices for each row execute function public.protect_insurance_invoice_payment_ssot();`);

  await verify("old invoice guard rejects the correct VAT-exclusive approval and tax-inclusive total", async () => {
    assert.equal((await readEvidence(10)).amount, 105);
    await assert.rejects(insertInvoice(10, standardAmounts), /AMOUNT_MISMATCH/);
    assert.equal((await one("select count(*)::int count from public.insurance_invoices where claim_id = $1", [id(10)])).count, 0);
  });
  const historicalBefore = await one("select * from public.insurance_invoices where invoice_number = 'HISTORIC-GROUP'");
  await db.exec(await fs.readFile(new URL("supabase/migrations/20261203130157_align_insurance_invoice_vat_evidence.sql", root), "utf8"));
  await verify("VAT guard migration leaves the historical invoice and old membership untouched", async () => {
    const historicalAfter = await one("select * from public.insurance_invoices where invoice_number = 'HISTORIC-GROUP'");
    assert.deepEqual(historicalAfter, historicalBefore);
    assert.equal((await one("select id from public.get_active_claim_insurance_invoice($1)", [id(25)])).id, historicalBefore.id);
  });

  await verify("historic duplicate display leaves old numbers unchanged", async () => {
    const { result } = await one("select public.get_claim_estimate_number_state($1) result", [id(10)]);
    assert.deepEqual(result, { number: "ALW-26-00141", historical_conflict: true });
    assert.equal((await one("select claim_estimate_number from public.insurance_claims where id = $1", [id(11)])).claim_estimate_number, " alw-26-00141 ");
  });
  await verify("allocator passes preserved historical and audit numbers and reuses its own reservation", async () => {
    await db.exec("set role authenticated");
    try {
      const number = async (claim) => (await one("select public.reserve_claim_estimate_number($1) result", [id(claim)])).result.number;
      assert.equal(await number(13), "ALW-26-00150");
      assert.equal(await number(14), "ALW-26-00151");
      assert.equal(await number(13), "ALW-26-00150");
      await assert.rejects(number(12), /CLAIM_NOT_FOUND_OR_FORBIDDEN/);
    } finally {
      await db.exec("reset role");
    }
  });
  await verify("direct edits cannot forge or replace an estimate number", async () => {
    await assert.rejects(db.query("update public.insurance_claims set claim_estimate_number = 'ALW-26-00150' where id = $1", [id(15)]), /NUMBER_NOT_RESERVED/);
    await assert.rejects(db.query("update public.insurance_claims set claim_estimate_number = 'ALW-26-09999' where id = $1", [id(13)]), /NUMBER_IMMUTABLE/);
    await assert.rejects(db.query("update public.insurance_claims set claim_estimate_generated_at = now() where id = $1", [id(15)]), /NUMBER_NOT_RESERVED/);
    await assert.rejects(db.query("update public.insurance_claims set claim_estimate_generated_at = now() where id = $1", [id(10)]), /HISTORICAL_NUMBER_CONFLICT/);
  });
  await verify("customer cannot reserve a number or get insurance billing evidence", async () => {
    await db.query("select set_config('request.jwt.claim.sub', $1, false)", [id(2)]);
    try {
      await assert.rejects(db.query("select public.reserve_claim_estimate_number($1)", [id(15)]), /CLAIM_NOT_FOUND_OR_FORBIDDEN/);
      await assert.rejects(db.query("select public.get_claim_insurance_billing_evidence($1)", [id(10)]), /CLAIM_IDENTITY_REQUIRED/);
    } finally {
      await db.query("select set_config('request.jwt.claim.sub', $1, false)", [id(1)]);
    }
  });
  await verify("all invoice writes require approval, delivery, LPO and a documented amount", async () => {
    await assert.rejects(insertInvoice(13, standardAmounts), /APPROVAL_REQUIRED/);
    await assert.rejects(insertInvoice(14, standardAmounts), /DELIVERY_REQUIRED/);
    await assert.rejects(insertInvoice(15, standardAmounts), /LPO_REQUIRED/);
    await assert.rejects(insertInvoice(17, standardAmounts), /APPROVED_AMOUNT_REQUIRED/);
    await assert.rejects(insertInvoice(10, { ...standardAmounts, total: 123 }), /AMOUNT_MISMATCH/);
    await assert.rejects(insertInvoice(12, standardAmounts), /CLAIM_IDENTITY_REQUIRED/);
  });
  await verify("uploaded LPO and legacy documented LPO are valid distinct evidence", async () => {
    await assert.rejects(readEvidence(15), /LPO_REQUIRED/);
    const documentOnly = await insertInvoice(16, standardAmounts);
    assertInvoiceAmounts(documentOnly, standardAmounts);
    assert.equal(documentOnly.lpo_number, null);
    const snapshot = await one("select * from app_private.insurance_invoice_claim_evidence where invoice_id = $1", [documentOnly.id]);
    assert.equal(snapshot.lpo_evidence, `${tenant}/lpo.pdf`);
    const legacyEvidence = await readEvidence(19);
    const legacyAmounts = { subtotal: 157.5, vat: 7.875, total: 165.375 };
    assert.deepEqual(legacyEvidence, { ...legacyAmounts, amount: 157.5, lpo_number: "LEGACY-7", delivery_at: legacyEvidence.delivery_at });
    const legacy = await insertInvoice(19, legacyAmounts);
    assertInvoiceAmounts(legacy, legacyAmounts);
    assert.equal(legacy.lpo_number, "LEGACY-7");
  });
  await verify("invoice accepts exactly the returned subtotal, tax and total", async () => {
    const evidence = await readEvidence(10);
    assert.deepEqual(evidence, { ...standardAmounts, amount: 105, lpo_number: "LPO-1", delivery_at: evidence.delivery_at });
    assert.ok(evidence.delivery_at);
    await assert.rejects(insertInvoice(10, { ...evidence, subtotal: 104.999 }), /AMOUNT_MISMATCH/);
    await assert.rejects(insertInvoice(10, { ...evidence, vat: 5.249 }), /AMOUNT_MISMATCH/);
    await assert.rejects(insertInvoice(10, { ...evidence, total: 105 }), /AMOUNT_MISMATCH/);
    const invoice = await insertInvoice(10, evidence);
    assertInvoiceAmounts(invoice, standardAmounts);
    const snapshot = await one("select approved_total from app_private.insurance_invoice_claim_evidence where invoice_id = $1", [invoice.id]);
    assert.equal(Number(snapshot.approved_total), 105);
  });
  await verify("typed LPO takes precedence, preserves the third decimal and rejects stale pricing", async () => {
    const stale = await readEvidence(26);
    const typedAmounts = { subtotal: 130.011, vat: 6.501, total: 136.512 };
    assert.deepEqual(stale, { ...typedAmounts, amount: 130.011, lpo_number: "LPO-1", delivery_at: stale.delivery_at });
    await db.query("update public.insurance_claims set lpo_amount = 130.012 where id = $1", [id(26)]);
    await assert.rejects(insertInvoice(26, stale), /AMOUNT_MISMATCH/);
    const fresh = await readEvidence(26);
    const freshAmounts = { subtotal: 130.012, vat: 6.501, total: 136.513 };
    assert.deepEqual(fresh, { ...freshAmounts, amount: 130.012, lpo_number: "LPO-1", delivery_at: stale.delivery_at });
    assertInvoiceAmounts(await insertInvoice(26, fresh), freshAmounts);
  });
  await verify("group totals include per-claim tax rounding at a half baisa", async () => {
    const group = { claims: [27, 28] };
    const first = await readEvidence(27);
    const second = await readEvidence(28);
    assert.deepEqual([first.vat, second.vat], [5.001, 10.001]);
    await assert.rejects(insertInvoice(27, { subtotal: 300.02, vat: 15.001, total: 315.021 }, group), /AMOUNT_MISMATCH/);
    const amounts = { subtotal: 300.02, vat: 15.002, total: 315.022 };
    assertInvoiceAmounts(await insertInvoice(27, amounts, group), amounts);
  });
  let grouped;
  await verify("every grouped claim is validated before sharing one active invoice", async () => {
    await assert.rejects(insertInvoice(20, standardGroupAmounts, { claims: [20, 23] }), /COMPANY_MISMATCH/);
    await assert.rejects(insertInvoice(20, standardGroupAmounts, { claims: [20, 15] }), /LPO_REQUIRED/);
    await assert.rejects(insertInvoice(20, standardAmounts, { requestKey: `group:${payer}:${id(20)},${id(22)}` }), /GROUP_KEY_MISMATCH/);
    await assert.rejects(insertInvoice(20, standardGroupAmounts, {
      claims: [20, 21], requestKey: `group:${payer}:${id(20)},${id(22)}`,
    }), /GROUP_KEY_MISMATCH/);
    grouped = await insertInvoice(20, standardGroupAmounts, {
      claims: [21, 20, 21], requestKey: `group:${payer}:${id(20)},${id(21)}`,
    });
    assertInvoiceAmounts(grouped, standardGroupAmounts);
    assert.deepEqual(grouped.covered_claim_ids, [id(20), id(21)]);
    assert.equal((await query("select claim_id from app_private.insurance_invoice_claim_evidence where invoice_id = $1", [grouped.id])).length, 2);
    assert.equal((await one("select id from public.get_active_claim_insurance_invoice($1)", [id(21)])).id, grouped.id);
    await assert.rejects(insertInvoice(21, standardAmounts), /ALREADY_EXISTS/);
    await assert.rejects(db.query("update public.insurance_invoices set covered_claim_ids = array[$1::uuid] where id = $2", [id(20), grouped.id]), /CLAIMS_IMMUTABLE/);
    assert.equal((await one("select count(*)::int count from public.insurance_invoices where claim_id = $1", [id(20)])).count, 1);
  });
  await verify("issued billing evidence is immutable while descriptive updates and legacy corrections remain available", async () => {
    await assert.rejects(db.query("update public.insurance_invoices set total=200 where id=$1", [grouped.id]), /BILLING_EVIDENCE_IMMUTABLE/);
    await assert.rejects(db.query("update public.insurance_invoices set vat=1 where id=$1", [grouped.id]), /BILLING_EVIDENCE_IMMUTABLE/);
    await assert.rejects(db.query("update public.insurance_invoices set items='[{}]' where id=$1", [grouped.id]), /BILLING_EVIDENCE_IMMUTABLE/);
    await assert.rejects(db.query("update public.insurance_invoices set lpo_number='ANOTHER-LPO' where id=$1", [grouped.id]), /BILLING_EVIDENCE_IMMUTABLE/);
    await assert.rejects(db.query("update public.insurance_invoices set insurance_company_id=$2 where id=$1", [grouped.id, id(222)]), /BILLING_EVIDENCE_IMMUTABLE/);
    await assert.rejects(db.query("update public.insurance_invoices set idempotency_key='group:forged:membership' where id=$1", [grouped.id]), /CLAIMS_IMMUTABLE/);
    const saved = await one("update public.insurance_invoices set notes='Reviewed', total=total where id=$1 returning notes,total", [grouped.id]);
    assert.equal(saved.notes,"Reviewed");
    assert.equal(Number(saved.total), standardGroupAmounts.total);
    const legacy = await one("select id from public.get_active_claim_insurance_invoice($1)", [id(25)]);
    await db.query("update public.insurance_invoices set lpo_number='LEGACY-CORRECTION' where id=$1", [legacy.id]);
    assert.equal((await one("select lpo_number from public.insurance_invoices where id=$1", [legacy.id])).lpo_number,"LEGACY-CORRECTION");
  });
  await verify("grouped invoice payment updates aggregate from both covered claims", async () => {
    await db.query("insert into public.claim_payments(id, claim_id, tenant_id, amount, status, payment_date) values ($1,$2,$3,50,'cleared','2026-11-08')", [id(310), id(21), tenant]);
    const { paid_amount, status } = await one("select paid_amount,status from public.insurance_invoices where id = $1", [grouped.id]);
    assert.equal(Number(paid_amount), 50);
    assert.equal(status, "partial");
    await assert.rejects(db.query(`select public.create_insurance_payment_with_settlement($1, 171, 'bank_transfer', '2026-11-10', $2)`, [id(20), grouped.id]), /PAYMENT_EXCEEDS_REMAINING/);
    await db.query(`select public.create_insurance_payment_with_settlement($1, 170.5, 'bank_transfer', '2026-11-10', $2)`, [id(20), grouped.id]);
    assert.equal((await one("select status from public.insurance_invoices where id = $1", [grouped.id])).status, "paid");
    assert.equal((await one("select status from public.insurance_claims where id = $1", [id(21)])).status, "approved");
  });
  await verify("cancelled group releases its membership and cannot be reactivated over replacement", async () => {
    await db.query("update public.insurance_invoices set status = 'cancelled' where id = $1", [grouped.id]);
    const replacement = await insertInvoice(21, standardAmounts, { number: "REPLACEMENT" });
    assert.equal((await one("select id from public.get_active_claim_insurance_invoice($1)", [id(21)])).id, replacement.id);
    await assert.rejects(db.query("update public.insurance_invoices set status = 'issued' where id = $1", [grouped.id]), /REACTIVATION_REQUIRES_REVIEW/);
  });

  const output = new URL(".vercel/vehicle-lifecycle-audit-20261129/local-claim-billing-verification.json", root);
  await fs.mkdir(fileURLToPath(new URL("./", output)), { recursive: true });
  await fs.writeFile(output, JSON.stringify({ passed: checks.length, engine: "PGlite", hostedWrites: 0, checks }, null, 2));
} finally {
  await db.close();
}
