import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const runtime = new URL("../output/workflow-requirements-db-runtime/node_modules/@electric-sql/pglite/dist/index.js", import.meta.url);
const { PGlite } = await import(runtime);
const db = await PGlite.create();
const migration = new URL("../supabase/migrations/20261202081832_atomic_sales_quote_numbering.sql", import.meta.url);
const checks = [];
const year = new Intl.DateTimeFormat("en", { timeZone: "Asia/Muscat", year: "numeric" }).format(new Date());
const tenant = (number) => `b1000000-0000-4000-8000-00000000000${number}`;
const user = (number) => `b2000000-0000-4000-8000-00000000000${number}`;
const documentId = (number) => `b3000000-0000-4000-8000-${String(number).padStart(12, "0")}`;
const quote = (number, width = 5, prefix = "QT", quoteYear = year) =>
  `${prefix}-${quoteYear}-${String(number).padStart(width, "0")}`;

const selectNumber = async (statement, params = []) => (await db.query(statement, params)).rows[0]?.doc_number;
const peek = () => selectNumber("select public.peek_next_sales_quote_number() as doc_number");
const writeQuote = (id, tenantId, number = "") => selectNumber(
  "insert into public.sales_documents (id,tenant_id,doc_type,doc_number) values ($1,$2,'quote',$3) returning doc_number",
  [documentId(id), tenantId, number],
);
const upsertQuote = (id, tenantId, number = "") => selectNumber(
  "insert into public.sales_documents (id,tenant_id,doc_type,doc_number) values ($1,$2,'quote',$3) on conflict (id) do update set doc_number = excluded.doc_number returning doc_number",
  [documentId(id), tenantId, number],
);
const login = async (userId, tenantId) => {
  await db.exec("reset role");
  await db.query("select set_config('proof.user_id',$1,false),set_config('proof.tenant_id',$2,false)", [userId, tenantId]);
  await db.exec("set role authenticated");
};
const rejects = (run, code, message) =>
  assert.rejects(run, (error) => error.code === code && (!message || error.message === message));
const check = async (name, run) => {
  await run();
  checks.push(name);
};

