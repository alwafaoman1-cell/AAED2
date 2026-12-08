import { beforeEach, describe, expect, it, vi } from "vitest";

const { rpc, from, tenant, entry, visitDetail } = vi.hoisted(() => ({ rpc: vi.fn(), from: vi.fn(), tenant: vi.fn(), entry: vi.fn(), visitDetail: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc, from } }));
vi.mock("@/lib/cloud/createCloudStore", () => ({ getCurrentTenantId: tenant }));
vi.mock("@/lib/vehicleEntryService", () => ({ getVehicleEntry: entry, getVehicleVisitBillingKind: vi.fn(), getVehicleEntryPresence: (e: any) => e?.vehicle_location === "داخل الورشة" ? "in_workshop" : "with_customer" }));
vi.mock("@/lib/vehicleVisitLifecycle", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/vehicleVisitLifecycle")>()),
  getVehicleVisitDetail: visitDetail,
}));
import { canInspectVehicleEntry, getVehicleInspectionErrorKey, loadVehicleEntryInspection } from "@/lib/vehicleEntryInspection";
import { saveInsuranceDamageReport } from "@/lib/insuranceDamageReportService";
import type { InsuranceInspectionData } from "@/lib/insuranceInspectionPdf";

const visit = { id: "entry", tenant_id: "tenant", status: "Issued", vehicle_id: "vehicle", insurance_claim_id: "claim", vehicle_location: "داخل الورشة", entry_number: "ENT-1", vehicle: { plate_number: "123", plate_letters: "AB", brand: "Toyota", model: "Corolla" } };
const claim = { id: "claim", tenant_id: "tenant", vehicle_id: "vehicle", vehicle_entry_id: "entry", claim_number: "CL-1", status: "pending", insurance_company: "Insurer" };
const report = { reportNo: "DR-00001", sections: [] } as unknown as InsuranceInspectionData;
function query(data: unknown, error: unknown = null) {
  const q: any = { then: (resolve: (r: unknown) => unknown) => Promise.resolve(resolve({ data, error })) };
  for (const method of ["select", "eq", "is", "limit", "maybeSingle"]) q[method] = vi.fn(() => q);
  return q;
}
beforeEach(() => { vi.resetAllMocks(); tenant.mockResolvedValue("tenant"); entry.mockResolvedValue(visit); });
describe("entry-scoped insurance inspection", () => {
  it("offers inspection on active linked visits with recorded custody", () => {
    expect(canInspectVehicleEntry(visit)).toBe(true);
    for (const patch of [{ _claimOnly: true }, { status: "Draft" }, { status: "Cancelled" }, { deleted_at: "today" }, { insurance_claim_id: null }, { vehicle_location: "مع العميل" }, { converted_claim_id: "different" }]) {
      expect(canInspectVehicleEntry({ ...visit, ...patch })).toBe(false);
    }
  });
  it("allows a verified customer-held visit and excludes awaiting arrival or terminal records", async () => {
    const customerEntry = { ...visit, vehicle_location: "مع العميل", claim: { ...claim, vehicle_presence_status: "with_customer" } };
    expect(canInspectVehicleEntry(customerEntry, "with_customer")).toBe(true);
    for (const tab of ["delivered", "cancelled", "awaiting_arrival", "needs_review"] as const) {
      expect(canInspectVehicleEntry(customerEntry, tab)).toBe(false);
    }
    expect(canInspectVehicleEntry({ ...customerEntry, vehicle_condition: { visit_purpose: "inspection", arrival_confirmation: "pending" } }, "with_customer")).toBe(false);
    entry.mockResolvedValue(customerEntry);
    visitDetail.mockResolvedValue({
      entry: customerEntry, workflow: null, operationalStage: "approved", hasSignedTemporaryRelease: true,
    });
    from.mockReturnValueOnce(query(claim)).mockReturnValueOnce(query([]));
    await expect(loadVehicleEntryInspection("entry")).resolves.toMatchObject({ entryId: "entry", claimId: "claim", workOrderNumber: undefined });
    expect(visitDetail).toHaveBeenCalledWith("entry", { includeOperationalFile: false });

    from.mockClear();
    visitDetail.mockResolvedValue({
      entry: customerEntry, workflow: null, operationalStage: "delivered", hasFinalHandover: true,
    });
    await expect(loadVehicleEntryInspection("entry")).rejects.toThrow("INSPECTION_ENTRY_UNAVAILABLE");
    expect(from).not.toHaveBeenCalled();
  });

  it("loads exact visit and claim and reopens the existing report without plate-based search", async () => {
    const claims = query({ ...claim, inspection_id: "inspection" });
    const reports = query([{ id: "inspection", inspection_code: "DR-00003", details: { claimId: "claim", insuranceInspectionReport: report } }]);
    from.mockReturnValueOnce(claims).mockReturnValueOnce(reports);
    const result = await loadVehicleEntryInspection("entry");
    expect(result.claimId).toBe("claim"); expect(result.existingCode).toBe("DR-00003");
    expect(result.meta.regNo).toBe("AB 123"); expect(result.meta.gatePass).toBe("ENT-1");
    expect(reports.eq).toHaveBeenCalledWith("details->>vehicleEntryId", "entry");
  });
  it("does not adopt another vehicle's claim or silently replace a historical report", async () => {
    from.mockReturnValueOnce(query({ ...claim, vehicle_id: "wrong" })).mockReturnValueOnce(query([]));
    await expect(loadVehicleEntryInspection("entry")).rejects.toThrow("INSPECTION_LINK_CONFLICT");
    from.mockReturnValueOnce(query({ ...claim, inspection_id: "historical" }))
      .mockReturnValueOnce(query([]));
    await expect(loadVehicleEntryInspection("entry")).rejects.toThrow("INSPECTION_LINK_CONFLICT");
  });
  it("does not turn a failed cloud read into an empty/new inspection", async () => {
    from.mockReturnValueOnce(query(null, new Error("offline"))).mockReturnValueOnce(query([]));
    await expect(loadVehicleEntryInspection("entry")).rejects.toThrow("offline");
  });
  it("reads the exact linked claim and report together and rejects a conflicting claim backlink", async () => {
    let resolveClaim!: (result: { data: unknown; error: null }) => void;
    const pendingClaim = new Promise<{ data: unknown; error: null }>(resolve => { resolveClaim = resolve; });
    const claims = query(null);
    claims.maybeSingle.mockReturnValue(pendingClaim);
    from.mockReturnValueOnce(claims).mockReturnValueOnce(query([]));

    const opening = loadVehicleEntryInspection("entry");
    const rejection = expect(opening).rejects.toThrow("INSPECTION_LINK_CONFLICT");
    await vi.waitFor(() => expect(from).toHaveBeenCalledWith("inspections"));
    resolveClaim({ data: { ...claim, vehicle_entry_id: "another-visit" }, error: null });
    await rejection;
  });
  it("keeps timeouts separate from business and permission failures", () => {
    const timeout = { code: "57014", message: "canceling statement due to statement timeout" };
    expect(getVehicleInspectionErrorKey(timeout, "load")).toBe("loadConnection");
    expect(getVehicleInspectionErrorKey(timeout, "save")).toBe("saveConnection");
    expect(getVehicleInspectionErrorKey(new TypeError("Failed to fetch"), "load")).toBe("loadConnection");
    expect(getVehicleInspectionErrorKey(new Error("INSPECTION_LINK_CONFLICT"), "save")).toBe("linkConflict");
    expect(getVehicleInspectionErrorKey({ code: "42501" }, "load")).toBe("permissionDenied");
  });
  it("confirms the atomic entry/claim save response, not just a DR string", async () => {
    rpc.mockResolvedValueOnce({ data: { code: "DR-00005", entryId: "entry", claimId: "claim", report: { ...report, reportNo: "DR-00005" } }, error: null });
    const saved = await saveInsuranceDamageReport({ requestId: "request", vehicleEntryId: "entry", claimId: "claim", report });
    expect(saved.id).toBe("DR-00005");
    expect(rpc).toHaveBeenCalledWith("save_vehicle_entry_damage_inspection", expect.objectContaining({ p_entry_id: "entry", p_request_id: "request" }));
    rpc.mockResolvedValueOnce({ data: { code: "DR-00005", entryId: "other", claimId: "claim", report }, error: null });
    await expect(saveInsuranceDamageReport({ requestId: "request", vehicleEntryId: "entry", claimId: "claim", report })).rejects.toThrow("INSPECTION_SAVE_NOT_CONFIRMED");
  });
});
