import type { VehicleDeliveryReceiptData } from "@/lib/pdfGenerator";
import type { WorkOrder } from "@/lib/workOrdersStore";
import { supabase } from "@/integrations/supabase/client";
import { isUuid } from "@/lib/uuid";
import { getCurrentTenantId } from "@/lib/cloud/createCloudStore";
import { vehicleHandoverWriteError } from "@/lib/i18n/vehicleHandoverLinks";
import { getLinkedVehicleVisit } from "@/lib/vehicleVisitLifecycle";
import i18n from "@/i18n";
import { intakeReceiptError } from "@/lib/vehicleIntakeReceiptErrors";

export type VehicleHandoverRecipientType =
  | "customer"
  | "owner"
  | "representative"
  | "driver"
  | "tow_truck"
  | "insurance_representative";

export type VehicleHandoverStatus = "draft" | "finalized" | "cancelled";
export type VehicleHandoverSignatureMethod = "electronic" | "paper";

type HandoverSnapshotField = "workOrderNumber" | "customerName" | "customerPhone" | "customerIdNumber"
  | "vehicleType" | "model" | "year" | "plateNumber" | "vin" | "color" | "mileageOut" | "workSummary"
  | "partsReplaced" | "warrantyNotes";
type HandoverDocumentSnapshot = { version: 1 } & {
  [Field in HandoverSnapshotField]?: VehicleDeliveryReceiptData[Field] | null;
};

export interface VehicleDeliveryReceiptDraft {
  workflowRequirementOverrideId?: string | null;
  custodyReceiptId?: string | null;
  legacyReceiptReason?: string | null;
  recordId?: string | null;
  visitId?: string | null;
  requiresVisitLink?: boolean;
  linkTargetVisitId?: string | null;
  updatedAt?: string | null;
  reviewReturnId?: string | null;
  documentSnapshot?: HandoverDocumentSnapshot;
  receiptNumber?: string | null;
  status?: VehicleHandoverStatus | null;
  date?: string | null;
  deliveredAt?: string | null;
  receiverType?: VehicleHandoverRecipientType | null;
  receiverName?: string | null;
  receiverPhone?: string | null;
  receiverIdNumber?: string | null;
  receiverRelationship?: string | null;
  customerIdNumber?: string | null;
  mileageOut?: string | null;
  vehicleCondition?: string | null;
  workshopRepresentative?: string | null;
  workSummary?: string | null;
  partsReplaced?: string | null;
  warrantyNotes?: string | null;
  satisfactionNotes?: string | null;
  declarationAr?: string | null;
  declarationEn?: string | null;
  deliveryPhotoUrls?: string[] | null;
  signatureDataUrl?: string | null;
  signatureMethod?: VehicleHandoverSignatureMethod;
  paperSignatureConfirmed?: boolean;
  idPhotoDataUrl?: string | null;
  finalizedAt?: string | null;
  cancellationReason?: string | null;
}

const DELIVERY_RECEIPT_METADATA_KEY = "vehicle_delivery_receipt";

interface DeliveryReceiptWorkOrderRef {
  id: string;
  orderNumber?: string | null;
}

type DeliveryReceiptWorkOrderRow = {
  id: string;
  tenant_id: string;
  deleted_at: string | null;
  claim_id: string | null;
  vehicle_id: string;
  customer_id: string | null;
  vehicle_entry_id: string | null;
  visit_number: number | null;
  metadata: unknown;
};

export const DEFAULT_HANDOVER_DECLARATION_AR =
  "أقر أنا المستلم بأنني عاينت المركبة عند خروجها من الورشة واستلمتها بالحالة الموضحة، واستلمت المفاتيح والمستندات والمحتويات المبينة، وتم شرح الأعمال المنفذة وشروط الضمان لي.";

export const DEFAULT_HANDOVER_DECLARATION_EN =
  "I acknowledge that I inspected and received the vehicle from the workshop in the condition stated, together with the listed keys, documents and contents, and that the completed work and warranty terms were explained to me.";

function isMissingHandoverTable(error: unknown): boolean {
  const text = `${(error as any)?.code || ""} ${(error as any)?.message || ""} ${(error as any)?.details || ""}`.toLowerCase();
  return text.includes("vehicle_handover_records") && (
    text.includes("schema cache") || text.includes("could not find") || text.includes("does not exist") || text.includes("pgrst")
  );
}