try {
  await db.exec(`
    create role anon;
    create role authenticated;
    create schema auth;
    create schema app_private;
    grant usage on schema auth, app_private to authenticated;
    create function auth.uid() returns uuid language sql stable as
      $$select nullif(current_setting('proof.user_id',true),'')::uuid$$;
    create function public.get_user_tenant_id() returns uuid language sql stable as
      $$select nullif(current_setting('proof.tenant_id',true),'')::uuid$$;
    create table public.profiles (
      user_id uuid primary key, tenant_id uuid not null, role text not null,
      account_status text not null default 'active', disabled_at timestamptz
    );
    create table public.tenant_settings (
      tenant_id uuid not null, key text not null, value jsonb not null, primary key (tenant_id,key)
    );
    create table public.sales_documents (
      id uuid primary key, tenant_id uuid not null, doc_type text not null, doc_number text not null,
      created_at timestamptz not null default now(), deleted_at timestamptz,
      archived_at timestamptz, status text not null default 'draft'
    );
    alter table public.sales_documents enable row level security;
    grant select,insert,update,delete on public.sales_documents to authenticated;
    create policy tenant_sales on public.sales_documents to authenticated
      using (tenant_id=public.get_user_tenant_id()) with check (tenant_id=public.get_user_tenant_id());
  `);
  for (const [i, tenantId, role, status] of [
    [1, tenant(1), "manager", "active"],
    [2, tenant(2), "admin", "active"],
    [3, tenant(1), "customer", "active"],
    [4, tenant(1), "manager", "suspended"],
    [5, tenant(3), "manager", "active"],
  ]) {
    await db.query("insert into public.profiles (user_id,tenant_id,role,account_status) values ($1,$2,$3,$4)", [user(i), tenantId, role, status]);
  }
  for (const [i, t, docType, number, status, historical] of [
    [1, tenant(1), "quote", quote(7, 4), "draft", false],
    [2, tenant(1), "quote", quote(8), "draft", false],
    [3, tenant(1), "quote", quote(8), "draft", false],
    [4, tenant(1), "quote", quote(8), "draft", false],
    [5, tenant(1), "quote", quote(9), "draft", false],
    [6, tenant(1), "quote", quote(800, 5, "QT", Number(year) - 1), "draft", false],
    [7, tenant(1), "credit_note", quote(900), "issued", false],
    [8, tenant(2), "quote", quote(93), "cancelled", true],
  ]) {
    await db.query(
      "insert into public.sales_documents (id,tenant_id,doc_type,doc_number,status,deleted_at,archived_at) values ($1,$2,$3,$4,$5,case when $6 then now() end,case when $6 then now() end)",
      [documentId(i), t, docType, number, status, historical],
    );
  }
  await db.query("insert into public.tenant_settings values ($1,'alwafa_numbering_settings_v1',$2::jsonb)",
    [tenant(3), JSON.stringify({ QT: { prefix: "ORDER-Q", startFrom: 9999, padding: 2 } })]);
  const before = (await db.query("select * from public.sales_documents order by id")).rows;
  await db.exec(await readFile(migration, "utf8"));

  await check("Migration preserves all source rows and the three historical duplicates", async () => {
    assert.deepEqual((await db.query("select * from public.sales_documents order by id")).rows, before);
  });

  await login(user(1), tenant(1));
  await check("Peek uses the numeric maximum for mixed legacy widths and never reserves", async () => {
    assert.equal(await peek(), quote(10));
    assert.equal(await peek(), quote(10));
    await rejects(() => db.query("select * from app_private.sales_quote_number_claims"), "42501");
    await rejects(() => db.query("select app_private.sales_quote_number_next($1,$2,1,5)", [tenant(2), `QT-${year}`]), "42501");
  });

  await check("Two new drafts after the same initial preview receive distinct stored numbers", async () => {
    assert.deepEqual(await Promise.all([writeQuote(10, tenant(1)), writeQuote(11, tenant(1))]), [quote(10), quote(11)]);
    assert.equal(await peek(), quote(12));
  });

  await check("Same ID retries return the stored reference after another quote was created", async () => {
    assert.equal(await upsertQuote(10, tenant(1)), quote(10));
    assert.equal(await peek(), quote(12));
  });

  await check("Existing legacy duplicate drafts keep their numbers when edited or upserted", async () => {
    assert.equal(await upsertQuote(4, tenant(1), quote(8)), quote(8));
    assert.equal(await upsertQuote(3, tenant(1)), quote(8));
    await db.query("update public.sales_documents set status='sent' where id=$1", [documentId(3)]);
    assert.equal(await selectNumber("select doc_number from public.sales_documents where id=$1", [documentId(3)]), quote(8));
  });

  await check("New or renumbered exact and numeric-equivalent duplicates are rejected", async () => {
    await rejects(() => writeQuote(12, tenant(1), quote(8)), "23505", "SALES_QUOTE_NUMBER_EXISTS");
    await rejects(() => writeQuote(13, tenant(1), `  ${quote(8, 1).toLowerCase()} `), "23505", "SALES_QUOTE_NUMBER_EXISTS");
    await rejects(() => db.query("update public.sales_documents set doc_number=$1 where id=$2", [quote(9, 1), documentId(10)]), "23505", "SALES_QUOTE_NUMBER_EXISTS");
    await rejects(() => db.query("update public.sales_documents set doc_number='' where id=$1", [documentId(10)]), "22023", "SALES_QUOTE_NUMBER_REQUIRED");
  });

  await check("Manual numbers remain exact, and reserving a higher numeric reference advances the series", async () => {
    const manual = "Supplier Ref A/42";
    assert.equal(await writeQuote(14, tenant(1), manual), manual);
    await rejects(() => writeQuote(15, tenant(1), " supplier ref a/42 "), "23505", "SALES_QUOTE_NUMBER_EXISTS");
    assert.equal(await upsertQuote(14, tenant(1), quote(17)), quote(17));
    assert.equal(await peek(), quote(18));
    await rejects(() => writeQuote(16, tenant(1), manual), "23505", "SALES_QUOTE_NUMBER_EXISTS");
  });

  await check("Delete and rollback semantics preserve references without consuming failed allocations", async () => {
    const failure = new Error("rollback synthetic draft");
    await assert.rejects(db.transaction(async (tx) => {
      const row = await tx.query(
        "insert into public.sales_documents (id,tenant_id,doc_type,doc_number) values ($1,$2,'quote','') returning doc_number",
        [documentId(17), tenant(1)],
      );
      assert.equal(row.rows[0].doc_number, quote(18));
      throw failure;
    }), failure);
    assert.equal(await peek(), quote(18));
    await db.query("delete from public.sales_documents where id=$1", [documentId(14)]);
    assert.equal(await peek(), quote(18));
    await rejects(() => writeQuote(18, tenant(1), quote(17)), "23505", "SALES_QUOTE_NUMBER_EXISTS");
  });

  await check("Tenant and document-type boundaries remain isolated", async () => {
    await rejects(() => writeQuote(19, tenant(2)), "42501", "SALES_QUOTE_TENANT_REQUIRED");
    assert.equal(await selectNumber(
      "insert into public.sales_documents (id,tenant_id,doc_type,doc_number) values ($1,$2,'credit_note',$3) returning doc_number",
      [documentId(20), tenant(1), quote(8)],
    ), quote(8));
    await login(user(2), tenant(2));
    assert.equal(await peek(), quote(94));
    assert.equal(await writeQuote(21, tenant(2), quote(8)), quote(8));
    assert.equal(await writeQuote(22, tenant(2)), quote(94));
  });

  await check("Configured prefix and minimum apply without truncating a number beyond the padding width", async () => {
    await login(user(5), tenant(3));
    assert.equal(await peek(), quote(9999, 2, "ORDER-Q"));
    assert.equal(await writeQuote(23, tenant(3)), quote(9999, 2, "ORDER-Q"));
    assert.equal(await writeQuote(24, tenant(3)), quote(10000, 2, "ORDER-Q"));
  });

  await check("Unauthenticated, customer, and inactive accounts cannot call the allocator preview", async () => {
    await login(user(3), tenant(1));
    await rejects(peek, "42501", "SALES_QUOTE_TENANT_REQUIRED");
    await login(user(4), tenant(1));
    await rejects(peek, "42501", "SALES_QUOTE_TENANT_REQUIRED");
    await db.exec("reset role; set role anon");
    await rejects(peek, "42501");
    await db.exec("reset role");
  });

  console.log(JSON.stringify({ engine: "Local PGlite", passed: checks.length, hostedWrites: 0, checks }, null, 2));
} finally {
  await db.close();
}
