import { supabase } from "@/integrations/supabase/client";
import { getCurrentTenantId } from "@/lib/cloud/createCloudStore";
import { readCloudSettingFresh } from "@/lib/cloudSettings";
import { sha256File, validateDocumentFile } from "@/lib/documentExtraction/fileSafety";
import { linkDocumentFile, registerDocumentFile } from "@/lib/documentExtraction/persistence";
import { DEFAULT_EXTRACTION_POLICY } from "@/lib/documentExtraction/types";
import { convertImageToWebp } from "@/lib/imageToWebp";
import { DEFAULT_PERM_ROWS, STORAGE_KEY, rowKey, type Cell, type RbacRole } from "@/lib/rbac";
import { isUuid } from "@/lib/uuid";

interface SupervisorVehiclePhotoProgress {
  fileIndex: number;
  fileName: string;
  totalFiles: number;
  completedFiles: number;
  phase: "preparing" | "uploading" | "verifying" | "confirmed" | "error";
}

const activeUploads = new Set<string>();
const bucket = "temo-documents";
const captureInputLimit = 32 * 1024 * 1024;
type Overrides = Record<string, Partial<Record<RbacRole, Cell>>>;
type Target = { tenantId: string; userId: string; role: RbacRole; vehicleId: string };

function allowedBySettings(role: RbacRole, overrides: Overrides) {
  if (role === "admin") return true;
  return ["Vehicles", "Insurance Inspection"].some(module => {
    const action = "Create/Edit";
    return (overrides[rowKey(module, action)]?.[role]
      ?? DEFAULT_PERM_ROWS.find(row => row.moduleEn === module && row.actionEn === action)?.perms[role]) === "Y";
  });
}

/** Direct camera uploads need only the exact visit and its persisted vehicle. */
async function readTarget(entryId: string): Promise<Target> {
  const auth = await supabase.auth.getUser();
  const userId = auth.data.user?.id;
  if (auth.error || !userId) throw new Error("SUPERVISOR_PHOTO_FORBIDDEN");
  const { data: profile, error: profileError } = await supabase.from("profiles")
    .select("user_id,tenant_id,role,account_status,disabled_at").eq("user_id", userId).maybeSingle();
  if (profileError) throw profileError;
  const role = profile?.role;
  if (!profile || profile.user_id !== userId || !isUuid(profile.tenant_id)
    || (role !== "admin" && role !== "manager" && role !== "supervisor")
    || profile.account_status !== "active" || profile.disabled_at != null) throw new Error("SUPERVISOR_PHOTO_FORBIDDEN");
  const tenantId = profile.tenant_id;
  if (await getCurrentTenantId() !== tenantId) throw new Error("SUPERVISOR_PHOTO_STALE");
  const [record, overrides] = await Promise.all([
    supabase.from("vehicle_entries")
      .select("id,tenant_id,vehicle_id,vehicle:vehicles!vehicle_entries_vehicle_id_fkey(id,tenant_id,deleted_at)")
      .eq("tenant_id", tenantId).eq("id", entryId).is("deleted_at", null).maybeSingle(),
    readCloudSettingFresh<Overrides>(STORAGE_KEY, {}, { requireConfirmed: true }),
  ]);
  if (record.error) throw record.error;
  const entry = record.data;
  if (!entry || entry.id !== entryId || entry.tenant_id !== tenantId || !isUuid(entry.vehicle_id)
    || !entry.vehicle || entry.vehicle.id !== entry.vehicle_id || entry.vehicle.tenant_id !== tenantId
    || entry.vehicle.deleted_at) throw new Error("SUPERVISOR_PHOTO_STALE");
  if (!allowedBySettings(role, overrides)) throw new Error("SUPERVISOR_PHOTO_FORBIDDEN");
  return { userId, tenantId, role, vehicleId: entry.vehicle_id };
}

async function preparePhoto(input: File) {
  if (!input.size || input.size > captureInputLimit) throw new Error("SUPERVISOR_PHOTO_INVALID");
  let file = input;
  if (/^image\/hei[cf](?:-sequence)?$/i.test(input.type) || /\.hei[cf]$/i.test(input.name)) {
    const cameraImage = input.type.startsWith("image/") ? input
      : new File([input], input.name, { type: /\.heif$/i.test(input.name) ? "image/heif" : "image/heic" });
    file = await convertImageToWebp(cameraImage, { forceWebp: true, maxDimension: 1800 });
  } else if (input.size > DEFAULT_EXTRACTION_POLICY.maxFileBytes) {
    file = await convertImageToWebp(input, { maxDimension: 1800, reencodeWebp: true });
  }
  const mimeType = await validateDocumentFile(file).catch(() => { throw new Error("SUPERVISOR_PHOTO_INVALID"); });
  if (mimeType === "application/pdf") throw new Error("SUPERVISOR_PHOTO_INVALID");
  return { file, mimeType, sha256: await sha256File(file) };
}

