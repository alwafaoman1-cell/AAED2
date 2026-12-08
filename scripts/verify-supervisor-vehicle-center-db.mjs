// In-process PostgreSQL only. Feed a synthetic canonical projection into the
// existing read function and run the actual migration on its complete read suffix.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const root = new URL("../", import.meta.url);
const runtime = new URL("output/workflow-requirements-db-runtime/node_modules/@electric-sql/pglite/dist/index.js", root);
const { PGlite } = await import(runtime);
const db = await PGlite.create();
const migration = (name) => readFile(new URL("supabase/migrations/" + name, root), "utf8");
const tenant = "10000000-0000-4000-8000-000000000001";
const anotherTenant = "10000000-0000-4000-8000-000000000002";
const actor = "10000000-0000-4000-8000-000000000003";
const inactiveActor = "10000000-0000-4000-8000-000000000004";
const technician = "10000000-0000-4000-8000-000000000005";
const supportedTabs = ["in_workshop", "awaiting_arrival", "with_customer", "needs_review"];
const rows = Array.from({ length: 14 }, (_, index) => {
  const number = index + 1;
  const terminal = number >= 13;
  return {
    itemKey: String(number),
    arrivalDate: "2026-11-" + String(number).padStart(2, "0"),
    centerTab: terminal ? (number === 13 ? "delivered" : "cancelled") : supportedTabs[index % supportedTabs.length],
    operationalStage: terminal ? (number === 13 ? "delivered" : "cancelled") : "arrived",
    stage: terminal ? (number === 13 ? "delivered" : "cancelled") : "arrived",
    entry: {
      tenant_id: tenant,
      entry_number: "ENT-LOCAL-" + number,
      arrival_time: "09:00:00",
      // The oldest arrival is a new intake. Two other intakes share the same instant.
      created_at: number === 1 ? "2026-12-05T08:00:00Z" : number === 2 ? "2026-12-02T08:00:00+04:00"
        : number === 12 ? "2026-12-02T04:00:00Z" : terminal ? "2026-12-06T08:00:00Z"
        : "2026-11-" + String(number).padStart(2, "0") + "T08:00:00Z",
      vehicle: {
        plate_number: [4, 9, 13].includes(number) ? "8765" : String(4600 + number),
        plate_letters: number === 9 ? "H" : "AB",
      },
      ...(number === 7 ? { vehicle_snapshot: { plateNumber: "ح / ٨٧٦٥", plateLetters: "AB" } } : {}),
    },
  };
});
rows.push({
  itemKey: "15", arrivalDate: "2026-11-15", centerTab: "needs_review", operationalStage: "needs_review", stage: "needs_review",
  entry: { tenant_id: tenant, entry_number: "", _claimOnly: true, created_at: "2026-12-07T08:00:00Z", arrival_time: "09:00:00",
    vehicle: { plate_number: "8765", plate_letters: "AB" } },
});
const query = (scopedTenant = tenant, tab, page, limit, filters = {}) => db.query(
  "select public.vehicle_visit_center_page_v3($1,$2,$3,$4,$5) as value",
  [scopedTenant, tab, filters, page, limit]
).then(({ rows }) => rows[0].value);
const visible = (value) => value.items.map(({ itemKey }) => Number(itemKey));
let passed = 0;
async function check(name, execute) {
  await execute();
  passed += 1;
  console.log("PASS", name);
}

