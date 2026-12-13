import { needsRunningStatusBeforeIssue, vehicleRunningStatusLabel, type VehicleRunningStatus } from "@/lib/vehicleRunningStatus";
import { supabase } from "@/integrations/supabase/client";
import { buildUnifiedVehiclePortalUrl, ensureVehicleCustomerPortal } from "@/lib/unifiedVehiclePortal";
import i18n from "@/i18n";
import { findPrimaryClaimWorkOrder } from "@/lib/claimWorkOrderGuard";
import { getCurrentTenantId } from "@/lib/cloud/createCloudStore";
import { normalizeVehiclePlate, normalizeVin } from "@/lib/vehicleIdentity";
import { assertVehicleEntryWorkOrderLink } from "@/lib/vehicleEntryWorkOrderLink";
import { emptyVehicleTechnicalDeclaration, validateTechnicalDeclarationForm, type VehicleTechnicalDeclarationForm, type VehicleTechnicalDeclarationRecord } from "@/lib/vehicleTechnicalDeclaration";
import { buildVehicleEntryTechnicalDeclarationSummaryHtml } from "@/lib/vehicleEntryTechnicalDeclarationSummary";
import "@/lib/i18n/vehicleIntakeWizard";
import "@/lib/i18n/vehicleEntryLinks";
import { extractPlateDigits, extractPlateLetters, formatPlate } from "@/lib/plateUtils";
import { isValidE164, toE164 } from "@/lib/phoneUtils";
import { assertVehicleEntryClaimLink } from "@/lib/vehicleEntryClaimLink";
import { resolveVehicleMediaUrls } from "@/lib/vehicleMediaUrls";
import { getTemplateSettings } from "@/lib/pdfGenerator";
import JsBarcode from "jsbarcode";
import {workshopDateTime} from "@/lib/workshopDateTime";
import { confirmedWorkshopArrival, vehicleEntryArrivalTime } from "@/lib/vehicleEntryArrival";
import { buildVehiclePreliminaryInspectionHtml } from "@/lib/vehiclePreliminaryInspectionReport";
import {pdfControlledLabel} from "@/lib/pdfDisplayLabels";
import { intakeReceiptError } from "@/lib/vehicleIntakeReceiptErrors";
import { resolveVehicleIntakePresentation } from "@/lib/vehicleIntakePresentation";
import { readWorkflowRequirementPolicy } from "@/lib/workflowRequirements";
import { isUuid } from "@/lib/uuid";
import { needsPhysicalIntakeCompletion, type VehicleIntakeProgress } from "@/lib/vehicleVisitIntake";

type VehicleEntryMediaKind = "entry_photo" | "damage_photo" | "document";
type VehicleEntrySignatureRole = "delivered_by" | "receiver" | "override";

export type VehicleEntryStatus =
  | "Draft"
  | "Received"
  | "Issued"
  | "Converted to Claim"
  | "Converted to Work Order"
  | "Cancelled";

export const VEHICLE_ENTRY_STATUSES: VehicleEntryStatus[] = [
  "Draft",
  "Received",
  "Issued",
  "Converted to Claim",
  "Converted to Work Order",
  "Cancelled",
];

export function vehicleEntryStatusKey(status: string): string | null {
  const keys: Record<VehicleEntryStatus, string> = {
    Draft: "draft",
    Received: "received",
    Issued: "issued",
    "Converted to Claim": "convertedToClaim",
    "Converted to Work Order": "convertedToWorkOrder",
    Cancelled: "cancelled",
  };
  return Object.prototype.hasOwnProperty.call(keys, status) ? keys[status as VehicleEntryStatus] : null;
}

export interface VehicleEntryFormState {
  id?: string;
  entry_number?: string;
  updated_at_before_edit?: string | null;
  intake_revision?: number;
  technical_declaration?: { form: VehicleTechnicalDeclarationForm; revision: number | null };
  status: VehicleEntryStatus;
  customer_id?: string | null;
  // Form-only baseline: never persisted in the entry snapshot. It prevents an
  // unrelated entry edit from overwriting a customer's newer phone number.
  customer_phone_before_edit?: string | null;
  vehicle_id?: string | null;
  insurance_company_id?: string | null;
  insurance_claim_id?: string | null;
  work_order_id?: string | null;
  arrival_date: string;
  arrival_time: string;
  vehicle_location: string;
  // Form-only optimistic guard: a signed release must not be undone by a stale edit tab.
  vehicle_location_before_edit?: string | null;
  vehicle_location_bay: string;
  arrival_method: string;
  received_by_name: string;
  declaration_ar: string;
  declaration_en: string;
  customer: {
    name: string;
    customer_code?: string;
    phone: string;
    alternate_phone: string;
    email: string;
    address: string;
    id_number: string;
    customer_type: "individual" | "company";
    notes: string;
  };
  vehicle: {
    plate_number: string;
    plate_letters: string;
    plate_country: string;
    make: string;
    model: string;
    year: string;
    color: string;
    vin: string;
    highlight_color: string;
    mileage: string;
    fuel_type: string;
    engine_number: string;
    transmission: string;
    current_owner_name: string;
  };
  insurance: {
    is_insurance_related: boolean;
    company_name: string;
    employee_id: string;
    employee_name: string;
    claim_number: string;
    policy_number: string;
    police_report_number: string;
    lpo_number: string;
    surveyor_name: string;
    surveyor_phone: string;
    claim_type: string;
    notes: string;
  };
  delivered_by: {
    full_name: string;
    delivery_type?: VehicleEntryDeliveryType;
    phone: string;
    id_number: string;
    relation: string;
    towing_company: string;
    towing_plate: string;
    towing_country: string;
    notes: string;
  };
  condition: VehicleIntakeProgress & {
    running_status?: VehicleRunningStatus;
    new_damage?: boolean | null;
    new_damage_notes?: string;
    arrival_time_precision?: "date_only" | "minute";
    visit_purpose?: VehicleEntryVisitPurpose;
    flags: string[];
    condition_description: string;
    incident_description: string;
    visible_damage: string;
    previous_damage: string;
    mechanical_notes: string;
    electrical_notes: string;
    additional_notes: string;
  };
  contents: {
    keys_count: string;
    registration_card: boolean;
    front_plate: boolean;
    rear_plate: boolean;
    spare_tire: boolean;
    tools_jack: boolean;
    fire_extinguisher: boolean;
    warning_triangle: boolean;
    personal_items: boolean;
    spare_parts_inside: boolean;
    fuel_level: string;
    notes: string;
  };
  damage_marks: VehicleEntryDamageMark[];
}

export interface VehicleEntryDamageMark {
  id?: string;
  mark_number: number;
  damage_type: string;
  vehicle_part: string;
  description: string;
  related_to_incident: boolean;
  expected_action: string;
  notes: string;
  x?: number | null;
  y?: number | null;
  color?: string | null;
}

export interface VehicleEntryListFilters {
  status?: string;
  from?: string;
  to?: string;
}

export type VehicleEntryVisitPurpose = "workshop" | "inspection";
export type VehicleEntryPresence = "in_workshop" | "with_customer" | "needs_review";

export function getVehicleVisitBillingKind(entry: any): "insurance" | "cash" {
  const snapshot = entry?.insurance_snapshot || {};
  const order = entry?.work_order || entry?.converted_work_order;
  return entry?.insurance_claim_id || entry?.converted_claim_id || entry?.insurance_company_id || snapshot.is_insurance_related === true
    || String(snapshot.claim_number || "").trim() || String(snapshot.company_name || "").trim()
    || order?.work_order_type === "insurance"
    ? "insurance" : "cash";
}

export function getVehicleEntryVisitPurpose(row: any): VehicleEntryVisitPurpose | null {
  const value = row?.vehicle_condition?.visit_purpose;
  return value === "workshop" || value === "inspection" ? value : null;
}

/** A paper status is not proof of physical custody. Never silently place conflicting records in either tab. */
export function getVehicleEntryPresence(row: any): VehicleEntryPresence {
  const entryLocation = cleanText(row?.vehicle_location);
  if ((row?.work_order_id && row?.converted_work_order_id && row.work_order_id !== row.converted_work_order_id) ||
      (row?.insurance_claim_id && row?.converted_claim_id && row.insurance_claim_id !== row.converted_claim_id)) {
    return "needs_review";
  }
  const order = row?.work_order || row?.converted_work_order;
  const claim = row?.claim || row?.converted_claim;
  if (((row?.work_order_id || row?.converted_work_order_id) && !order) ||
      ((row?.insurance_claim_id || row?.converted_claim_id) && !claim)) return "needs_review";
  const orderPresence = order?.vehicle_presence_status;
  const claimPresence = claim?.vehicle_presence_status;
  // Oman uses UTC+04:00. Compare actual instants so a past handover on the
  // same date (or a UTC timestamp on the previous date) cannot close a new visit.
  const arrivalDate = String(row?.arrival_date || "").slice(0, 10);
  const arrivalTime = String(row?.arrival_time || "00:00").slice(0, 5);
  const arrivalInstant = Date.parse(`${arrivalDate}T${arrivalTime}:00+04:00`);
  const deliveredSinceArrival = [order?.vehicle_delivered_at, claim?.vehicle_delivered_at, claim?.delivered_at]
    .filter(Boolean)
    .some((date) => {
      const deliveredInstant = Date.parse(String(date));
      return Number.isFinite(deliveredInstant) && (!Number.isFinite(arrivalInstant) || deliveredInstant >= arrivalInstant);
    });
  const linkedInside = orderPresence === "in_workshop" || claimPresence === "in_workshop";
  const linkedOutside = orderPresence === "with_customer" || claimPresence === "with_customer";

  if (linkedInside && (linkedOutside || deliveredSinceArrival || entryLocation === "مع العميل")) return "needs_review";
  if (deliveredSinceArrival || entryLocation === "مع العميل") return "with_customer";
  if (entryLocation === "داخل الورشة" && !linkedOutside) return "in_workshop";
  return "needs_review";
}

export function vehicleEntryMatchesSearch(row: any, search: string): boolean {
  const q = cleanText(search).toLowerCase();
  if (!q) return true;
  const vehicle = row?.vehicle || row?.vehicle_snapshot || {};
  const customer = row?.customer || row?.customer_snapshot || {};
  return [
    row?.entry_number, customer.name, customer.phone,
    vehicle.plate_number, vehicle.plate_letters, vehicle.vin_number || vehicle.vin,
    vehicle.brand || vehicle.make, vehicle.model,
    row?.claim?.claim_number || row?.converted_claim?.claim_number,
    row?.work_order?.order_number || row?.converted_work_order?.order_number,
    row?.insurance_snapshot?.claim_number, row?.insurance_snapshot?.company_name,
  ].filter(Boolean).join(" ").toLowerCase().includes(q);
}

export type VehicleEntryDeliveryType = "owner" | "driver" | "tow";

export interface ClaimVehicleEntryInput {
  claimId: string;
  status?: "Draft" | "Received";
  arrival?: {
    runningStatus: VehicleRunningStatus;
    deliveredByName: string;
    deliveryType?: VehicleEntryDeliveryType;
  };
  customerId?: string | null;
  vehicleId?: string | null;
  insuranceCompanyId?: string | null;
  workOrderId?: string | null;
  receivedByName?: string;
  customer?: Partial<VehicleEntryFormState["customer"]>;
  vehicle?: Partial<VehicleEntryFormState["vehicle"]>;
  insurance?: Partial<VehicleEntryFormState["insurance"]>;
}