function rowToDraft(row: any): VehicleDeliveryReceiptDraft {
  const snapshot = row.snapshot_json && typeof row.snapshot_json === "object" ? row.snapshot_json : {};
  return {
    workflowRequirementOverrideId: snapshot.workflowRequirementOverrideId || null,
    custodyReceiptId: snapshot.custodyReceiptId || null,
    legacyReceiptReason: snapshot.legacyReceiptReason || null,
    recordId: row.id,
    visitId: row.vehicle_entry_id ?? null,
    updatedAt: row.updated_at ?? null,
    reviewReturnId: row.review_return_id ?? null,
    documentSnapshot: row.status !== "draft" && snapshot.documentSnapshot?.version === 1
      ? snapshot.documentSnapshot as HandoverDocumentSnapshot
      : undefined,
    receiptNumber: row.receipt_number,
    status: row.status,
    date: getDeliveredDateInputValue(row.delivered_at),
    deliveredAt: row.delivered_at,
    receiverType: row.recipient_type,
    receiverName: row.recipient_name,
    receiverPhone: row.recipient_phone,
    receiverIdNumber: row.recipient_id_number,
    receiverRelationship: row.recipient_relationship,
    customerIdNumber: snapshot.customerIdNumber || null,
    mileageOut: row.mileage_out,
    vehicleCondition: row.vehicle_condition,
    workshopRepresentative: row.workshop_representative,
    workSummary: row.work_summary,
    partsReplaced: row.parts_replaced,
    warrantyNotes: row.warranty_notes,
    satisfactionNotes: row.satisfaction_notes,
    declarationAr: row.declaration_ar,
    declarationEn: row.declaration_en,
    deliveryPhotoUrls: Array.isArray(row.delivery_photo_paths) ? row.delivery_photo_paths : [],
    signatureDataUrl: row.signature_data_url,
    signatureMethod: snapshot.signatureMethod === "paper" ? "paper" : "electronic",
    paperSignatureConfirmed: snapshot.paperSignatureConfirmed === true,
    idPhotoDataUrl: row.receiver_id_photo_url,
    finalizedAt: row.finalized_at,
    cancellationReason: row.cancellation_reason,
  };
}

async function findDeliveryReceiptWorkOrder(ref: DeliveryReceiptWorkOrderRef) {
  const select = () => supabase
    .from("job_orders")
    .select("id, tenant_id, deleted_at, claim_id, vehicle_id, customer_id, vehicle_entry_id, visit_number, metadata")
    .limit(1);

  const requireActive = (row: DeliveryReceiptWorkOrderRow | null) => {
    if (row?.deleted_at) {
      throw new Error("أمر العمل محذوف في Supabase، ولا يمكن حفظ إقرار تسليم له. راجع سجل الحذف قبل أي استعادة مضبوطة.");
    }
    return row;
  };

  if (isUuid(ref.id)) {
    const byId = await select().eq("id", ref.id).maybeSingle();
    if (byId.error) throw byId.error;
    if (byId.data) return requireActive(byId.data as DeliveryReceiptWorkOrderRow);
  }

  const orderNumber = String(ref.orderNumber || ref.id || "").trim();
  if (!orderNumber) return null;
  const byNumber = await select().eq("order_number", orderNumber).maybeSingle();
  if (byNumber.error) throw byNumber.error;
  return requireActive(byNumber.data as DeliveryReceiptWorkOrderRow | null);
}

export async function loadVehicleDeliveryVisitId(ref: DeliveryReceiptWorkOrderRef): Promise<string | null> {
  return (await findDeliveryReceiptWorkOrder(ref))?.vehicle_entry_id || null;
}

interface DeliveryDraftQuery {
  eq(field: string, value: string): DeliveryDraftQuery;
  is(field: string, value: null): DeliveryDraftQuery;
  select(fields: string): DeliveryDraftQuery;
  limit(size: number): DeliveryDraftQuery;
  maybeSingle(): PromiseLike<{ data: Record<string, unknown> | null; error: unknown }>;
}

