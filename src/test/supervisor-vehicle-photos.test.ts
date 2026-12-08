import { beforeEach, describe, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({
  user: vi.fn(), from: vi.fn(), download: vi.fn(), tenant: vi.fn(), settings: vi.fn(),
  register: vi.fn(), link: vi.fn(), convert: vi.fn(),
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { from: m.from, auth: { getUser: m.user }, storage: { from: () => ({ download: m.download }) } },
}));
vi.mock("@/lib/cloud/createCloudStore", () => ({ getCurrentTenantId: m.tenant }));
vi.mock("@/lib/cloudSettings", () => ({
  readCloudSettingFresh: m.settings, readCloudSetting: vi.fn().mockResolvedValue({}), subscribeCloudSetting: vi.fn(),
}));
vi.mock("@/lib/documentExtraction/persistence", () => ({ registerDocumentFile: m.register, linkDocumentFile: m.link }));
vi.mock("@/lib/imageToWebp", () => ({ convertImageToWebp: m.convert }));
import { saveSupervisorVehiclePhoto } from "@/lib/supervisorVehiclePhotos";
import { rowKey } from "@/lib/rbac";

const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const tenant = uid(1), actor = uid(2), entryId = uid(3), vehicleId = uid(4), documentId = uid(5);
const jpeg = new File([new Uint8Array([255,216,255,1,2])], "capture.jpg", { type: "image/jpeg" });
let profile: Record<string, unknown>;
let entry: { id: string; tenant_id: string; vehicle_id: string; status?: string; vehicle: { id: string; tenant_id: string; deleted_at: string | null } };
let document: Record<string, unknown> | null;
let link: Record<string, unknown> | null;

beforeEach(() => {
  vi.resetAllMocks();
  profile = { user_id: actor, tenant_id: tenant, role: "supervisor", account_status: "active", disabled_at: null };
  entry = { id: entryId, tenant_id: tenant, vehicle_id: vehicleId, vehicle: { id: vehicleId, tenant_id: tenant, deleted_at: null } };
  document = null;
  link = null;
  m.user.mockResolvedValue({ data: { user: { id: actor } }, error: null });
  m.tenant.mockResolvedValue(tenant);
  m.convert.mockImplementation(async file => file);
  m.settings.mockResolvedValue({});
  m.from.mockImplementation((table: string) => {
    const q = {
      select: () => q, eq: () => q, is: () => q,
      maybeSingle: async () => ({ error: null, data: table === "profiles" ? profile : table === "vehicle_entries" ? entry
        : table === "document_files" ? document : table === "document_links" ? link : null }),
    };
    return q;
  });
  m.register.mockImplementation(async ({ file, sha256 }: { file: File; sha256: string }) => {
    const storagePath = `${tenant}/operational/${sha256}.jpg`;
    document = { id: documentId, tenant_id: tenant, sha256, mime_type: file.type, byte_size: file.size,
      access_scope: "operational", storage_bucket: "temo-documents", storage_path: storagePath };
    return { id: documentId, storagePath };
  });
  m.download.mockResolvedValue({ data: jpeg, error: null });
  m.link.mockImplementation(async ({ fileId, entityType, entityId }: { fileId: string; entityType: string; entityId: string }) => {
    link = { tenant_id: tenant, file_id: fileId, entity_type: entityType, entity_id: entityId, removed_at: null };
  });
});

