import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ from: vi.fn(), tenant: vi.fn(), urls: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { from: mocks.from } }));
vi.mock("@/lib/cloud/createCloudStore", () => ({ getCurrentTenantId: mocks.tenant }));
vi.mock("@/lib/vehicleMediaUrls", () => ({ resolveVehicleMediaUrls: mocks.urls }));
import { listLinkedOperationalDocuments, listVehicleEntryOperationalPhotos, resolveDocumentEngineImages } from "@/lib/linkedOperationalDocuments";
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const tenant = id(1), sourceId = id(2), fileId = id(3);
let source: any, links: any[], files: any[], calls: any[], failure: string | null;
beforeEach(() => {
  vi.clearAllMocks(); calls = []; failure = null;
  source = { id: sourceId, tenant_id: tenant };
  links = [{ id: id(10), file_id: fileId, tenant_id: tenant, entity_type: "claim", entity_id: sourceId }];
  files = [{ id: fileId, tenant_id: tenant, original_file_name: "Operational-inspection.jpg", mime_type: "image/jpeg", access_scope: "operational", storage_bucket: "temo-documents", storage_path: `${tenant}/operational/hash.jpg` }];
  mocks.tenant.mockResolvedValue(tenant);
  mocks.urls.mockImplementation(async rows => rows.map((row: any) => ({ ...row, url: `https://example.invalid/${row.id}` })));
  mocks.from.mockImplementation(table => {
    calls.push([table, "from"]); const filters: any[] = []; let single = false;
    const q: any = { then(resolve: any) {
      let rows = table === "document_links" ? links : table === "document_files" ? files : [source];
      rows = rows.filter(row => filters.every(([column, value]: any) => Array.isArray(value) ? value.includes(row[column]) : row[column] === value));
      return Promise.resolve(resolve({ data: single ? rows[0] || null : rows, error: failure === table ? new Error("RLS_READ_FAILED") : null }));
    } };
    q.eq = q.in = (column: string, value: any) => { filters.push([column, value]); calls.push([table, column, value]); return q; };
    q.maybeSingle = () => { single = true; return q; };
    for (const method of ["select", "is", "range", "order"]) q[method] = () => q;
    return q;
  });
});
it("projects one canonical operational file through explicit claim links and never writes or mirrors intake media", async () => {
  links.push({ ...links[0], id: id(11) });
  files.push({ ...files[0], id: id(4), access_scope: "finance" });
  const result = await listLinkedOperationalDocuments("claim", sourceId);
  expect(result).toEqual([{ key: `document:${fileId}`, id: fileId, name: "Operational-inspection.jpg", source: "document_engine", kind: "image", mimeType: "image/jpeg", url: `https://example.invalid/${fileId}` }]);
  expect(calls).toContainEqual(["document_links", "entity_type", "claim"]);
  expect(calls.some(([table]) => table === "vehicle_media")).toBe(false);
  expect(mocks.urls).toHaveBeenCalledTimes(1);
});
it("uses only the explicit work-order entity links without resolving an inferred order", async () => {
  links[0].entity_type = "work_order";
  expect(await listLinkedOperationalDocuments("work_order", sourceId)).toHaveLength(1);
  expect(calls).toContainEqual(["job_orders", "from"]);
  expect(calls).toContainEqual(["document_links", "entity_type", "work_order"]);
  expect(calls.some(([table]) => table === "insurance_claims")).toBe(false);
});
it("returns no inferred data for a missing or local-only source", async () => {
  expect(await listLinkedOperationalDocuments("work_order", "WO-LOCAL")).toEqual([]);
  expect(mocks.from).not.toHaveBeenCalled();
  source = null;
  // Missing rows are returned by an empty tenant-scoped lookup.
  mocks.from.mockImplementation(() => { const q: any = { then: (resolve: any) => Promise.resolve(resolve({ data: null, error: null })) }; for (const key of ["select", "eq", "is", "maybeSingle"]) q[key] = () => q; return q; });
  expect(await listLinkedOperationalDocuments("work_order", sourceId)).toEqual([]);
});
it("surfaces denied reads rather than claiming that no linked files exist", async () => {
  failure = "document_links";
  await expect(listLinkedOperationalDocuments("claim", sourceId)).rejects.toThrow("RLS_READ_FAILED");
});
it("does not sign or return a file under a stale tenant session", async () => {
  mocks.tenant.mockResolvedValueOnce(tenant).mockResolvedValueOnce(id(99));
  await expect(listLinkedOperationalDocuments("claim", sourceId)).rejects.toThrow("OPERATIONAL_DOCUMENT_STALE_SESSION");
  expect(mocks.urls).not.toHaveBeenCalled();
});
it("signs duplicate document-engine images once while preserving non-image canonical IDs", async () => {
  const image: any = { key: `document:${fileId}`, id: fileId, name: "Photo.jpg", kind: "image", source: "document_engine" };
  const pdf: any = { key: "document:pdf", id: id(30), name: "Original.pdf", kind: "document", source: "document_engine" };
  const result = await resolveDocumentEngineImages([image, image, pdf], tenant);
  expect(result[0].url).toBe(result[1].url); expect(result[2]).toEqual(pdf);
  expect(mocks.urls.mock.calls[0][0]).toHaveLength(1);
});
it("projects cloud photos only from the requested vehicle visits without mirroring into stage media", async () => {
  const unrelated = id(99);
  links[0] = { ...links[0], entity_type: "vehicle_entry", linked_at: "2026-12-07T12:30:00Z", linked_by: id(6) };
  links.push({ ...links[0], id: id(11), entity_id: unrelated, file_id: id(4) });
  files.push({ ...files[0], id: id(4) });
  const result = await listVehicleEntryOperationalPhotos(tenant, [sourceId]);
  expect(result).toEqual([{ id: fileId, entryId: sourceId, name: "Operational-inspection.jpg", mimeType: "image/jpeg",
    linkedAt: links[0].linked_at, linkedBy: links[0].linked_by, url: `https://example.invalid/${fileId}` }]);
  expect(calls).toContainEqual(["document_links", "entity_id", [sourceId]]);
  expect(calls.some(([table]) => table === "vehicle_media")).toBe(false);
});
