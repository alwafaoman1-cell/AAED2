import { beforeEach, describe, expect, it, vi } from "vitest";
const api = vi.hoisted(() => ({ from: vi.fn(), upload: vi.fn(), download: vi.fn(), tenant: vi.fn(), auth: vi.fn(), review: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { from: api.from, auth: { getUser: api.auth }, storage: { from: () => ({ upload: api.upload, download: api.download }) } } }));
vi.mock("@/lib/cloud/createCloudStore", () => ({ getCurrentTenantId: api.tenant }));
vi.mock("@/lib/unifiedVehiclePortal", () => ({ buildUnifiedVehiclePortalUrl: vi.fn(), ensureVehicleCustomerPortal: vi.fn() }));
vi.mock("@/lib/pdfGenerator", () => ({ getTemplateSettings: vi.fn(() => ({})) }));
vi.mock("@/lib/vehicleReviewVisit", () => ({ getReviewVisitContext: api.review }));
import { uploadVehicleEntryFiles, type VehicleEntryUploadProgress } from "@/lib/vehicleEntryService";
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const tenant = id(1), entryId = id(2), vehicle = id(3), customer = id(4), actor = id(5), operationId = id(6), claim = id(7), order = id(8);
let entry: any, profile: any, sourceEntry: any, media: Map<string, any>, documents: Map<string, any>, objects: Map<string, Blob>;
let failFile: string | null, failMedia: boolean, hideMediaReadback: boolean, hideDocumentReadback: boolean, disableAfterUpload: boolean;
let nextId: number;
function query(table: string) {
  let write: any = null; const equals = new Map<string, unknown>();
  const q: any = { then: (resolve: (value: unknown) => unknown) => {
    let data: any = null, error: any = null;
    if (table === "vehicle_entries") data = equals.get("id") === sourceEntry?.id ? sourceEntry : entry;
    else if (table === "profiles") data = profile;
    else if (table === "vehicle_media") {
      const key = write?.storage_path || equals.get("storage_path");
      if (write) {
        if (failMedia) { failMedia = false; error = { message: "Media insert failed" }; }
        else { data = { ...write, id: media.get(key)?.id || id(nextId++) }; media.set(key, data); }
      } else data = hideMediaReadback ? null : media.get(String(key)) || null;
    } else if (table === "vehicle_entry_documents") {
      const key = write?.vehicle_media_id || equals.get("vehicle_media_id");
      if (write) { data = { ...write, id: id(nextId++) }; documents.set(key, data); }
      else data = hideDocumentReadback ? null : documents.get(String(key)) || null;
    }
    return Promise.resolve(resolve({ data: data ? structuredClone(data) : null, error }));
  } };
  q.eq = (key: string, value: unknown) => { equals.set(key, value); return q; };
  for (const name of ["select", "is", "single", "maybeSingle", "order", "limit"]) q[name] = () => q;
  q.insert = q.upsert = (value: any) => { write = value; return q; };
  return q;
}
const image = (body = "car photo", name = "vehicle.jpg") => new File([body], name, { type: "image/jpeg" });
const input = (files = [image()]) => ({ entryId, files, kind: "entry_photo" as const, uploadedBy: actor, operationId });
beforeEach(() => {
  vi.clearAllMocks(); nextId = 100; failFile = null; failMedia = false; hideMediaReadback = false; hideDocumentReadback = false; disableAfterUpload = false;
  media = new Map(); documents = new Map(); objects = new Map(); sourceEntry = null;
  entry = { id: entryId, tenant_id: tenant, vehicle_id: vehicle, customer_id: customer, insurance_claim_id: claim, work_order_id: order };
  profile = { user_id: actor, tenant_id: tenant, account_status: "active", disabled_at: null };
  api.from.mockImplementation(query); api.auth.mockResolvedValue({ data: { user: { id: actor } }, error: null }); api.tenant.mockResolvedValue(tenant); api.review.mockResolvedValue(null);
  api.upload.mockImplementation(async (path: string, file: File, options: any) => {
    expect(options.upsert).toBe(false);
    if (file.name === failFile) return { data: null, error: { message: "Network upload failure", statusCode: "500" } };
    if (objects.has(path)) return { data: null, error: { message: "The resource already exists", statusCode: "409" } };
    objects.set(path, new Blob([await file.arrayBuffer()], { type: file.type }));
    if (disableAfterUpload) profile.disabled_at = "2026-11-26T00:00:00Z";
    return { data: { path }, error: null };
  });
  api.download.mockImplementation(async (path: string) => ({ data: objects.get(path), error: null }));
});
describe("confirmed vehicle-entry upload with deterministic retry recovery", () => {
  it("reports per-file phases and confirms exact cloud rows before success", async () => {
    const progress: VehicleEntryUploadProgress[] = [];
    const saved = await uploadVehicleEntryFiles({ ...input([image(), image("rear", "rear.jpg")]), onProgress: event => {
      if (event.phase === "confirmed") expect(media.size).toBeGreaterThanOrEqual(event.completedFiles);
      progress.push(event);
    } });
    expect(saved).toHaveLength(2); expect(media.size).toBe(2); expect(objects.size).toBe(2);
    expect(progress.filter(event => event.phase === "confirmed").map(event => event.completedFiles)).toEqual([1, 2]);
    expect(saved[0]).toMatchObject({ tenant_id: tenant, vehicle_entry_id: entryId, vehicle_id: vehicle, claim_id: claim, work_order_id: order, public_url: null, stage: "vehicle_entry" });
  });
  it("retries a partial batch without reuploading or duplicating confirmed files", async () => {
    const files = [image(), image("rear", "rear.jpg")]; failFile = "rear.jpg";
    const events: VehicleEntryUploadProgress[] = [];
    await expect(uploadVehicleEntryFiles({ ...input(files), onProgress: event => events.push(event) })).rejects.toMatchObject({ message: "Network upload failure" });
    const original = [...media.values()][0]; expect(events.at(-1)).toMatchObject({ phase: "error", completedFiles: 1 });
    failFile = null; const saved = await uploadVehicleEntryFiles(input(files));
    expect(saved[0].id).toBe(original.id); expect(media.size).toBe(2); expect(objects.size).toBe(2); expect(api.upload).toHaveBeenCalledTimes(3);
  });
  it("recovers Storage success followed by metadata failure using byte verification", async () => {
    failMedia = true;
    await expect(uploadVehicleEntryFiles(input())).rejects.toMatchObject({ message: "Media insert failed" });
    expect(objects.size).toBe(1); expect(media.size).toBe(0);
    const saved = await uploadVehicleEntryFiles(input());
    expect(saved).toHaveLength(1); expect(objects.size).toBe(1); expect(api.download).toHaveBeenCalledOnce();
  });
  it("never overwrites an object whose bytes do not match the retry", async () => {
    failMedia = true; await expect(uploadVehicleEntryFiles(input())).rejects.toBeTruthy();
    const path = [...objects.keys()][0]; objects.set(path, new Blob(["different file"]));
    await expect(uploadVehicleEntryFiles(input())).rejects.toMatchObject({ statusCode: "409" }); expect(media.size).toBe(0);
  });
  it("does not trust INSERT RETURNING when a separate media read is absent", async () => {
    hideMediaReadback = true; const progress = vi.fn();
    await expect(uploadVehicleEntryFiles({ ...input(), onProgress: progress })).rejects.toThrow("VEHICLE_ENTRY_UPLOAD_NOT_CONFIRMED");
    expect(progress.mock.calls.some(([event]) => event.phase === "confirmed")).toBe(false);
    expect(progress.mock.calls.at(-1)?.[0]).toMatchObject({ phase: "error", completedFiles: 0 });
  });
  it("coalesces repeated copies within the same operation", async () => {
    const saved = await uploadVehicleEntryFiles(input([image(), image("car photo", "copy.jpg")]));
    expect(saved).toHaveLength(1); expect(api.upload).toHaveBeenCalledOnce(); expect(media.size).toBe(1);
  });
  it("detects operation reuse with changed captions rather than modifying prior media", async () => {
    await uploadVehicleEntryFiles({ ...input(), notes: "Original" });
    await expect(uploadVehicleEntryFiles({ ...input(), notes: "Changed" })).rejects.toThrow("VEHICLE_ENTRY_UPLOAD_RETRY_CONFLICT");
    expect([...media.values()][0].caption).toBe("Original"); expect(api.upload).toHaveBeenCalledOnce();
  });
  it("refuses a cross-tenant entry and stale actor before uploading", async () => {
    entry.tenant_id = id(99); await expect(uploadVehicleEntryFiles(input())).rejects.toBeTruthy(); expect(api.upload).not.toHaveBeenCalled();
    entry.tenant_id = tenant; profile.disabled_at = "2026-11-26"; await expect(uploadVehicleEntryFiles(input())).rejects.toThrow("VEHICLE_ENTRY_UPLOAD_STALE_SESSION"); expect(api.upload).not.toHaveBeenCalled();
  });
  it("does not signal confirmation after the actor is disabled during upload", async () => {
    disableAfterUpload = true; const progress = vi.fn();
    await expect(uploadVehicleEntryFiles({ ...input(), onProgress: progress })).rejects.toThrow("VEHICLE_ENTRY_UPLOAD_STALE_SESSION");
    expect(progress.mock.calls.some(([event]) => event.phase === "confirmed")).toBe(false);
  });
  it("links review photos to the original confirmed claim/order and keeps the review entry", async () => {
    sourceEntry = { ...entry, id: id(20) }; entry.insurance_claim_id = null; entry.work_order_id = null;
    entry.vehicle_condition = { review_return: { source_entry_id: sourceEntry.id, source_handover_id: id(21) } };
    api.review.mockResolvedValue({ source_entry_id: sourceEntry.id, source_handover_id: id(21), source_claim_id: claim, source_work_order_id: order });
    const saved = await uploadVehicleEntryFiles(input());
    expect(saved[0]).toMatchObject({ vehicle_entry_id: entryId, claim_id: claim, work_order_id: order });
    expect(entry.work_order_id).toBeNull();
  });
  it("rejects a review source with a different vehicle", async () => {
    sourceEntry = { ...entry, id: id(20), vehicle_id: id(99) }; entry.insurance_claim_id = null; entry.work_order_id = null;
    entry.vehicle_condition = { review_return: { source_entry_id: sourceEntry.id, source_handover_id: id(21) } };
    api.review.mockResolvedValue({ source_entry_id: sourceEntry.id, source_handover_id: id(21), source_claim_id: claim, source_work_order_id: order });
    await expect(uploadVehicleEntryFiles(input())).rejects.toThrow("VEHICLE_ENTRY_UPLOAD_REVIEW_LINK_CONFLICT"); expect(api.upload).not.toHaveBeenCalled();
  });
  it("keeps old callers compatible while confirming document row persistence", async () => {
    const { operationId: _unused, ...legacy } = input([new File(["pdf"], "report.pdf", { type: "application/pdf" })]);
    const saved = await uploadVehicleEntryFiles({ ...legacy, kind: "document" });
    expect(saved[0].media_type).toBe("document"); expect(documents.size).toBe(1);
  });
  it("requires document readback and retries metadata without duplicating the media", async () => {
    hideDocumentReadback = true;
    const args = { ...input([new File(["pdf"], "report.pdf", { type: "application/pdf" })]), kind: "document" as const };
    await expect(uploadVehicleEntryFiles(args)).rejects.toThrow("VEHICLE_ENTRY_UPLOAD_NOT_CONFIRMED");
    hideDocumentReadback = false; await uploadVehicleEntryFiles(args);
    expect(api.upload).toHaveBeenCalledOnce(); expect(media.size).toBe(1); expect(documents.size).toBe(1);
  });
});