export function defaultVehicleEntryForm(): VehicleEntryFormState {
  const now = workshopDateTime(new Date());
  return {
    status: "Draft",
    arrival_date: now.date,
    arrival_time: now.time,
    vehicle_location: "داخل الورشة",
    vehicle_location_bay: "",
    arrival_method: "العميل أحضر المركبة",
    received_by_name: "",
    declaration_ar: VEHICLE_ENTRY_DECLARATION_AR,
    declaration_en: VEHICLE_ENTRY_DECLARATION_EN,
    customer: {
      name: "",
      phone: "",
      alternate_phone: "",
      email: "",
      address: "",
      id_number: "",
      customer_type: "individual",
      notes: "",
    },
    vehicle: {
      plate_number: "",
      plate_letters: "",
      plate_country: "OM",
      make: "",
      model: "",
      year: "",
      color: "",
      vin: "",
      highlight_color: "#dc2626",
      mileage: "",
      fuel_type: "",
      engine_number: "",
      transmission: "",
      current_owner_name: "",
    },
    insurance: {
      is_insurance_related: false,
      company_name: "",
      employee_id: "",
      employee_name: "",
      claim_number: "",
      policy_number: "",
      police_report_number: "",
      lpo_number: "",
      surveyor_name: "",
      surveyor_phone: "",
      claim_type: "",
      notes: "",
    },
    delivered_by: {
      full_name: "",
      delivery_type: "owner",
      phone: "",
      id_number: "",
      relation: "مالك المركبة",
      towing_company: "",
      towing_plate: "",
      towing_country: "OM",
      notes: "",
    },
    condition: {
      running_status: "unknown",
      visit_purpose: "workshop",
      flags: [],
      condition_description: "",
      incident_description: "",
      visible_damage: "",
      previous_damage: "",
      mechanical_notes: "",
      electrical_notes: "",
      additional_notes: "",
    },
    contents: {
      keys_count: "1",
      registration_card: false,
      front_plate: true,
      rear_plate: true,
      spare_tire: false,
      tools_jack: false,
      fire_extinguisher: false,
      warning_triangle: false,
      personal_items: false,
      spare_parts_inside: false,
      fuel_level: "نصف",
      notes: "",
    },
    damage_marks: [],
  };
}

function cleanText(value: unknown) {
  return String(value ?? "").trim();
}

export async function searchVehicleEntryCustomers(search: string) {
  const tenantId = await getCurrentTenantId();
  if (!tenantId || search.trim().length < 2) return [];
  const pattern = `%${search.trim().replace(/[%,().]/g, "")}%`;
  const { data, error } = await supabase
    .from("customers")
    .select("id,name,phone,email,address,id_number,customer_code")
    .eq("tenant_id", tenantId)
    .is("deleted_at", null)
    .or(`phone.ilike.${pattern},customer_code.ilike.${pattern}`)
    .order("created_at", { ascending: false })
    .limit(20);
  if (error) throw error;
  return (data as any[]) || [];
}

export async function searchVehicleEntryVehicles(search: string) {
  const tenantId = await getCurrentTenantId();
  if (!tenantId || search.trim().length < 2) return [];
  const pattern = `%${search.trim()}%`;
  const { data, error } = await supabase
    .from("vehicles")
    .select("id,customer_id,plate_number,plate_letters,plate_country,brand,model,year,color,vin_number,vin,mileage,archived,archived_at,customers(name,phone)")
    .is("deleted_at", null)
    .eq("tenant_id", tenantId)
    .or(`plate_number.ilike.${pattern},plate_letters.ilike.${pattern},vin_number.ilike.${pattern},vin.ilike.${pattern},brand.ilike.${pattern},model.ilike.${pattern}`)
    .order("created_at", { ascending: false })
    .limit(20);
  if (error) throw error;
  return (data as any[]) || [];
}

export async function listVehicleEntries(filters: VehicleEntryListFilters = {}, page = 0, pageSize = 100) {
  const tenantId = await getCurrentTenantId();
  if (!tenantId) throw new Error("تعذر تحديد الورشة الحالية");
  let query = supabase
    .from("vehicle_entries" as any)
.select("*,customer:customers(id,name,phone,customer_code),vehicle:vehicles(id,brand,model,year,plate_number,plate_letters,plate_country,vin_number,vin,color),insurance_company:insurance_companies(id,name),claim:insurance_claims!vehicle_entries_insurance_claim_id_fkey(id,tenant_id,claim_number,status,repair_stage,approved_at,insurance_approved_at,work_started_at,work_completed_at,vehicle_id,vehicle_presence_status,vehicle_delivered_at,delivered_at,cancelled_handover_signed_at),converted_claim:insurance_claims!vehicle_entries_converted_claim_id_fkey(id,tenant_id,claim_number,status,repair_stage,approved_at,insurance_approved_at,work_started_at,work_completed_at,vehicle_id,vehicle_presence_status,vehicle_delivered_at,delivered_at,cancelled_handover_signed_at),work_order:job_orders!vehicle_entries_work_order_id_fkey(id,tenant_id,vehicle_entry_id,deleted_at,parent_work_order_id,order_number,status,technician_name,work_order_type,claim_id,work_started_at,work_completed_at,vehicle_id,vehicle_presence_status,vehicle_delivered_at),converted_work_order:job_orders!vehicle_entries_converted_work_order_id_fkey(id,tenant_id,vehicle_entry_id,deleted_at,parent_work_order_id,order_number,status,technician_name,work_order_type,claim_id,work_started_at,work_completed_at,vehicle_id,vehicle_presence_status,vehicle_delivered_at)")
    .eq("tenant_id", tenantId)
    .is("deleted_at", null)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .range(page * pageSize, (page + 1) * pageSize - 1);

  if (filters.status && filters.status !== "all") query = query.eq("status", filters.status);
  if (filters.from) query = query.gte("arrival_date", filters.from);
  if (filters.to) query = query.lte("arrival_date", filters.to);

  const { data, error } = await query;
  if (error) throw error;
  return ((data as any[]) || []);
}

export async function getVehicleEntry(id: string, options?: { includeAttachments?: boolean }) {
  const tenantId = await getCurrentTenantId();
  if (!tenantId) throw new Error("تعذر تحديد الورشة الحالية");
  const { data, error } = await supabase
    .from("vehicle_entries" as any)
    .select("*,customer:customers(*),vehicle:vehicles(*),insurance_company:insurance_companies(*),claim:insurance_claims!vehicle_entries_insurance_claim_id_fkey(id,tenant_id,claim_number,status,repair_stage,approved_at,insurance_approved_at,work_started_at,work_completed_at,vehicle_id,vehicle_presence_status,vehicle_delivered_at,delivered_at,cancelled_handover_signed_at),converted_claim:insurance_claims!vehicle_entries_converted_claim_id_fkey(id,tenant_id,claim_number,status,repair_stage,approved_at,insurance_approved_at,work_started_at,work_completed_at,vehicle_id,vehicle_presence_status,vehicle_delivered_at,delivered_at,cancelled_handover_signed_at),work_order:job_orders!vehicle_entries_work_order_id_fkey(id,tenant_id,vehicle_entry_id,deleted_at,parent_work_order_id,order_number,status,technician_name,work_order_type,claim_id,work_started_at,work_completed_at,vehicle_id,vehicle_presence_status,vehicle_delivered_at),converted_work_order:job_orders!vehicle_entries_converted_work_order_id_fkey(id,tenant_id,vehicle_entry_id,deleted_at,parent_work_order_id,order_number,status,technician_name,work_order_type,claim_id,work_started_at,work_completed_at,vehicle_id,vehicle_presence_status,vehicle_delivered_at)")
    .eq("tenant_id", tenantId)
    .eq("id", id)
    .is("deleted_at", null)
    .maybeSingle();
  if (error) throw error;
  if (!data) return null;
  // The visit center only needs the canonical entry and linked custody rows.
  // Do not fetch photos, signatures, marks and signed URLs for a quick action.
  if (options?.includeAttachments === false) return data as any;

  const { data: marks, error: marksError } = await supabase
    .from("vehicle_entry_damage_marks" as any)
    .select("*")
    .eq("tenant_id", tenantId)
    .eq("vehicle_entry_id", id)
    .order("mark_number", { ascending: true });
  if (marksError) throw marksError;

  const [mediaRes, docsRes, signaturesRes, auditRes, technicalRes] = await Promise.all([
    supabase
      .from("vehicle_media" as any)
      .select("*")
      .eq("tenant_id", tenantId)
      .eq("vehicle_entry_id", id)
      .is("deleted_at", null)
      .order("uploaded_at", { ascending: false }),
    supabase
      .from("vehicle_entry_documents" as any)
      .select("*")
      .eq("tenant_id", tenantId)
      .eq("vehicle_entry_id", id)
      .is("deleted_at", null)
      .order("uploaded_at", { ascending: false }),
    supabase
      .from("vehicle_entry_signatures" as any)
      .select("*")
      .eq("tenant_id", tenantId)
      .eq("vehicle_entry_id", id)
      .order("created_at", { ascending: false }),
    supabase
      .from("vehicle_entry_audit_logs" as any)
      .select("*")
      .eq("tenant_id", tenantId)
      .eq("vehicle_entry_id", id)
      .order("created_at", { ascending: false })
      .limit(100),
    supabase.from("vehicle_technical_declarations" as any).select("*").eq("tenant_id", tenantId).eq("vehicle_entry_id", id).maybeSingle(),
  ]);
  if (mediaRes.error) throw mediaRes.error;
  if (docsRes.error) throw docsRes.error;
  if (signaturesRes.error) throw signaturesRes.error;
  if (auditRes.error) throw auditRes.error;
  if (technicalRes.error) throw technicalRes.error;

  const resolvedMedia = await resolveVehicleMediaUrls((mediaRes.data as any[]) || []);

  return {
    ...(data as any),
    vehicle_technical_declaration: technicalRes.data as unknown as VehicleTechnicalDeclarationRecord | null,
    damage_marks: (marks as any[]) || [],
    vehicle_media: resolvedMedia,
    vehicle_entry_documents: (docsRes.data as any[]) || [],
    vehicle_entry_signatures: (signaturesRes.data as any[]) || [],
    vehicle_entry_audit_logs: (auditRes.data as any[]) || [],
  };
}

export async function getVehicleEntryByClaimId(claimId: string) {
  const tenantId = await getCurrentTenantId();
  if (!tenantId || !claimId) return null;
  const { data, error } = await supabase
    .from("vehicle_entries" as any)
    .select("id,entry_number,status,arrival_date,arrival_time,vehicle_location,vehicle_location_bay,insurance_claim_id,work_order_id,vehicle_id,customer_id,created_at")
    .eq("tenant_id", tenantId)
    .or(`insurance_claim_id.eq.${claimId},converted_claim_id.eq.${claimId}`)
    .is("deleted_at", null)
    .order("created_at", { ascending: true })
    .limit(2);
  if (error) throw error;
  if ((data || []).length > 1) throw new Error("VEHICLE_ENTRY_DUPLICATE_CLAIM_REVIEW_REQUIRED");
  if (data?.[0]) return data[0] as any;

  // Older records can be linked from the claim only. Check that explicit
  // backlink before creating another receipt for the same physical visit.
  const claimResult = await supabase.from("insurance_claims" as any)
    .select("id,vehicle_id,vehicle_entry_id")
    .eq("tenant_id", tenantId).eq("id", claimId).is("deleted_at", null).maybeSingle();
  if (claimResult.error) throw claimResult.error;
  const claim = claimResult.data as any;
  if (!claim?.vehicle_entry_id) return null;
  if (!claim.vehicle_id) throw new Error("VEHICLE_ENTRY_CLAIM_BACKLINK_REVIEW_REQUIRED");
  const entryResult = await supabase.from("vehicle_entries" as any)
    .select("id,entry_number,status,arrival_date,arrival_time,vehicle_location,vehicle_location_bay,insurance_claim_id,converted_claim_id,work_order_id,vehicle_id,customer_id,created_at")
    .eq("tenant_id", tenantId).eq("id", claim.vehicle_entry_id)
    .is("deleted_at", null).maybeSingle();
  if (entryResult.error) throw entryResult.error;
  const entry = entryResult.data as any;
  if (!entry || entry.vehicle_id !== claim.vehicle_id
    || (entry.insurance_claim_id && entry.insurance_claim_id !== claimId)
    || (entry.converted_claim_id && entry.converted_claim_id !== claimId)) {
    throw new Error("VEHICLE_ENTRY_CLAIM_BACKLINK_REVIEW_REQUIRED");
  }
  return entry;
}