function scopeUnlinkedDeliveryDraft(query: DeliveryDraftQuery, order: DeliveryReceiptWorkOrderRow) {
  const draft = query.eq("tenant_id", order.tenant_id).eq("work_order_id", order.id)
    .eq("vehicle_id", order.vehicle_id).eq("status", "draft").is("review_return_id", null);
  const customer = order.customer_id ? draft.eq("customer_id", order.customer_id) : draft.is("customer_id", null);
  const claim = order.claim_id ? customer.eq("claim_id", order.claim_id) : customer.is("claim_id", null);
  return claim.is("vehicle_entry_id", null);
}

async function findUnlinkedDeliveryDraft(order: DeliveryReceiptWorkOrderRow, recordId?: string) {
  const select = supabase.from("vehicle_handover_records" as any).select("*") as unknown as DeliveryDraftQuery;
  const query = scopeUnlinkedDeliveryDraft(select, order);
  const found = await (recordId ? query.eq("id", recordId) : query.limit(1)).maybeSingle();
  if (found.error && !isMissingHandoverTable(found.error)) throw vehicleHandoverWriteError(found.error);
  return found.data;
}

async function confirmCanonicalDeliveryVisit(order: DeliveryReceiptWorkOrderRow) {
  if (!order.vehicle_entry_id || !isUuid(order.vehicle_entry_id)) return null;
  const linked = await getLinkedVehicleVisit("work_order", order.id);
  return linked?.entryId === order.vehicle_entry_id && !linked.reviewReason
    && linked.stage !== "needs_review" && linked.stage !== "cancelled" ? order.vehicle_entry_id : null;
}

function pendingVisitLinkError() {
  return vehicleHandoverWriteError({ message: "VEHICLE_HANDOVER_DRAFT_VISIT_LINK_REQUIRED" });
}

export async function loadVehicleDeliveryReceiptDraft(
  ref: DeliveryReceiptWorkOrderRef,
): Promise<VehicleDeliveryReceiptDraft | null> {
  const row = await findDeliveryReceiptWorkOrder(ref);
  if (!row) return null;
  const query = supabase
    .from("vehicle_handover_records" as any)
    .select("*")
    .eq("tenant_id", row.tenant_id)
    .eq("work_order_id", row.id)
    .is("review_return_id", null)
    .in("status", ["draft", "finalized"])
    .order("created_at", { ascending: false })
    .limit(1);
  const handover = await (row.vehicle_entry_id ? query.eq("vehicle_entry_id", row.vehicle_entry_id)
    : query.is("vehicle_entry_id", null)).maybeSingle();
  if (!handover.error && handover.data) return rowToDraft(handover.data);
  if (handover.error && !isMissingHandoverTable(handover.error)) throw vehicleHandoverWriteError(handover.error);
  if (!handover.error && row.vehicle_entry_id && isUuid(row.vehicle_entry_id)) {
    const legacy = await findUnlinkedDeliveryDraft(row);
    if (legacy) {
      const visitId = await confirmCanonicalDeliveryVisit(row);
      if (!visitId) throw vehicleHandoverWriteError({ message: "VEHICLE_HANDOVER_VISIT_CONFLICT" });
      return { ...rowToDraft(legacy), requiresVisitLink: true, linkTargetVisitId: visitId };
    }
  }

  // Compatibility read only: old deployments stored the draft in job_orders.metadata.
  const metadata = row.metadata && typeof row.metadata === "object" && !Array.isArray(row.metadata)
    ? row.metadata as Record<string, unknown>
    : {};
  const saved = metadata[DELIVERY_RECEIPT_METADATA_KEY];
  if (!saved || typeof saved !== "object" || Array.isArray(saved)) return null;
  return saved as VehicleDeliveryReceiptDraft;
}

