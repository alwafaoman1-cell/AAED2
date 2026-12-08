import { supabase } from "@/integrations/supabase/client";
import { getCurrentTenantId } from "@/lib/cloud/createCloudStore";
import { isUuid } from "@/lib/uuid";
import { resolveVehicleMediaUrls } from "@/lib/vehicleMediaUrls";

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