export async function ensureVehicleEntryForClaim(input: ClaimVehicleEntryInput, userId?: string | null) {
  const existing = await getVehicleEntryByClaimId(input.claimId);
  if (existing) return { entry: existing, created: false };

  const base = defaultVehicleEntryForm();
  const deliveryMethods = {
    owner: { method: "العميل أحضر المركبة", relation: "العميل/مالك المركبة" },
    driver: { method: "سائق أحضر المركبة", relation: "سائق" },
    tow: { method: "وصلت بواسطة رافعة", relation: "سائق رافعة" },
  };
  const arrival = input.arrival;
  const delivery = arrival?.deliveryType ? deliveryMethods[arrival.deliveryType] : undefined;
  const form: VehicleEntryFormState = {
    ...base,
    status: input.status || "Received",
    customer_id: input.customerId || null,
    vehicle_id: input.vehicleId || null,
    insurance_company_id: input.insuranceCompanyId || null,
    insurance_claim_id: input.claimId,
    work_order_id: input.workOrderId || null,
    vehicle_location: "داخل الورشة",
    received_by_name: cleanText(input.receivedByName),
    ...(arrival && {
      arrival_method: delivery?.method ?? "",
      condition: { ...base.condition, running_status: arrival.runningStatus },
      delivered_by: {
        ...base.delivered_by,
        delivery_type: arrival.deliveryType,
        full_name: cleanText(arrival.deliveredByName),
        relation: delivery?.relation ?? "",
      },
    }),
    customer: { ...base.customer, ...(input.customer || {}) },
    vehicle: { ...base.vehicle, ...(input.vehicle || {}) },
    insurance: {
      ...base.insurance,
      is_insurance_related: true,
      ...(input.insurance || {}),
    },
  };

  try {
    const entry = await saveVehicleEntry(form, userId);
    if (arrival && (entry.insurance_claim_id !== input.claimId
      || entry.vehicle_condition?.running_status !== arrival.runningStatus
      || (arrival.deliveryType && entry.delivered_by?.delivery_type !== arrival.deliveryType)
      || cleanText(entry.delivered_by?.full_name) !== cleanText(arrival.deliveredByName))) {
      throw new Error(i18n.t("vehicleIntakeWizard.saveFailed"));
    }
    return { entry, created: true };
  } catch (error) {
    const text = `${(error as any)?.code || ""} ${(error as any)?.message || error || ""}`;
    if (/23505|vehicle entry already exists for this claim/i.test(text)) {
      const concurrent = await getVehicleEntryByClaimId(input.claimId);
      if (concurrent) return { entry: concurrent, created: false };
    }
    throw error;
  }
}

export function formFromVehicleEntry(row: any): VehicleEntryFormState {
  const base = defaultVehicleEntryForm();
  const customerSnapshot = row?.customer_snapshot || {};
  const vehicleSnapshot = row?.vehicle_snapshot || {};
  const insuranceSnapshot = row?.insurance_snapshot || {};
  const contents = needsPhysicalIntakeCompletion(row)
    ? { ...base.contents, keys_count: "", fuel_level: "", front_plate: false, rear_plate: false }
    : base.contents;
  return {
    ...base,
    id: row.id,
    entry_number: row.entry_number,
    updated_at_before_edit: row.updated_at ?? null,
    intake_revision: row.intake_revision,
    technical_declaration: row.vehicle_technical_declaration ? { form: { ...emptyVehicleTechnicalDeclaration, ...row.vehicle_technical_declaration.form_data }, revision: row.vehicle_technical_declaration.revision } : undefined,
    status: row.status || "Draft",
    customer_id: row.customer_id || null,
    customer_phone_before_edit: row.customer?.phone ?? customerSnapshot.phone ?? null,
    vehicle_id: row.vehicle_id || null,
    insurance_company_id: row.insurance_company_id || null,
    insurance_claim_id: row.insurance_claim_id || null,
    work_order_id: row.work_order_id || null,
    arrival_date: row.arrival_date || base.arrival_date,
    arrival_time: String(row.arrival_time || base.arrival_time).slice(0, 5),
    vehicle_location: row.vehicle_location || "",
    vehicle_location_before_edit: row.vehicle_location ?? null,
    vehicle_location_bay: row.vehicle_location_bay || "",
    arrival_method: row.arrival_method || "",
    received_by_name: row.received_by_name || "",
    declaration_ar: row.declaration_ar || VEHICLE_ENTRY_DECLARATION_AR,
    declaration_en: row.declaration_en || VEHICLE_ENTRY_DECLARATION_EN,
    customer: { ...base.customer, ...customerSnapshot, ...(row.customer || {}) },
    vehicle: {
      ...base.vehicle,
      ...vehicleSnapshot,
      plate_number: row.vehicle?.plate_number || vehicleSnapshot.plate_number || "",
      plate_letters: row.vehicle?.plate_letters || vehicleSnapshot.plate_letters || "",
      plate_country: row.vehicle?.plate_country || vehicleSnapshot.plate_country || "OM",
      make: row.vehicle?.brand || vehicleSnapshot.make || "",
      model: row.vehicle?.model || vehicleSnapshot.model || "",
      year: row.vehicle?.year ? String(row.vehicle.year) : String(vehicleSnapshot.year || ""),
      color: row.vehicle?.color || vehicleSnapshot.color || "",
      vin: row.vehicle?.vin_number || row.vehicle?.vin || vehicleSnapshot.vin || "",
    },
    insurance: { ...base.insurance, ...insuranceSnapshot },
    delivered_by: { ...base.delivered_by, ...(row.delivered_by || {}) },
    condition: { ...base.condition, ...(row.vehicle_condition || {}), visit_purpose: getVehicleEntryVisitPurpose(row) || undefined },
    contents: { ...contents, ...(row.vehicle_contents || {}) },
    damage_marks: ((row.damage_marks as any[]) || []).map((mark) => ({
      id: mark.id,
      mark_number: mark.mark_number,
      damage_type: mark.damage_type || "",
      vehicle_part: mark.vehicle_part || "",
      description: mark.description || "",
      related_to_incident: mark.related_to_incident ?? true,
      expected_action: mark.expected_action || "",
      notes: mark.notes || "",
      x: mark.x ?? null,
      y: mark.y ?? null,
      color: mark.color || null,
    })),
  };
}

export function customerPhoneEdit(form: VehicleEntryFormState): { previous: string | null; next: string } | null {
  if (!form.customer_id || form.customer_phone_before_edit === undefined) return null;
  const previous = cleanText(form.customer_phone_before_edit) || null;
  const entered = cleanText(form.customer.phone);
  if (entered === (previous || "")) return null;
  const next = toE164(entered);
  if (previous && next === toE164(previous)) return null;
  if (!isValidE164(next)) throw new Error(i18n.t("vehicleIntakeWizard.phoneOrCodeRequired"));
  return { previous, next };
}

/** Identity, entry, marks and canonical declaration commit together; no partial fallback. */
export async function saveVehicleEntry(form: VehicleEntryFormState, _userId?: string | null) {
  const tenantId = await getCurrentTenantId();
  if (!tenantId) throw new Error(i18n.t("vehicleIntakeWizard.VEHICLE_INTAKE_FORBIDDEN"));
  if (needsRunningStatusBeforeIssue(form)) {
    const policy = await readWorkflowRequirementPolicy(tenantId).catch(() => null);
    if (policy?.requirements_enabled !== false) throw new Error(i18n.t("vehicleIntakeWizard.runningStatusRequired"));
    if (await getCurrentTenantId() !== tenantId) throw new Error(i18n.t("vehicleIntakeWizard.VEHICLE_INTAKE_FORBIDDEN"));
  }
  const phoneChange = customerPhoneEdit(form);
  const preliminary = form.condition.preliminary_inspection === true && form.condition.physical_intake_completed !== true
    && form.condition.visit_purpose === "inspection" && form.vehicle_location === "مع العميل";
  const technical = preliminary ? undefined : form.technical_declaration;
  if (technical) validateTechnicalDeclarationForm(technical.form);
  const phone = form.customer.phone.trim() ? toE164(form.customer.phone) : "";
  const plate = normalizeVehiclePlate({ plateNumber: form.vehicle.plate_number, plateLetters: form.vehicle.plate_letters, plateCountry: form.vehicle.plate_country });
  if ((!form.customer_id && !form.customer.customer_code && !isValidE164(phone)) || (phone && !isValidE164(phone))) {
    throw new Error(i18n.t("vehicleIntakeWizard.phoneOrCodeRequired"));
  }
  const { data, error } = await supabase.rpc("save_vehicle_entry_intake" as any, {
    p_entry_id: form.id || null, p_expected_updated_at: form.updated_at_before_edit || null,
    p_form: { ...form, customer_phone_changed: Boolean(phoneChange), technical_declaration: undefined, updated_at_before_edit: undefined,
      ...(preliminary ? { delivered_by: {}, contents: {}, arrival_method: "", received_by_name: "", vehicle_location_bay: "" } : {}),
      customer: { ...form.customer, phone },
      vehicle: { ...form.vehicle, plate_number: plate.digits,
        plate_letters: plate.letters, plate_country: plate.country, vin: normalizeVin(form.vehicle.vin) },
      declaration_ar: cleanText(form.declaration_ar) || VEHICLE_ENTRY_DECLARATION_AR,
      declaration_en: cleanText(form.declaration_en) || VEHICLE_ENTRY_DECLARATION_EN },
    p_technical: technical?.form || null,
    p_technical_revision: technical?.revision ?? null,
  });
  if (error) {
    if (String(error.message).includes("CUSTODY_")) throw intakeReceiptError(error);
    const code = String(error.message || "").match(/VEHICLE_(?:INTAKE_[A-Z_]+|VISIT_ALREADY_OPEN)/)?.[0];
    throw Object.assign(new Error(code ? i18n.t(`vehicleIntakeWizard.${code}`, { defaultValue: error.message }) : error.message), { code: code || error.code });
  }
  const result = data as any;
  if (!result?.entry?.id || result.entry.tenant_id !== tenantId || (form.id && result.entry.id !== form.id) ||
      (technical && !result.technical?.id)) throw new Error(i18n.t("vehicleIntakeWizard.saveFailed"));
  return { ...result.entry, vehicle_technical_declaration: result.technical || null };
}

export async function cancelVehicleEntry(id: string) {
  const tenantId = await getCurrentTenantId();
  if (!tenantId) throw new Error("تعذر تحديد الورشة الحالية");
  const { error } = await supabase
    .from("vehicle_entries" as any)
    .update({ status: "Cancelled", deleted_at: new Date().toISOString() } as any)
    .eq("tenant_id", tenantId)
    .eq("id", id);
  if (error) throw error;
}

export async function issueVehicleEntry(id: string, userId?: string | null) {
  const tenantId = await getCurrentTenantId();
  if (!tenantId) throw new Error("تعذر تحديد الورشة الحالية");
  // Issuing the intake document must not require an electronic signature:
  // the customer may sign the printed original. A missing signature is never
  // represented as a stored electronic signature.
  const { data, error } = await supabase
    .from("vehicle_entries" as any)
    .update({ status: "Issued", issued_at: new Date().toISOString(), issued_by: userId || null } as any)
    .eq("tenant_id", tenantId)
    .eq("id", id)
    .is("deleted_at", null)
    .select("*")
    .single();
  if (error) throw error;
  await insertVehicleEntryAudit({
    tenantId,
    vehicleEntryId: id,
    userId,
    action: "vehicle_entry.issued",
    newValue: { status: "Issued" },
  });
  return data;
}

async function insertVehicleEntryAudit(args: {
  tenantId: string;
  vehicleEntryId: string;
  userId?: string | null;
  action: string;
  oldValue?: unknown;
  newValue?: unknown;
  reason?: string | null;
}) {
  const { error } = await supabase.from("vehicle_entry_audit_logs" as any).insert({
    tenant_id: args.tenantId,
    vehicle_entry_id: args.vehicleEntryId,
    user_id: args.userId || null,
    action: args.action,
    old_value: args.oldValue ?? null,
    new_value: args.newValue ?? null,
    reason: args.reason || null,
  } as any);
  if (error) {
    console.warn("[vehicle-entry audit] skipped", error);
  }
}

function fileExt(file: File) {
  const fromName = file.name.includes(".") ? file.name.split(".").pop() : "";
  const fromMime = file.type.split("/").pop() || "";
  return (fromName || fromMime || "bin").replace(/[^a-z0-9]/gi, "").toLowerCase();
}