export async function linkLegacyVehicleDeliveryReceiptDraft(
  ref: DeliveryReceiptWorkOrderRef,
  draft: VehicleDeliveryReceiptDraft,
): Promise<VehicleDeliveryReceiptDraft> {
  if (!draft.requiresVisitLink || !draft.recordId || !isUuid(draft.recordId)
    || draft.status !== "draft" || draft.visitId !== null || draft.reviewReturnId
    || !draft.linkTargetVisitId || !draft.updatedAt) throw pendingVisitLinkError();

  const order = await findDeliveryReceiptWorkOrder(ref);
  if (!order || order.vehicle_entry_id !== draft.linkTargetVisitId || !await confirmCanonicalDeliveryVisit(order)) {
    throw vehicleHandoverWriteError({ message: "VEHICLE_HANDOVER_VISIT_CONFLICT" });
  }

  const unconfirmed = { message: "VEHICLE_HANDOVER_DRAFT_VISIT_LINK_UNCONFIRMED" };
  const before = await findUnlinkedDeliveryDraft(order, draft.recordId);
  if (!before || before.updated_at !== draft.updatedAt) {
    throw vehicleHandoverWriteError(unconfirmed);
  }

  // The authenticated database trigger resolves and audits the canonical visit.
  // Passing a visit ID here would bypass its audit when the order is already linked.
  const update = supabase.from("vehicle_handover_records" as any)
    .update({ vehicle_entry_id: null }) as unknown as DeliveryDraftQuery;
  const linked = await scopeUnlinkedDeliveryDraft(update, order)
    .eq("id", draft.recordId).eq("updated_at", draft.updatedAt).select("*").maybeSingle();
  if (linked.error) throw vehicleHandoverWriteError(linked.error);

  const saved = linked.data;
  const changedFields = new Set(["vehicle_entry_id", "visit_number", "updated_at", "updated_by"]);
  if (!saved || saved.id !== draft.recordId || saved.vehicle_entry_id !== draft.linkTargetVisitId
    || Object.entries(before).some(([field, value]) => !changedFields.has(field)
      && JSON.stringify(saved[field]) !== JSON.stringify(value))) {
    throw vehicleHandoverWriteError(unconfirmed);
  }
  return rowToDraft(saved);
}

export async function listVehicleHandoverHistory(
  ref: DeliveryReceiptWorkOrderRef,
): Promise<VehicleDeliveryReceiptDraft[]> {
  const row = await findDeliveryReceiptWorkOrder(ref);
  if (!row) return [];
  const result = await supabase
    .from("vehicle_handover_records" as any)
    .select("*")
    .eq("tenant_id", row.tenant_id)
    .eq("work_order_id", row.id)
    .in("status", ["finalized", "cancelled"])
    .order("created_at", { ascending: false });
  if (result.error) {
    if (isMissingHandoverTable(result.error)) return [];
    throw result.error;
  }
  return ((result.data || []) as any[]).map(rowToDraft);
}

