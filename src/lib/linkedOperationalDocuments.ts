import { supabase } from "@/integrations/supabase/client";
import { getCurrentTenantId } from "@/lib/cloud/createCloudStore";
import { isUuid } from "@/lib/uuid";
import { resolveVehicleMediaUrls } from "@/lib/vehicleMediaUrls";
import type { VehicleVisitAttachment } from "@/lib/vehicleVisitAttachments";

type Row = Record<string, any>;
/** Sign image references only for display; keep document file IDs as identity. */
export async function resolveDocumentEngineImages(items: VehicleVisitAttachment[], tenantId: string): Promise<VehicleVisitAttachment[]> {
  const ids = [...new Set(items.filter(item => item.source === "document_engine" && item.kind === "image").map(item => item.id))];
  if (!ids.length) return items;
  const files: Row[] = [];
  for (let offset = 0; offset < ids.length; offset += 100) {
    const result = await supabase.from("document_files" as any).select("id,tenant_id,storage_bucket,storage_path")
      .eq("tenant_id", tenantId).in("id", ids.slice(offset, offset + 100));
    if (result.error) throw result.error;
    const rows = (result.data || []) as Row[];
    if (rows.some(row => row.tenant_id !== tenantId || !ids.includes(row.id))) throw new Error("OPERATIONAL_DOCUMENT_LINK_CONFLICT");
    files.push(...rows);
  }
  const urls = new Map((await resolveVehicleMediaUrls(files)).map(row => [row.id, row.url]));
  return items.map(item => item.source === "document_engine" && item.kind === "image" ? { ...item, url: urls.get(item.id) || undefined } : item);
}

/** Explicit entity links expose the same operational file, without mirroring
 * it into signed intake media, legacy photo arrays or financial attachments. */
export async function listLinkedOperationalDocuments(source: "claim" | "work_order", sourceId: string): Promise<VehicleVisitAttachment[]> {
  if (!isUuid(sourceId)) return [];
  const tenantId = await getCurrentTenantId();
  if (!tenantId) throw new Error("TENANT_NOT_FOUND");
  const entity = await supabase.from((source === "claim" ? "insurance_claims" : "job_orders") as any)
    .select("id,tenant_id").eq("tenant_id", tenantId).eq("id", sourceId).is("deleted_at", null).maybeSingle();
  if (entity.error) throw entity.error;
  if (!entity.data) return [];
  if ((entity.data as Row).id !== sourceId || (entity.data as Row).tenant_id !== tenantId) throw new Error("OPERATIONAL_DOCUMENT_LINK_CONFLICT");
  const ids = new Set<string>();
  for (let offset = 0; ; offset += 200) {
    const result = await supabase.from("document_links" as any).select("id,file_id,tenant_id,entity_type,entity_id")
      .eq("tenant_id", tenantId).eq("entity_type", source).eq("entity_id", sourceId).is("removed_at", null)
      .order("id").range(offset, offset + 199);
    if (result.error) throw result.error;
    const rows = (result.data || []) as Row[];
    if (rows.some(row => row.tenant_id !== tenantId || row.entity_id !== sourceId || row.entity_type !== source || !isUuid(row.file_id))) throw new Error("OPERATIONAL_DOCUMENT_LINK_CONFLICT");
    rows.forEach(row => ids.add(row.file_id));
    if (rows.length < 200) break;
  }
  const fileIds = [...ids], files: VehicleVisitAttachment[] = [];
  for (let offset = 0; offset < fileIds.length; offset += 100) {
    const result = await supabase.from("document_files" as any).select("id,tenant_id,original_file_name,mime_type,access_scope")
      .eq("tenant_id", tenantId).eq("access_scope", "operational").in("id", fileIds.slice(offset, offset + 100));
    if (result.error) throw result.error;
    for (const row of (result.data || []) as Row[]) {
      if (row.tenant_id !== tenantId || row.access_scope !== "operational" || !ids.has(row.id)) throw new Error("OPERATIONAL_DOCUMENT_LINK_CONFLICT");
      files.push({ key: `document:${row.id}`, id: row.id, name: row.original_file_name, source: "document_engine",
        kind: row.mime_type?.startsWith("image/") ? "image" : "document", mimeType: row.mime_type });
    }
  }
  if (await getCurrentTenantId() !== tenantId) throw new Error("OPERATIONAL_DOCUMENT_STALE_SESSION");
  return resolveDocumentEngineImages(files, tenantId);
}