export interface VehicleEntryUploadProgress {
  fileIndex: number;
  fileName: string;
  totalFiles: number;
  completedFiles: number;
  phase: "preparing" | "uploading" | "verifying" | "confirmed" | "error";
}

export async function uploadVehicleEntryFiles(args: {
  entryId: string;
  files: File[];
  kind: VehicleEntryMediaKind;
  category?: string;
  notes?: string;
  uploadedBy?: string | null;
  /** Retain this UUID when retrying a partial upload. Never overwrite a stored object. */
  operationId?: string;
  onProgress?: (progress: VehicleEntryUploadProgress) => void;
}) {
  const tenantId = await getCurrentTenantId();
  if (!tenantId) throw new Error("تعذر تحديد الورشة الحالية");
  if (args.operationId && !isUuid(args.operationId)) throw new Error("VEHICLE_ENTRY_UPLOAD_INVALID_OPERATION");
  const entry = await getVehicleEntry(args.entryId, { includeAttachments: false });
  if (!entry || entry.tenant_id !== tenantId) throw new Error("نموذج الدخول غير موجود");
  if (!entry.vehicle_id) throw new Error("يجب ربط المركبة قبل رفع الصور أو المستندات");
  if (!args.files.length) return [];

  const assertScope = async () => {
    if (await getCurrentTenantId() !== tenantId) throw new Error("VEHICLE_ENTRY_UPLOAD_STALE_SESSION");
    if (!args.operationId) return;
    const auth = await supabase.auth.getUser();
    if (auth.error || !auth.data.user || auth.data.user.id !== args.uploadedBy) throw new Error("VEHICLE_ENTRY_UPLOAD_STALE_SESSION");
    const profile = await supabase.from("profiles").select("user_id,tenant_id,account_status,disabled_at")
      .eq("user_id", auth.data.user.id).maybeSingle();
    if (profile.error) throw profile.error;
    if (!profile.data || profile.data.user_id !== auth.data.user.id || profile.data.tenant_id !== tenantId
      || profile.data.account_status !== "active" || profile.data.disabled_at != null) throw new Error("VEHICLE_ENTRY_UPLOAD_STALE_SESSION");
  };
  await assertScope();
  let claimId = entry.insurance_claim_id || entry.converted_claim_id || null;
  let workOrderId = entry.work_order_id || entry.converted_work_order_id || null;
  if (entry.vehicle_condition?.review_return?.source_handover_id) {
    const { getReviewVisitContext } = await import("@/lib/vehicleReviewVisit");
    const review = await getReviewVisitContext(args.entryId);
    if (!review || review.source_entry_id !== entry.vehicle_condition.review_return.source_entry_id
      || review.source_handover_id !== entry.vehicle_condition.review_return.source_handover_id
      || claimId && claimId !== review.source_claim_id || workOrderId && workOrderId !== review.source_work_order_id) {
      throw new Error("VEHICLE_ENTRY_UPLOAD_REVIEW_LINK_CONFLICT");
    }
    const source = await getVehicleEntry(review.source_entry_id, { includeAttachments: false });
    if (!source || source.tenant_id !== tenantId || source.vehicle_id !== entry.vehicle_id || source.customer_id !== entry.customer_id
      || (source.insurance_claim_id || source.converted_claim_id || null) !== review.source_claim_id
      || (source.work_order_id || source.converted_work_order_id || null) !== review.source_work_order_id) {
      throw new Error("VEHICLE_ENTRY_UPLOAD_REVIEW_LINK_CONFLICT");
    }
    claimId = review.source_claim_id;
    workOrderId = review.source_work_order_id;
  }

  const bucket = "insurance-docs";
  const uploaded: any[] = [];
  const digest = async (blob: Blob) => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", await blob.arrayBuffer())))
    .map(byte => byte.toString(16).padStart(2, "0")).join("");
  for (const [fileIndex, file] of args.files.entries()) {
    const progress = (phase: VehicleEntryUploadProgress["phase"]) => args.onProgress?.({ fileIndex, fileName: file.name,
      totalFiles: args.files.length, completedFiles: phase === "confirmed" ? fileIndex + 1 : fileIndex, phase });
    progress("preparing");
    try {
    await assertScope();
    const isImage = file.type.startsWith("image/");
    const mediaType = args.kind === "document" || !isImage ? "document" : "image";
    const ext = fileExt(file);
    const safeName = file.name.replace(/[^\p{L}\p{N}_. -]/gu, "_").slice(0, 100);
    const hash = args.operationId ? await digest(file) : null;
    const path = `${tenantId}/vehicle-entry/${args.entryId}/${args.operationId ? `${args.operationId}-${hash}` : `${Date.now()}-${Math.random().toString(16).slice(2)}`}.${ext}`;
    const readMedia = async () => {
      const result = await supabase.from("vehicle_media" as any).select("*").eq("tenant_id", tenantId)
        .eq("storage_bucket", bucket).eq("storage_path", path).maybeSingle();
      if (result.error) throw result.error;
      return result.data as any;
    };
    let media = args.operationId ? await readMedia() : null;
    const matches = (row: any) => row?.id && row.tenant_id === tenantId && row.vehicle_entry_id === args.entryId
      && row.vehicle_id === entry.vehicle_id && row.storage_bucket === bucket && row.storage_path === path && !row.deleted_at
      && (row.claim_id || null) === claimId && (row.work_order_id || null) === workOrderId
      && row.media_type === mediaType && row.category === (args.category || args.kind) && Number(row.file_size) === file.size
      && row.mime_type === (file.type || null) && (row.caption || "") === (args.notes || "");
    if (media && !matches(media)) throw new Error("VEHICLE_ENTRY_UPLOAD_RETRY_CONFLICT");
    if (!media) {
      progress("uploading");
      const { error: uploadError } = await supabase.storage.from(bucket).upload(path, file, {
        upsert: false,
        contentType: file.type || "application/octet-stream",
      });
      if (uploadError) {
        // Storage may have committed before the media INSERT failed. A retry
        // verifies the existing bytes, rather than overwriting or creating a new path.
        const duplicate = String(uploadError.statusCode) === "409" || /already exists|duplicate/i.test(uploadError.message);
        if (!args.operationId || !duplicate) throw uploadError;
        const stored = await supabase.storage.from(bucket).download(path);
        if (stored.error || !stored.data || await digest(stored.data) !== hash) throw uploadError;
      }
      progress("verifying");
      const result = await supabase
      .from("vehicle_media" as any)
      .upsert({
        tenant_id: tenantId,
        vehicle_entry_id: args.entryId,
        vehicle_id: entry.vehicle_id,
        claim_id: claimId,
        work_order_id: workOrderId,
        storage_bucket: bucket,
        storage_path: path,
        // insurance-docs is private. A fresh signed URL is resolved by
        // getVehicleEntry() instead of persisting a broken/expiring URL.
        public_url: null,
        media_type: mediaType,
        category: args.category || args.kind,
        stage: "vehicle_entry",
        caption: args.notes || null,
        source: "vehicle_entry",
        file_name: safeName,
        mime_type: file.type || null,
        file_size: file.size,
        uploaded_by: args.uploadedBy || null,
        uploaded_at: new Date().toISOString(),
      } as any, { onConflict: "tenant_id,storage_bucket,storage_path" })
      .select("*")
      .single();
      if (result.error) throw result.error;
      media = result.data;
    }
    progress("verifying");
    const confirmed = await readMedia();
    if (!matches(confirmed) || confirmed.id !== media?.id) throw new Error("VEHICLE_ENTRY_UPLOAD_NOT_CONFIRMED");
    media = confirmed;

    if (mediaType === "document") {
      const readDocument = async () => {
        const result = await supabase.from("vehicle_entry_documents" as any).select("id,vehicle_entry_id,vehicle_media_id,deleted_at")
          .eq("tenant_id", tenantId).eq("vehicle_entry_id", args.entryId).eq("vehicle_media_id", media.id).maybeSingle();
        if (result.error) throw result.error;
        return result.data as any;
      };
      const previous = await readDocument();
      if (previous?.deleted_at) throw new Error("VEHICLE_ENTRY_UPLOAD_RETRY_CONFLICT");
      if (!previous) {
        const { error: docError } = await supabase.from("vehicle_entry_documents" as any).insert({
        tenant_id: tenantId,
        vehicle_entry_id: args.entryId,
        vehicle_media_id: (media as any).id,
        document_type: args.category || "other",
        file_name: safeName,
        notes: args.notes || null,
        uploaded_by: args.uploadedBy || null,
      } as any);
        if (docError) throw docError;
      }
      const document = await readDocument();
      if (!document?.id || document.deleted_at || document.vehicle_entry_id !== args.entryId || document.vehicle_media_id !== media.id) {
        throw new Error("VEHICLE_ENTRY_UPLOAD_NOT_CONFIRMED");
      }
    }
    await assertScope();
    if (!uploaded.some(row => row.id === media.id)) uploaded.push(media);
    progress("confirmed");
    } catch (error) {
      progress("error");
      throw error;
    }
  }

  await insertVehicleEntryAudit({
    tenantId,
    vehicleEntryId: args.entryId,
    userId: args.uploadedBy,
    action: args.kind === "document" ? "vehicle_entry.document_uploaded" : "vehicle_entry.photo_uploaded",
    newValue: { count: uploaded.length, category: args.category || args.kind },
  });
  return uploaded;
}

export async function softDeleteVehicleEntryMedia(entryId: string, mediaId: string, userId?: string | null) {
  const tenantId = await getCurrentTenantId();
  if (!tenantId) throw new Error("تعذر تحديد الورشة الحالية");
  const now = new Date().toISOString();
  const { data: media, error } = await supabase
    .from("vehicle_media" as any)
    .update({ deleted_at: now } as any)
    .eq("tenant_id", tenantId)
    .eq("vehicle_entry_id", entryId)
    .eq("id", mediaId)
    .select("id,storage_path,category")
    .single();
  if (error) throw error;
  await supabase
    .from("vehicle_entry_documents" as any)
    .update({ deleted_at: now } as any)
    .eq("tenant_id", tenantId)
    .eq("vehicle_entry_id", entryId)
    .eq("vehicle_media_id", mediaId);
  await insertVehicleEntryAudit({
    tenantId,
    vehicleEntryId: entryId,
    userId,
    action: "vehicle_entry.media_deleted",
    newValue: media,
  });
}

export async function saveVehicleEntrySignature(args: {
  entryId: string;
  revision?: number;
  role: VehicleEntrySignatureRole;
  signatureDataUrl: string;
  signerName?: string;
  signerPhone?: string;
  signerTitle?: string;
  overrideReason?: string;
  userId?: string | null;
}) {
  const tenantId = await getCurrentTenantId();
  if (!tenantId) throw new Error("تعذر تحديد الورشة الحالية");
  if (!args.signatureDataUrl?.startsWith("data:image/")) throw new Error("التوقيع غير صالح");
  if (!args.revision) throw new Error(i18n.language.startsWith("en") ? "Reload the entry before signing." : "أعد تحميل نموذج الدخول قبل التوقيع.");
  const { data, error } = await supabase.rpc("save_vehicle_entry_staff_signature" as any, {
    p_entry_id: args.entryId, p_revision: args.revision, p_role: args.role,
    p_signature: args.signatureDataUrl, p_signer_name: args.signerName || null,
    p_phone: args.signerPhone || null, p_title: args.signerTitle || null,
    p_override_reason: args.overrideReason || null,
  });
  if (error) throw intakeReceiptError(error);
  await insertVehicleEntryAudit({
    tenantId,
    vehicleEntryId: args.entryId,
    userId: args.userId,
    action: "vehicle_entry.signature_saved",
    newValue: { role: args.role, signer_name: args.signerName || null },
  });
  return data;
}

/** Explicit existing-only correction: one RLS transaction, no order insertion,
 * vehicle reassignment or date/financial updates. */