export async function saveVehicleDeliveryReceiptDraft(
  ref: DeliveryReceiptWorkOrderRef,
  draft: VehicleDeliveryReceiptDraft,
): Promise<VehicleDeliveryReceiptDraft> {
  if (draft.requiresVisitLink) throw pendingVisitLinkError();
  const row = await findDeliveryReceiptWorkOrder(ref);
  if (!row) throw new Error("أمر العمل غير موجود في Supabase");
  if (draft.reviewReturnId || (draft.visitId && draft.visitId !== row.vehicle_entry_id)) {
    throw vehicleHandoverWriteError({ message: "VEHICLE_HANDOVER_VISIT_CONFLICT" });
  }
  if (row.vehicle_entry_id && isUuid(row.vehicle_entry_id) && (!draft.recordId || draft.visitId !== row.vehicle_entry_id)
    && await findUnlinkedDeliveryDraft(row, draft.recordId || undefined)) {
    throw pendingVisitLinkError();
  }

  const { data: authData } = await supabase.auth.getUser();
  const deliveryDate = getDeliveredDateInputValue(draft.date);
  const deliveredAt = draft.deliveredAt || combineDeliveryDateTime(
    deliveryDate,
    deliveryDate === getDeliveredDateInputValue() ? getDeliveredTimeInputValue() : "",
  );
  if (!/T\d{2}:\d{2}/.test(deliveredAt) || !/(Z|[+-]\d{2}:\d{2})$/.test(deliveredAt)
    || Number.isNaN(new Date(deliveredAt).getTime())) {
    throw new Error(i18n.t("vehicleHandoverLinks.timeRequired"));
  }
  const payload = {
    tenant_id: row.tenant_id,
    work_order_id: row.id,
    claim_id: row.claim_id,
    vehicle_id: row.vehicle_id,
    customer_id: row.customer_id,
    vehicle_entry_id: row.vehicle_entry_id,
    visit_number: row.visit_number,
    delivered_at: deliveredAt,
    mileage_out: draft.mileageOut || null,
    vehicle_condition: draft.vehicleCondition || null,
    recipient_type: draft.receiverType || "customer",
    recipient_name: draft.receiverName?.trim() || "",
    recipient_phone: draft.receiverPhone?.trim() || null,
    recipient_id_number: draft.receiverIdNumber?.trim() || null,
    recipient_relationship: draft.receiverRelationship?.trim() || null,
    workshop_representative: draft.workshopRepresentative?.trim() || null,
    work_summary: draft.workSummary || null,
    parts_replaced: draft.partsReplaced || null,
    warranty_notes: draft.warrantyNotes || null,
    satisfaction_notes: draft.satisfactionNotes || null,
    declaration_ar: draft.declarationAr || DEFAULT_HANDOVER_DECLARATION_AR,
    declaration_en: draft.declarationEn || DEFAULT_HANDOVER_DECLARATION_EN,
    delivery_photo_paths: draft.deliveryPhotoUrls || [],
    signature_data_url: draft.signatureMethod === "paper" ? null : draft.signatureDataUrl || null,
    receiver_id_photo_url: draft.idPhotoDataUrl || null,
    snapshot_json: draft as any,
    updated_by: authData.user?.id || null,
  };

  const draftQuery = draft.recordId ? null : supabase
    .from("vehicle_handover_records" as any)
    .select("id")
    .eq("tenant_id", row.tenant_id)
    .eq("work_order_id", row.id)
    .is("review_return_id", null)
    .eq("status", "draft")
    .limit(1);
  const existingDraftRow = draftQuery ? await (row.vehicle_entry_id
    ? draftQuery.eq("vehicle_entry_id", row.vehicle_entry_id)
    : draftQuery.is("vehicle_entry_id", null)).maybeSingle() : null;
  if (existingDraftRow?.error && !isMissingHandoverTable(existingDraftRow.error)) {
    throw vehicleHandoverWriteError(existingDraftRow.error);
  }
  const existingId = draft.recordId || (existingDraftRow?.data as any)?.id;

  const update = existingId ? supabase.from("vehicle_handover_records" as any).update(payload)
    .eq("id", existingId).eq("tenant_id", row.tenant_id).eq("work_order_id", row.id)
    .is("review_return_id", null).eq("status", "draft") : null;
  const handover = update
    ? await (row.vehicle_entry_id ? update.eq("vehicle_entry_id", row.vehicle_entry_id)
      : update.is("vehicle_entry_id", null)).select("*").single()
    : await supabase.from("vehicle_handover_records" as any).insert({ ...payload, created_by: authData.user?.id || null }).select("*").single();
  if (!handover.error && handover.data) return rowToDraft(handover.data);
  if (!handover.error) throw vehicleHandoverWriteError({ message: "VEHICLE_HANDOVER_SAVE_UNCONFIRMED" });
  if (!isMissingHandoverTable(handover.error)) throw vehicleHandoverWriteError(handover.error);

  // Compatibility fallback until the SSOT migration reaches the target environment.
  const metadata = row.metadata && typeof row.metadata === "object" && !Array.isArray(row.metadata)
    ? row.metadata as Record<string, unknown>
    : {};
  const saved = {
    ...draft,
    savedAt: new Date().toISOString(),
    savedBy: authData.user?.id || null,
  };
  const { data: verified, error } = await supabase
    .from("job_orders")
    .update({
      metadata: {
        ...metadata,
        [DELIVERY_RECEIPT_METADATA_KEY]: saved,
      } as never,
      updated_at: new Date().toISOString(),
    })
    .eq("id", row.id)
    .eq("tenant_id", row.tenant_id)
    .select("id")
    .maybeSingle();
  if (error) throw error;
  if (verified?.id !== row.id) throw vehicleHandoverWriteError({ message: "VEHICLE_HANDOVER_SAVE_UNCONFIRMED" });
  return saved;
}

