import { supabase } from "@/integrations/supabase/client";
import { getCurrentTenantId } from "@/lib/cloud/createCloudStore";
import { getVehicleVisitDetail } from "@/lib/vehicleVisitLifecycle";
import { hasConfirmedVehicleEntryWorkOrderLink } from "@/lib/vehicleEntryWorkOrderLink";
import { mediaStorageKey, resolveVehicleMediaUrls } from "@/lib/vehicleMediaUrls";
import { isUuid } from "@/lib/uuid";
import { getVehicleEntry, softDeleteVehicleEntryMedia } from "@/lib/vehicleEntryService";

type Row = Record<string, any>;
export interface VehicleVisitAttachment {
  key: string;
  id: string;
  name: string;
  kind: "image" | "document";
  source: "media" | "document_engine" | "entry_document" | "order_photo";
  url?: string;
  mimeType?: string;
}
export interface VehicleVisitAttachmentsData {
  intake: VehicleVisitAttachment[];
  linked: VehicleVisitAttachment[];
  canRemoveIntakeMedia?: boolean;
}

/** Sign image references only for display; keep document file IDs as identity. */
async function resolveDocumentEngineImages(items: VehicleVisitAttachment[], tenantId: string): Promise<VehicleVisitAttachment[]> {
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

/** A read-only display projection. Shared claim files are labelled separately
 * and never copied into a signed intake or its archived PDF source. */
export function collectVisitAttachments(entry: Row, visit: { documents: Row[]; documentFiles: Row[] }, linkedMedia: Row[] = [], savedOrderPhotos: Row[] = []): VehicleVisitAttachmentsData {
  const intake = new Map<string, VehicleVisitAttachment>();
  const linked = new Map<string, VehicleVisitAttachment>();
  const mediaItem = (row: Row): VehicleVisitAttachment => ({ key: `media:${row.id}`, id: row.id,
    name: row.file_name || row.caption || row.id, kind: row.media_type === "image" || row.mime_type?.startsWith("image/") ? "image" : "document",
    source: "media", url: row.url || undefined, mimeType: row.mime_type || undefined });
  for (const row of entry.vehicle_media || []) if (row.id && !row.deleted_at) intake.set(`media:${row.id}`, mediaItem(row));
  for (const row of linkedMedia) if (row.id && !row.deleted_at && !intake.has(`media:${row.id}`)) {
    // Another intake on this claim remains shared material, even when the
    // vehicle and financial claim are the same (e.g. a return review).
    const target = row.vehicle_entry_id === entry.id ? intake : linked;
    target.set(`media:${row.id}`, mediaItem(row));
  }
  // Saved order photos are a display fallback if the separate media index
  // has not caught up. A file already indexed appears only once.
  const indexed = new Set([...(entry.vehicle_media || []), ...linkedMedia]
    .filter(row => row.storage_bucket && row.storage_path && !row.deleted_at)
    .map(row => mediaStorageKey(row.storage_bucket, row.storage_path)));
  for (const photo of savedOrderPhotos) {
    const key = mediaStorageKey("work-order-photos", photo.storage_path);
    if (indexed.has(key)) continue;
    linked.set(key, { key, id: key, name: photo.caption || String(photo.storage_path).split("/").at(-1) || key,
      kind: "image", source: "order_photo", url: photo.url || undefined });
  }
  for (const row of entry.vehicle_entry_documents || []) if (row.id && !row.deleted_at) {
    if (row.vehicle_media_id && (intake.has(`media:${row.vehicle_media_id}`) || linked.has(`media:${row.vehicle_media_id}`))) continue;
    intake.set(`entry_document:${row.id}`, { key: `entry_document:${row.id}`, id: row.id, name: row.file_name || row.id,
      kind: "document", source: "entry_document" });
  }
  const files = new Map(visit.documentFiles.map(row => [row.id, row]));
  const entryFiles = new Set(visit.documents.filter(row => row.entity_id === entry.id).map(row => row.file_id));
  for (const link of visit.documents) {
    if (!link.file_id) continue;
    const file = files.get(link.file_id);
    const item: VehicleVisitAttachment = { key: `document:${link.file_id}`, id: link.file_id,
      name: file?.original_file_name || link.file_id, kind: file?.mime_type?.startsWith("image/") ? "image" : "document",
      source: "document_engine", mimeType: file?.mime_type };
    (entryFiles.has(link.file_id) ? intake : linked).set(item.key, item);
  }
  return { intake: [...intake.values()], linked: [...linked.values()] };
}

export async function getVehicleVisitAttachments(entryId: string): Promise<VehicleVisitAttachmentsData> {
  if (!isUuid(entryId)) throw new Error("VISIT_ATTACHMENTS_ENTRY_REQUIRED");
  const tenantId = await getCurrentTenantId();
  if (!tenantId) throw new Error("TENANT_NOT_FOUND");
  const visit = await getVehicleVisitDetail(entryId);
  if (!visit || visit.entry.id !== entryId || visit.entry.tenant_id !== tenantId) throw new Error("VISIT_ATTACHMENTS_ENTRY_REQUIRED");
  const entry = visit.entry;
  const order = entry.work_order || entry.converted_work_order;
  const claim = entry.claim || entry.converted_claim;
  const safeOrder = hasConfirmedVehicleEntryWorkOrderLink(entry, order) ? order : null;
  const safeClaim = claim?.tenant_id === tenantId && claim.vehicle_id === entry.vehicle_id
    && !(entry.insurance_claim_id && entry.converted_claim_id && entry.insurance_claim_id !== entry.converted_claim_id) ? claim : null;
  const filter = [safeOrder?.id && `work_order_id.eq.${safeOrder.id}`, safeClaim?.id && `claim_id.eq.${safeClaim.id}`].filter(Boolean).join(",");
  const rows: Row[] = [];
  if (filter) for (let offset = 0; ; offset += 200) {
    const result = await supabase.from("vehicle_media" as any).select("*")
      .eq("tenant_id", tenantId).is("deleted_at", null).or(filter)
      .order("uploaded_at", { ascending: false }).order("id", { ascending: false }).range(offset, offset + 199);
    if (result.error) throw result.error;
    const page = (result.data || []) as Row[];
    if (page.some(row => row.tenant_id !== tenantId || row.vehicle_id && row.vehicle_id !== entry.vehicle_id)) throw new Error("VISIT_ATTACHMENTS_LINK_CONFLICT");
    rows.push(...page);
    if (page.length < 200) break;
  }
  let orderPhotos: Row[] = [];
  if (safeOrder) {
    const result = await supabase.from("job_orders").select("photos")
      .eq("tenant_id", tenantId).eq("id", safeOrder.id).eq("vehicle_id", entry.vehicle_id)
      .eq("vehicle_entry_id", entryId).is("deleted_at", null).maybeSingle();
    if (result.error) throw result.error;
    const photos = Array.isArray(result.data?.photos) ? result.data.photos as Row[] : [];
    const orderKeys = [safeOrder.id, safeOrder.order_number].filter(Boolean).map(id => String(id).replace(/[^a-zA-Z0-9_-]/g, "_"));
    orderPhotos = photos.filter(photo => typeof photo?.storagePath === "string"
      && orderKeys.some(key => photo.storagePath.startsWith(`${tenantId}/${key}/`))
      && !photo.storagePath.includes(".."))
      .map(photo => ({ storage_bucket: "work-order-photos", storage_path: photo.storagePath, caption: photo.caption }));
  }
  const [resolvedMedia, resolvedOrderPhotos] = await Promise.all([resolveVehicleMediaUrls(rows), resolveVehicleMediaUrls(orderPhotos)]);
  if (await getCurrentTenantId() !== tenantId) throw new Error("VISIT_ATTACHMENTS_STALE_SESSION");
  const groups = collectVisitAttachments(entry, visit, resolvedMedia, resolvedOrderPhotos);
  const resolved = await resolveDocumentEngineImages([...groups.intake, ...groups.linked], tenantId);
  return { intake: resolved.slice(0, groups.intake.length), linked: resolved.slice(groups.intake.length),
    canRemoveIntakeMedia: isUnsignedDraft(entry) };
}

function isUnsignedDraft(entry: Row) {
  return entry.status === "Draft" && !entry.issued_at && Array.isArray(entry.vehicle_entry_signatures)
    && entry.vehicle_entry_signatures.length === 0;
}

/** Preserve the existing soft-delete action for unsigned drafts only. Storage
 * objects and signed/final document sources are never removed by this view. */
export async function removeDraftVehicleVisitMedia(entryId: string, mediaId: string): Promise<void> {
  if (!isUuid(entryId) || !isUuid(mediaId)) throw new Error("VISIT_ATTACHMENTS_ENTRY_REQUIRED");
  const auth = await supabase.auth.getUser();
  if (auth.error || !auth.data.user) throw new Error("VISIT_ATTACHMENTS_FORBIDDEN");
  const profile = await supabase.from("profiles").select("user_id,tenant_id,role,account_status,disabled_at")
    .eq("user_id", auth.data.user.id).maybeSingle();
  if (profile.error) throw profile.error;
  const actor = profile.data;
  if (!actor || actor.user_id !== auth.data.user.id || actor.account_status !== "active" || actor.disabled_at != null
    || !["admin", "manager"].includes(actor.role) || !actor.tenant_id || await getCurrentTenantId() !== actor.tenant_id) throw new Error("VISIT_ATTACHMENTS_FORBIDDEN");
  const entry = await getVehicleEntry(entryId);
  if (!entry || entry.id !== entryId || entry.tenant_id !== actor.tenant_id || !isUnsignedDraft(entry)
    || !(entry.vehicle_media || []).some((row: Row) => row.id === mediaId && row.vehicle_entry_id === entryId && !row.deleted_at)) throw new Error("VISIT_ATTACHMENTS_READ_ONLY");
  await softDeleteVehicleEntryMedia(entryId, mediaId, actor.user_id);
  const [media, documents] = await Promise.all([
    supabase.from("vehicle_media" as any).select("id,vehicle_entry_id,deleted_at").eq("tenant_id", actor.tenant_id)
      .eq("vehicle_entry_id", entryId).eq("id", mediaId).maybeSingle(),
    supabase.from("vehicle_entry_documents" as any).select("id").eq("tenant_id", actor.tenant_id)
      .eq("vehicle_entry_id", entryId).eq("vehicle_media_id", mediaId).is("deleted_at", null),
  ]);
  if (media.error) throw media.error;
  if (documents.error) throw documents.error;
  const saved = media.data as Row | null;
  if (!saved || saved.id !== mediaId || saved.vehicle_entry_id !== entryId || !saved.deleted_at || documents.data?.length) throw new Error("VISIT_ATTACHMENTS_READBACK_FAILED");
}
