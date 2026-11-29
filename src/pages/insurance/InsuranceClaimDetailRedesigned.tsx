import { useMemo, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import {
  AlertCircle,
  Building2,
  CalendarClock,
  Car,
  ChevronDown,
  ChevronUp,
  CheckCircle2,
  ClipboardCheck,
  FileText,
  History,
  Image,
  Mail,
  MapPin,
  Paperclip,
  Pencil,
  Phone,
  Printer,
  Receipt,
  Save,
  Search,
  Send,
  ShieldCheck,
  Upload,
  User,
  Wrench,
} from "lucide-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { supabase } from "@/integrations/supabase/client";
import { useClaim } from "@/hooks/useInsuranceClaims";
import { useCreateInsuranceInvoice, useInsuranceInvoices } from "@/hooks/useInsuranceInvoices";
import { insuranceInvoiceError, readInsuranceBillingEvidence } from "@/lib/insuranceInvoiceEligibility";
import { splitVatInclusiveAmount } from "@/lib/workOrderCosting";
import { usePaymentsByClaim } from "@/hooks/useClaimPayments";
import { useClaimDocuments } from "@/hooks/useClaimDocuments";
import { displayCustomerCode } from "@/lib/customerCode";
import { parseMoneyInput } from "@/lib/formatters/numberFormat";
import { isUuid } from "@/lib/uuid";
import { saveWorkOrderToCloud, type WorkOrder } from "@/lib/workOrdersStore";
import { resolveClaimVehicleForWorkOrder } from "@/lib/claimVehicleResolver";
import {
  addUnifiedVehicleMedia,
  fetchUnifiedOperationalState,
  listUnifiedVehicleMedia,
  mergeUnifiedOperationalState,
  upsertUnifiedOperationalState,
} from "@/lib/claimWorkOrderUnified";
import { queryKeys } from "@/lib/queryKeys";
import { getClaimMedia } from "@/lib/insurance/claimMediaService";
import { mediaStorageKey } from "@/lib/vehicleMediaUrls";

const PRIMARY = "#0f2f57";
const GOLD = "#c69b43";
const VAT_RATE = 0.05;

type StageKey =
  | "received_at"
  | "claim_registered_at"
  | "inspection_at"
  | "insurance_approved_at"
  | "repair_started_at"
  | "quality_checked_at"
  | "delivered_at"
  | "invoice_collected_at";

const STAGES: Array<{ key: StageKey; label: string; icon: string }> = [
  { key: "received_at", label: "استلام المركبة", icon: "📥" },
  { key: "claim_registered_at", label: "تسجيل المطالبة", icon: "📄" },
  { key: "inspection_at", label: "المعاينة والتقدير", icon: "🔎" },
  { key: "insurance_approved_at", label: "موافقة التأمين", icon: "✅" },
  { key: "repair_started_at", label: "الإصلاح", icon: "🔧" },
  { key: "quality_checked_at", label: "فحص الجودة", icon: "🧪" },
  { key: "delivered_at", label: "التسليم", icon: "🚗" },
  { key: "invoice_collected_at", label: "الفاتورة والتحصيل", icon: "🧾" },
];

const LOCATION_OPTIONS = [
  "مع العميل / خارج الورشة",
  "ساحة الانتظار",
  "منطقة الفحص",
  "قسم السمكرة والشاصي",
  "قسم الصبغ والفرن",
  "قسم الميكانيك",
  "قسم الكهرباء",
  "منطقة التسليم",
  "خارج الورشة — تم التسليم",
];

const EMAIL_TEMPLATES = [
  "تقرير الفحص",
  "طلب اعتماد المطالبة",
  "طلب إصدار LPO",
  "إرسال أوراق التسليم",
  "إرسال الفاتورة النهائية",
  "متابعة الدفع",
  "رسالة مخصصة",
];

const safe = (value: unknown, fallback = "—") => {
  if (value === null || value === undefined || value === "") return fallback;
  return String(value);
};

const dateOnly = (value?: string | null) => (value ? String(value).slice(0, 10) : "");

const omr = (value: number) =>
  new Intl.NumberFormat("en-US", {
    minimumFractionDigits: 3,
    maximumFractionDigits: 3,
  }).format(Number.isFinite(value) ? value : 0) + " OMR";

const toIsoOrNull = (value: string) => (value ? new Date(value).toISOString() : null);

function extractLpoFromNotes(notes?: string | null) {
  const text = notes || "";
  return {
    number: text.match(/\[LPO:([^\]]+)\]/)?.[1]?.trim() || "",
    date: text.match(/\[LPO_DATE:([^\]]+)\]/)?.[1]?.trim() || "",
    amount: text.match(/\[LPO_AMOUNT:([^\]]+)\]/)?.[1]?.trim() || "",
    note: text.match(/\[LPO_NOTE:([^\]]+)\]/)?.[1]?.trim() || "",
    file: text.match(/\[LPO_FILE:([^\]]+)\]/)?.[1]?.trim() || "",
    fileName: text.match(/\[LPO_FILE_NAME:([^\]]+)\]/)?.[1]?.trim() || "",
    receivedAt: text.match(/\[LPO_RECEIVED_AT:([^\]]+)\]/)?.[1]?.trim() || "",
  };
}

function appendClaimNote(existing: string | null | undefined, markers: Record<string, unknown>) {
  const lines = Object.entries(markers)
    .filter(([, value]) => value !== null && value !== undefined && String(value).trim() !== "")
    .map(([key, value]) => `[${key}:${String(value).replace(/\]/g, ")")}]`);
  if (!lines.length) return existing || "";
  return [existing || "", ...lines].filter(Boolean).join("\n");
}

function getMissingColumn(error: any) {
  const text = [error?.message, error?.details, error?.hint, error?.code].filter(Boolean).join(" ");
  return text.match(/'([^']+)' column/)?.[1] || text.match(/column "([^"]+)"/)?.[1] || null;
}

async function insertTimeline(claim: any, action: string, details: Record<string, unknown>) {
  if (!claim?.id || !claim?.tenant_id) return;
  const payload: Record<string, unknown> = {
    tenant_id: claim.tenant_id,
    claim_id: claim.id,
    vehicle_id: claim.vehicle_id || null,
    action,
    category: "claim_detail",
    details,
  };
  const { error } = await supabase.from("claim_audit_logs").insert(payload as any);
  if (error) {
    // Timeline must not break the business action. Surface only in console.
    console.warn("[claim timeline] insert failed", error.message);
  }
}

async function updateClaimColumns(
  id: string,
  updates: Record<string, unknown>,
  fallback?: { existingNotes?: string | null; markers?: Record<string, unknown> },
) {
  let payload = { ...updates };
  const ignoredColumns: string[] = [];

  for (let attempt = 0; attempt < 12; attempt += 1) {
    if (!Object.keys(payload).length) break;
    const { data, error } = await supabase
      .from("insurance_claims" as any)
      .update(payload)
      .eq("id", id)
      .select("*")
      .single();
    if (!error) {
      if (ignoredColumns.length && fallback?.markers) {
        await supabase
          .from("insurance_claims" as any)
          .update({ notes: appendClaimNote((data as any)?.notes ?? fallback.existingNotes, fallback.markers) })
          .eq("id", id);
      }
      return data as any;
    }

    const missingColumn = getMissingColumn(error);
    if (missingColumn && Object.prototype.hasOwnProperty.call(payload, missingColumn)) {
      ignoredColumns.push(missingColumn);
      const { [missingColumn]: _removed, ...rest } = payload;
      payload = rest;
      continue;
    }
    throw error;
  }

  if (fallback?.markers) {
    const { data, error } = await supabase
      .from("insurance_claims" as any)
      .update({ notes: appendClaimNote(fallback.existingNotes, fallback.markers) })
      .eq("id", id)
      .select("*")
      .single();
    if (error) throw error;
    return data as any;
  }

  if (ignoredColumns.length) {
    throw new Error(`Missing insurance_claims columns in schema cache: ${ignoredColumns.join(", ")}`);
  }
  return null;
}

async function findLinkedWorkOrder(claim: any) {
  if (!claim) return null;
  const baseSelect = "id, order_number, status, customer_id, vehicle_id";
  if (claim.job_order?.id || claim.job_order?.order_number) return claim.job_order;
  if (claim.job_order_id) {
    const { data } = await supabase.from("job_orders" as any).select(baseSelect).eq("id", claim.job_order_id).maybeSingle();
    if (data) return data;
  }
  const attempts: Array<() => Promise<any>> = [
    async () => await supabase.from("job_orders" as any).select(baseSelect).eq("claim_id", claim.id).maybeSingle(),
    async () => await supabase.from("job_orders" as any).select(baseSelect).eq("insurance_claim_id", claim.id).maybeSingle(),
    async () => await supabase.from("job_orders" as any).select(baseSelect).eq("claim_number", claim.claim_number).maybeSingle(),
    async () => await supabase.from("job_orders" as any).select(baseSelect).ilike("description", `%${claim.claim_number}%`).limit(1).maybeSingle(),
  ];
  for (const attempt of attempts) {
    try {
      const { data, error } = await attempt();
      if (!error && data) return data;
    } catch {
      // Production schemas may not have every historical linking column.
    }
  }
  if (claim.vehicle_id && claim.customer_id) {
    const { data } = await supabase
      .from("job_orders" as any)
      .select(baseSelect)
      .eq("vehicle_id", claim.vehicle_id)
      .eq("customer_id", claim.customer_id)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (data) return data;
  }
  return null;
}