export async function finalizeVehicleDeliveryReceipt(
  ref: DeliveryReceiptWorkOrderRef,
  draft: VehicleDeliveryReceiptDraft,
): Promise<VehicleDeliveryReceiptDraft> {
  const saved = await saveVehicleDeliveryReceiptDraft(ref, draft);
  if (!saved.recordId) {
    throw new Error("يلزم تطبيق ترحيل سجل خروج وتسليم المركبة قبل اعتماد التسليم النهائي");
  }
  const { data, error } = await supabase.rpc("finalize_vehicle_handover" as any, { p_record_id: saved.recordId } as any);
  if (error) throw String(error.message).includes("CUSTODY_") ? intakeReceiptError(error) : vehicleHandoverWriteError(error);
  const finalized = data as any;
  if (finalized?.id !== saved.recordId || finalized.status !== "finalized") {
    throw vehicleHandoverWriteError({ message: "VEHICLE_HANDOVER_FINALIZATION_UNCONFIRMED" });
  }
  return rowToDraft(data);
}

export async function cancelLatestFinalizedVehicleHandover(params: {
  workOrderId?: string | null;
  claimId?: string | null;
  visitId?: string | null;
  recordId?: string | null;
  reason: string;
}): Promise<VehicleDeliveryReceiptDraft | null> {
  const tenantId = await getCurrentTenantId();
  if (!tenantId) throw new Error("تعذر تحديد الورشة الحالية");
  let query = supabase
    .from("vehicle_handover_records" as any)
    .select("*")
    .eq("tenant_id", tenantId)
    .eq("status", "finalized")
    .is("review_return_id", null)
    .order("finalized_at", { ascending: false })
    .limit(2);
  if (!params.workOrderId && !params.claimId && !params.recordId) return null;
  if (params.workOrderId) query = query.eq("work_order_id", params.workOrderId);
  if (params.claimId) query = query.eq("claim_id", params.claimId);
  if (params.visitId) query = query.eq("vehicle_entry_id", params.visitId);
  if (params.recordId) query = query.eq("id", params.recordId);
  const found = await query;
  if (found.error) {
    if (isMissingHandoverTable(found.error)) return null;
    throw found.error;
  }
  if ((found.data?.length || 0) > 1) {
    throw vehicleHandoverWriteError({ message: "VEHICLE_HANDOVER_VISIT_AMBIGUOUS" });
  }
  if (!found.data?.length) {
    if (params.recordId || params.visitId) throw vehicleHandoverWriteError({ message: "VEHICLE_HANDOVER_VISIT_REQUIRED" });
    return null;
  }
  const selectedId = (found.data[0] as any).id;
  const { data, error } = await supabase.rpc("cancel_vehicle_handover" as any, {
    p_record_id: selectedId,
    p_reason: params.reason,
  } as any);
  if (error) throw vehicleHandoverWriteError(error);
  const cancelled = data as any;
  if (cancelled?.id !== selectedId || cancelled.status !== "cancelled") {
    throw vehicleHandoverWriteError({ message: "VEHICLE_HANDOVER_CANCELLATION_UNCONFIRMED" });
  }
  return rowToDraft(data);
}

export function formatDeliveryReceiptNumber(orderDisplay?: string): string {
  const source = String(orderDisplay || "").trim();
  const woMatch = source.match(/(?:WO|W)-\d{2,4}-(\d{1,6})$/i);
  const trailingMatch = source.match(/(?:^|[-/])(\d{1,6})$/);
  const raw = woMatch?.[1] || trailingMatch?.[1] || "";
  const sequence = raw ? Number(raw) : 1;
  return `DR-${String(Number.isFinite(sequence) && sequence > 0 ? sequence : 1).padStart(5, "0")}`;
}

export function getDefaultDeliveryWarrantyNotes(language = i18n.language): string {
  if (language?.startsWith("en")) return "Warranty applies to the completed work for 7 days or 500 km and excludes unrelated faults.";
  return "ضمان لمدة 7 أيام أو 500 كم على الأعمال المنفذة فقط — لا يشمل الأعطال غير المرتبطة بالإصلاح.";
}

