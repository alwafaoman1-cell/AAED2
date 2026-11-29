import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ from: vi.fn(), tenant: vi.fn(), detail: vi.fn(), urls: vi.fn(), getUser: vi.fn(), getEntry: vi.fn(), remove: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { from: mocks.from, auth: { getUser: mocks.getUser } } }));
vi.mock("@/lib/cloud/createCloudStore", () => ({ getCurrentTenantId: mocks.tenant }));
vi.mock("@/lib/vehicleVisitLifecycle", () => ({ getVehicleVisitDetail: mocks.detail }));
vi.mock("@/lib/vehicleMediaUrls", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/vehicleMediaUrls")>(), resolveVehicleMediaUrls: mocks.urls,
}));
vi.mock("@/lib/vehicleEntryService", () => ({ getVehicleEntry: mocks.getEntry, softDeleteVehicleEntryMedia: mocks.remove }));
import { collectVisitAttachments, getVehicleVisitAttachments, removeDraftVehicleVisitMedia } from "@/lib/vehicleVisitAttachments";
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const tenant = id(1), entryId = id(2), claimId = id(3), orderId = id(4), vehicle = id(5);
let entry: any, visit: any, calls: any[], media: any[];
beforeEach(() => {
  vi.clearAllMocks(); calls = []; media = [];
  entry = { id: entryId, tenant_id: tenant, vehicle_id: vehicle, insurance_claim_id: claimId,
    claim: { id: claimId, tenant_id: tenant, vehicle_id: vehicle }, vehicle_media: [], vehicle_entry_documents: [] };
  visit = { entry, documents: [], documentFiles: [] };
  mocks.tenant.mockResolvedValue(tenant); mocks.detail.mockResolvedValue(visit); mocks.urls.mockImplementation(async rows => rows);
  mocks.from.mockImplementation(table => {
    calls.push(["table", table]); const q: any = { then: (resolve: any) => Promise.resolve(resolve({ data: media, error: null })) };
    for (const method of ["select", "eq", "is", "or", "order", "range"]) q[method] = (...args: any[]) => { calls.push([method, ...args]); return q; };
    return q;
  });
});
it("shows claim OCR documents even when current intake has no photos, deduplicating repeated document links", () => {
  visit.documents = [{ file_id: id(10), entity_id: claimId }, { file_id: id(10), entity_id: orderId }];
  visit.documentFiles = [{ id: id(10), original_file_name: "Claim-original.pdf", mime_type: "application/pdf" }];
  expect(collectVisitAttachments(entry, visit)).toEqual({ intake: [], linked: [{ key: `document:${id(10)}`, id: id(10), name: "Claim-original.pdf", kind: "document", source: "document_engine", mimeType: "application/pdf" }] });
});
it("keeps this intake separate from review/prior-visit claim media, without counting document metadata twice", () => {
  entry.vehicle_media = [{ id: id(10), vehicle_entry_id: entryId, file_name: "Current.pdf", media_type: "document" }];
  entry.vehicle_entry_documents = [{ id: id(11), vehicle_media_id: id(10), file_name: "Current.pdf" }, { id: id(12), file_name: "Preserved-orphan.pdf" }];
  const before = JSON.stringify(entry);
  const result = collectVisitAttachments(entry, visit, [{ id: id(10) }, { id: id(20), vehicle_entry_id: id(99), file_name: "Previous.jpg", mime_type: "image/jpeg" }]);
  expect(result.intake).toHaveLength(2); expect(result.linked).toMatchObject([{ id: id(20), kind: "image" }]);
  expect(result.intake[1]).toMatchObject({ source: "entry_document", name: "Preserved-orphan.pdf" });
  expect(JSON.stringify(entry)).toBe(before);
});
it("favours this intake when the same canonical document is linked to both intake and claim", () => {
  visit.documents = [{ file_id: id(10), entity_id: claimId }, { file_id: id(10), entity_id: entryId }];
  const result = collectVisitAttachments(entry, visit);
  expect(result.intake).toHaveLength(1); expect(result.linked).toEqual([]);
});
it("includes saved order photos after an indexing failure and deduplicates an indexed path", () => {
  const bucket = "work-order-photos";
  const indexed = { id: id(20), storage_bucket: bucket, storage_path: "tenant/order/existing.jpg", media_type: "image" };
  const result = collectVisitAttachments(entry, visit, [indexed], [
    { storage_path: indexed.storage_path, url: "https://example.test/already-indexed.jpg" },
    { storage_path: "tenant/order/fallback.jpg", url: "https://example.test/fallback.jpg" },
  ]);
  expect(result.intake).toEqual([]);
  expect(result.linked).toHaveLength(2);
  expect(result.linked[1]).toMatchObject({ source: "order_photo", name: "fallback.jpg" });
});
it("loads claim attachments without inventing a missing work order", async () => {
  media = [{ id: id(10), tenant_id: tenant, vehicle_id: vehicle, claim_id: claimId }];
  await getVehicleVisitAttachments(entryId);
  expect(calls).toContainEqual(["or", `claim_id.eq.${claimId}`]);
  expect(calls.some(([method]) => ["insert", "update", "upsert"].includes(method))).toBe(false);
});
it("does not load through an inferred or contradictory work-order link", async () => {
  entry.work_order = { id: orderId, tenant_id: tenant, vehicle_id: vehicle, claim_id: claimId, work_order_type: "insurance" };
  await getVehicleVisitAttachments(entryId);
  expect(calls).toContainEqual(["or", `claim_id.eq.${claimId}`]);
  expect(calls.some(([, filter]) => typeof filter === "string" && filter.includes(`work_order_id.eq.${orderId}`))).toBe(false);
});
it("surfaces mismatched vehicle data as an error instead of a false empty gallery", async () => {
  media = [{ id: id(10), tenant_id: tenant, vehicle_id: id(99) }];
  await expect(getVehicleVisitAttachments(entryId)).rejects.toThrow("VISIT_ATTACHMENTS_LINK_CONFLICT");
});
function mockRemoval(options: { signed?: boolean; deleted?: boolean; role?: string } = {}) {
  mocks.getUser.mockResolvedValue({ data: { user: { id: id(40) } }, error: null });
  mocks.getEntry.mockResolvedValue({ ...entry, status: "Draft", vehicle_entry_signatures: options.signed ? [{ id: id(50) }] : [],
    vehicle_media: [{ id: id(10), vehicle_entry_id: entryId }] });
  mocks.remove.mockResolvedValue(undefined);
  mocks.from.mockImplementation(table => {
    const data = table === "profiles" ? { user_id: id(40), tenant_id: tenant, role: options.role || "manager", account_status: "active", disabled_at: null }
      : table === "vehicle_media" ? { id: id(10), vehicle_entry_id: entryId, deleted_at: options.deleted === false ? null : "2026-11-26T08:00:00Z" } : [];
    const q: any = { then: (resolve: any) => Promise.resolve(resolve({ data, error: null })) };
    for (const method of ["select", "eq", "is", "maybeSingle"]) q[method] = () => q;
    return q;
  });
}
it("retains canonical soft removal only for fresh authorized unsigned draft media, with readback", async () => {
  mockRemoval(); await removeDraftVehicleVisitMedia(entryId, id(10));
  expect(mocks.remove).toHaveBeenCalledExactlyOnceWith(entryId, id(10), id(40));
});
it.each(["signed", "role"])("blocks removal of %s before changing any attachment", async reason => {
  mockRemoval(reason === "signed" ? { signed: true } : { role: "supervisor" });
  await expect(removeDraftVehicleVisitMedia(entryId, id(10))).rejects.toThrow();
  expect(mocks.remove).not.toHaveBeenCalled();
});
it("does not report removal success when subsequent cloud read still contains the file", async () => {
  mockRemoval({ deleted: false });
  await expect(removeDraftVehicleVisitMedia(entryId, id(10))).rejects.toThrow("VISIT_ATTACHMENTS_READBACK_FAILED");
});