try {
  const canonical = await migration("20261117082245_vehicle_visit_manager_controls.sql");
  const definitions = [...canonical.matchAll(/execute \$manager_definition\$([\s\S]*?)\$manager_definition\$;/g)].map((match) => match[1]);
  const definition = definitions.find((body) => body.includes("FUNCTION public.vehicle_visit_center_page_v3("));
  assert.ok(definition, "Canonical v3 declaration missing");

  await db.exec(`
    create role authenticated;
    create schema auth;
    create table public.profiles(user_id uuid,tenant_id uuid,role text,account_status text);
    create function auth.uid() returns uuid language sql stable as $fn$
      select nullif(current_setting('app.fixture_actor',true),'')::uuid
    $fn$;
    create function public.get_user_tenant_id() returns uuid language sql stable as $fn$
      select tenant_id from public.profiles where user_id=auth.uid()
    $fn$;
    create function public.get_user_role() returns text language sql stable as $fn$
      select role from public.profiles where user_id=auth.uid()
    $fn$;
    create table public.projected_supervisor_vehicles(tenant_id uuid,r jsonb);
    create table public.fixture_effective_stage_dates(entry_id uuid primary key, dates jsonb);
    create table public.vehicle_handover_records(
      tenant_id uuid, vehicle_entry_id uuid, vehicle_id uuid, work_order_id uuid, review_return_id uuid, status text
    );
    alter table public.vehicle_handover_records enable row level security;
    create policy same_tenant_handover on public.vehicle_handover_records for select to authenticated
      using (tenant_id=(select public.get_user_tenant_id()));
    create function public.vehicle_visit_effective_stage_dates(p_entry_id uuid) returns jsonb language sql stable as $fn$
      select dates from public.fixture_effective_stage_dates where entry_id=p_entry_id
    $fn$;
    alter table public.projected_supervisor_vehicles enable row level security;
    create policy same_tenant_projection on public.projected_supervisor_vehicles for select to authenticated
      using (tenant_id=(select public.get_user_tenant_id()));
    grant usage on schema public,auth to authenticated;
    grant select on public.profiles,public.projected_supervisor_vehicles,public.vehicle_handover_records,public.fixture_effective_stage_dates to authenticated;
    insert into public.profiles values
      ('${actor}','${tenant}','supervisor','active'),
      ('${inactiveActor}','${tenant}','supervisor','disabled'),
      ('${technician}','${tenant}','technician','active');`);
  await db.exec(definition);
  await db.exec(definitions.find((body) => body.includes("FUNCTION public.vehicle_visit_center_resolve_v1(")));
  await db.exec(await migration("20261205120728_supervisor_recent_vehicle_plate_search.sql"));
  await db.exec(await migration("20261205131651_supervisor_recent_recorded_intakes.sql"));
  await db.exec(await migration("20261206133222_supervisor_review_return_handover_projection.sql"));
  await db.exec(await migration("20261206181000_supervisor_plate_search_cancelled_claim_return.sql"));
  await db.exec(await migration("20261206182000_supervisor_overdue_vehicle_visits.sql"));
  await db.exec(await migration("20261206194000_supervisor_general_vehicle_search.sql"));
  const { rows: [{ body }] } = await db.query(`select pg_get_functiondef(
    'public.vehicle_visit_center_page_v3(uuid,text,jsonb,integer,integer)'::regprocedure
  ) as body`);
  const start = body.indexOf("with center_vehicles as materialized");
  const end = body.indexOf("  ), matched as materialized", start);
  const proof = body.match(/(exists\(select 1 from center_vehicle_handover_records h [\s\S]+?\)) final_handover/)?.[1];
  assert.ok(start > 0 && end > start && proof, "Canonical projection boundary or evidence missing");
  // Use the deployed evidence expression, resolver and paging suffix over isolated fixtures.
  // The broader center tables are represented by the prebuilt rows used in the existing tests.
  await db.exec(body.slice(0, start) + `
    with center_vehicle_handover_records as (
      select * from public.vehicle_handover_records where tenant_id=p_tenant_id
    )
    select case when src.r ? 'handover_fixture' then
      src.r || jsonb_build_object('hasFinalHandover', evidence.final_handover)
        || public.vehicle_visit_center_resolve_v1(src.r->'entry',src.r->'workflow',evidence.final_handover,false,'arrived')
      else src.r end
    from public.projected_supervisor_vehicles src
    cross join lateral jsonb_to_record(src.r->'entry') as e(id uuid,vehicle_id uuid,work_order_id uuid,converted_work_order_id uuid)
    cross join lateral (select ${proof} as final_handover) evidence
    where src.tenant_id=p_tenant_id
  ` + body.slice(end));
  for (const row of rows) await db.query("insert into public.projected_supervisor_vehicles values($1,$2)", [tenant,row]);
  await db.query("insert into public.projected_supervisor_vehicles values($1,$2)", [anotherTenant,{...rows[0], itemKey:"90"}]);
  await db.query("select set_config('app.fixture_actor',$1,false)", [actor]);
  await db.exec("set role authenticated");

  await check("latest 10 use recorded timestamps across active tabs with a stable tie, excluding claim-only and terminal rows", async () => {
    const result = await query(tenant, "active", 1, 20);
    assert.equal(result.total, 12);
    assert.equal(result.entryCount, 12);
    assert.equal(result.claimOnlyCount, 0);
    assert.equal(result.pageSize, 10);
    assert.equal(result.tabs.needs_review, 3);
    assert.deepEqual(visible(result), [1,12,2,11,10,9,8,7,6,5]);
    assert.equal(new Set(result.items.map((row) => row.centerTab)).size, 4);
    assert.equal(result.tabs.delivered, 1);
    assert.equal(result.tabs.cancelled, 1);
    const second = await query(tenant, "active", 2, 10);
    assert.deepEqual(visible(second), [4,3]);
    assert.equal(second.total, result.total);
    assert.equal(second.scopeToken, result.scopeToken);
  });
  await check("all vehicles are server-paged by arrival as before, including terminal visits and claim-only entries", async () => {
    const first = await query(tenant, "all", 1, 10);
    const second = await query(tenant, "all", 2, 10);
    assert.equal(second.total, 15);
    assert.equal(second.claimOnlyCount, 1);
    assert.deepEqual(visible(first), [15,14,13,12,11,10,9,8,7,6]);
    assert.deepEqual(visible(second), [5,4,3,2,1]);
    assert.deepEqual(first.items.slice(0,3).map((row) => row.centerTab), ["needs_review","cancelled","delivered"]);
    assert.equal(first.scopeToken, second.scopeToken);
  });
  await check("partial digits find matches in all authorized locations, including terminal records", async () => {
    const result = await query(tenant, "all", 1, 20, { plateDigits: "76" });
    assert.equal(result.total, 5);
    assert.deepEqual(visible(result), [15,13,9,7,4]);
    assert.deepEqual(visible(await query(tenant, "active", 1, 20, { plateDigits: "76" })), [9,7,4]);
  });
  await check("full plates match both parts across split and combined Arabic legacy values", async () => {
    assert.deepEqual(visible(await query(tenant, "all", 1, 20, { plateDigits:"8765",plateLetters:"H" })), [9,7]);
    assert.deepEqual(visible(await query(tenant, "all", 1, 20, { plateDigits:"8765",plateLetters:"AB" })), [15,13,4]);
    assert.deepEqual(visible(await query(tenant, "all", 1, 20, { plateDigits:"8765",plateLetters:"A" })), []);
  });
  await check("pre-existing per-tab, free-text and channel behavior is preserved", async () => {
    assert.deepEqual(visible(await query(tenant, "in_workshop", 1, 20, { channel:"cash" })), [9,5,1]);
    assert.deepEqual(visible(await query(tenant, "in_workshop", 1, 20, { search:"ENT-LOCAL-9" })), [9]);
    assert.equal((await query(tenant, "in_workshop", 1, 20, { channel:"insurance" })).total, 0);
  });
  await check("wrong tenant, disabled operator, malformed arguments and oversized pages are rejected", async () => {
    await assert.rejects(query(anotherTenant, "all", 1, 20), /VEHICLE_CENTER_TENANT_MISMATCH/);
    await assert.rejects(query(tenant, "all", 1, 101), /VEHICLE_CENTER_INVALID_REQUEST/);
    await assert.rejects(query(tenant, "all", 1, 20, { plateLetters:"H" }), /VEHICLE_CENTER_INVALID_REQUEST/);
    await db.query("select set_config('app.fixture_actor',$1,false)", [inactiveActor]);
    await assert.rejects(query(tenant, "all", 1, 20), /VEHICLE_CENTER_TENANT_MISMATCH/);
  });
  await check("a finalized review return appears in delivered and all search, with no inherited or cross-vehicle proof", async () => {
    await db.exec("reset role");
    const id = (value) => "10000000-0000-4000-8000-" + String(value).padStart(12, "0");
    const cases = [
      { key: 21, handoverTenant: tenant, handoverStatus: "finalized", reviewId: id(120), workOrder: null },
      { key: 22, handoverTenant: tenant, handoverStatus: "finalized", reviewId: null, workOrder: id(321) },
      { key: 23, handoverTenant: tenant, handoverStatus: "draft", reviewId: id(121), workOrder: null },
      { key: 24, handoverTenant: tenant, handoverStatus: "finalized", reviewId: id(122), workOrder: null, wrongVehicle: true },
      { key: 25, handoverTenant: anotherTenant, handoverStatus: "finalized", reviewId: id(123), workOrder: null },
      { key: 26, handoverTenant: tenant, handoverStatus: "finalized", reviewId: null, workOrder: null },
    ];
    for (const { key, handoverTenant, handoverStatus, reviewId, workOrder, wrongVehicle } of cases) {
      const entryId = id(key);
      const vehicleId = id(key + 200);
      const entry = {
        id: entryId, tenant_id: tenant, vehicle_id: vehicleId, status: "Issued", work_order_id: workOrder,
        arrival_date: "2026-12-03", arrival_time: "09:00:00", created_at: "2026-12-03T05:00:00Z",
        vehicle_location: "مع العميل", vehicle: { plate_number: "52870", plate_letters: "ML" },
        work_order: workOrder ? { id: workOrder, vehicle_id: vehicleId, work_order_type: "general_customer",
          status: "delivered", vehicle_presence_status: "with_customer", vehicle_delivered_at: "2026-12-05T13:00:00Z" } : null,
      };
      await db.query("insert into public.projected_supervisor_vehicles values($1,$2)", [tenant, {
        itemKey: String(key), arrivalDate: entry.arrival_date, handover_fixture: true, entry,
        workflow: { entry_id: entryId, tenant_id: tenant, vehicle_id: vehicleId, stage: "delivered", review_reason: null },
      }]);
      await db.query("insert into public.vehicle_handover_records values($1,$2,$3,$4,$5,$6)", [
        handoverTenant, entryId, wrongVehicle ? id(999) : vehicleId, workOrder || id(321), reviewId, handoverStatus,
      ]);
    }
    await db.query("select set_config('app.fixture_actor',$1,false)", [actor]);
    await db.exec("set role authenticated");
    const filters = { plateDigits: "52870", plateLetters: "ML" };
    const all = await query(tenant, "all", 1, 20, filters);
    assert.equal(all.total, 6);
    assert.equal(all.tabs.delivered, 2);
    assert.equal(all.tabs.needs_review, 4);
    assert.deepEqual(all.items.filter((item) => item.hasFinalHandover)
      .map((item) => [item.itemKey, item.stage, item.operationalStage, item.reviewReason, item.presence]),
    [["21", "delivered", "delivered", null, "with_customer"], ["22", "delivered", "delivered", null, "with_customer"]]);
    assert.deepEqual(visible(await query(tenant, "delivered", 1, 20, filters)), [21, 22]);
    assert.deepEqual(visible(await query(tenant, "active", 1, 20, filters)), [23, 24, 25, 26]);
  });
  await check("overdue counts only confirmed active custody over 25 Muscat calendar days before pagination", async () => {
    await db.exec("reset role");
    const dates = (await db.query(`select
      ((now() at time zone 'Asia/Muscat')::date - delta)::text as day, delta
      from unnest(array[-1,2,25,26,27,45]) delta`)).rows;
    const day = (daysAgo) => dates.find((value) => value.delta === daysAgo).day;
    const uuid = (value) => "10000000-0000-4000-8000-" + String(value).padStart(12, "0");
    const cases = [
      { key: 41, age: 26, condition: { arrival_time_precision: "date_only" } },
      { key: 42, age: 45, stage: "ready", location: "with_customer", condition: { arrival_confirmation: "pending" } },
      { key: 43, age: 25 },
      { key: 44, age: 45, stage: "delivered", hasFinalHandover: true },
      { key: 45, age: 45, stage: "cancelled" },
      { key: 46, age: 45, status: "Draft" },
      { key: 47, age: 45, claimOnly: true },
      { key: 48, age: 45, location: "awaiting_arrival", condition: { arrival_confirmation: "pending" } },
      { key: 49, age: 45, location: "needs_review", reviewReason: "custody_conflict" },
      { key: 50, age: 45, effectiveArrival: day(26) + "T21:00:00Z" },
      { key: 51, age: 2, effectiveArrival: day(27) + "T21:00:00Z" },
      { key: 52, age: 45, effectiveArrival: null },
      { key: 53, age: -1 },
      { key: 54, age: 45, hasFinalHandover: true },
      { key: 55, age: 45, wrongTenant: true },
      { key: 56, age: null },
    ];
    for (const fixture of cases) {
      const { key, age, status = "Issued", stage = "arrived", location = "in_workshop",
        reviewReason = null, condition, claimOnly, hasFinalHandover, wrongTenant } = fixture;
      const effectiveTenant = wrongTenant ? anotherTenant : tenant;
      const entryId = uuid(key);
      const vehicleId = uuid(key + 100);
      const adjustmentBinding = { entry_id: entryId, tenant_id: effectiveTenant, vehicle_id: vehicleId };
      const arrivalDate = age === null ? null : day(age);
      const hasManagerDate = Object.hasOwn(fixture, "effectiveArrival");
      if (hasManagerDate) await db.query("insert into public.fixture_effective_stage_dates values($1,$2)", [
        entryId, { arrived: fixture.effectiveArrival },
      ]);
      await db.query("insert into public.projected_supervisor_vehicles values($1,$2)", [effectiveTenant, {
        itemKey: String(key), arrivalDate, presence: location === "awaiting_arrival" ? "with_customer" : location,
        centerTab: ["cancelled", "delivered"].includes(stage) ? stage : location, operationalStage: stage, stage,
        hasFinalHandover, hasSignedTemporaryRelease: location === "with_customer", reviewReason,
        entry: {
          id: entryId, tenant_id: effectiveTenant, vehicle_id: vehicleId, status, entry_number: "OVERDUE-" + key,
          vehicle_condition: condition, _claimOnly: claimOnly, arrival_date: arrivalDate, arrival_time: "00:00:00",
        },
        ...(hasManagerDate ? { workflow: {
          ...adjustmentBinding, stage, revision: 1, manager_adjustment: { ...adjustmentBinding, version: 1, dates_revision: 1 },
        } } : {}),
      }]);
    }
    await db.exec("set role authenticated");
    const first = await query(tenant, "overdue", 1, 2);
    const second = await query(tenant, "overdue", 2, 2);
    assert.deepEqual(visible(first), [51,41]);
    assert.deepEqual(visible(second), [42]);
    assert.equal(first.total, 3);
    assert.equal(second.total, first.total);
    assert.equal(second.scopeToken, first.scopeToken);
    assert.equal(first.tabs.in_workshop, 2);
    assert.equal(first.tabs.with_customer, 1);
    assert.equal(first.tabs.delivered, 0);
    assert.equal(first.entryCount, 3);
    assert.equal(first.claimOnlyCount, 0);
    assert.equal(first.stages.ready, 1);
    assert.deepEqual(visible(await query(tenant, "overdue", 1, 20, { stage: "ready" })), [42]);
    assert.equal((await query(tenant, "all", 1, 20, { search: "OVERDUE-" })).total, cases.length - 1);
    await assert.rejects(query(anotherTenant, "overdue", 1, 2), /VEHICLE_CENTER_TENANT_MISMATCH/);
    await db.query("select set_config('app.fixture_actor',$1,false)", [technician]);
    assert.equal((await query(tenant, "all", 1, 2, { search: "OVERDUE-" })).total, cases.length - 1);
    await assert.rejects(query(tenant, "overdue", 1, 2), /VEHICLE_CENTER_OVERDUE_FORBIDDEN/);
  });
  await check("plate search collapses a verified cancelled intake and its return before pagination", async () => {
    await db.exec("reset role");
    const id = (value) => "20000000-0000-4000-8000-" + String(value).padStart(12, "0");
    const fixtures = [
      { key: 31, plate: "92981", successorStage: "approved" },
      { key: 41, plate: "92982", successorStage: "delivered" },
      { key: 51, plate: "92983", successorStage: "cancelled" },
      { key: 61, plate: "92984", mismatchedClaim: true },
      { key: 71, plate: "92985", successorTenant: anotherTenant },
      { key: 81, plate: "92986", successorPlate: "93986" },
      { key: 91, plate: "92987", wrongOrigin: true },
      { key: 101, plate: "92988", wrongVehicle: true },
    ];
    for (const fixture of fixtures) {
      const {
        key, plate, successorStage = "arrived", successorTenant = tenant, successorPlate = plate,
        mismatchedClaim, wrongOrigin, wrongVehicle,
      } = fixture;
      const sourceId = id(key);
      const successorId = id(key + 1);
      const vehicleId = id(key + 200);
      const claimId = id(key + 400);
      const source = {
        itemKey: String(key), arrivalDate: "2026-11-12", centerTab: "cancelled", operationalStage: "cancelled",
        entry: {
          id: sourceId, tenant_id: tenant, vehicle_id: vehicleId, status: "Cancelled",
          entry_number: "ENT-RETURN-SOURCE-" + key, vehicle: { plate_number: plate, plate_letters: "TB" },
          customer_snapshot: { name: "Return Customer " + key },
        },
        workflow: { stage: "cancelled", cancelled_claim_return_entry_id: successorId },
      };
      const successor = {
        itemKey: String(key + 1), arrivalDate: "2026-11-29",
        centerTab: ["delivered", "cancelled"].includes(successorStage) ? successorStage : "in_workshop",
        operationalStage: successorStage,
        entry: {
          id: successorId, tenant_id: successorTenant, vehicle_id: wrongVehicle ? id(999) : vehicleId,
          entry_number: "ENT-RETURN-TARGET-" + key,
          vehicle: { plate_number: successorPlate, plate_letters: "TB" },
          customer_snapshot: { name: "Return Customer " + key },
          claim: { id: mismatchedClaim ? id(999) : claimId },
          vehicle_condition: { cancelled_claim_return: { source_entry_id: wrongOrigin ? id(999) : sourceId, source_claim_id: claimId } },
        },
      };
      await db.query("insert into public.projected_supervisor_vehicles values($1,$2),($3,$4)", [tenant, source, successorTenant, successor]);
      if (key === 31) {
        const otherClaimOnSameVehicle = {
          ...source, itemKey: "33", workflow: { stage: "cancelled" },
          entry: { ...source.entry, id: id(33), entry_number: "ENT-ANOTHER-CLAIM", claim: { id: id(765) } },
        };
        await db.query("insert into public.projected_supervisor_vehicles values($1,$2)", [tenant, otherClaimOnSameVehicle]);
      }
    }
    await db.query("select set_config('app.fixture_actor',$1,false)", [actor]);
    await db.exec("set role authenticated");

    const byPlate = (plateDigits) => ({ plateDigits, plateLetters: "TB" });
    const first = await query(tenant, "all", 1, 1, byPlate("92981"));
    const second = await query(tenant, "all", 2, 1, byPlate("92981"));
    assert.deepEqual(visible(first), [32]);
    assert.deepEqual(visible(second), [33]);
    assert.equal(first.total, 2);
    assert.equal(second.total, 2);
    assert.equal(first.tabs.cancelled, 1);
    assert.equal(first.scopeToken, second.scopeToken);
    assert.deepEqual(visible(await query(tenant, "cancelled", 1, 20, byPlate("92981"))), [31, 33]);
    assert.deepEqual(visible(await query(tenant, "all", 1, 20, { ...byPlate("92981"), stage: "cancelled" })), [31, 33]);
    assert.deepEqual(visible(await query(tenant, "all", 1, 20, { search: "ENT-RETURN-SOURCE-31" })), [31]);
    assert.deepEqual(visible(await query(tenant, "all", 1, 20, { supervisorSearch: "return customer 31" })), [32, 33]);
    assert.deepEqual(visible(await query(tenant, "cancelled", 1, 20, { supervisorSearch: "return customer 31" })), [31, 33]);
    const delivered = await query(tenant, "all", 1, 20, byPlate("92982"));
    assert.deepEqual(visible(delivered), [42]);
    assert.equal(delivered.items[0].centerTab, "delivered");

    assert.deepEqual(visible(await query(tenant, "all", 1, 20, byPlate("92983"))), [52, 51]);
    assert.deepEqual(visible(await query(tenant, "all", 1, 20, byPlate("92984"))), [62, 61]);
    assert.deepEqual(visible(await query(tenant, "all", 1, 20, byPlate("92985"))), [71]);
    assert.deepEqual(visible(await query(tenant, "all", 1, 20, byPlate("92986"))), [81]);
    assert.deepEqual(visible(await query(tenant, "all", 1, 20, byPlate("92987"))), [92, 91]);
    assert.deepEqual(visible(await query(tenant, "all", 1, 20, byPlate("92988"))), [102, 101]);
  });
  await check("supervisor general search finds tenant-scoped customer, phone, VIN, claim and vehicle data before paging", async () => {
    await db.exec("reset role");
    const sample = {
      ...rows[0], itemKey: "110", arrivalDate: "2026-11-28",
      entry: {
        ...rows[0].entry,
        customer: { name: "Nadia  Al Sinani", phone: "٩١٢٣ ٤٥٦٧" },
        customer_snapshot: { name: "ليلى الحارثية" },
        vehicle: { brand: "Toyota", model: "Land Cruiser", vin_number: "JTE-12A34567" },
        vehicle_snapshot: { vin_number: "LEGACYABC7654321" },
        claim: { claim_number: "QA-٤٧١", vehicle_owner_phone: "00968 9234-5678" },
        insurance_snapshot: { claim_number: "HISTORIC-QA-913" },
      },
    };
    const claimOnly = {
      ...rows[14], itemKey: "111", arrivalDate: "2026-11-29",
      entry: {
        ...rows[14].entry,
        claim: {
          claim_number: "QA-471-B",
          vehicle_vin: "QAUV-44556677",
          vehicle_owner_name: "Prior Customer",
          vehicle_make: "Toyota", vehicle_model: "Land Cruiser",
          customer: { phone: "+968 9033 4455" },
        },
      },
    };
    await db.query("insert into public.projected_supervisor_vehicles values($1,$2),($1,$3),($4,$5)",
      [tenant, sample, claimOnly, anotherTenant, { ...sample, itemKey: "112" }]);
    await db.exec("set role authenticated");
    const search = (term, tab = "all", page = 1, limit = 20) => query(tenant, tab, page, limit, { supervisorSearch: term });
    for (const term of [" Nadia Al SINANI ", "ليلى الحارثية", "+968 (٩١٢٣) ٤٥٦٧", "00968 ۹۱۲۳-۴۵۶۷",
      "9123 4567", "٩٢٣٤-٥٦٧٨", "JTE 12a34567", "legacyabc7654321", "historic-qa-٩١٣"]) {
      assert.deepEqual(visible(await search(term)), [110], term);
    }
    for (const term of ["qauv44556677", "prior customer", "+968 ٩٠٣٣ ٤٤٥٥"]) {
      assert.deepEqual(visible(await search(term)), [111], term);
    }
    assert.deepEqual(visible(await search("qa-٤٧١")), [111, 110]);
    const first = await search("  TOYOTA   LAND Cruiser ", "all", 1, 1);
    const second = await search("  TOYOTA   LAND Cruiser ", "all", 2, 1);
    assert.deepEqual(visible(first), [111]);
    assert.deepEqual(visible(second), [110]);
    assert.equal(first.total, 2);
    assert.equal(second.total, 2);
    assert.equal(first.scopeToken, second.scopeToken);
    assert.deepEqual(visible(await search("Toyota Land Cruiser", "in_workshop")), [110]);
    assert.deepEqual(visible(await search("%")), []);
    assert.deepEqual(visible(await query(tenant, "all", 1, 20, { search: "ENT-LOCAL-9" })), [9]);
    await assert.rejects(query(anotherTenant, "all", 1, 20, { supervisorSearch: "Nadia" }), /VEHICLE_CENTER_TENANT_MISMATCH/);
    for (const invalid of [123, null, "", " \t ", "x".repeat(101)]) {
      await assert.rejects(search(invalid), /VEHICLE_CENTER_INVALID_REQUEST/);
    }
    await assert.rejects(query(tenant, "all", 1, 20, { supervisorSearch: "Nadia", plateDigits: "123" }), /VEHICLE_CENTER_INVALID_REQUEST/);
    await db.query("select set_config('app.fixture_actor',$1,false)", [technician]);
    await assert.rejects(search("Nadia"), /VEHICLE_CENTER_SUPERVISOR_SEARCH_FORBIDDEN/);
  });
  console.log(passed + " local supervisor vehicle centre checks passed");
} finally {
  await db.close();
}

