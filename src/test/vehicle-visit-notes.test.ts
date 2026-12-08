import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ from: vi.fn(), getUser: vi.fn(), tenant: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { from: mocks.from, auth: { getUser: mocks.getUser } } }));
vi.mock("@/lib/cloud/createCloudStore", () => ({ getCurrentTenantId: mocks.tenant }));
import { appendVehicleVisitNote, listVehicleVisitNotes, listLinkedVehicleVisitNotes, VEHICLE_VISIT_NOTE_ACTION } from "@/lib/vehicleVisitNotes";
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const tenantId = id(1), entryId = id(2), actorId = id(3), requestId = id(4), vehicleId = id(5), claimId = id(6), orderId = id(7);
let profile: any, entry: any, audit: any[], insertError: any, saveInsert: boolean, writes: Array<{ table: string; row: any }>, entries: any[];
function query(table: string) {
  const filters: Array<[string, unknown]> = []; let one = false, insert: any;
  const q: any = { then(resolve: any) {
    if (insert) {
      writes.push({ table, row: insert });
      if (saveInsert) audit.push({ ...insert, created_at: "2026-11-26T08:00:00Z" });
      return Promise.resolve(resolve({ data: saveInsert ? audit[audit.length - 1] : null, error: insertError }));
    }
    let data = table === "profiles" ? [profile] : table === "vehicle_entries" ? (one ? [entry] : entries)
      : table === "vehicle_entry_audit_logs" ? audit
        : table === "insurance_claims" ? [{ id: claimId, tenant_id: tenantId, vehicle_id: vehicleId }]
          : table === "job_orders" ? [{ id: orderId, tenant_id: tenantId, vehicle_id: vehicleId, vehicle_entry_id: entryId,
            claim_id: claimId, work_order_type: "insurance" }] : [];
    data = data.filter(Boolean).filter((row: any) => filters.every(([key, value]) => row[key] === value));
    return Promise.resolve(resolve({ data: one ? data[0] || null : data, error: null }));
  } };
  q.eq = (key: string, value: unknown) => { filters.push([key, value]); return q; };
  q.insert = (value: any) => { insert = value; return q; };
  q.maybeSingle = q.single = () => { one = true; return q; };
  for (const method of ["select", "is", "or", "order", "range"]) q[method] = () => q;
  return q;
}
beforeEach(() => {
  vi.clearAllMocks(); audit = []; writes = []; insertError = null; saveInsert = true; entries = [];
  profile = { user_id: actorId, tenant_id: tenantId, role: "supervisor", account_status: "active", disabled_at: null };
  entry = { id: entryId, tenant_id: tenantId, entry_number: "QA-ENTRY", vehicle_id: vehicleId, insurance_claim_id: claimId, work_order_id: orderId };
  mocks.getUser.mockResolvedValue({ data: { user: { id: actorId } }, error: null });
  mocks.tenant.mockResolvedValue(tenantId); mocks.from.mockImplementation(query);
});
const append = (body = "Inspection complete") => appendVehicleVisitNote({ entryId, body, requestId });
describe("cloud staff visit notes", () => {
  it("saves one append-only original event and reloads it without changing signed notes or financial tables", async () => {
    const note = await append("  Inspection complete  ");
    expect(note).toMatchObject({ id: requestId, entryId, body: "Inspection complete", actorId });
    expect(await listVehicleVisitNotes(entryId)).toEqual([note]);
    expect(writes).toEqual([{ table: "vehicle_entry_audit_logs", row: {
      id: requestId, tenant_id: tenantId, vehicle_entry_id: entryId, user_id: actorId,
      action: VEHICLE_VISIT_NOTE_ACTION, new_value: { body: "Inspection complete", schemaVersion: 1 },
    } }]);
  });
  it("confirms a saved note after a lost insert response, and retries the operation without duplicates", async () => {
    insertError = Object.assign(new Error("response lost"), { code: "23505" });
    expect(await append()).toMatchObject({ id: requestId });
    expect(await append()).toMatchObject({ id: requestId });
    expect(writes).toHaveLength(1); expect(audit).toHaveLength(1);
  });
  it("does not report success if insert or subsequent readback cannot confirm persistence", async () => {
    saveInsert = false; insertError = new Error("connection failed");
    await expect(append()).rejects.toThrow("connection failed");
    expect(await listVehicleVisitNotes(entryId)).toEqual([]);
  });
  it("rejects reuse of an operation UUID with another body or visit", async () => {
    await append();
    await expect(append("Changed body")).rejects.toThrow("VISIT_NOTE_REQUEST_CONFLICT");
    audit[0].vehicle_entry_id = id(99);
    await expect(append()).rejects.toThrow("VISIT_NOTE_REQUEST_CONFLICT");
    expect(writes).toHaveLength(1);
  });
  it.each(["account", "role", "tenant", "entry"])("blocks stale/unauthorized %s before writing", async field => {
    if (field === "account") profile.account_status = "disabled";
    if (field === "role") profile.role = "customer";
    if (field === "tenant") mocks.tenant.mockResolvedValue(id(20));
    if (field === "entry") entry = null;
    await expect(append()).rejects.toThrow(); expect(writes).toHaveLength(0);
  });
  it("rechecks the authenticated actor immediately before insert", async () => {
    mocks.getUser.mockResolvedValueOnce({ data: { user: { id: actorId } }, error: null })
      .mockResolvedValueOnce({ data: { user: { id: id(40) } }, error: null });
    await expect(append()).rejects.toThrow("VISIT_NOTE_FORBIDDEN"); expect(writes).toHaveLength(0);
  });
  it("projects only explicitly linked same-vehicle claim notes and preserves visit identity", async () => {
    await append();
    entries = [entry, { ...entry, id: id(20), insurance_claim_id: id(50), converted_claim_id: claimId }];
    expect(await listLinkedVehicleVisitNotes("claim", claimId)).toMatchObject([{ id: requestId, entryNumber: "QA-ENTRY" }]);
    expect(writes).toHaveLength(1);
  });
  it("requires a confirmed reciprocal work-order link; an inferred candidate is not a save target", async () => {
    await append(); entries = [{ ...entry, work_order_id: id(30) }];
    expect(await listLinkedVehicleVisitNotes("work_order", orderId)).toEqual([]);
    expect(writes).toHaveLength(1);
  });
});