export interface VehicleEntryOperationalPhoto {
  id: string;
  entryId: string;
  name: string;
  mimeType: string;
  linkedAt: string;
  linkedBy: string;
  url?: string;
}

/** Project one image per verified vehicle file across its exact visit links. */
export async function listVehicleEntryOperationalPhotos(
  tenantId: string,
  entryIds: readonly string[],
): Promise<VehicleEntryOperationalPhoto[]> {
  const entries = [...new Set(entryIds)];
  if (!entries.length) return [];
  if (!isUuid(tenantId) || entries.some(id => !isUuid(id))) throw new Error("OPERATIONAL_DOCUMENT_LINK_CONFLICT");
  if (await getCurrentTenantId() !== tenantId) throw new Error("OPERATIONAL_DOCUMENT_STALE_SESSION");
  const links = new Map<string, { entryId: string; linkedAt: string; linkedBy: string }>();
  for (let i = 0; i < entries.length; i += 100) {
    const batch = entries.slice(i, i + 100);
    for (let offset = 0; ; offset += 200) {
      const { data, error } = await supabase.from("document_links").select("id,file_id,tenant_id,entity_type,entity_id,linked_at,linked_by")
        .eq("tenant_id", tenantId).eq("entity_type", "vehicle_entry").in("entity_id", batch).is("removed_at", null)
        .order("linked_at", { ascending: false }).order("id").range(offset, offset + 199);
      if (error) throw error;
      for (const row of data || []) {
        if (row.tenant_id !== tenantId || row.entity_type !== "vehicle_entry"
          || !batch.includes(row.entity_id) || !isUuid(row.file_id)) throw new Error("OPERATIONAL_DOCUMENT_LINK_CONFLICT");
        const previous = links.get(row.file_id);
        if (!previous || row.linked_at > previous.linkedAt) links.set(row.file_id, {
          entryId: row.entity_id, linkedAt: row.linked_at, linkedBy: row.linked_by,
        });
      }
      if ((data?.length ?? 0) < 200) break;
    }
  }
  const photos: VehicleEntryOperationalPhoto[] = [];
  const fileIds = [...links.keys()];
  for (let i = 0; i < fileIds.length; i += 100) {
    const batch = fileIds.slice(i, i + 100);
    const { data, error } = await supabase.from("document_files")
      .select("id,tenant_id,original_file_name,mime_type,storage_bucket,storage_path,access_scope")
      .eq("tenant_id", tenantId).eq("access_scope", "operational")
      .in("mime_type", ["image/jpeg", "image/png", "image/webp"]).in("id", batch);
    if (error) throw error;
    const files = data || [];
    if (files.some(row => row.tenant_id !== tenantId || row.access_scope !== "operational"
      || !batch.includes(row.id) || row.storage_bucket !== "temo-documents"
      || !row.storage_path.startsWith(`${tenantId}/operational/`))) throw new Error("OPERATIONAL_DOCUMENT_LINK_CONFLICT");
    if (await getCurrentTenantId() !== tenantId) throw new Error("OPERATIONAL_DOCUMENT_STALE_SESSION");
    for (const file of await resolveVehicleMediaUrls(files)) {
      const link = links.get(file.id)!;
      photos.push({ id: file.id, name: file.original_file_name, mimeType: file.mime_type, ...link,
        url: file.url || undefined });
    }
  }
  if (await getCurrentTenantId() !== tenantId) throw new Error("OPERATIONAL_DOCUMENT_STALE_SESSION");
  return photos.sort((left, right) => right.linkedAt.localeCompare(left.linkedAt));
}

