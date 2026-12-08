import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ from: vi.fn(), tenant: vi.fn(), urls: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { from: mocks.from } }));
vi.mock("@/lib/cloud/createCloudStore", () => ({ getCurrentTenantId: mocks.tenant }));
vi.mock("@/lib/vehicleMediaUrls", () => ({ resolveVehicleMediaUrls: mocks.urls }));
import { listVehicleEntryOperationalPhotos } from "@/lib/linkedOperationalDocuments";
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