describe("direct supervisor vehicle-file camera storage", () => {
  it.each(["arrived", "in_progress", "delivered", "cancelled", "needs_review"])(
    "confirms private cloud bytes and the exact visit in %s without touching stages, intake or orders",
    async status => {
      entry.status = status;
      const progress = vi.fn();
      await expect(saveSupervisorVehiclePhoto({ entryId, expectedVehicleId: vehicleId, file: jpeg, onProgress: progress }))
        .resolves.toEqual({ id: documentId });
      expect(m.register).toHaveBeenCalledWith(expect.objectContaining({ scope: "operational", tenantId: tenant }));
      expect(m.link).toHaveBeenCalledExactlyOnceWith({ tenantId: tenant, fileId: documentId, entityType: "vehicle_entry", entityId: entryId });
      expect(new Set(m.from.mock.calls.map(([table]) => table))).toEqual(
        new Set(["profiles", "vehicle_entries", "document_files", "document_links"]),
      );
      expect(progress.mock.calls.map(([step]) => step.phase)).toEqual(["preparing", "uploading", "verifying", "confirmed"]);
    },
  );

  it("rejects missing authority, a denied role override, and a mismatched vehicle before any upload", async () => {
    profile.account_status = "disabled";
    await expect(saveSupervisorVehiclePhoto({ entryId, file: jpeg })).rejects.toThrow("SUPERVISOR_PHOTO_FORBIDDEN");
    profile.account_status = "active";
    m.settings.mockResolvedValue({ [rowKey("Vehicles", "Create/Edit")]: { supervisor: "N" },
      [rowKey("Insurance Inspection", "Create/Edit")]: { supervisor: "N" } });
    await expect(saveSupervisorVehiclePhoto({ entryId, file: jpeg })).rejects.toThrow("SUPERVISOR_PHOTO_FORBIDDEN");
    m.settings.mockResolvedValue({});
    await expect(saveSupervisorVehiclePhoto({ entryId, expectedVehicleId: uid(99), file: jpeg })).rejects.toThrow("SUPERVISOR_PHOTO_STALE");
    entry.vehicle.tenant_id = uid(98);
    await expect(saveSupervisorVehiclePhoto({ entryId, file: jpeg })).rejects.toThrow("SUPERVISOR_PHOTO_STALE");
    expect(m.register).not.toHaveBeenCalled();
  });

  it("rejects a PDF even if returned by a file picker and never uploads it", async () => {
    const pdf = new File(["%PDF-1.7"], "not-a-photo.pdf", { type: "application/pdf" });
    await expect(saveSupervisorVehiclePhoto({ entryId, file: pdf })).rejects.toThrow("SUPERVISOR_PHOTO_INVALID");
    expect(m.register).not.toHaveBeenCalled();
  });

  it("stores a decoded HEIC capture as a compatible image and reports an unsupported decoder", async () => {
    const heic = new File(["camera-encoded-bytes"], "capture.heic", { type: "image/heic" });
    m.convert.mockResolvedValueOnce(jpeg);
    await expect(saveSupervisorVehiclePhoto({ entryId, file: heic })).resolves.toEqual({ id: documentId });
    expect(m.convert).toHaveBeenCalledWith(heic, expect.objectContaining({ forceWebp: true }));
    expect(m.register).toHaveBeenCalledWith(expect.objectContaining({ file: jpeg, mimeType: "image/jpeg" }));
    await expect(saveSupervisorVehiclePhoto({ entryId, file: heic })).rejects.toThrow("SUPERVISOR_PHOTO_INVALID");
    expect(m.register).toHaveBeenCalledTimes(1);
  });
  it("does not link wrong storage bytes or an entry which changes before linking", async () => {
    m.download.mockResolvedValueOnce({ data: new Blob(["unmatched"]), error: null });
    await expect(saveSupervisorVehiclePhoto({ entryId, file: jpeg })).rejects.toThrow("SUPERVISOR_PHOTO_UNCONFIRMED");
    m.download.mockImplementationOnce(async () => {
      entry.vehicle_id = uid(98);
      return { data: jpeg, error: null };
    });
    await expect(saveSupervisorVehiclePhoto({ entryId, file: jpeg })).rejects.toThrow("SUPERVISOR_PHOTO_STALE");
    expect(m.link).not.toHaveBeenCalled();
  });

  it("returns an error unless the visit link reads back, and retries with the same file hash", async () => {
    m.link.mockResolvedValueOnce(undefined);
    await expect(saveSupervisorVehiclePhoto({ entryId, file: jpeg })).rejects.toThrow("SUPERVISOR_PHOTO_UNCONFIRMED");
    await expect(saveSupervisorVehiclePhoto({ entryId, file: jpeg })).resolves.toEqual({ id: documentId });
    expect(m.register.mock.calls[0][0].sha256).toBe(m.register.mock.calls[1][0].sha256);
  });
});