export async function confirmVehicleEntryWorkOrderLink(entryId: string, orderId: string, expectedUpdatedAt: string) {
  const tenantId=await getCurrentTenantId();
  if(!tenantId) throw new Error(i18n.t("vehicleEntryLinks.VEHICLE_ENTRY_LINK_FORBIDDEN"));
  const {data,error}=await supabase.rpc("confirm_vehicle_entry_work_order_link" as any,{
    p_entry_id:entryId,p_order_id:orderId,p_expected_updated_at:expectedUpdatedAt,
  } as any);
  if(error){
    const code=String(error.message || "").match(/VEHICLE_ENTRY_LINK_[A-Z_]+/)?.[0];
    throw new Error(code?i18n.t(`vehicleEntryLinks.${code}`,{defaultValue:error.message}):error.message);
  }
  const result=data as any;
  if(!result?.entry || result.entry.id!==entryId || result.entry.tenant_id!==tenantId
    || result.entry.work_order_id!==orderId || result.entry.converted_work_order_id!==orderId
    || result.order?.id!==orderId || result.order.vehicle_entry_id!==entryId){
    throw new Error(i18n.t("vehicleEntryLinks.failed"));
  }
  assertVehicleEntryWorkOrderLink(result.entry,result.order);
  return {existing:true,work_order_id:orderId,order_number:result.order.order_number || null};
}

export async function createWorkOrderFromVehicleEntry(entryId: string, userId?: string | null) {
  const tenantId = await getCurrentTenantId();
  if (!tenantId) throw new Error("تعذر تحديد الورشة الحالية");
  const entry = await getVehicleEntry(entryId);
  if (!entry) throw new Error("نموذج الدخول غير موجود");
  if (!entry.customer_id || !entry.vehicle_id) throw new Error("يجب ربط العميل والمركبة قبل إنشاء أمر العمل");
  const linkedClaimId = entry.insurance_claim_id || entry.converted_claim_id;
  if (getVehicleVisitBillingKind(entry) === "insurance" && !linkedClaimId) {
    throw new Error(i18n.t("vehicleVisit.insuranceClaimFirst"));
  }
  const assertOrderChannel = (order: any) => {
    assertVehicleEntryWorkOrderLink(entry,order);
    if (!order || (linkedClaimId
      ? order.work_order_type !== "insurance" || order.claim_id !== linkedClaimId
      : order.work_order_type === "insurance")) {
      throw new Error(i18n.t("vehicleVisit.work_order_channel_conflict"));
    }
  };
  if (entry.work_order_id || entry.converted_work_order_id) {
    assertOrderChannel(entry.work_order || entry.converted_work_order);
    return { existing: true, work_order_id: entry.work_order_id || entry.converted_work_order_id, order_number: (entry.work_order || entry.converted_work_order)?.order_number || null };
  }
  const existing = await supabase
    .from("job_orders" as any)
    .select("id,tenant_id,vehicle_id,vehicle_entry_id,deleted_at,parent_work_order_id,order_number,work_order_type,claim_id")
    .eq("tenant_id", tenantId)
    .eq("vehicle_entry_id", entryId)
    .is("deleted_at", null)
    .maybeSingle();
  if (existing.error) throw existing.error;
  if ((existing.data as any)?.id) {
    assertOrderChannel(existing.data);
    return confirmVehicleEntryWorkOrderLink(entryId,(existing.data as any).id,entry.updated_at);
  }

  if (linkedClaimId) {
    const claimOrder = await findPrimaryClaimWorkOrder(tenantId, linkedClaimId);
    if (claimOrder) {
      if (claimOrder.vehicle_id !== entry.vehicle_id) throw new Error(i18n.t("claimWorkOrder.vehicleMismatch"));
      const { data: channelOrder, error: channelError } = await supabase.from("job_orders" as any)
        .select("id,tenant_id,vehicle_id,vehicle_entry_id,deleted_at,parent_work_order_id,work_order_type,claim_id")
        .eq("tenant_id", tenantId).eq("id", claimOrder.id).single();
      if (channelError) throw channelError;
      assertOrderChannel(channelOrder);
      return confirmVehicleEntryWorkOrderLink(entryId,claimOrder.id,entry.updated_at);
    }
  }

  const vehicle = entry.vehicle || entry.vehicle_snapshot || {};
  const customer = entry.customer || entry.customer_snapshot || {};
  const arrivalAt = entry.arrival_date && entry.arrival_time
    ? `${entry.arrival_date}T${String(entry.arrival_time).slice(0, 5)}:00+04:00` : null;
  const payload = {
    tenant_id: tenantId,
    customer_id: entry.customer_id,
    vehicle_id: entry.vehicle_id,
    claim_id: entry.insurance_claim_id || entry.converted_claim_id || null,
    vehicle_entry_id: entryId,
    work_order_type: linkedClaimId ? "insurance" : "general_customer",
    status: "received",
    vehicle_presence_status: entry.vehicle_location === "مع العميل" ? "with_customer" : "in_workshop",
    service_type: "Vehicle Entry",
    description: `Created from vehicle entry ${entry.entry_number}`,
    notes: entry.notes || null,
    entry_date: entry.arrival_date,
    received_at: arrivalAt,
    reception_notes: entry.vehicle_condition?.condition_description || null,
    reception_damage_markers: entry.damage_map || { marks: entry.damage_marks || [] },
    vehicle_belongings: entry.vehicle_contents || {},
    metadata: {
      source: "vehicle_entry",
      vehicle_entry_id: entryId,
      entry_number: entry.entry_number,
      customer_name: customer.name || null,
      vehicle: [vehicle.brand || vehicle.make, vehicle.model, vehicle.year].filter(Boolean).join(" "),
      vehicle_location: entry.vehicle_location || null,
      vehicle_location_bay: entry.vehicle_location_bay || null,
    },
  };
  const { data, error } = await supabase.from("job_orders" as any).insert(payload as any).select("id,order_number").single();
  if (error) throw error;
  // The database now links an explicitly referenced entry in the same order
  // transaction. Accept that confirmed link as well as the older empty-link
  // path, but never overwrite a different order under a concurrent request.
  const savedOrderId = (data as any).id as string;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(savedOrderId))
    throw new Error(i18n.t("vehicleVisit.workOrderLinkNotConfirmed"));
  const safeLinkFilter = [
    `and(work_order_id.is.null,converted_work_order_id.is.null)`,
    `and(work_order_id.eq.${savedOrderId},converted_work_order_id.is.null)`,
    `and(work_order_id.is.null,converted_work_order_id.eq.${savedOrderId})`,
    `and(work_order_id.eq.${savedOrderId},converted_work_order_id.eq.${savedOrderId})`,
  ].join(",");
  const linkedEntry = await supabase
    .from("vehicle_entries" as any)
    .update({ status: "Converted to Work Order", work_order_id: savedOrderId, converted_work_order_id: savedOrderId } as any)
    .eq("tenant_id", tenantId)
    .eq("id", entryId)
    .or(safeLinkFilter)
    .select("id,work_order_id").maybeSingle();
  if (linkedEntry.error) throw linkedEntry.error;
  if (!linkedEntry.data || (linkedEntry.data as any).work_order_id !== savedOrderId)
    throw new Error(i18n.t("vehicleVisit.workOrderLinkNotConfirmed"));
  await insertVehicleEntryAudit({
    tenantId,
    vehicleEntryId: entryId,
    userId,
    action: "vehicle_entry.work_order_created",
    newValue: data,
  });
  return { existing: false, work_order_id: (data as any).id, order_number: (data as any).order_number };
}

export async function convertVehicleEntryToClaim(entryId: string) {
  const tenantId = await getCurrentTenantId();
  if (!tenantId) throw new Error("تعذر تحديد الورشة الحالية");
  const entry = await getVehicleEntry(entryId);
  if (!entry) throw new Error("نموذج الدخول غير موجود");
  if (!entry.customer_id || !entry.vehicle_id) throw new Error("يجب ربط العميل والمركبة قبل إنشاء المطالبة");
  const insurance = entry.insurance_snapshot || {};
  const claimNumber = cleanText(insurance.claim_number) || entry.entry_number;
  if (entry.insurance_claim_id && entry.converted_claim_id && entry.insurance_claim_id !== entry.converted_claim_id) {
    throw new Error("نموذج الدخول مرتبط بمطالبتين مختلفتين. راجع الربط قبل المتابعة.");
  }
  if (entry.insurance_claim_id || entry.converted_claim_id) {
    const linkedClaimId = entry.insurance_claim_id || entry.converted_claim_id;
    const linked = await supabase
      .from("insurance_claims" as any)
      .select("id,tenant_id,claim_number,customer_id,vehicle_id,vehicle_entry_id,deleted_at")
      .eq("tenant_id", tenantId)
      .eq("id", linkedClaimId)
      .maybeSingle();
    if (linked.error) throw linked.error;
    if (!linked.data) throw new Error("المطالبة المرتبطة غير موجودة. لم يتم تغيير أي بيانات.");
    assertVehicleEntryClaimLink({ ...entry, tenant_id: tenantId }, linked.data as any);
    return { existing: true, claim_id: linkedClaimId, claim_number: (linked.data as any).claim_number };
  }
  const existing = await supabase
    .from("insurance_claims" as any)
    .select("id,tenant_id,claim_number,customer_id,vehicle_id,vehicle_entry_id,deleted_at")
    .eq("tenant_id", tenantId)
    .eq("claim_number", claimNumber)
    .maybeSingle();
  if (existing.error) throw existing.error;
  if ((existing.data as any)?.id) {
    assertVehicleEntryClaimLink({ ...entry, tenant_id: tenantId }, existing.data as any);
    if ((existing.data as any).vehicle_entry_id !== entryId) throw new Error(i18n.t("vehicleVisit.claim_link_conflict"));
    const linked = await supabase
      .from("vehicle_entries" as any)
      .update({ insurance_claim_id: (existing.data as any).id, converted_claim_id: (existing.data as any).id } as any)
      .eq("tenant_id", tenantId)
      .eq("id", entryId)
      .is("insurance_claim_id", null)
      .is("converted_claim_id", null)
      .select("id")
      .maybeSingle();
    if (linked.error) throw linked.error;
    if (!linked.data) throw new Error("تغير ربط نموذج الدخول أثناء العملية. أعد تحميل الصفحة وتحقق من المطالبة قبل المتابعة.");
    return { existing: true, claim_id: (existing.data as any).id, claim_number: (existing.data as any).claim_number };
  }
  const vehicle = entry.vehicle || entry.vehicle_snapshot || {};
  const customer = entry.customer || entry.customer_snapshot || {};
  // Inherit the persisted intake selection, never an unsaved contact or the
  // insurer's general email. Keep the historic contact ID even if it was later
  // deactivated; sending independently requires a currently active recipient.
  const selectedEmployeeId = cleanText(insurance.employee_id);
  let insuranceEmployeeId: string | null = null;
  if (selectedEmployeeId) {
    if (!isUuid(selectedEmployeeId) || !entry.insurance_company_id) throw new Error("claim_email_engineer_mismatch");
    const selected = await supabase.from("insurance_company_employees" as any)
      .select("id,tenant_id,insurance_company_id")
      .eq("tenant_id", tenantId).eq("id", selectedEmployeeId).eq("insurance_company_id", entry.insurance_company_id).maybeSingle();
    if (selected.error) throw selected.error;
    const employee = selected.data as any;
    if (!employee || employee.id !== selectedEmployeeId || employee.tenant_id !== tenantId || employee.insurance_company_id !== entry.insurance_company_id) {
      throw new Error("claim_email_engineer_mismatch");
    }
    insuranceEmployeeId = selectedEmployeeId;
  }
  const payload = {
    tenant_id: tenantId,
    claim_number: claimNumber,
    customer_id: entry.customer_id,
    vehicle_id: entry.vehicle_id,
    vehicle_entry_id: entryId,
    insurance_company: insurance.company_name || "Insurance",
    insurance_company_id: entry.insurance_company_id || null,
    insurance_employee_id: insuranceEmployeeId,
    policy_number: insurance.policy_number || null,
    incident_description: insurance.notes || entry.vehicle_condition?.incident_description || null,
    workshop_arrival_date: entry.vehicle_location === "داخل الورشة" ? entry.arrival_date : null,
    vehicle_plate: formatPlate({ plate_letters: vehicle.plate_letters, plate_number: vehicle.plate_number }),
    vehicle_make: vehicle.brand || vehicle.make || null,
    vehicle_model: vehicle.model || null,
    vehicle_color: vehicle.color || null,
    vehicle_vin: vehicle.vin_number || vehicle.vin || null,
    vehicle_year: vehicle.year ? Number(vehicle.year) || null : null,
    vehicle_owner_name: customer.name || null,
    vehicle_owner_phone: customer.phone || null,
    receiver_name: entry.delivered_by?.full_name || null,
    receiver_id_number: entry.delivered_by?.id_number || null,
    estimated_amount: 0,
    estimation_type: "lump_sum",
    status: "pending",
    vehicle_presence_status: entry.vehicle_location === "مع العميل" ? "with_customer" : "in_workshop",
    notes: `Created from vehicle entry ${entry.entry_number}`,
  };
  const { data, error } = await supabase.from("insurance_claims" as any).insert(payload as any).select("id,claim_number").single();
  if (error) throw error;
  const savedClaim = data as unknown as { id?: string; claim_number?: string } | null;
  if (!isUuid(savedClaim?.id)) throw new Error(i18n.t("vehicleVisit.claim_link_conflict"));
  const entryLink = await supabase
    .from("vehicle_entries" as any)
    .select("id,insurance_claim_id,converted_claim_id")
    .eq("tenant_id", tenantId)
    .eq("id", entryId)
    .is("deleted_at", null)
    .maybeSingle();
  const linkedEntry = entryLink.data as { insurance_claim_id?: string; converted_claim_id?: string } | null;
  if (entryLink.error || linkedEntry?.insurance_claim_id !== savedClaim.id
    || linkedEntry?.converted_claim_id !== savedClaim.id) {
    throw new Error(i18n.t("vehicleVisit.claim_link_conflict"));
  }
  return { existing: false, claim_id: savedClaim.id, claim_number: savedClaim.claim_number };
}