export function getDeliveredDateInputValue(value?: string | null): string {
  if (value && /^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const parsed = value ? new Date(value) : new Date();
  if (Number.isNaN(parsed.getTime())) return String(value).slice(0, 10);
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Muscat", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(parsed);
  const part = (type: string) => parts.find(item => item.type === type)?.value;
  return `${part("year")}-${part("month")}-${part("day")}`;
}

export function getDeliveredTimeInputValue(value?: string | null): string {
  if (value && /^\d{4}-\d{2}-\d{2}$/.test(value) && value !== getDeliveredDateInputValue()) return "";
  const parsed = value && value.includes("T") ? new Date(value) : new Date();
  if (Number.isNaN(parsed.getTime())) return "";
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Muscat", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  }).format(parsed);
}

export function combineDeliveryDateTime(date: string, time: string): string {
  const value = `${date}T${time}+04:00`;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/.test(time)
    || Number.isNaN(new Date(value).getTime()) || getDeliveredDateInputValue(value) !== date) {
    throw new Error(i18n.t("vehicleHandoverLinks.timeRequired"));
  }
  return value;
}

export function buildDeliveryReceiptData(order: WorkOrder, draft: VehicleDeliveryReceiptDraft = {}): VehicleDeliveryReceiptData {
  const snapshot = draft.status === "finalized" || draft.status === "cancelled" ? draft.documentSnapshot : undefined;
  const orderDisplay = snapshot ? snapshot.workOrderNumber || "—" : order.displayNumber || order.id;
  return {
    receiptNumber: draft.receiptNumber || formatDeliveryReceiptNumber(orderDisplay),
    date: getDeliveredDateInputValue(draft.deliveredAt || draft.date),
    time: draft.deliveredAt ? getDeliveredTimeInputValue(draft.deliveredAt) : undefined,
    workOrderNumber: orderDisplay,
    customerName: (snapshot ? snapshot.customerName : order.customer) || "—",
    customerPhone: (snapshot ? snapshot.customerPhone : order.phone) || undefined,
    customerIdNumber: (snapshot ? snapshot.customerIdNumber : draft.customerIdNumber) || undefined,
    recipientType: draft.receiverType || "customer",
    receiverName: draft.receiverName === undefined ? undefined : draft.receiverName ?? "",
    workflowRequirementOverrideId: draft.workflowRequirementOverrideId || undefined,
    receiverPhone: draft.receiverPhone || undefined,
    receiverIdNumber: draft.receiverIdNumber || undefined,
    receiverRelationship: draft.receiverRelationship || undefined,
    vehicleType: (snapshot ? snapshot.vehicleType : order.vehicleType) || "—",
    model: (snapshot ? snapshot.model : order.model) || undefined,
    year: (snapshot ? snapshot.year : order.year) || undefined,
    plateNumber: (snapshot ? snapshot.plateNumber : order.plate) || "—",
    vin: (snapshot ? snapshot.vin : order.vin) || undefined,
    color: (snapshot ? snapshot.color : order.color) || undefined,
    mileageOut: (snapshot ? snapshot.mileageOut : draft.mileageOut || order.mileage) || undefined,
    vehicleCondition: draft.vehicleCondition || undefined,
    workshopRepresentative: draft.workshopRepresentative || undefined,
    workSummary: (snapshot ? snapshot.workSummary : draft.workSummary || order.diagnosis || order.description) || undefined,
    partsReplaced: (snapshot ? snapshot.partsReplaced : draft.partsReplaced || buildPartsReplacedText(order)) || undefined,
    warrantyNotes: (snapshot ? snapshot.warrantyNotes : draft.warrantyNotes || getDefaultDeliveryWarrantyNotes()) || undefined,
    satisfactionNotes: draft.satisfactionNotes || undefined,
    declarationAr: draft.declarationAr || DEFAULT_HANDOVER_DECLARATION_AR,
    declarationEn: draft.declarationEn || DEFAULT_HANDOVER_DECLARATION_EN,
    deliveryPhotoUrls: draft.deliveryPhotoUrls || undefined,
    signatureDataUrl: draft.signatureDataUrl || undefined,
    signatureMethod: draft.signatureMethod || "electronic",
    paperSignatureConfirmed: draft.paperSignatureConfirmed === true,
    idPhotoDataUrl: draft.idPhotoDataUrl || undefined,
  };
}

export function buildPartsReplacedText(order: WorkOrder): string | undefined {
  const lines = (order.partsNeeded || [])
    .filter((part) => part.fulfilled !== false)
    .map((part) => `• ${part.name}${part.quantity > 1 ? ` ×${part.quantity}` : ""}`);
  return lines.length ? lines.join("\n") : undefined;
}