export async function saveSupervisorVehiclePhoto(input: {
  entryId: string;
  expectedVehicleId?: string;
  file: File;
  onProgress?: (progress: SupervisorVehiclePhotoProgress) => void;
}): Promise<{ id: string }> {
  const { entryId, expectedVehicleId } = input;
  if (!isUuid(entryId) || (expectedVehicleId !== undefined && !isUuid(expectedVehicleId))) throw new Error("SUPERVISOR_PHOTO_INVALID");
  if (activeUploads.has(entryId)) throw new Error("SUPERVISOR_PHOTO_BUSY");
  activeUploads.add(entryId);
  const progress = (phase: SupervisorVehiclePhotoProgress["phase"]) => input.onProgress?.({
    fileIndex: 0, totalFiles: 1, fileName: input.file.name, completedFiles: phase === "confirmed" ? 1 : 0, phase,
  });
  try {
    progress("preparing");
    const { file, mimeType, sha256 } = await preparePhoto(input.file);
    const target = await readTarget(entryId);
    if (expectedVehicleId && target.vehicleId !== expectedVehicleId) throw new Error("SUPERVISOR_PHOTO_STALE");
    const { tenantId } = target;
    progress("uploading");
    const registered = await registerDocumentFile({ tenantId, file, sha256, mimeType, scope: "operational" });
    if (!isUuid(registered.id)) throw new Error("SUPERVISOR_PHOTO_UNCONFIRMED");

    progress("verifying");
    const { data: row, error: rowError } = await supabase.from("document_files")
      .select("id,tenant_id,sha256,mime_type,byte_size,access_scope,storage_bucket,storage_path")
      .eq("tenant_id", tenantId).eq("id", registered.id).maybeSingle();
    if (rowError) throw rowError;
    if (!row || row.id !== registered.id || row.tenant_id !== tenantId || row.sha256 !== sha256
      || row.mime_type !== mimeType || Number(row.byte_size) !== file.size || row.access_scope !== "operational"
      || row.storage_bucket !== bucket || row.storage_path !== registered.storagePath
      || !row.storage_path.startsWith(`${tenantId}/operational/${sha256}.`)) throw new Error("SUPERVISOR_PHOTO_UNCONFIRMED");
    const stored = await supabase.storage.from(bucket).download(row.storage_path);
    if (stored.error) throw stored.error;
    if (!stored.data || await sha256File(new File([stored.data], file.name)) !== sha256) throw new Error("SUPERVISOR_PHOTO_UNCONFIRMED");

    const current = await readTarget(entryId);
    if (current.tenantId !== target.tenantId || current.userId !== target.userId || current.role !== target.role
      || current.vehicleId !== target.vehicleId) throw new Error("SUPERVISOR_PHOTO_STALE");
    // Use one canonical link and a content-addressed file. An interrupted
    // upload can be retried without overwriting files shared with other visits.
    await linkDocumentFile({ tenantId, fileId: row.id, entityType: "vehicle_entry", entityId: entryId });
    const { data: link, error: linkError } = await supabase.from("document_links")
      .select("file_id,tenant_id,entity_type,entity_id,removed_at")
      .eq("tenant_id", tenantId).eq("file_id", row.id).eq("entity_type", "vehicle_entry").eq("entity_id", entryId).maybeSingle();
    if (linkError) throw linkError;
    if (!link || link.file_id !== row.id || link.tenant_id !== tenantId || link.entity_type !== "vehicle_entry"
      || link.entity_id !== entryId || link.removed_at) throw new Error("SUPERVISOR_PHOTO_UNCONFIRMED");
    if (await getCurrentTenantId() !== tenantId) throw new Error("SUPERVISOR_PHOTO_STALE");
    progress("confirmed");
    return { id: row.id };
  } catch (error) {
    progress("error");
    throw error;
  } finally {
    activeUploads.delete(entryId);
  }
}