export const VEHICLE_ENTRY_DECLARATION_AR =
  "أقر بأن المركبة تم تسليمها إلى شركة الوفاء للأعمال المتكاملة ش.م.م بالحالة والأضرار والمحتويات الموضحة في هذا النموذج والصور المرفقة. ويعد هذا النموذج إثباتًا لحالة المركبة وقت وصولها إلى الورشة فقط، ولا يمثل تقديرًا نهائيًا لتكاليف الإصلاح أو حصرًا نهائيًا لجميع الأضرار. وقد تظهر أضرار إضافية بعد الفحص أو الفك، ويتم التعامل معها بعد الحصول على الموافقات اللازمة من العميل أو شركة التأمين.";

export const VEHICLE_ENTRY_DECLARATION_EN =
  "I acknowledge that the vehicle has been delivered to Al Wafa Integrated Business Company LLC in the condition, damages and contents recorded in this form and attached photos. This form documents the vehicle condition at workshop arrival only and is not a final repair estimate or a final damage list. Additional damage may appear after inspection or dismantling and will be handled after obtaining the required approvals from the customer or insurance company.";

function htmlEscape(value: unknown) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function info(label: string, value: unknown) {
  return `<div class="info"><span>${htmlEscape(label)}</span><b>${htmlEscape(value || "—")}</b></div>`;
}

function buildVehicleEntryHtmlLegacy(entry: any) {
  const settings = entry.custody_print_settings || getTemplateSettings();
  const customer = entry.customer || entry.customer_snapshot || {};
  const vehicle = entry.vehicle || entry.vehicle_snapshot || {};
  const insurance = entry.insurance_snapshot || {};
  const deliveredBy = entry.delivered_by || {};
  const condition = entry.vehicle_condition || {};
  const contents = entry.vehicle_contents || {};
  const marks = (entry.damage_marks || []) as any[];
  const plate = formatPlate({ plate_letters: vehicle.plate_letters, plate_number: vehicle.plate_number });
  const logo = settings.logoUrl ? `<img src="${settings.logoUrl}" />` : "";
  const stamp = settings.stampUrl ? `<img src="${settings.stampUrl}" />` : "";

  return `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"/>
  <title>${htmlEscape(entry.entry_number)}</title>
  <style>
    @page{size:A4;margin:10mm 12mm 14mm}
    *{box-sizing:border-box} body{font-family:Arial,Tahoma,sans-serif;color:#0f2440;background:#fff;margin:0;font-size:11px}
    .page{width:186mm;min-height:273mm;margin:0 auto;display:flex;flex-direction:column;gap:4mm}
    .header{display:grid;grid-template-columns:45mm 1fr 32mm;gap:6mm;align-items:start;border-bottom:1px solid #d6a229;padding-bottom:3mm}
    .badge{background:#09243f;color:#fff;border-radius:3mm;padding:5mm;text-align:center}.badge h1{font-size:14px;margin:0 0 3mm}.badge b{font-size:20px;letter-spacing:.5px}
    .company{text-align:center}.company h2{margin:0;font-size:16px}.company p{margin:1mm 0;color:#334155;line-height:1.45}.logo img{max-width:24mm;max-height:24mm;object-fit:contain}
    .section{border:1px solid #14365d;border-radius:2mm;padding:3mm;break-inside:avoid}.section h3{margin:0 0 2.5mm;color:#a87400;font-size:12px;border-bottom:1px solid #e5e7eb;padding-bottom:1mm}
    .grid{display:grid;grid-template-columns:repeat(4,1fr);gap:2mm}.info span{display:block;color:#64748b;font-size:9px}.info b{display:block;margin-top:1mm;font-size:11px}
    table{width:100%;border-collapse:collapse;break-inside:auto} th{background:#09243f;color:#fff} th,td{border:1px solid #cbd5e1;padding:2mm;text-align:center}
    .declaration{line-height:1.7;background:#fff9e6;border-color:#e2b044}.signatures{display:grid;grid-template-columns:1fr 1fr 1fr;gap:8mm;margin-top:auto;break-inside:avoid}.sig{min-height:24mm;border:1px dashed #94a3b8;border-radius:2mm;text-align:center;padding:3mm}.sig .line{height:12mm;border-bottom:1px solid #0f2440;margin-top:5mm}.sig img{max-width:35mm;max-height:18mm;object-fit:contain}
    .footer{border-top:1px solid #d6a229;text-align:center;color:#64748b;padding-top:2mm;font-size:9px}
    @media print{body{background:#fff}.page{margin:0;box-shadow:none}}
  </style></head><body><main class="page">
    <section class="header">
      <div class="badge"><h1>دخول واستلام مركبة<br/><small>Vehicle Entry & Receipt</small></h1><b>${htmlEscape(entry.entry_number)}</b><p>${htmlEscape(entry.arrival_date)} ${htmlEscape(vehicleEntryArrivalTime(entry))}</p></div>
      <div class="company"><h2>${htmlEscape(settings.companyName)}</h2><p>${htmlEscape(settings.companyNameEn)}</p><p>${htmlEscape(settings.phone)} · ${htmlEscape(settings.email)}<br/>CR: ${htmlEscape(settings.commercialReg)} · VAT: ${htmlEscape(settings.vatNumber)}</p></div>
      <div class="logo">${logo}</div>
    </section>
    <section class="section"><h3>بيانات الوصول / Arrival</h3><div class="grid">${info("رقم الدخول", entry.entry_number)}${info("الحالة", entry.status)}${info("طريقة الوصول", entry.arrival_method)}${info("موقع المركبة", `${entry.vehicle_location || ""} ${entry.vehicle_location_bay || ""}`.trim())}</div></section>
    <section class="section"><h3>العميل والمركبة / Customer & Vehicle</h3><div class="grid">${info("العميل", customer.name)}${info("الهاتف", customer.phone)}${info("اللوحة", plate)}${info("المركبة", `${vehicle.brand || vehicle.make || ""} ${vehicle.model || ""} ${vehicle.year || ""}`.trim())}${info("اللون", vehicle.color)}${info("VIN", vehicle.vin_number || vehicle.vin)}${info("العداد", vehicle.mileage)}${info("المالك الحالي", vehicle.current_owner_name || customer.name)}</div></section>
    <section class="section"><h3>التأمين / Insurance</h3><div class="grid">${info("مطالبة تأمين", insurance.is_insurance_related ? "نعم" : "لا")}${info("شركة التأمين", insurance.company_name)}${info("رقم المطالبة", insurance.claim_number)}${info("رقم أمر الإصلاح", insurance.lpo_number)}${info("المعاين", insurance.surveyor_name)}${info("هاتف المعاين", insurance.surveyor_phone)}</div></section>
    <section class="section"><h3>مسلّم المركبة / Delivered By</h3><div class="grid">${info("الاسم", deliveredBy.full_name)}${info("الهاتف", deliveredBy.phone)}${info("الصفة", deliveredBy.relation)}${info("شركة الرافعة", deliveredBy.towing_company)}</div></section>
    <section class="section"><h3>حالة المركبة / Condition</h3><p>${htmlEscape(vehicleRunningStatusLabel(condition.running_status, "ar"))}</p><p>${htmlEscape(condition.condition_description || "—")}</p><p>${htmlEscape(condition.visible_damage || "")}</p></section>
    <section class="section"><h3>تفاصيل الأضرار / Damage Details</h3><table><thead><tr><th>#</th><th>النوع</th><th>الجزء</th><th>الوصف</th><th>الإجراء</th></tr></thead><tbody>${marks.length ? marks.map((m) => `<tr><td>${m.mark_number}</td><td>${htmlEscape(m.damage_type)}</td><td>${htmlEscape(m.vehicle_part)}</td><td>${htmlEscape(m.description)}</td><td>${htmlEscape(m.expected_action)}</td></tr>`).join("") : `<tr><td colspan="5">لا توجد علامات مسجلة</td></tr>`}</tbody></table></section>
    <section class="section"><h3>محتويات المركبة / Contents</h3><div class="grid">${info("عدد المفاتيح", contents.keys_count)}${info("استمارة المركبة", contents.registration_card ? "نعم" : "لا")}${info("مستوى الوقود", contents.fuel_level)}${info("ملاحظات", contents.notes)}</div></section>
    <section class="section declaration"><h3>الإقرار / Declaration</h3><p>${VEHICLE_ENTRY_DECLARATION_AR}</p><p dir="ltr">${VEHICLE_ENTRY_DECLARATION_EN}</p></section>
    <section class="signatures"><div class="sig"><b>توقيع مسلّم المركبة</b><div class="line"></div></div><div class="sig"><b>توقيع موظف الاستلام</b><div class="line"></div></div><div class="sig"><b>ختم الشركة</b><div>${stamp}</div></div></section>
    <footer class="footer">${htmlEscape(settings.companyNameEn)} · ${new Date().getFullYear()}</footer>
  </main></body></html>`;
}

export interface VehicleEntryCustomerSignatureLink {
  token: string;
  expires_at: string;
  vehicle_entry_id: string;
  url: string;
}

export async function createVehicleEntryCustomerSignatureLink(
  entryId: string,
  expiresHours = 168,
): Promise<VehicleEntryCustomerSignatureLink> {
  if (!entryId) throw new Error("احفظ نموذج الدخول أولًا");
  const { data, error } = await supabase.rpc("create_vehicle_entry_signature_link" as any, {
    p_vehicle_entry_id: entryId,
    p_expires_hours: expiresHours,
  } as any);
  if (error) throw error;
  const result = data as unknown as Omit<VehicleEntryCustomerSignatureLink, "url"> | null;
  if (!result?.token) throw new Error("تعذر إنشاء رابط توقيع العميل");
  const portal = await ensureVehicleCustomerPortal(entryId);
  if (!portal?.token || portal.enabled === false || (portal.expires_at && !(Date.parse(portal.expires_at) > Date.now()))) throw new Error("CUSTOMER_PORTAL_UNAVAILABLE");
  return {
    ...result,
    url: buildUnifiedVehiclePortalUrl(portal.token),
  };
}

function buildVehicleEntryBarcode(value: string) {
  if (!value || typeof document === "undefined" || typeof XMLSerializer === "undefined") return "";
  try {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    JsBarcode(svg, value, {
      format: "CODE128",
      displayValue: false,
      margin: 0,
      width: 1.35,
      height: 34,
      background: "#ffffff",
      lineColor: "#000000",
    });
    return new XMLSerializer().serializeToString(svg);
  } catch {
    return "";
  }
}