function SectionTitle({ icon, title }: { icon: React.ReactNode; title: string }) {
  return (
    <div className="mb-4 flex items-center gap-2 border-b pb-3" style={{ color: PRIMARY }}>
      {icon}
      <h2 className="text-base font-extrabold">{title}</h2>
    </div>
  );
}

function InfoField({ label, value, mono }: { label: string; value: React.ReactNode; mono?: boolean }) {
  return (
    <div className="rounded-xl border bg-slate-50/70 p-3">
      <div className="mb-1 text-[11px] font-extrabold text-muted-foreground">{label}</div>
      <div className={mono ? "font-mono text-sm font-bold" : "text-sm font-bold text-slate-900"}>{value || "—"}</div>
    </div>
  );
}

export default function InsuranceClaimDetailRedesigned() {
  const { id, claimId } = useParams();
  const currentId = claimId || id;
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { data: rawClaim, isLoading, error } = useClaim(currentId);
  const { data: documentsRows = [] } = useClaimDocuments(currentId);
  const { data: payments = [] } = usePaymentsByClaim(currentId);
  const { data: invoices = [] } = useInsuranceInvoices();
  const createInsuranceInvoice = useCreateInsuranceInvoice();
  const lpoFileRef = useRef<HTMLInputElement>(null);
  const photoFileRef = useRef<HTMLInputElement>(null);
  const docFileRef = useRef<HTMLInputElement>(null);

  const [locationOpen, setLocationOpen] = useState(false);
  const [inspectionOpen, setInspectionOpen] = useState(false);
  const [emailOpen, setEmailOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [documentOpen, setDocumentOpen] = useState(false);
  const [locationSection, setLocationSection] = useState("");
  const [locationBay, setLocationBay] = useState("");
  const [locationNote, setLocationNote] = useState("");
  const [inspectionSearch, setInspectionSearch] = useState("");
  const [emailTemplate, setEmailTemplate] = useState("طلب إصدار LPO");
  const [emailTo, setEmailTo] = useState("");
  const [emailCc, setEmailCc] = useState("");
  const [emailBody, setEmailBody] = useState("");
  const [lpoNumber, setLpoNumber] = useState("");
  const [lpoDate, setLpoDate] = useState("");
  const [lpoAmount, setLpoAmount] = useState("");
  const [costOpen, setCostOpen] = useState(true);
  const [docType, setDocType] = useState("other");
  const [docName, setDocName] = useState("");
  const [editClaimNumber, setEditClaimNumber] = useState("");
  const [editInsuranceCompany, setEditInsuranceCompany] = useState("");
  const [editApprovedAmount, setEditApprovedAmount] = useState("");
  const [editOwnerName, setEditOwnerName] = useState("");
  const [editOwnerPhone, setEditOwnerPhone] = useState("");
  const [workOrderSaving, setWorkOrderSaving] = useState(false);
  const [operationalDatesOpen, setOperationalDatesOpen] = useState(false);
  const [operationalDatesReason, setOperationalDatesReason] = useState("");
  const [operationalDatesDraft, setOperationalDatesDraft] = useState({
    estimate_date: "",
    vehicle_received_at: "",
    work_started_at: "",
    vehicle_delivered_at: "",
  });

  const { data: unifiedOperationalState = null } = useQuery({
    queryKey: queryKeys.claimOperation(currentId),
    enabled: !!currentId,
    queryFn: () => fetchUnifiedOperationalState({ claimId: currentId }),
  });

  const claim = useMemo(
    () => (rawClaim ? mergeUnifiedOperationalState(rawClaim as any, unifiedOperationalState) : rawClaim),
    [rawClaim, unifiedOperationalState],
  );

  const { data: unifiedMedia = [] } = useQuery({
    queryKey: queryKeys.vehicleMedia.claim(currentId, (claim as any)?.job_order_id, (claim as any)?.vehicle_id),
    enabled: !!currentId,
    queryFn: async () => {
      const rows = await listUnifiedVehicleMedia({
        claimId: currentId,
        workOrderId: (claim as any)?.job_order_id || (claim as any)?.auto_job_order_id || null,
      });
      if (rows.some((media) => media.media_type === "image" && media.claim_id === currentId)) return rows;
      const fallback = await getClaimMedia(currentId);
      return [...rows, ...fallback.filter((media) => media.media_type === "image")];
    },
  });

  const { data: timeline = [] } = useQuery({
    queryKey: queryKeys.claimAudit(currentId),
    enabled: !!currentId,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("claim_audit_logs")
        .select("id, action, category, details, created_at, user_id")
        .eq("claim_id", currentId!)
        .order("created_at", { ascending: false })
        .limit(60);
      if (error) throw error;
      return (data || []) as any[];
    },
  });

  const linkedInvoice = useMemo(
    () => invoices.find((invoice) => invoice.status !== "cancelled" && (
      invoice.claim_id === currentId || (currentId && invoice.covered_claim_ids?.includes(currentId))
    )),
    [invoices, currentId],
  );

  const customer = (claim as any)?.customer || null;
  const vehicle = (claim as any)?.vehicle || null;
  const embeddedWorkOrder = (claim as any)?.job_order || null;
  const { data: resolvedWorkOrder } = useQuery({
    queryKey: queryKeys.claimLinkedWorkOrder(currentId),
    enabled: !!claim,
    queryFn: () => findLinkedWorkOrder(claim),
  });
  const workOrder = resolvedWorkOrder || embeddedWorkOrder || null;
  const inlineVehicle = {
    make: (claim as any)?.vehicle_make,
    model: (claim as any)?.vehicle_model,
    plate: (claim as any)?.vehicle_plate,
    year: (claim as any)?.vehicle_year,
    color: (claim as any)?.vehicle_color,
    vin: (claim as any)?.vehicle_vin,
  };

  const vehicleName = [vehicle?.brand || inlineVehicle.make, vehicle?.model || inlineVehicle.model, vehicle?.year || inlineVehicle.year]
    .filter(Boolean)
    .join(" ");
  const plate = [vehicle?.plate_number || inlineVehicle.plate, vehicle?.plate_letters].filter(Boolean).join(" ");
  const cover = vehicle?.vehicle_cover_image_url || vehicle?.vehicle_thumbnail_url || "";
  const lpoFromNotes = extractLpoFromNotes(claim?.notes);
  const effectiveLpo = {
    number: (claim as any)?.lpo_number || lpoNumber || lpoFromNotes.number,
    date: dateOnly((claim as any)?.lpo_received_at) || dateOnly((claim as any)?.lpo_date) || lpoDate || lpoFromNotes.receivedAt || lpoFromNotes.date,
    amount: (claim as any)?.lpo_amount ? String((claim as any).lpo_amount) : lpoAmount || lpoFromNotes.amount,
    file: (claim as any)?.lpo_file_url || lpoFromNotes.file || "",
    fileName: (claim as any)?.lpo_file_name || lpoFromNotes.fileName || "",
  };
  const hasLpo = !!(effectiveLpo.number || effectiveLpo.file);

  const subtotal = parseMoneyInput(String(claim?.approved_amount ?? claim?.estimated_amount ?? 0)) || 0;
  const vat = Math.round(subtotal * VAT_RATE * 1000) / 1000;
  const total = Math.round((subtotal + vat) * 1000) / 1000;
  const paid = payments.reduce((sum: number, p: any) => sum + (Number(p.amount) || 0), 0);
  const remaining = Math.max(0, total - paid);
  const hasItemizedParts = Array.isArray(claim?.needed_parts) && claim!.needed_parts.some((p) => p.name?.trim());
  const laborCharges = 0;
  const partsCharges = 0;
  const claimPhotoUrls = useMemo(() => {
    const urls = new Map<string, string>();
    for (const media of unifiedMedia) {
      if (media.media_type !== "image") continue;
      const url = media.url || media.public_url;
      if (url) urls.set(mediaStorageKey(media.storage_bucket, media.storage_path), url);
    }
    return Array.from(urls.values());
  }, [unifiedMedia]);

  const missingDocs = [
    !hasLpo ? "LPO" : "",
    documentsRows.length === 0 && !claim?.documents?.length ? "المستندات" : "",
    !linkedInvoice ? "فاتورة التأمين" : "",
  ].filter(Boolean);

  const statusText = (() => {
    if (linkedInvoice && remaining <= 0) return "Closed";
    if (linkedInvoice) return "Invoice Issued - Payment Pending";
    if (hasLpo) return "LPO Received - Invoice Pending";
    if (dateOnly((claim as any)?.delivered_at)) return "Delivered - Waiting LPO";
    if (claim?.status === "approved") return "Repair In Progress";
    return safe(claim?.status, "Pending");
  })();

  const emailSubject = `Claim ${safe(claim?.claim_number)} | ${safe(workOrder?.order_number)} | Plate ${safe(plate)} | ${safe(vehicleName)}`;

  const refreshClaim = async () => {
    await queryClient.invalidateQueries({ queryKey: queryKeys.insuranceClaims.detail(currentId) });
    await queryClient.invalidateQueries({ queryKey: queryKeys.insuranceClaims.all });
    await queryClient.invalidateQueries({ queryKey: queryKeys.claimAudit(currentId) });
    await queryClient.invalidateQueries({ queryKey: queryKeys.claimLinkedWorkOrder(currentId) });
    await queryClient.invalidateQueries({ queryKey: queryKeys.claimOperation(currentId) });
    await queryClient.invalidateQueries({ queryKey: queryKeys.vehicleMedia.claimAll });
  };

  const operationalDates = {
    estimate_date: dateOnly((claim as any)?.estimate_date || (claim as any)?.incident_date || (claim as any)?.created_at),
    vehicle_received_at: dateOnly((claim as any)?.vehicle_received_at || (claim as any)?.workshop_arrival_date || (claim as any)?.received_at),
    work_started_at: dateOnly((claim as any)?.work_started_at || (claim as any)?.repair_started_at),
    vehicle_delivered_at: dateOnly((claim as any)?.vehicle_delivered_at || (claim as any)?.delivered_at),
  };

  function openOperationalDatesDialog() {
    setOperationalDatesDraft(operationalDates);
    setOperationalDatesReason("");
    setOperationalDatesOpen(true);
  }

  async function syncWorkOrderOperationalDates(patch: Record<string, unknown>) {
    const workOrderId = workOrder?.id || (claim as any)?.job_order_id || (claim as any)?.auto_job_order_id;
    if (!workOrderId) return;
    const woPatch: Record<string, unknown> = {};
    if ("vehicle_received_at" in patch) woPatch.vehicle_received_at = patch.vehicle_received_at;
    if ("work_started_at" in patch) woPatch.work_started_at = patch.work_started_at;
    if ("vehicle_delivered_at" in patch) woPatch.vehicle_delivered_at = patch.vehicle_delivered_at;
    if (!Object.keys(woPatch).length) return;
    try {
      await supabase.from("job_orders" as any).update(woPatch).eq("id", workOrderId);
    } catch (error) {
      console.warn("[claim operational dates] work order sync skipped", error);
    }
  }

  async function syncEstimateDateIfLinked(value: string | null) {
    const estimateId = (claim as any)?.source_estimate_id;
    if (!estimateId || !value) return;
    try {
      await supabase.from("estimates" as any).update({ estimate_date: value }).eq("id", estimateId);
    } catch (error) {
      console.warn("[claim operational dates] estimate date sync skipped", error);
    }
  }

  async function saveOperationalDates() {
    if (!currentId || !claim) return;
    if (!operationalDatesReason.trim()) {
      toast.error("سبب التعديل مطلوب");
      return;
    }
    const patch = {
      estimate_date: operationalDatesDraft.estimate_date || null,
      vehicle_received_at: toIsoOrNull(operationalDatesDraft.vehicle_received_at),
      vehicle_delivered_at: toIsoOrNull(operationalDatesDraft.vehicle_delivered_at),
      work_started_at: toIsoOrNull(operationalDatesDraft.work_started_at),
    };
    try {
      const { data: auth } = await supabase.auth.getUser();
      await updateClaimColumns(currentId, patch, {
        existingNotes: claim.notes,
        markers: {
          ESTIMATE_DATE: operationalDatesDraft.estimate_date || null,
          VEHICLE_RECEIVED_AT: operationalDatesDraft.vehicle_received_at || null,
          WORK_STARTED_AT: operationalDatesDraft.work_started_at || null,
          VEHICLE_DELIVERED_AT: operationalDatesDraft.vehicle_delivered_at || null,
        },
      });
      await upsertUnifiedOperationalState({
        tenantId: claim.tenant_id,
        claimId: currentId,
        workOrderId: workOrder?.id || (claim as any)?.job_order_id || (claim as any)?.auto_job_order_id || null,
        vehicleId: claim.vehicle_id || null,
        customerId: claim.customer_id || null,
        changedFrom: "claim",
        changedBy: auth.user?.id || null,
        patch: {
          vehicle_received_at: patch.vehicle_received_at,
          work_started_at: patch.work_started_at,
          work_completed_at: (claim as any)?.work_completed_at || null,
          vehicle_delivered_at: patch.vehicle_delivered_at,
        },
      });
      await syncWorkOrderOperationalDates(patch);
      await syncEstimateDateIfLinked(operationalDatesDraft.estimate_date || null);
      await insertTimeline(claim, "operational_dates_updated", {
        old: operationalDates,
        new: operationalDatesDraft,
        reason: operationalDatesReason.trim(),
      });
      await refreshClaim();
      setOperationalDatesOpen(false);
      toast.success("تم حفظ التواريخ التشغيلية");
    } catch (error: any) {
      toast.error(error?.message || "فشل حفظ التواريخ التشغيلية");
    }
  }

  const locationSyncPatch = (section: string, updatedAt: string) => {
    const normalized = section.trim();
    const isWithCustomer = normalized.includes("مع العميل");
    const isDelivered = normalized.includes("تم التسليم");
    const isOutside = normalized.includes("خارج الورشة");

    if (isDelivered) {
      return {
        delivered_at: (claim as any)?.delivered_at || updatedAt,
        vehicle_delivered_at: (claim as any)?.vehicle_delivered_at || updatedAt,
        vehicle_presence_status: "with_customer",
        status: "delivered",
      };
    }

    if (isWithCustomer || isOutside) {
      return {
        vehicle_presence_status: "with_customer",
      };
    }

    return {
      workshop_arrival_date: (claim as any)?.workshop_arrival_date || updatedAt,
      received_at: (claim as any)?.received_at || updatedAt,
      vehicle_received_at: (claim as any)?.vehicle_received_at || updatedAt,
      vehicle_presence_status: "in_workshop",
    };
  };

  const saveVehicleLocation = async () => {
    if (!currentId || !claim) return;
    if (!locationSection) {
      toast.error("حدد موقع المركبة أولًا");
      return;
    }
    const isOutsideLocation = locationSection.includes("خارج الورشة") || locationSection.includes("مع العميل");
    if (!isOutsideLocation && !locationBay.trim()) {
      toast.error("رقم الموقف/العنبر مطلوب إذا كانت المركبة داخل الورشة");
      return;
    }
    try {
      const { data: auth } = await supabase.auth.getUser();
      const updatedAt = new Date().toISOString();
      const locationPatch = {
        vehicle_location_section: locationSection,
        vehicle_location_bay: locationBay.trim() || null,
        vehicle_location_note: locationNote.trim() || null,
        vehicle_location_updated_at: updatedAt,
        vehicle_location_updated_by: auth.user?.id || null,
        ...locationSyncPatch(locationSection, updatedAt),
      };
      await updateClaimColumns(currentId, locationPatch, {
        existingNotes: claim.notes,
        markers: {
          VEHICLE_LOCATION_SECTION: locationSection,
          VEHICLE_LOCATION_BAY: locationBay.trim() || null,
          VEHICLE_LOCATION_NOTE: locationNote.trim() || null,
          VEHICLE_LOCATION_UPDATED_AT: updatedAt,
        },
      });
      await upsertUnifiedOperationalState({
        tenantId: claim.tenant_id,
        claimId: currentId,
        workOrderId: workOrder?.id || (claim as any)?.job_order_id || (claim as any)?.auto_job_order_id || null,
        vehicleId: claim.vehicle_id || null,
        customerId: claim.customer_id || null,
        changedFrom: "claim",
        changedBy: auth.user?.id || null,
        patch: {
          vehicle_location_section: locationSection,
          vehicle_location_bay: locationBay.trim() || null,
          vehicle_location_note: locationNote.trim() || null,
          vehicle_location_updated_at: updatedAt,
          vehicle_location_updated_by: auth.user?.id || null,
          vehicle_presence_status: (locationPatch as any).vehicle_presence_status || null,
          vehicle_received_at: (locationPatch as any).vehicle_received_at || (claim as any)?.vehicle_received_at || null,
          vehicle_delivered_at: (locationPatch as any).vehicle_delivered_at || (claim as any)?.vehicle_delivered_at || null,
          operational_status: (locationPatch as any).status || (claim as any)?.status || null,
        },
      });
      try {
        const workOrderId = workOrder?.id || (claim as any)?.job_order_id || (claim as any)?.auto_job_order_id;
        if (workOrderId) {
          await supabase.from("job_orders" as any).update({
            vehicle_location_section: locationSection,
            vehicle_location_bay: locationBay.trim() || null,
            vehicle_location_note: locationNote.trim() || null,
            vehicle_presence_status: (locationPatch as any).vehicle_presence_status || null,
            vehicle_received_at: (locationPatch as any).vehicle_received_at || undefined,
            vehicle_delivered_at: (locationPatch as any).vehicle_delivered_at || undefined,
          } as any).eq("id", workOrderId);
        }
      } catch (syncError) {
        console.warn("[claim location] work order sync skipped", syncError);
      }
      await insertTimeline(claim, "vehicle_location_updated", {
        section: locationSection,
        bay: locationBay.trim() || null,
        note: locationNote.trim() || null,
      });
      await refreshClaim();
      setLocationOpen(false);
      toast.success("تم تحديث موقع المركبة");
    } catch (e: any) {
      toast.error(e?.message || "فشل تحديث موقع المركبة");
    }
  };

  const approveClaim = async () => {
    if (!currentId || !claim) return;
    try {
      const { data: auth } = await supabase.auth.getUser();
      const approvedAt = new Date().toISOString();
      const resolvedVehicleId = await resolveClaimVehicleForWorkOrder({
        claimId: currentId,
        customerId: claim.customer_id,
        vehicleId: claim.vehicle_id,
        plate: inlineVehicle.plate || plate,
        make: vehicle?.brand || inlineVehicle.make,
        model: vehicle?.model || inlineVehicle.model,
        year: vehicle?.year || inlineVehicle.year,
        color: vehicle?.color || inlineVehicle.color,
        vin: (vehicle as any)?.vin_number || (vehicle as any)?.vin || inlineVehicle.vin,
      });
      await updateClaimColumns(currentId, {
        status: "approved",
        approved_at: approvedAt,
        insurance_approved_at: (claim as any).insurance_approved_at || approvedAt,
        vehicle_id: resolvedVehicleId,
      });
      await upsertUnifiedOperationalState({
        tenantId: claim.tenant_id,
        claimId: currentId,
        workOrderId: workOrder?.id || (claim as any)?.job_order_id || (claim as any)?.auto_job_order_id || null,
        vehicleId: resolvedVehicleId,
        customerId: claim.customer_id || null,
        changedFrom: "claim",
        changedBy: auth.user?.id || null,
        patch: {
          operational_status: "approved",
          insurance_approval_status: "approved",
          repair_stage: (claim as any)?.repair_stage || "approved",
        },
      });
      await insertTimeline(claim, "claim_approved", { claim_number: claim.claim_number, approved_at: approvedAt });
      await refreshClaim();
      toast.success("تم اعتماد المطالبة");
    } catch (e: any) {
      toast.error(e?.message || "فشل اعتماد المطالبة");
    }
  };

  const openOrCreateWorkOrder = async () => {
    if (!claim || !currentId) return;
    if (workOrder?.order_number || workOrder?.id) {
      navigate(`/work-orders/${workOrder.order_number || workOrder.id}`);
      return;
    }
    if (!claim.customer_id) {
      toast.error("لا يمكن إنشاء أمر عمل بدون ربط العميل بالمطالبة");
      return;
    }
    setWorkOrderSaving(true);
    try {
      const resolvedVehicleId = await resolveClaimVehicleForWorkOrder({
        claimId: currentId,
        customerId: claim.customer_id,
        vehicleId: claim.vehicle_id,
        plate: inlineVehicle.plate || plate,
        make: vehicle?.brand || inlineVehicle.make,
        model: vehicle?.model || inlineVehicle.model,
        year: vehicle?.year || inlineVehicle.year,
        color: vehicle?.color || inlineVehicle.color,
        vin: (vehicle as any)?.vin_number || (vehicle as any)?.vin || inlineVehicle.vin,
      });
      const now = new Date();
      const orderNumber = `WO-${now.getFullYear()}-${String(now.getTime() % 100000).padStart(5, "0")}`;
      const order: WorkOrder = {
        id: orderNumber,
        workOrderType: "insurance",
        claimId: currentId,
        customerId: claim.customer_id,
        vehicleId: resolvedVehicleId,
        customer: customer?.name || (claim as any).vehicle_owner_name || "Insurance Customer",
        phone: customer?.phone || (claim as any).vehicle_owner_phone || "",
        plate: plate || inlineVehicle.plate || "-",
        vehicleType: vehicleName || [inlineVehicle.make, inlineVehicle.model].filter(Boolean).join(" ") || "Vehicle",
        model: String(vehicle?.model || inlineVehicle.model || ""),
        year: String(vehicle?.year || inlineVehicle.year || ""),
        vin: String(vehicle?.vin || inlineVehicle.vin || ""),
        color: String(vehicle?.color || inlineVehicle.color || ""),
        insurance: claim.insurance_company || "",
        claimNumber: claim.claim_number || "",
        entryDate: dateOnly((claim as any).received_at || claim.workshop_arrival_date || now.toISOString()) || now.toISOString().slice(0, 10),
        technician: "",
        serviceType: "Insurance Repair",
        status: "open",
        totalCost: subtotal,
        description: `Insurance claim ${claim.claim_number || ""}`,
        laborCost: 0,
        partsCost: 0,
        insuranceApprovedAmount: total || subtotal,
        insuranceApprovalMode: "lump_sum",
        lumpSumNotItemized: true,
        workItems: [{ id: `claim-${currentId}`, title: `Insurance repair claim ${claim.claim_number || ""}` }],
        receivedAt: (claim as any).received_at || claim.workshop_arrival_date || now.toISOString(),
      };
      const saved = await saveWorkOrderToCloud(order);
      const { data: auth } = await supabase.auth.getUser();
      const approvedAt = new Date().toISOString();
      await updateClaimColumns(currentId, {
        status: "approved",
        approved_at: approvedAt,
        insurance_approved_at: (claim as any).insurance_approved_at || approvedAt,
        job_order_id: saved.cloudId || null,
      }, {
        existingNotes: claim.notes,
        markers: {
          LINKED_WORK_ORDER_ID: saved.cloudId || saved.id,
          LINKED_WORK_ORDER_NUMBER: saved.id,
        },
      });
      await upsertUnifiedOperationalState({
        tenantId: claim.tenant_id,
        claimId: currentId,
        workOrderId: saved.cloudId || null,
        vehicleId: resolvedVehicleId,
        customerId: claim.customer_id || null,
        changedFrom: "claim",
        changedBy: auth.user?.id || null,
        patch: {
          operational_status: "approved",
          insurance_approval_status: "approved",
          repair_stage: "work_order_created",
          vehicle_received_at: (claim as any).received_at || claim.workshop_arrival_date || now.toISOString(),
          operational_notes: claim.notes || null,
          parts_required: Array.isArray((claim as any).needed_parts) ? (claim as any).needed_parts : [],
        },
      });
      await insertTimeline(claim, "work_order_created_from_claim", {
        work_order_id: saved.cloudId || saved.id,
        work_order_number: saved.id,
      });
      await refreshClaim();
      toast.success("تم إنشاء وربط أمر العمل");
      navigate(`/work-orders/${saved.id}`);
    } catch (e: any) {
      toast.error(e?.message || "فشل إنشاء أمر العمل من المطالبة");
    } finally {
      setWorkOrderSaving(false);
    }
  };

  const requestLpo = async () => {
    if (!currentId || !claim) return;
    try {
      const { data: auth } = await supabase.auth.getUser();
      const requestedAt = new Date().toISOString();
      await updateClaimColumns(currentId, {
        lpo_requested_at: requestedAt,
        lpo_requested_by: auth.user?.id || null,
        lpo_followup_method: "manual",
        lpo_followup_note: "LPO requested from claim detail page",
      }, {
        existingNotes: claim.notes,
        markers: {
          LPO_REQUESTED_AT: requestedAt,
          LPO_FOLLOWUP_METHOD: "manual",
          LPO_NOTE: "LPO requested from claim detail page",
        },
      });
      await insertTimeline(claim, "lpo_requested", { claim_number: claim.claim_number, requested_at: requestedAt });
      await refreshClaim();
      toast.success("تم تسجيل طلب إصدار LPO");
    } catch (e: any) {
      toast.error(e?.message || "فشل تسجيل طلب LPO");
    }
  };

  const uploadLpo = async (file: File | null) => {
    if (!file || !currentId || !claim) return;
    if (!effectiveLpo.number && !lpoNumber.trim()) {
      toast.error("اكتب رقم LPO قبل الرفع");
      return;
    }
    try {
      const ext = file.name.split(".").pop() || "bin";
      const path = `claims/${currentId}/docs/lpo-${Date.now()}.${ext}`;
      const { error: uploadError } = await supabase.storage.from("insurance-docs").upload(path, file, {
        contentType: file.type || "application/octet-stream",
      });
      if (uploadError) throw uploadError;
      const { data } = await supabase.storage.from("insurance-docs").createSignedUrl(path, 60 * 60 * 24 * 7);
      const docs = [...(claim.documents || []), { name: file.name, type: "lpo", url: data?.signedUrl || path }];
      const receivedAt = lpoDate ? new Date(lpoDate).toISOString() : new Date().toISOString();
      await updateClaimColumns(currentId, {
        lpo_number: lpoNumber.trim() || effectiveLpo.number,
        lpo_date: lpoDate || effectiveLpo.date || null,
        lpo_received_at: receivedAt,
        lpo_amount: parseMoneyInput(lpoAmount || effectiveLpo.amount) || null,
        lpo_file_url: data?.signedUrl || path,
        lpo_file_name: file.name,
        documents: docs,
      }, {
        existingNotes: claim.notes,
        markers: {
          LPO: lpoNumber.trim() || effectiveLpo.number,
          LPO_RECEIVED_AT: receivedAt,
          LPO_DATE: lpoDate || effectiveLpo.date || "",
          LPO_AMOUNT: parseMoneyInput(lpoAmount || effectiveLpo.amount) || "",
          LPO_FILE: data?.signedUrl || path,
          LPO_FILE_NAME: file.name,
        },
      });
      await insertTimeline(claim, "lpo_uploaded", { file: file.name, lpo_number: lpoNumber || effectiveLpo.number });
      await refreshClaim();
      toast.success("تم رفع LPO وحفظ بياناته");
    } catch (e: any) {
      toast.error(e?.message || "فشل رفع LPO");
    }
  };

  const issueInsuranceInvoice = async () => {
    if (!claim || !currentId) return;
    if (!hasLpo) {
      toast.error("لا يمكن إصدار فاتورة التأمين قبل تسجيل/إرفاق LPO");
      return;
    }
    if (linkedInvoice) {
      toast.info("توجد فاتورة تأمين نشطة لهذه المطالبة");
      return;
    }
    try {
      const evidence = await readInsuranceBillingEvidence(currentId);
      const breakdown = splitVatInclusiveAmount(evidence.amount, 0.05);
      const invoice = await createInsuranceInvoice.mutateAsync({
        tenant_id: claim.tenant_id,
        claim_id: currentId,
        insurance_company_id: claim.insurance_company_id || null,
        insurance_company_name: claim.insurance_company || "Insurance Company",
        vehicle_make: vehicle?.brand || inlineVehicle.make || null,
        vehicle_model: vehicle?.model || inlineVehicle.model || null,
        vehicle_plate: plate || null,
        subtotal: breakdown.subtotalBeforeVat,
        vat: breakdown.vatAmount,
        total: breakdown.totalIncludingVat,
        paid_amount: 0,
        status: "issued",
        invoice_date: new Date().toISOString().slice(0, 10),
        lpo_number: evidence.lpo_number,
        notes: "Created from insurance claim detail page",
        items: [{ description: `Insurance repair claim ${claim.claim_number}`, quantity: 1, unit_price: breakdown.subtotalBeforeVat }],
      });
      await insertTimeline(claim, "insurance_invoice_created", { invoice_id: invoice.id, total: invoice.total });
      await upsertUnifiedOperationalState({
        tenantId: claim.tenant_id,
        claimId: currentId,
        workOrderId: workOrder?.id || (claim as any)?.job_order_id || (claim as any)?.auto_job_order_id || null,
        vehicleId: claim.vehicle_id || null,
        customerId: claim.customer_id || null,
        changedFrom: "claim",
        patch: {
          invoice_status: "issued",
          payment_status: "unpaid",
          operational_status: "invoice_issued",
        },
      });
      await refreshClaim();
      toast.success("تم إصدار فاتورة التأمين");
    } catch (e: any) {
      toast.error(insuranceInvoiceError(e));
    }
  };

  const saveEmailDraft = async () => {
    if (!claim) return;
    await insertTimeline(claim, "insurance_email_draft_saved", {
      template: emailTemplate,
      to: emailTo,
      cc: emailCc,
      subject: emailSubject,
    });
    await queryClient.invalidateQueries({ queryKey: queryKeys.claimAudit(currentId) });
    setEmailOpen(false);
    toast.success("تم حفظ مسودة البريد في سجل المطالبة");
  };

  const openEditClaim = () => {
    if (!claim) return;
    setEditClaimNumber(claim.claim_number || "");
    setEditInsuranceCompany(claim.insurance_company || "");
    setEditApprovedAmount(String(claim.approved_amount ?? ""));
    setEditOwnerName((customer as any)?.name || (claim as any).vehicle_owner_name || "");
    setEditOwnerPhone((customer as any)?.phone || (claim as any).vehicle_owner_phone || "");
    setEditOpen(true);
  };

  const saveClaimEdit = async () => {
    if (!claim || !currentId) return;
    try {
      await updateClaimColumns(currentId, {
        claim_number: editClaimNumber.trim() || claim.claim_number,
        insurance_company: editInsuranceCompany.trim() || null,
        approved_amount: parseMoneyInput(editApprovedAmount) || null,
        vehicle_owner_name: editOwnerName.trim() || null,
        vehicle_owner_phone: editOwnerPhone.trim() || null,
      });
      await insertTimeline(claim, "claim_core_details_updated", {
        claim_number: editClaimNumber.trim() || claim.claim_number,
        insurance_company: editInsuranceCompany.trim() || null,
        approved_amount: parseMoneyInput(editApprovedAmount) || null,
      });
      await refreshClaim();
      setEditOpen(false);
      toast.success("تم تحديث بيانات المطالبة");
    } catch (e: any) {
      toast.error(e?.message || "فشل تحديث بيانات المطالبة");
    }
  };

  const uploadClaimPhoto = async (file: File | null) => {
    if (!file || !currentId || !claim) return;
    try {
      const ext = file.name.split(".").pop() || "jpg";
      const path = `claims/${currentId}/photos/photo-${Date.now()}.${ext}`;
      const { error: uploadError } = await supabase.storage.from("insurance-docs").upload(path, file, {
        contentType: file.type || "application/octet-stream",
      });
      if (uploadError) throw uploadError;
      const { data: auth } = await supabase.auth.getUser();
      const savedMedia = await addUnifiedVehicleMedia({
        tenantId: claim.tenant_id,
        claimId: currentId,
        workOrderId: workOrder?.id || (claim as any)?.job_order_id || (claim as any)?.auto_job_order_id || null,
        vehicleId: claim.vehicle_id || null,
        bucket: "insurance-docs",
        path,
        publicUrl: null,
        category: "claim",
        stage: statusText,
        caption: file.name,
        uploadedBy: auth.user?.id || null,
        source: "claim",
      });
      if (!savedMedia) throw new Error("تعذر حفظ مرجع الصورة في قاعدة البيانات");
      await insertTimeline(claim, "claim_photo_uploaded", { file: file.name, path, stage: statusText });
      await refreshClaim();
      toast.success("تم رفع صورة المطالبة");
    } catch (e: any) {
      toast.error(e?.message || "فشل رفع صورة المطالبة");
    } finally {
      if (photoFileRef.current) photoFileRef.current.value = "";
    }
  };

  const uploadClaimDocument = async (file: File | null) => {
    if (!file || !currentId || !claim) return;
    try {
      const ext = file.name.split(".").pop() || "bin";
      const path = `claims/${currentId}/docs/${docType}-${Date.now()}.${ext}`;
      const { error: uploadError } = await supabase.storage.from("insurance-docs").upload(path, file, {
        contentType: file.type || "application/octet-stream",
      });
      if (uploadError) throw uploadError;
      const { data } = await supabase.storage.from("insurance-docs").createSignedUrl(path, 60 * 60 * 24 * 7);
      const doc = {
        name: docName.trim() || file.name,
        file_name: file.name,
        type: docType,
        url: data?.signedUrl || path,
        path,
        uploaded_at: new Date().toISOString(),
      };
      await updateClaimColumns(currentId, {
        documents: [...(claim.documents || []), doc],
      });
      await insertTimeline(claim, "claim_document_uploaded", { name: doc.name, type: docType, path });
      await refreshClaim();
      setDocumentOpen(false);
      setDocName("");
      toast.success("تم رفع مستند المطالبة");
    } catch (e: any) {
      toast.error(e?.message || "فشل رفع مستند المطالبة");
    } finally {
      if (docFileRef.current) docFileRef.current.value = "";
    }
  };

  if (isLoading) {
    return <div className="p-8 text-center text-muted-foreground">جاري تحميل تفاصيل المطالبة...</div>;
  }
  if (error || !claim) {
    return (
      <div className="p-8">
        <Card className="border-red-200 bg-red-50 p-6 text-red-700">
          تعذر تحميل المطالبة. {String((error as any)?.message || "")}
        </Card>
      </div>
    );
  }

  return (
    <div dir="rtl" className="min-h-screen bg-[#f5f7fb] pb-24">
      <div className="mx-auto max-w-[1560px] space-y-4 p-3 md:p-5">
        <Card className="rounded-2xl border bg-white p-4 shadow-[0_10px_30px_rgba(15,47,87,.07)]">
          <div className="flex flex-col gap-4 xl:flex-row xl:items-center xl:justify-between">
            <div className="flex items-center gap-4">
              <div className="grid h-[72px] w-[72px] place-items-center overflow-hidden rounded-full border-4 border-white bg-blue-50 shadow ring-1 ring-slate-200">
                {cover ? <img src={cover} className="h-full w-full object-cover" /> : <Car className="h-9 w-9 text-[#0f2f57]" />}
              </div>
              <div>
                <h1 className="text-xl font-extrabold text-[#0f2f57] md:text-2xl">المطالبة {safe(claim.claim_number)}</h1>
                <p className="mt-1 text-sm text-muted-foreground">
                  {safe(vehicleName)} — اللوحة {safe(plate)} — {safe(claim.insurance_company)}
                </p>
                <div className="mt-2 flex flex-wrap gap-2">
                  <Badge className="bg-amber-100 text-amber-800 hover:bg-amber-100">{statusText}</Badge>
                  <Badge variant="outline">{safe(workOrder?.order_number, "لا يوجد أمر عمل")}</Badge>
                  <Badge variant="outline">Customer Code: {displayCustomerCode(customer || { id: claim.customer_id })}</Badge>
                  <Badge variant="outline">المسؤول: {safe((claim as any).adjuster_name || (claim as any).created_by_name)}</Badge>
                </div>
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" onClick={openEditClaim}>
                <Pencil className="ml-2 h-4 w-4" /> تعديل
              </Button>
              {claim.status !== "approved" && (
                <Button variant="outline" onClick={approveClaim}>
                  <ShieldCheck className="ml-2 h-4 w-4" /> اعتماد المطالبة
                </Button>
              )}
              <Button variant="outline" disabled={workOrderSaving} onClick={openOrCreateWorkOrder}>
                <Wrench className="ml-2 h-4 w-4" /> {workOrder?.order_number || workOrder?.id ? "فتح أمر العمل" : "إنشاء أمر عمل"}
              </Button>
              <Button variant="outline" onClick={() => setLocationOpen(true)}>
                <MapPin className="ml-2 h-4 w-4" /> موقع المركبة
              </Button>
              <Button variant="outline" onClick={() => navigate(`/insurance/${currentId}/archive`)}>
                <Printer className="ml-2 h-4 w-4" /> طباعة / PDF
              </Button>
              <Button variant="outline" onClick={() => setInspectionOpen(true)}>
                <ClipboardCheck className="ml-2 h-4 w-4" /> نموذج الفحص
              </Button>
              <Button style={{ background: GOLD, color: "white" }} onClick={() => setEmailOpen(true)}>
                <Send className="ml-2 h-4 w-4" /> إرسال تقرير التأمين
              </Button>
              <Button variant="secondary" onClick={requestLpo}>طلب إصدار LPO</Button>
              <Button style={{ background: PRIMARY, color: "white" }} onClick={() => refreshClaim().then(() => toast.success("تم تحديث البيانات من Supabase"))}>
                <Save className="ml-2 h-4 w-4" /> حفظ
              </Button>
            </div>
          </div>
        </Card>

        <div className="grid gap-3 md:grid-cols-3 xl:grid-cols-6">
          {[
            ["الحالة الحالية", statusText, hasLpo ? "LPO مسجل" : "بانتظار LPO"],
            ["مدة المركبة في الورشة", `${Math.max(0, Math.ceil((Date.now() - new Date((claim as any).received_at || claim.workshop_arrival_date || claim.created_at).getTime()) / 86400000))} يوم`, "من تاريخ الاستلام"],
            ["المستندات الناقصة", `${missingDocs.length}`, missingDocs.join("، ") || "مكتملة"],
            ["نموذج الفحص", (claim as any).inspection_id ? "مرفق" : "غير مرفق", "يمكن ربطه من البحث"],
            ["المبلغ المعتمد", omr(subtotal), "قبل الضريبة"],
            ["الإجراء التالي", hasLpo ? (linkedInvoice ? "متابعة التحصيل" : "إصدار الفاتورة") : "طلب / إرفاق LPO", "حسب سير المطالبة"],
          ].map(([label, value, note]) => (
            <Card key={label} className="rounded-2xl border bg-white p-4">
              <div className="text-[11px] font-extrabold text-muted-foreground">{label}</div>
              <div className="mt-2 text-base font-extrabold text-[#0f2f57]">{value}</div>
              <div className="mt-1 text-[11px] text-muted-foreground">{note}</div>
            </Card>
          ))}
        </div>

        <Card className="grid gap-2 rounded-2xl border bg-white p-3 md:grid-cols-4 xl:grid-cols-8">
          {STAGES.map((stage, index) => {
            const value = dateOnly((claim as any)[stage.key]);
            const done = !!value;
            const active = !done && STAGES.findIndex((s) => !dateOnly((claim as any)[s.key])) === index;
            return (
              <div
                key={stage.key}
                className={`rounded-xl border p-2 text-center text-xs font-extrabold ${
                  done ? "border-emerald-200 bg-emerald-50 text-emerald-700" : active ? "border-sky-300 bg-sky-50 text-[#0f2f57] ring-2 ring-sky-300" : "bg-white text-muted-foreground"
                }`}
              >
                <div className="text-xl">{stage.icon}</div>
                <div className="min-h-[32px]">{stage.label}</div>
                <div className="mt-2 text-[11px] font-mono">{value || "—"}</div>
              </div>
            );
          })}
        </Card>

        <Card className="rounded-2xl border bg-white p-4">
          <div className="mb-3 flex items-center justify-between gap-3">
            <SectionTitle icon={<CalendarClock className="h-5 w-5" />} title="Operational Dates / التواريخ التشغيلية" />
            <Button variant="outline" size="sm" onClick={openOperationalDatesDialog}>
              <Pencil className="ml-2 h-4 w-4" /> تعديل
            </Button>
          </div>
          <div className="grid gap-3 md:grid-cols-4">
            <InfoField label="Estimate Date" value={operationalDates.estimate_date || "—"} mono />
            <InfoField label="Vehicle Received" value={operationalDates.vehicle_received_at || "—"} mono />
            <InfoField label="Work Started" value={operationalDates.work_started_at || "—"} mono />
            <InfoField label="Vehicle Delivered" value={operationalDates.vehicle_delivered_at || "—"} mono />
          </div>
        </Card>

        <div className="grid gap-4 xl:grid-cols-[minmax(0,2.1fr)_minmax(320px,.9fr)]">
          <main className="space-y-4">
            <Card className="rounded-2xl bg-white p-5">
              <div className="mb-4 flex items-center justify-between border-b pb-3" style={{ color: PRIMARY }}>
                <div className="flex items-center gap-2">
                  <ShieldCheck className="h-5 w-5" />
                  <h2 className="text-base font-extrabold">التأمين والتكلفة</h2>
                </div>
                <Button variant="ghost" size="sm" onClick={() => setCostOpen((value) => !value)}>
                  {costOpen ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
                </Button>
              </div>
              {costOpen && (
                <>
              {!hasLpo && dateOnly((claim as any).delivered_at) && (
                <div className="mb-4 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm font-bold text-amber-800">
                  تم التسليم، لكن لا يمكن إصدار فاتورة التأمين أو إغلاق المطالبة ماليًا قبل تسجيل/إرفاق LPO.
                </div>
              )}
              <div className="grid gap-3 md:grid-cols-3">
                <InfoField label="Insurance Company" value={claim.insurance_company} />
                <InfoField label="Claim Number" value={claim.claim_number} mono />
                <InfoField label="Claim Status" value={statusText} />
              </div>
              <div className="mt-4 grid gap-2">
                {[
                  ["Insurance Approved Amount", subtotal],
                  ["Subtotal before VAT", subtotal],
                  ["VAT 5%", vat],
                  ["Labor Charges", laborCharges],
                  ["Parts", partsCharges],
                ].map(([label, value]) => (
                  <div key={label as string} className="flex items-center justify-between rounded-xl border bg-slate-50 px-4 py-3 text-sm">
                    <span>{label}</span>
                    <strong dir="ltr">{omr(value as number)}</strong>
                  </div>
                ))}
                <div className="flex items-center justify-between rounded-xl px-4 py-3 text-sm text-white" style={{ background: PRIMARY }}>
                  <span>Total Including VAT</span>
                  <strong dir="ltr">{omr(total)}</strong>
                </div>
              </div>
              {!hasItemizedParts && (
                <div className="mt-3 rounded-xl border border-sky-200 bg-sky-50 p-3 text-xs font-bold text-sky-800">
                  Lump Sum approval, not itemized. Approved Amount مستقل ولا يدخل تلقائيًا في Labor أو Parts.
                </div>
              )}
              <div className="mt-5 grid gap-3 md:grid-cols-3">
                <div>
                  <Label>رقم LPO</Label>
                  <Input value={lpoNumber || effectiveLpo.number} onChange={(e) => setLpoNumber(e.target.value)} placeholder="LPO-0001" />
                </div>
                <div>
                  <Label>تاريخ LPO</Label>
                  <Input type="date" value={lpoDate || effectiveLpo.date} onChange={(e) => setLpoDate(e.target.value)} />
                </div>
                <div>
                  <Label>مبلغ LPO</Label>
                  <Input value={lpoAmount || effectiveLpo.amount} onChange={(e) => setLpoAmount(e.target.value)} placeholder="0.000" />
                </div>
              </div>
              <div className="mt-3 flex flex-wrap gap-2">
                <Button variant="secondary" onClick={requestLpo}>تسجيل طلب LPO</Button>
                <input ref={lpoFileRef} type="file" hidden accept=".pdf,image/*" onChange={(e) => void uploadLpo(e.target.files?.[0] || null)} />
                <Button variant="outline" onClick={() => lpoFileRef.current?.click()}>
                  <Upload className="ml-2 h-4 w-4" /> إرفاق LPO
                </Button>
                <Button disabled={!hasLpo || !!linkedInvoice || createInsuranceInvoice.isPending} onClick={issueInsuranceInvoice} className="bg-emerald-600 hover:bg-emerald-700">
                  <Receipt className="ml-2 h-4 w-4" /> إصدار فاتورة تأمينية
                </Button>
              </div>
                </>
              )}
            </Card>

            <Card className="rounded-2xl bg-white p-5">
              <SectionTitle icon={<User className="h-5 w-5" />} title="العميل والمركبة وأمر العمل" />
              <div className="grid gap-3 md:grid-cols-3">
                <InfoField label="Customer Code" value={displayCustomerCode(customer || { id: claim.customer_id })} mono />
                <InfoField label="اسم العميل" value={customer?.name || claim.vehicle_owner_name} />
                <InfoField label="الهاتف" value={customer?.phone || claim.vehicle_owner_phone} />
                <InfoField label="المركبة" value={vehicleName} />
                <InfoField label="رقم اللوحة" value={plate} mono />
                <InfoField label="VIN" value={vehicle?.vin_number || inlineVehicle.vin} mono />
                <InfoField label="رقم أمر العمل" value={workOrder?.order_number} mono />
                <InfoField label="حالة أمر العمل" value={workOrder?.status} />
                <InfoField label="موقع المركبة" value={[(claim as any).vehicle_location_section, (claim as any).vehicle_location_bay].filter(Boolean).join(" — ")} />
              </div>
            </Card>

            <Card className="rounded-2xl bg-white p-5">
              <SectionTitle icon={<ClipboardCheck className="h-5 w-5" />} title="نموذج الفحص من خلال البحث" />
              <div className="grid gap-3 md:grid-cols-[1fr_auto]">
                <Input value={inspectionSearch} onChange={(e) => setInspectionSearch(e.target.value)} placeholder="ابحث برقم أمر العمل / اللوحة / المطالبة / العميل" />
                <Button onClick={() => setInspectionOpen(true)} style={{ background: PRIMARY, color: "white" }}>
                  <Search className="ml-2 h-4 w-4" /> إضافة نموذج فحص من البحث
                </Button>
              </div>
              <div className="mt-3 rounded-xl border bg-slate-50 p-3 text-sm text-muted-foreground">
                {claim.inspection_id ? `نموذج الفحص المرتبط: ${claim.inspection_id}` : "لا يوجد نموذج فحص مرتبط بعد."}
              </div>
            </Card>

            <Card className="rounded-2xl bg-white p-5">
              <SectionTitle icon={<Paperclip className="h-5 w-5" />} title="المستندات" />
              <div className="mb-3 flex justify-end">
                <Button variant="outline" size="sm" onClick={() => setDocumentOpen(true)}>
                  <Upload className="ml-2 h-4 w-4" /> رفع مستند
                </Button>
              </div>
              <div className="grid gap-2">
                {[...(claim.documents || []), ...documentsRows.map((d: any) => ({ name: d.name || d.file_name, type: d.type || d.document_type, url: d.url || d.file_url }))].length ? (
                  [...(claim.documents || []), ...documentsRows.map((d: any) => ({ name: d.name || d.file_name, type: d.type || d.document_type, url: d.url || d.file_url }))].map((doc: any, index) => (
                    <div key={`${doc.url}-${index}`} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border p-3">
                      <div className="flex items-center gap-2">
                        <FileText className="h-5 w-5 text-sky-700" />
                        <div>
                          <div className="text-sm font-bold">{safe(doc.name, "مستند")}</div>
                          <div className="text-xs text-muted-foreground">{safe(doc.type)}</div>
                        </div>
                      </div>
                      {doc.url && <Button size="sm" variant="outline" onClick={() => window.open(doc.url, "_blank")}>عرض</Button>}
                    </div>
                  ))
                ) : (
                  <div className="rounded-xl border border-dashed p-5 text-center text-sm text-muted-foreground">لا توجد مستندات محفوظة لهذه المطالبة.</div>
                )}
              </div>
            </Card>

            <Card className="rounded-2xl bg-white p-5">
              <SectionTitle icon={<Mail className="h-5 w-5" />} title="مراسلات التأمين" />
              <div className="flex flex-wrap gap-2">
                <Button onClick={() => setEmailOpen(true)} style={{ background: GOLD, color: "white" }}>
                  <Mail className="ml-2 h-4 w-4" /> فتح مركز إرسال تقرير التأمين
                </Button>
                <Button variant="outline" onClick={saveEmailDraft}>حفظ مسودة متابعة LPO</Button>
              </div>
              <div className="mt-3 text-sm text-muted-foreground">
                إذا لم يكن مزود البريد مهيأ، يتم حفظ المسودة ولا يتم إرسال Email فعليًا.
              </div>
            </Card>
          </main>

          <aside className="space-y-4">
            <Card className="rounded-2xl bg-white p-5">
              <SectionTitle icon={<Building2 className="h-5 w-5" />} title="ملخص جانبي" />
              <div className="space-y-3">
                <InfoField label="شركة التأمين" value={claim.insurance_company} />
                <InfoField label="رقم المطالبة" value={claim.claim_number} mono />
                <InfoField label="الموقع الحالي" value={[(claim as any).vehicle_location_section, (claim as any).vehicle_location_bay].filter(Boolean).join(" — ")} />
                <InfoField label="Paid Amount" value={omr(paid)} mono />
                <InfoField label="Remaining Amount" value={omr(remaining)} mono />
              </div>
            </Card>
            <Card className="rounded-2xl bg-white p-5">
              <SectionTitle icon={<History className="h-5 w-5" />} title="سجل الإجراءات" />
              <div className="space-y-3">
                {timeline.length ? timeline.map((item: any) => (
                  <div key={item.id} className="border-r-4 border-sky-500 pr-3">
                    <div className="text-sm font-bold text-[#0f2f57]">{safe(item.action)}</div>
                    <div className="text-xs text-muted-foreground">{safe(new Date(item.created_at).toLocaleString("en-GB"))}</div>
                  </div>
                )) : (
                  <div className="text-sm text-muted-foreground">لا توجد أحداث مسجلة بعد.</div>
                )}
              </div>
            </Card>
            <Card className="rounded-2xl bg-white p-5">
              <SectionTitle icon={<Image className="h-5 w-5" />} title="صور المطالبة" />
              <div className="mb-3 flex justify-end">
                <input ref={photoFileRef} type="file" hidden accept="image/*" onChange={(event) => void uploadClaimPhoto(event.target.files?.[0] || null)} />
                <Button variant="outline" size="sm" onClick={() => photoFileRef.current?.click()}>
                  <Upload className="ml-2 h-4 w-4" /> رفع صورة
                </Button>
              </div>
              <div className="grid grid-cols-2 gap-2">
                {claimPhotoUrls.slice(0, 6).map((url, index) => (
                  <button key={url} className="overflow-hidden rounded-xl border" onClick={() => window.open(url, "_blank")}>
                    <img src={url} alt={`damage-${index + 1}`} className="h-24 w-full object-cover" />
                  </button>
                ))}
              </div>
              {!claimPhotoUrls.length && <div className="text-sm text-muted-foreground">لا توجد صور مرفوعة.</div>}
            </Card>
          </aside>
        </div>
      </div>

      <div className="fixed inset-x-0 bottom-0 z-30 border-t bg-white/95 px-4 py-3 shadow-lg backdrop-blur">
        <div className="mx-auto flex max-w-[1560px] flex-wrap items-center justify-between gap-2">
          <div className="text-xs font-bold text-muted-foreground">Claim {safe(claim.claim_number)} — {statusText}</div>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={() => setEmailOpen(true)}><Mail className="ml-2 h-4 w-4" /> بريد التأمين</Button>
            <Button variant="outline" onClick={() => navigate(`/insurance/${currentId}/archive`)}><Printer className="ml-2 h-4 w-4" /> طباعة</Button>
            <Button style={{ background: PRIMARY, color: "white" }} onClick={() => navigate("/insurance/claims")}>رجوع للقائمة</Button>
          </div>
        </div>
      </div>

      <Dialog open={locationOpen} onOpenChange={setLocationOpen}>
        <DialogContent dir="rtl" className="max-w-2xl">
          <DialogHeader><DialogTitle>تحديث موقع المركبة</DialogTitle></DialogHeader>
          <div className="grid gap-3 md:grid-cols-2">
            <div>
              <Label>القسم الحالي</Label>
              <Select value={locationSection || (claim as any).vehicle_location_section || ""} onValueChange={setLocationSection}>
                <SelectTrigger><SelectValue placeholder="اختر الموقع" /></SelectTrigger>
                <SelectContent>
                  {LOCATION_OPTIONS.map((loc) => <SelectItem key={loc} value={loc}>{loc}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>رقم الموقف / العنبر</Label>
              <Input value={locationBay || (claim as any).vehicle_location_bay || ""} onChange={(e) => setLocationBay(e.target.value)} placeholder="مثال: D-03" />
            </div>
            <div className="md:col-span-2">
              <Label>ملاحظة الموقع</Label>
              <Textarea value={locationNote || (claim as any).vehicle_location_note || ""} onChange={(e) => setLocationNote(e.target.value)} />
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setLocationOpen(false)}>إلغاء</Button>
            <Button onClick={saveVehicleLocation} style={{ background: PRIMARY, color: "white" }}>حفظ الموقع</Button>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={editOpen} onOpenChange={setEditOpen}>
        <DialogContent dir="rtl" className="max-w-2xl">
          <DialogHeader><DialogTitle>تعديل بيانات المطالبة</DialogTitle></DialogHeader>
          <div className="grid gap-3 md:grid-cols-2">
            <div>
              <Label>رقم المطالبة</Label>
              <Input value={editClaimNumber} onChange={(event) => setEditClaimNumber(event.target.value)} />
            </div>
            <div>
              <Label>شركة التأمين</Label>
              <Input value={editInsuranceCompany} onChange={(event) => setEditInsuranceCompany(event.target.value)} />
            </div>
            <div>
              <Label>المبلغ المعتمد قبل الضريبة</Label>
              <Input value={editApprovedAmount} onChange={(event) => setEditApprovedAmount(event.target.value)} placeholder="0.000" />
            </div>
            <div>
              <Label>اسم العميل</Label>
              <Input value={editOwnerName} onChange={(event) => setEditOwnerName(event.target.value)} />
            </div>
            <div className="md:col-span-2">
              <Label>هاتف العميل</Label>
              <Input value={editOwnerPhone} onChange={(event) => setEditOwnerPhone(event.target.value)} />
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setEditOpen(false)}>إلغاء</Button>
            <Button onClick={saveClaimEdit} style={{ background: PRIMARY, color: "white" }}>حفظ التعديل</Button>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={inspectionOpen} onOpenChange={setInspectionOpen}>
        <DialogContent dir="rtl" className="max-w-4xl">
          <DialogHeader><DialogTitle>نموذج الفحص من خلال البحث</DialogTitle></DialogHeader>
          <div className="grid gap-3 md:grid-cols-[1fr_auto]">
            <Input value={inspectionSearch} onChange={(e) => setInspectionSearch(e.target.value)} placeholder="رقم أمر العمل / اللوحة / المطالبة / العميل" />
            <Button style={{ background: PRIMARY, color: "white" }} onClick={() => toast.info("البحث المتقدم سيربط بسجلات الفحص الموجودة. لا توجد نتيجة محفوظة تلقائيًا بدون اختيار.")}>
              <Search className="ml-2 h-4 w-4" /> بحث
            </Button>
          </div>
          <div className="rounded-xl border bg-slate-50 p-4 text-sm">
            <strong>{safe(workOrder?.order_number)} — {safe(vehicleName)}</strong>
            <div className="mt-1 text-muted-foreground">Claim: {safe(claim.claim_number)} — Plate: {safe(plate)} — Customer: {safe(customer?.name || claim.vehicle_owner_name)}</div>
          </div>
          <div className="grid gap-3 md:grid-cols-3">
            <InfoField label="رقم المطالبة" value={claim.claim_number} mono />
            <InfoField label="رقم أمر العمل" value={workOrder?.order_number} mono />
            <InfoField label="تاريخ الفحص" value={dateOnly((claim as any).inspection_at) || "—"} />
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setInspectionOpen(false)}>إلغاء</Button>
            <Button onClick={async () => {
              await insertTimeline(claim, "inspection_report_link_requested", { search: inspectionSearch || claim.claim_number });
              await queryClient.invalidateQueries({ queryKey: queryKeys.claimAudit(currentId) });
              setInspectionOpen(false);
              toast.success("تم تسجيل طلب ربط/إنشاء نموذج الفحص في السجل");
            }} style={{ background: PRIMARY, color: "white" }}>حفظ وربط بالمطالبة</Button>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={operationalDatesOpen} onOpenChange={setOperationalDatesOpen}>
        <DialogContent dir="rtl" className="max-w-2xl">
          <DialogHeader><DialogTitle>Operational Dates / التواريخ التشغيلية</DialogTitle></DialogHeader>
          <div className="grid gap-3 md:grid-cols-2">
            <div>
              <Label>Estimate Date</Label>
              <Input type="date" value={operationalDatesDraft.estimate_date} onChange={(e) => setOperationalDatesDraft((d) => ({ ...d, estimate_date: e.target.value }))} />
            </div>
            <div>
              <Label>Vehicle Received At</Label>
              <Input type="date" value={operationalDatesDraft.vehicle_received_at} onChange={(e) => setOperationalDatesDraft((d) => ({ ...d, vehicle_received_at: e.target.value }))} />
            </div>
            <div>
              <Label>Work Started At</Label>
              <Input type="date" value={operationalDatesDraft.work_started_at} onChange={(e) => setOperationalDatesDraft((d) => ({ ...d, work_started_at: e.target.value }))} />
            </div>
            <div>
              <Label>Vehicle Delivered At</Label>
              <Input type="date" value={operationalDatesDraft.vehicle_delivered_at} onChange={(e) => setOperationalDatesDraft((d) => ({ ...d, vehicle_delivered_at: e.target.value }))} />
            </div>
            <div className="md:col-span-2">
              <Label>Reason</Label>
              <Textarea value={operationalDatesReason} onChange={(e) => setOperationalDatesReason(e.target.value)} placeholder="سبب تعديل التواريخ" />
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setOperationalDatesOpen(false)}>Cancel</Button>
            <Button style={{ background: PRIMARY, color: "white" }} onClick={saveOperationalDates}>Save</Button>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={documentOpen} onOpenChange={setDocumentOpen}>
        <DialogContent dir="rtl" className="max-w-xl">
          <DialogHeader><DialogTitle>رفع مستند للمطالبة</DialogTitle></DialogHeader>
          <div className="grid gap-3">
            <div>
              <Label>نوع المستند</Label>
              <Select value={docType} onValueChange={setDocType}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="rop">ROP</SelectItem>
                  <SelectItem value="lpo">LPO</SelectItem>
                  <SelectItem value="invoice">Invoice</SelectItem>
                  <SelectItem value="handover">Handover</SelectItem>
                  <SelectItem value="other">Other</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>اسم المستند</Label>
              <Input value={docName} onChange={(event) => setDocName(event.target.value)} placeholder="اسم واضح للمستند" />
            </div>
            <div>
              <Label>الملف</Label>
              <Input ref={docFileRef} type="file" accept=".pdf,image/*,.doc,.docx,.xls,.xlsx" />
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setDocumentOpen(false)}>إلغاء</Button>
            <Button style={{ background: PRIMARY, color: "white" }} onClick={() => void uploadClaimDocument(docFileRef.current?.files?.[0] || null)}>
              <Upload className="ml-2 h-4 w-4" /> رفع وحفظ
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={emailOpen} onOpenChange={setEmailOpen}>
        <DialogContent dir="rtl" className="max-w-4xl">
          <DialogHeader><DialogTitle>إرسال تقرير التأمين بالبريد</DialogTitle></DialogHeader>
          <div className="grid gap-3 md:grid-cols-3">
            <div>
              <Label>القالب</Label>
              <Select value={emailTemplate} onValueChange={setEmailTemplate}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>{EMAIL_TEMPLATES.map((t) => <SelectItem key={t} value={t}>{t}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div>
              <Label>إلى</Label>
              <Input value={emailTo} onChange={(e) => setEmailTo(e.target.value)} placeholder="insurance@example.com" />
            </div>
            <div>
              <Label>CC</Label>
              <Input value={emailCc} onChange={(e) => setEmailCc(e.target.value)} />
            </div>
          </div>
          <div>
            <Label>عنوان البريد</Label>
            <Input value={emailSubject} readOnly dir="ltr" />
          </div>
          <div>
            <Label>نص الرسالة</Label>
            <Textarea className="min-h-40" value={emailBody || `Dear Sir,\n\nPlease review claim ${claim.claim_number} for ${safe(vehicleName)} plate ${safe(plate)}.\n\nRegards,`} onChange={(e) => setEmailBody(e.target.value)} />
          </div>
          <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm font-bold text-amber-800">
            إذا لم يكن Email Provider مهيأ، لن يتم الإرسال الفعلي. سيتم حفظ المسودة في سجل المطالبة فقط.
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setEmailOpen(false)}>إلغاء</Button>
            <Button variant="secondary" onClick={saveEmailDraft}>حفظ كمسودة</Button>
            <Button onClick={() => toast.error("Email provider is not configured")} style={{ background: PRIMARY, color: "white" }}>
              <Phone className="ml-2 h-4 w-4" /> إرسال Email
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