export function currentVehicleEntrySignatures(entry: any): any[] {
  return ((entry.vehicle_entry_signatures || []) as any[]).filter((s) => entry.intake_revision == null || s.intake_revision === entry.intake_revision || (entry.custody_receipt_required === false && entry.intake_revision === 1 && s.intake_revision == null));
}

export function buildVehicleEntryHtml(entry: any, language: "ar" | "en" = (i18n.language || "ar").slice(0, 2) === "en" ? "en" : "ar") {
  if (needsPhysicalIntakeCompletion(entry)) return buildVehiclePreliminaryInspectionHtml(entry, language);
  const english = language === "en";
  const text = (arabicOrBilingual: string, en: string) => english ? en : arabicOrBilingual;
  const intakePresentation = resolveVehicleIntakePresentation(entry, language);
  const settings = entry.custody_print_settings || getTemplateSettings();
  const customer = entry.customer || entry.customer_snapshot || {};
  const vehicle = entry.vehicle || entry.vehicle_snapshot || {};
  const insurance = entry.insurance_snapshot || {};
  const deliveredBy = entry.delivered_by || {};
  const condition = entry.vehicle_condition || {};
  const contents = entry.vehicle_contents || {};
  const marks = (entry.damage_marks || []) as any[];
  const media = ((entry.vehicle_media || []) as any[]).filter((item) => item.media_type === "image" && (item.url || item.public_url));
  const signatures = currentVehicleEntrySignatures(entry);
  const receiverSignature = signatures.find((signature) => signature.signature_role === "receiver");
  const deliveredBySignature = signatures.find((signature) => signature.signature_role === "delivered_by");
  const signedClock = (signature: any) => signature?.signed_at ? new Date(signature.signed_at).toLocaleString(language === "en" ? "en-GB" : "ar-OM", { timeZone: "Asia/Muscat", hour12: false }) : "—";
  const plate = formatPlate({ plate_letters: vehicle.plate_letters, plate_number: vehicle.plate_number });
  const companyNameAr = settings.companyName || "شركة الوفاء للأعمال المتكاملة ش.م.م";
  const companyNameEn = settings.companyNameEn || "AL WAFA INTEGRATED BUSINESS CO. L.L.C";
  const logo = settings.logoUrl ? `<img src="${htmlEscape(settings.logoUrl)}" alt="AL WAFA" />` : `<div class="logo-fallback">AL<br/>WAFA</div>`;
  const stamp = settings.stampUrl ? `<img src="${htmlEscape(settings.stampUrl)}" alt="Company Stamp" />` : "";
  const now = new Date();
  const workshopArrival = confirmedWorkshopArrival(entry);
  const arrivalDate = workshopArrival?.date || entry.arrival_date || (entry.arrival_at ? String(entry.arrival_at).slice(0, 10) : "");
  const arrivalTime = workshopArrival?.time.slice(0, 5) || vehicleEntryArrivalTime({ ...entry, arrival_time: entry.arrival_time || (entry.arrival_at ? new Date(entry.arrival_at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }) : "") }, language);
  const photoCategories = ["front_view", "rear_view", "right_side", "left_side", "plate_number", "odometer", "vin", "main_damage"];
  const categoryPhoto = new Map<string, any>();
  media.forEach((item) => {
    if (item.category && !categoryPhoto.has(item.category)) categoryPhoto.set(item.category, item);
  });
  const uncategorizedPhotos = media.filter((item) => !photoCategories.includes(item.category));
  const photoCells = Array.from({ length: 8 }).map((_, index) => {
    const photo = categoryPhoto.get(photoCategories[index]) || uncategorizedPhotos[index];
    const labels = ["Front View", "Rear View", "Right Side", "Left Side", "Plate No.", "Odometer", "VIN", "Main Damage"];
    return `<div class="photo-cell"><div class="photo-title">${labels[index]}</div>${photo ? `<img src="${htmlEscape(photo.url || photo.public_url)}" alt="${htmlEscape(photo.file_name || labels[index])}" />` : `<div class="photo-empty">No Photo</div>`}</div>`;
  }).join("");
  const damageRows = marks.length
    ? marks.slice(0, 6).map((mark) => `<tr><td>${htmlEscape(mark.mark_number || "")}</td><td>${htmlEscape(mark.damage_type || "-")}</td><td>${htmlEscape(mark.vehicle_part || "-")}</td><td>${htmlEscape(mark.description || mark.notes || "-")}</td></tr>`).join("")
    : `<tr><td colspan="4">No detailed damage marks recorded</td></tr>`;
  const markDots = marks
    .filter((mark) => mark.x != null && mark.y != null)
    .slice(0, 8)
    .map((mark, index) => `<span class="damage-dot dot-${index % 4}" style="left:${Number(mark.x)}%;top:${Number(mark.y)}%">${htmlEscape(mark.mark_number || index + 1)}</span>`)
    .join("");
  // These are authored labels only, never customer/vehicle values. Keep all
  // stored data and both declaration texts unchanged when selecting a language.
  const englishLabels: Record<string, string> = {
    "الاسم الكامل Full Name": "Full Name", "رقم الهاتف Contact No.": "Contact No.",
    "رقم البطاقة ID No.": "ID No.", "شركة الرافعة Tow Company": "Tow Company",
    "رقم لوحة الرافعة Tow Plate No.": "Tow Plate No.", "اسم السائق Driver Name": "Driver Name",
    "اسم العميل/المالك Customer / Owner": "Customer / Owner", "تاريخ الدخول Date & Time": "Date & Time",
    "طريقة الوصول Arrival By": "Arrival By", "موقع المركبة داخل الكراج": "Vehicle Location in Workshop",
    "الموظف المستلم Received By": "Received By", "رقم المطالبة Claim No.": "Claim No.",
    "شركة التأمين Insurance Company": "Insurance Company", "موظف التأمين Insurance Officer": "Insurance Officer",
    "رقم تقرير الشرطة ROP No.": "ROP No.", "رقم أمر الإصلاح Repair Order No.": "Repair Order No.",
    "الدولة Country": "Country", "الموديل Model": "Model", "سنة الصنع Year": "Year", "اللون Color": "Color",
    "قراءة العداد Odometer": "Odometer", "حالة التشغيل Running Condition": "Running Condition",
    "اسم عميل الزيارة Visit Customer": "Visit Customer",
  };
  const cell = (label: string, value: unknown) => `<td><span>${htmlEscape(english ? englishLabels[label] || label : label)}</span><strong>${htmlEscape(value === null || value === undefined || value === "" ? "-" : value)}</strong></td>`;
  const title = (n: number, ar: string, en: string) => `<div class="section-title">${n}. ${english ? htmlEscape(en) : `${htmlEscape(ar)} <b>${htmlEscape(en)}</b>`}</div>`;
  const yn = (value: unknown) => value ? text("Yes / نعم", "Yes") : text("No / لا", "No");
  const barcodeSvg = buildVehicleEntryBarcode(String(entry.entry_number || ""));
  const highlightColor = /^#[0-9a-f]{6}$/i.test(String(vehicle.highlight_color || "")) ? vehicle.highlight_color : "#dc2626";
  const deliveryType = deliveredBy.delivery_type || "owner";
  const deliveryCells = deliveryType === "tow"
    ? [
        cell("الاسم الكامل Full Name", deliveredBy.full_name),
        cell("رقم الهاتف Contact No.", deliveredBy.phone),
        cell("رقم البطاقة ID No.", deliveredBy.id_number),
        cell("شركة الرافعة Tow Company", deliveredBy.towing_company),
        cell("رقم لوحة الرافعة Tow Plate No.", [deliveredBy.towing_plate, deliveredBy.towing_country].filter(Boolean).join(" - ")),
      ].join("")
    : [
        cell(deliveryType === "driver" ? "اسم السائق Driver Name" : "اسم العميل/المالك Customer / Owner", deliveredBy.full_name),
        cell("رقم الهاتف Contact No.", deliveredBy.phone),
        cell("رقم البطاقة ID No.", deliveredBy.id_number),
      ].join("");
  const damageMapImageUrl = typeof window !== "undefined"
    ? new URL("/assets/vehicle-damage-map.png", window.location.origin).toString()
    : "/assets/vehicle-damage-map.png";

  return `<!doctype html><html lang="${language}" dir="${english ? "ltr" : "rtl"}"><head><meta charset="utf-8"/>
  <title>${htmlEscape(entry.entry_number)}</title>
  <style>
    @page{size:A4 portrait;margin:5mm}
    *{box-sizing:border-box}
    html,body{margin:0;background:#fff;color:#071d3a;font-family:Arial,Tahoma,sans-serif;-webkit-print-color-adjust:exact;print-color-adjust:exact}
    body{font-size:10.5px;line-height:1.3}.page{width:200mm;min-height:287mm;margin:0 auto;border:1px solid #9aa8b8;padding:2mm;background:#fff;overflow:visible}
    .top{display:grid;grid-template-columns:54mm 1fr 49mm;align-items:center;gap:3mm;margin-bottom:1mm}.brand{display:grid;grid-template-columns:18mm 1fr;gap:2mm;align-items:center;direction:ltr;text-align:left}
    .brand img{width:17mm;height:17mm;object-fit:contain}.logo-fallback{font-weight:900;color:#0b3b78;text-align:center;font-size:11px;line-height:1}.brand h2{font-size:11px;margin:0;color:#061c3c;line-height:1.2}.brand p{font-size:8.5px;margin:.6mm 0 0;color:#23364f}
    .doc-title{text-align:center}.doc-title h1{font-size:15px;margin:0 0 1mm;line-height:1.25}.doc-title h2{font-size:13px;margin:0;letter-spacing:.2px}.entry-box{border:1px solid #9aa8b8;border-radius:2mm;text-align:center;overflow:hidden;direction:ltr}
    .entry-box .label{font-weight:700;padding:.8mm;background:#f8fafc;border-bottom:1px solid #cbd5e1;font-size:8.5px}.entry-box .num{font-size:15px;font-weight:900;padding:1.3mm 1mm}.barcode{height:8mm;margin:0 4mm 1mm;display:flex;align-items:center;justify-content:center;overflow:hidden}.barcode svg{display:block;width:100%;height:8mm}.barcode-fallback{width:100%;height:8mm;background:repeating-linear-gradient(90deg,#111 0 1px,#fff 1px 2px,#111 2px 4px,#fff 4px 6px,#111 6px 7px,#fff 7px 9px)}
    .thin-table,.damage-table{width:100%;border-collapse:collapse;table-layout:fixed;margin-bottom:1mm}.thin-table td,.thin-table th,.damage-table td,.damage-table th{border:1px solid #b8c2cf;padding:.7mm .9mm;text-align:center;vertical-align:middle}.thin-table span,.damage-table span{display:block;font-weight:700;font-size:8.5px;color:#111827}.thin-table strong{display:block;font-size:10.5px;margin-top:.4mm;color:#020817;overflow-wrap:anywhere}.important-value{color:${highlightColor}!important;font-size:11px!important;font-weight:900!important}
    .section-title{background:#082a59;color:#fff;text-align:center;font-weight:800;padding:.8mm;margin:1.5mm 0 0;font-size:9px}.section-title b{font-size:8.5px;margin-inline-start:1mm}.tri-grid{display:grid;grid-template-columns:minmax(0,29fr) minmax(0,31fr) minmax(0,40fr);gap:1.3mm;margin-top:1.5mm}.box{border:1px solid #b8c2cf;min-height:38mm}.box h3{background:#082a59;color:#fff;margin:0;padding:1mm;text-align:center;font-size:9px}.box p{margin:0;padding:1.1mm;border-bottom:1px solid #e2e8f0;min-height:7mm}
    .review-return{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);min-height:0;margin-top:1mm}.review-return h3,.review-return .review-wide{grid-column:1/-1}.review-return p{min-height:0;padding:.6mm .9mm;white-space:pre-wrap;overflow-wrap:anywhere}.review-return h3{min-height:6mm;line-height:1.6;padding:1mm;display:flex;align-items:center;justify-content:center}.review-return p:nth-of-type(even){border-inline-end:1px solid #e2e8f0}
    .damage-map{height:52mm;background:#fff;display:flex;align-items:center;justify-content:center;overflow:visible}.damage-map-stage{position:relative;height:100%;aspect-ratio:944/1676;max-width:100%;flex:0 0 auto}.damage-map-image{position:absolute;inset:0;width:100%;height:100%;display:block}
    .damage-dot{position:absolute;z-index:2;display:flex;align-items:center;justify-content:center;width:4.6mm;height:4.6mm;border-radius:50%;font-size:6px;font-weight:800;background:#fff;border:1.2px solid #ef4444;color:#ef4444;transform:translate(-50%,-50%)}.dot-1{border-color:#f59e0b;color:#b45309}.dot-2{border-color:#22c55e;color:#15803d}.dot-3{border-color:#2563eb;color:#1d4ed8}.legend{display:flex;gap:1mm;justify-content:center;font-size:6px;margin-top:.5mm}.legend span{display:inline-flex;align-items:center;gap:.5mm}.legend i{width:3mm;height:3mm;border-radius:50%;border:1px solid currentColor;display:inline-block}
    .damage-table{margin:0}.damage-table th{background:#f8fafc;font-size:8.5px}.damage-table td{font-size:9px;height:7.5mm}.lower{display:grid;grid-template-columns:minmax(0,27fr) minmax(0,37fr) minmax(0,36fr);gap:1.3mm;margin-top:1.5mm}.contents-table{width:100%;border-collapse:collapse;table-layout:fixed}.contents-table td{border:1px solid #cbd5e1;padding:1mm;text-align:center;font-size:8.5px}.check{font-size:11px;color:#15803d;font-weight:900}
    .photos{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:1mm;padding:1mm}.photo-cell{height:18mm;border:1px solid #d6dde7;text-align:center;overflow:hidden;background:#f8fafc}.photo-title{font-size:7.5px;min-height:4mm;line-height:1.2;background:#fff;padding:.5mm .2mm}.photo-cell img{width:100%;height:14mm;object-fit:cover}.photo-empty{font-size:8px;color:#64748b;padding-top:5mm}.declaration{padding:1.4mm;font-size:9px;line-height:1.3;text-align:justify}.declaration p{margin:0 0 1mm}.declaration p.en{direction:ltr;text-align:left}
    .sign-row{display:grid;grid-template-columns:1fr 1fr 1fr;border:1px solid #cbd5e1;border-top:0;margin-top:1.5mm}.sig{min-height:21mm;text-align:center;border-inline-start:1px solid #cbd5e1;padding:1.2mm}.sig:first-child{border-inline-start:0}.sig h4{margin:0 0 1mm;font-size:9px}.sig img{max-width:35mm;max-height:12mm;object-fit:contain}.sig .line{height:10mm;border-bottom:1px solid #334155;margin:1mm 7mm}.stamp img{max-width:25mm;max-height:15mm;object-fit:contain}.sig-meta{display:flex;justify-content:space-around;border-top:1px solid #e2e8f0;padding-top:.8mm;font-size:8px}.sig-meta span{white-space:nowrap}.footer{text-align:center;font-size:8px;margin-top:1.2mm;color:#475569}
    @media screen{body{background:#e5e7eb;padding:8mm}.page{box-shadow:0 2px 12px rgba(15,23,42,.18)}}@media print{body{background:#fff}.page{box-shadow:none;margin:0;page-break-after:auto}}
  </style></head><body><main class="page" data-pdf-fixed-form="vehicle-entry">
    <section class="top"><div class="brand">${logo}<div>${english ? "" : `<h2>${htmlEscape(companyNameAr)}</h2>`}<h2>${htmlEscape(companyNameEn)}</h2><p>Specialized Car Maintenance Center</p></div></div><div class="doc-title"><h1>${text("نموذج دخول واستلام مركبة", "VEHICLE ENTRY & RECEIPT FORM")}</h1>${english ? "" : '<h2>VEHICLE ENTRY & RECEIPT FORM</h2>'}</div><div class="entry-box"><div class="label">${text("رقم الدخول / Entry No.", "Entry No.")}</div><div class="num">${htmlEscape(entry.entry_number)}</div><div class="barcode">${barcodeSvg || '<div class="barcode-fallback"></div>'}</div></div></section>
<table class="thin-table"><tr>${cell("تاريخ الدخول Date & Time", `${arrivalDate}   ${arrivalTime}`)}${cell("طريقة الوصول Arrival By", pdfControlledLabel(entry.arrival_method || "-", "arrivalMethod", language))}${cell(text("موقع المركبة عند الدخول", "Vehicle location at intake"), intakePresentation.locationAtIntake)}${cell("الموظف المستلم Received By", entry.received_by_name || "-")}</tr></table>
    ${title(1, "بيانات المطالبة", "CLAIM INFORMATION")}<table class="thin-table"><tr>${cell("رقم المطالبة Claim No.", insurance.claim_number || entry.claim?.claim_number)}${cell("شركة التأمين Insurance Company", insurance.company_name || insurance.insurance_company_name || entry.insurance_company?.name)}${cell("موظف التأمين Insurance Officer", insurance.employee_name)}${cell("رقم تقرير الشرطة ROP No.", insurance.police_report_number)}${cell("رقم أمر الإصلاح Repair Order No.", insurance.lpo_number)}</tr></table>
    ${title(2, "بيانات المركبة", "VEHICLE INFORMATION")}<table class="thin-table"><tr><td><span>${text("رقم اللوحة Plate No.", "Plate No.")}</span><strong class="important-value">${htmlEscape(plate || "-")}</strong></td>${cell("الدولة Country", vehicle.plate_country || "Oman")}<td><span>${text("الماركة Make", "Make")}</span><strong class="important-value">${htmlEscape(vehicle.brand || vehicle.make || "-")}</strong></td>${cell("الموديل Model", vehicle.model)}${cell("سنة الصنع Year", vehicle.year)}${cell("اللون Color", vehicle.color)}</tr><tr><td><span>${text("رقم الهيكل VIN", "VIN")}</span><strong class="important-value">${htmlEscape(vehicle.vin_number || vehicle.vin || "-")}</strong></td>${cell(text("قراءة العداد (كم)", "Odometer (km)"), intakePresentation.odometer)}${cell(text("حالة التشغيل", "Running Condition"), vehicleRunningStatusLabel(condition.running_status, language))}${cell(text("وصف حالة المركبة", "Vehicle condition"), condition.condition_description)}${cell("اسم عميل الزيارة Visit Customer", customer.name)}${cell("رقم الهاتف Contact No.", customer.phone)}</tr></table>
    ${title(3, "بيانات الشخص الذي أدخل المركبة", "VEHICLE DELIVERED BY")}<table class="thin-table"><tr>${deliveryCells}</tr></table>
    ${condition.review_return ? `<section class="box review-return"><h3>${text("زيارة مراجعة بعد التسليم", "Review visit after delivery")}</h3><p class="review-wide">${htmlEscape(condition.review_return.source_entry_number)} / ${htmlEscape(condition.review_return.source_handover_number)}</p><p><b>${text("سبب الرجوع", "Reason for return")}</b>: ${htmlEscape(condition.review_return.reason)}</p><p><b>${text("حالة المركبة عند الرجوع", "Condition on return")}</b>: ${htmlEscape(condition.review_return.arrival_condition)}</p><p><b>${text("ملاحظات المراجعة", "Review notes")}</b>: ${htmlEscape(condition.review_return.notes)}</p><p><b>${text("حالة التشغيل", "Running Condition")}</b>: ${htmlEscape(vehicleRunningStatusLabel(condition.running_status || condition.review_return.running_status, language))}</p><p class="review-wide"><b>${text("أضرار جديدة واضحة", "Clear new visible damage")}</b>: ${htmlEscape(condition.review_return.new_damage === true ? text("نعم", "Yes") : condition.review_return.new_damage === false ? text("لا", "No") : text("غير مسجل", "Not recorded"))} ${htmlEscape(condition.review_return.new_damage_notes || "")}</p></section>` : ""}
    <section class="tri-grid"><div class="box"><h3>${text("4. وصف الحادث والأضرار الظاهرة", "4. Accident Description & Visible Damages")}</h3><p><b>Accident Description</b><br/>${htmlEscape(condition.incident_description || "-")}</p><p><b>Visible Damages</b><br/>${htmlEscape(condition.visible_damage || "-")}</p><p><b>Previous Damages</b><br/>${htmlEscape(condition.previous_damage || "-")}</p><p><b>Additional Notes</b><br/>${htmlEscape(condition.additional_notes || condition.mechanical_notes || "-")}</p></div><div class="box"><h3>${text("5. خريطة الأضرار DAMAGE MAP", "5. DAMAGE MAP")}</h3><div class="damage-map"><div class="damage-map-stage"><img class="damage-map-image" src="${htmlEscape(damageMapImageUrl)}" alt="Vehicle damage map" />${markDots}</div></div><div class="legend"><span><i></i>Impact</span><span><i></i>Broken</span><span><i></i>Scratch</span><span><i></i>Dent</span></div></div><div class="box"><h3>${text("Damage Details تفاصيل الأضرار", "Damage Details")}</h3><table class="damage-table"><thead><tr><th>No.</th><th>Damage Type</th><th>Affected Part</th><th>Notes</th></tr></thead><tbody>${damageRows}</tbody></table></div></section>
    ${buildVehicleEntryTechnicalDeclarationSummaryHtml(entry, language)}
    <section class="lower"><div class="box"><h3>${text("6. محتويات المركبة VEHICLE CONTENTS", "6. VEHICLE CONTENTS")}</h3><table class="contents-table"><tr><td>Keys<br/><b>${htmlEscape(contents.keys_count || "-")}</b></td><td>Personal Items<br/><b>${yn(contents.personal_items)}</b></td></tr><tr><td>Registration Card<br/><b>${contents.registration_card ? '<span class="check">✓</span>' : '-'}</b></td><td>Number Plates<br/><b>${contents.front_plate || contents.rear_plate ? '<span class="check">✓</span>' : '-'}</b></td></tr><tr><td>Spare Tire<br/><b>${contents.spare_tire ? '<span class="check">✓</span>' : '-'}</b></td><td>Fuel Level<br/><b>${htmlEscape(pdfControlledLabel(contents.fuel_level || "-", "fuelLevel", language))}</b></td></tr><tr><td>Tools & Jack<br/><b>${contents.tools_jack ? '<span class="check">✓</span>' : '-'}</b></td><td>Fire Extinguisher<br/><b>${contents.fire_extinguisher ? '<span class="check">✓</span>' : '-'}</b></td></tr></table></div><div class="box"><h3>${text("7. صور المركبة عند الدخول VEHICLE PHOTOS AT ENTRY", "7. VEHICLE PHOTOS AT ENTRY")}</h3><div class="photos">${photoCells}</div></div><div class="box"><h3>${text("8. الإقرار DECLARATION", "8. DECLARATION")}</h3><div class="declaration">${english ? "" : `<p>${htmlEscape(entry.declaration_ar || VEHICLE_ENTRY_DECLARATION_AR)}</p>`}<p class="en">${htmlEscape(entry.declaration_en || VEHICLE_ENTRY_DECLARATION_EN)}</p></div></div></section>
    <section class="sign-row"><div class="sig"><h4>${text("توقيع الشخص الذي أدخل المركبة<br/>Signature of Vehicle Delivered By", "Signature of Vehicle Delivered By")}</h4>${deliveredBySignature?.signature_data_url ? `<img src="${htmlEscape(deliveredBySignature.signature_data_url)}" />` : '<div class="line"></div>'}<div class="sig-meta"><span>${htmlEscape(signedClock(deliveredBySignature))}</span></div></div><div class="sig"><h4>${text("توقيع موظف الاستلام<br/>Signature of Receiver", "Signature of Receiver")}</h4>${receiverSignature?.signature_data_url ? `<img src="${htmlEscape(receiverSignature.signature_data_url)}" />` : '<div class="line"></div>'}<div class="sig-meta"><span>${htmlEscape(signedClock(receiverSignature))}</span></div></div><div class="sig stamp"><h4>${text("ختم الشركة<br/>Company Stamp", "Company Stamp")}</h4>${stamp || '<div class="line"></div>'}</div></section>
    <footer class="footer">Note: This is an electronic form and is considered valid without signature if it bears the company stamp. - ${htmlEscape(companyNameEn)} - ${now.getFullYear()}</footer>
  </main></body></html>`;
}
