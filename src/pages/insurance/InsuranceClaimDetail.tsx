import { useCallback, useEffect, useState, useMemo, useRef } from "react";
import { smartBack } from "@/lib/smartBack";
import { useTranslation } from "react-i18next";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import {
  ArrowRight, Save, FileText, Trash2, Upload, X, Plus, Printer, Camera,
  FileUp, Car, User, Building2, AlertCircle, Shield, ClipboardCheck,
  Calculator, CheckCircle2, Wrench, ArrowLeftRight, Search, Link as LinkIcon, Sparkles, Phone,
  DollarSign, PackageCheck, ChevronDown, Undo2, Pencil, Copy, MoreHorizontal,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Checkbox } from "@/components/ui/checkbox";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent } from "@/components/ui/tabs";
import ClaimWorkspaceNavigation from "@/components/insurance/ClaimWorkspaceNavigation";
import ClaimAmountSummary from "@/components/insurance/ClaimAmountSummary";
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { supabase } from "@/integrations/supabase/client";
import i18n from "@/i18n";
import { getCurrentTenantId } from "@/lib/cloud/createCloudStore";
import { findPrimaryClaimWorkOrder } from "@/lib/claimWorkOrderGuard";
import { toast } from "sonner";
import {
  useCustomers,
  useCreateClaim,
  useUpdateClaim,
  useClaim,
  useDeleteClaim,
  useUpdateClaimStatus,
  type ClaimNeededPart,
  type ClaimDocument,
} from "@/hooks/useInsuranceClaims";
import PdfPreviewDialog from "@/components/PdfPreviewDialog";
import { getInspectionHtml, getInsuranceTaxInvoiceHtml, getTemplateSettings } from "@/lib/pdfGenerator";
import {
  DEFAULT_ESTIMATE_TERMS, DEFAULT_ESTIMATE_TERMS_EN, buildRepairEstimateHtml, estimateSignedUrl, isCurrentRepairEstimate,
  normalizeClaimEstimationType, prepareRepairEstimate, renderRepairEstimatePdf, sealRepairEstimate, shareEstimatePreview,
} from "@/lib/repairEstimate";
import { formatDateLatin } from "@/lib/numberUtils";
import { nextWorkOrderNumber } from "@/lib/numbering";
import { saveClaimDocument } from "@/lib/uploadHtmlAsPdf";
import ClaimEstimateDownloads from "@/components/insurance/ClaimEstimateDownloads";
import ClaimDocumentsPanel from "@/components/insurance/ClaimDocumentsPanel";
import { FolderArchive } from "lucide-react";
import TemplatePicker from "@/components/print/TemplatePicker";
import { buildZatcaQrDataUrl } from "@/lib/zatcaQr";
import { saveWorkOrderToCloud, type WorkOrder, type NeededPart } from "@/lib/workOrdersStore";
import { inspectionsStore, type InspectionRecord } from "@/lib/inspectionsStore";
import { loadClaimInspection } from "@/lib/vehicleEntryInspection";
import "@/i18n/vehicleEntryInspection";
import { buildReopenDeliveredVehiclePatch } from "@/lib/claimDelivery";
import InsuranceInspectionDialog from "@/components/inspection/InsuranceInspectionDialog";
import { SupervisorVisitMessages } from "@/components/supervisor/SupervisorVisitMessages";
import { insuranceInspectionStore } from "@/lib/insuranceInspectionStore";
import { readCloudSetting, subscribeCloudSetting, writeCloudSetting } from "@/lib/cloudSettings";
import { buildInsuranceInspectionHtml } from "@/lib/insuranceInspectionPdf";
import { useQueryClient, useQuery } from "@tanstack/react-query";
import InsuranceCompanyAutocomplete from "@/components/insurance/InsuranceCompanyAutocomplete";
import InsuranceEmployeeSelect from "@/components/insurance/InsuranceEmployeeSelect";
import ClaimPaymentDialog from "@/components/insurance/ClaimPaymentDialog";
import ChequeClearanceDialog from "@/components/insurance/ChequeClearanceDialog";
import EditClaimPaymentDialog from "@/components/insurance/EditClaimPaymentDialog";
import { usePaymentsByClaim, PAYMENT_METHOD_LABELS, PAYMENT_STATUS_LABELS, useDeleteClaimPayment, type ClaimPayment } from "@/hooks/useClaimPayments";
import { useAuth } from "@/contexts/AuthContext";
import { useWorkflowRequirements } from "@/hooks/useWorkflowRequirements";
import { readWorkflowRequirementPolicy } from "@/lib/workflowRequirements";
import WorkflowRequirementsBanner from "@/components/WorkflowRequirementsBanner";
import { findOrCreateInsuranceCompany, useInsuranceCompany } from "@/hooks/useInsuranceCompanies";
import { useCreateInsuranceInvoice } from "@/hooks/useInsuranceInvoices";
import { insuranceInvoiceError, readActiveClaimInsuranceInvoice, readInsuranceBillingEvidence } from "@/lib/insuranceInvoiceEligibility";
import CancelClaimDialog from "@/components/insurance/CancelClaimDialog";
import VehicleMakeModelPicker from "@/components/insurance/VehicleMakeModelPicker";
import UplItemsEditor from "@/components/insurance/UplItemsEditor";
import { DEFAULT_UPL_ITEMS, type UplItem } from "@/components/insurance/uplItems";
import ClaimDeliverySection from "@/components/insurance/ClaimDeliverySection";
import InlineWorkOrderSummary from "@/components/insurance/InlineWorkOrderSummary";
import { XCircle } from "lucide-react";
import QuickEmailButton from "@/components/QuickEmailButton";
import SendInsuranceEmailDialog from "@/components/insurance/SendInsuranceEmailDialog";
import ClaimEngineerEmailDialog from "@/components/insurance/ClaimEngineerEmailDialog";
import { useClaimDocuments } from "@/hooks/useClaimDocuments";
import type { ClaimGeneratedDoc } from "@/hooks/useClaimDocuments";
import { useClaimMedia, useDeleteClaimMedia, useUploadClaimMedia } from "@/hooks/useClaimMedia";
import { mediaToLegacyDocuments, mediaToLegacyPhotoUrls } from "@/lib/insurance/claimMediaService";
import { validateDocumentFile } from "@/lib/documentExtraction/fileSafety";
import { Mail, Send } from "lucide-react";
import Can from "@/components/Can";
import VehicleAvatar from "@/components/vehicles/VehicleAvatar";
import { expensesStore } from "@/lib/expensesStore";
import { isUuid } from "@/lib/uuid";
import { queryKeys } from "@/lib/queryKeys";
import { resolveClaimVehicleForWorkOrder } from "@/lib/claimVehicleResolver";
import { parseFullPlate } from "@/lib/plateUtils";
import { splitVatInclusiveAmount } from "@/lib/workOrderCosting";
import { OMAN_VAT_RATE } from "@/lib/money";
import ElectronicSignaturePad from "@/components/ElectronicSignaturePad";
import { parseMoneyInput } from "@/lib/formatters/numberFormat";
import { displayCustomerCode } from "@/lib/customerCode";
import { upsertUnifiedOperationalState } from "@/lib/claimWorkOrderUnified";
import { markClean, markDirty } from "@/lib/unsavedWork";
import { ensureVehicleEntryForClaim, getVehicleEntryByClaimId, type VehicleEntryDeliveryType } from "@/lib/vehicleEntryService";
import type { VehicleRunningStatus } from "@/lib/vehicleRunningStatus";
import { VehicleRunningStatusField } from "@/components/vehicle-entry/VehicleRunningStatusField";
import { VehicleVisitBadge } from "@/components/vehicles/VehicleVisitBadge";
import { VehicleVisitNotes } from "@/components/vehicle-entry/VehicleVisitNotes";
import { buildCancelledClaimVehicleHandoverHtml } from "@/lib/cancelledClaimVehicleHandover";
import { cancelLatestFinalizedVehicleHandover } from "@/lib/vehicleDeliveryReceipt";
import ReopenClaimDialog from "@/components/insurance/ReopenClaimDialog";
import { buildReopenCancelledClaimPatch, type ReopenClaimTargetStatus } from "@/lib/claimReopen";
import { buildClaimCopyReference } from "@/lib/claimCopyReference";
import ClaimEstimateStatusBadge from "@/components/insurance/ClaimEstimateStatusBadge";
import { getClaimEstimateNumberState, readClaimEstimateLifecycle } from "@/lib/claimEstimateLifecycle";


const insuranceCompanies = [
  "التعاونية", "بوبا", "الراجحي", "ميدغلف", "ملاذ", "وفاء", "سلامة",
  "الاتحاد التجاري", "أليانز", "تكافل الراجحي", "أخرى",
];

type ClaimEstimationType = "auto" | "lump_sum" | "upl";

const docTypeLabels: Record<string, string> = {
  police_report: "تقرير الشرطة",
  claim_form: "استمارة مطالبة",
  quote: "عرض سعر",
  inspection_report: "تقرير الفحص",
  lpo: "أمر شراء (LPO)",
  other: "مستند آخر",
};

const STAGE_FLOW: { key: string; label: string; status: "pending" | "approved" | "rejected" | "paid" | "any" }[] = [
  { key: "inspect", label: "فحص", status: "any" },
  { key: "estimate", label: "تقدير", status: "any" },
  { key: "approval", label: "موافقة", status: "any" },
  { key: "workorder", label: "أمر عمل", status: "approved" },
];

const dateOnly = (value?: string | null) => value ? String(value).slice(0, 10) : "";

async function insertClaimAuditWithVehicle(payload: Record<string, unknown>) {
  const { error } = await supabase.from("claim_audit_logs").insert(payload as any);
  if (!error) return;
  const message = String(error.message || "");
  if ("vehicle_id" in payload && /vehicle_id|schema cache|column/i.test(message)) {
    const { vehicle_id: _vehicleId, ...fallback } = payload;
    const retry = await supabase.from("claim_audit_logs").insert(fallback as any);
    if (retry.error) throw retry.error;
    return;
  }
  throw error;
}

export default function InsuranceClaimDetail() {
  const { t } = useTranslation();
  const { requirementsEnabled, policy: workflowPolicy } = useWorkflowRequirements();
  const isEnglish = i18n.language.startsWith("en");
  const workspaceText = (ar: string, en: string) => isEnglish ? en : ar;
  const amountText = (value: number | null | undefined) => value != null && Number.isFinite(value) ? `${value.toFixed(3)} OMR` : "—";
  const { hasRole } = useAuth();
  const canEmailEngineer = hasRole("admin", "manager", "insurance", "supervisor");
  const { id } = useParams();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const isNew = !id || id === "new";

  const { data: existing, isLoading } = useClaim(isNew ? undefined : id);
  const createClaim = useCreateClaim();
  const updateClaim = useUpdateClaim();
  const deleteClaim = useDeleteClaim();
  const updateStatus = useUpdateClaimStatus();
  const { data: claimMedia = [], isLoading: claimMediaLoading } = useClaimMedia(isNew ? undefined : id);
  const uploadClaimMedia = useUploadClaimMedia();
  const deleteClaimMedia = useDeleteClaimMedia();

  // ── Core state ──
  const [tab, setTab] = useState<string>("inspect");
  const [detailsOpen, setDetailsOpen] = useState(isNew);
  const [auditOpen, setAuditOpen] = useState(false);

  // Insurance company (primary "customer"/payer)
  const [company, setCompany] = useState("");
  const [companyId, setCompanyId] = useState<string | null>(null);
  const [insuranceEmployeeId, setInsuranceEmployeeId] = useState<string | null>(null);
  const [claimNumber, setClaimNumber] = useState("");
  const [lpoNumber, setLpoNumber] = useState("");
  const [lpoDate, setLpoDate] = useState("");
  const [lpoAmount, setLpoAmount] = useState("");
  const [lpoNote, setLpoNote] = useState("");
  const [invoiceDateMode, setInvoiceDateMode] = useState<"lpo" | "lpo_plus_one" | "custom">("lpo");
  const [customInvoiceDate, setCustomInvoiceDate] = useState("");

  // Vehicle owner (secondary — for contact/handover)
  const [customerId, setCustomerId] = useState("");
  const [vehicleId, setVehicleId] = useState("");
  const [ownerName, setOwnerName] = useState("");
  const [ownerPhone, setOwnerPhone] = useState("");

  // Vehicle inline data (saved with claim even without vehicle_id)
  const [vehicleMake, setVehicleMake] = useState("");
  const [vehicleModel, setVehicleModel] = useState("");
  const [vehiclePlate, setVehiclePlate] = useState("");
  const [vehicleYear, setVehicleYear] = useState("");
  const [vehicleColor, setVehicleColor] = useState("");
  const [vehicleVin, setVehicleVin] = useState("");

  // Inspection / estimate / status
  const [estimatedCost, setEstimatedCost] = useState("");
  const [approvedAmount, setApprovedAmount] = useState("");
  const [estimationType, setEstimationType] = useState<ClaimEstimationType>("auto");
  const [uplItems, setUplItems] = useState<UplItem[]>([]);
  const [status, setStatus] = useState<"pending" | "approved" | "rejected" | "paid" | "cancelled">("pending");
  const [rejectionReason, setRejectionReason] = useState("");
  const [visitMessageClaimId, setVisitMessageClaimId] = useState<string | null>(null);
  const [notes, setNotes] = useState("");

  // ── Workflow date tracking ──
  const [estimateDate, setEstimateDate] = useState<string>("");
  const [workshopArrivalDate, setWorkshopArrivalDate] = useState<string>("");
  const [workStartedAt, setWorkStartedAt] = useState<string>("");
  const [workCompletedAt, setWorkCompletedAt] = useState<string>("");
  const approvalShortcutHandled = useRef<string | null>(null);
  const lpoNumberRef = useRef<HTMLInputElement>(null);
  const lpoDateRef = useRef<HTMLInputElement>(null);
  const lpoAmountRef = useRef<HTMLInputElement>(null);
  const lpoNoteRef = useRef<HTMLInputElement>(null);

  // Media & docs
  const [damagePhotos, setDamagePhotos] = useState<string[]>([]);
  const [documents, setDocuments] = useState<ClaimDocument[]>([]);
  const [neededParts, setNeededParts] = useState<ClaimNeededPart[]>([]);

  // Linked work order (after conversion)
  const [linkedWorkOrderId, setLinkedWorkOrderId] = useState<string | null>(null);
  const [showWorkOrderInline, setShowWorkOrderInline] = useState(false);

  // Linked inspection (from inspection module)
  const [linkedInspection, setLinkedInspection] = useState<InspectionRecord | null>(null);
  const inspectionLinkRequest = useRef(0);
  const [showInspectionPicker, setShowInspectionPicker] = useState(false);
  const [showNewInspection, setShowNewInspection] = useState(false);
  const [inspectionsBefore, setInspectionsBefore] = useState<string[]>([]);

  const [uploading, setUploading] = useState(false);
  const [estimatePreview, setEstimatePreview] = useState<{
    claimId: string; number: string; html: string; blob?: Blob; draft: boolean; language: "ar" | "en";
  }>();
  const [preparingEstimate, setPreparingEstimate] = useState(false);
  const estimateLock = useRef(false);
  const canSaveEstimate = hasRole("admin", "manager", "insurance");
  const estimateLanguage = isEnglish ? "en" : "ar";
  const [showEstimateBadgeInPdf, setShowEstimateBadgeInPdf] = useState(true);
  const [showSummary, setShowSummary] = useState(false);
  const [showInspectionPdf, setShowInspectionPdf] = useState(false);
  const [showCancelDialog, setShowCancelDialog] = useState(false);
  const [showReopenClaimDialog, setShowReopenClaimDialog] = useState(false);
  const [reopeningClaim, setReopeningClaim] = useState(false);
  const [showCancelledHandover, setShowCancelledHandover] = useState(false);
  const [cancelledHandoverReceiverName, setCancelledHandoverReceiverName] = useState("");
  const [cancelledHandoverReceiverIdNumber, setCancelledHandoverReceiverIdNumber] = useState("");
  const [cancelledHandoverReceiverNotes, setCancelledHandoverReceiverNotes] = useState("");
  const [cancelledHandoverSignature, setCancelledHandoverSignature] = useState("");
  const [cancelledHandoverAcknowledged, setCancelledHandoverAcknowledged] = useState(false);
  const [savingCancelledHandover, setSavingCancelledHandover] = useState(false);
  const [registeringVehicleEntry, setRegisteringVehicleEntry] = useState(false);
  const arrivalSubmission = useRef(false);
  const [confirmArrivalOpen, setConfirmArrivalOpen] = useState(false);
  const [confirmedActualArrival, setConfirmedActualArrival] = useState(false);
  const [arrivalForm, setArrivalForm] = useState<{
    claimId?: string;
    runningStatus: VehicleRunningStatus;
    deliveredByName: string;
    deliveryType?: VehicleEntryDeliveryType;
  }>({ runningStatus: "unknown", deliveredByName: "" });
  const canConfirmArrival = !!id && arrivalForm.claimId === id && confirmedActualArrival
    && (!arrivalForm.deliveredByName.trim() || !!arrivalForm.deliveryType)
    && (!requirementsEnabled || (arrivalForm.runningStatus !== "unknown" && !!arrivalForm.deliveredByName.trim()));
  const [showUndoDeliveryDialog, setShowUndoDeliveryDialog] = useState(false);
  const [undoDeliveryReason, setUndoDeliveryReason] = useState("");
  const [undoingDelivery, setUndoingDelivery] = useState(false);
  const [showApproveDialog, setShowApproveDialog] = useState(false);
  const [showTaxInvoice, setShowTaxInvoice] = useState(false);
  const issueInsuranceInvoice = useCreateInsuranceInvoice();
  const invoiceSubmission = useRef(false);
  const [issuingInvoice, setIssuingInvoice] = useState(false);
  const [taxInvoiceHtml, setTaxInvoiceHtml] = useState<string>("");
  const [taxInvoiceNumber, setTaxInvoiceNumber] = useState<string>("");
  const [showSendEmail, setShowSendEmail] = useState(false);
  const [showEngineerEmail, setShowEngineerEmail] = useState(false);

  const findMediaByUrl = (url: string) =>
    claimMedia.find((item) => [item.url, item.public_url, item.storage_path].filter(Boolean).includes(url));

  const refreshClaimMedia = () => {
    if (!id) return;
    queryClient.invalidateQueries({ queryKey: queryKeys.claimMedia.list(id) });
    queryClient.invalidateQueries({ queryKey: queryKeys.claimDocuments(id) });
    queryClient.invalidateQueries({ queryKey: queryKeys.insuranceDocumentsArchive });
    queryClient.invalidateQueries({ queryKey: queryKeys.claimArchive(id) });
    queryClient.invalidateQueries({ queryKey: queryKeys.insuranceClaims.detail(id) });
  };
  const [insuranceSectionOpen, setInsuranceSectionOpen] = useState(isNew);
  const [ownerSectionOpen, setOwnerSectionOpen] = useState(false);
  const [vehicleSectionOpen, setVehicleSectionOpen] = useState(false);

  // ── شروط/ملاحظات تقدير الإصلاح المحفوظة سحابيًا لكل منشأة ──
  const [estimateTerms, setEstimateTerms] = useState<string>(DEFAULT_ESTIMATE_TERMS);
  const [termsReady, setTermsReady] = useState(false);
  const [savingTerms, setSavingTerms] = useState(false);
  const editedTerms = useRef<string | null>(null);
  const termsQueue = useRef(Promise.resolve());
  useEffect(() => {
    let cancelled = false;
    void readCloudSetting("claim_estimate_terms", DEFAULT_ESTIMATE_TERMS).then((value) => {
      if (cancelled) return;
      setEstimateTerms(value);
      setTermsReady(true);
    });
    const unsubscribe = subscribeCloudSetting<string>("claim_estimate_terms", (value) => {
      if (!cancelled && editedTerms.current === null && typeof value === "string") setEstimateTerms(value);
    });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, []);
  const persistTerms = useCallback((value: string) => {
    const pending = termsQueue.current.catch(() => undefined).then(async () => {
      if (editedTerms.current !== value) return;
      await writeCloudSetting("claim_estimate_terms", value);
      if (editedTerms.current === value) editedTerms.current = null;
    });
    termsQueue.current = pending;
    return pending;
  }, []);
  const editTerms = (value: string) => {
    editedTerms.current = value;
    setEstimateTerms(value);
  };
  useEffect(() => {
    if (!termsReady || editedTerms.current === null) return;
    const timer = setTimeout(() => {
      void persistTerms(estimateTerms).catch(() => toast.error(isEnglish ? "Terms not saved. Retry." : "تعذّر حفظ الشروط. أعد المحاولة."));
    }, 500);
    return () => clearTimeout(timer);
  }, [estimateTerms, termsReady, persistTerms, isEnglish]);
  const [showEstimateTerms, setShowEstimateTerms] = useState(false);

  const { data: customers } = useCustomers();
  const claimVehicleId = existing?.vehicle_id;
  const claimTenantId = existing?.tenant_id;
  const { data: linkedVehicle } = useQuery({
    queryKey: [...queryKeys.vehicles.detail(claimVehicleId), claimTenantId],
    enabled: Boolean(claimTenantId && isUuid(claimVehicleId)),
    queryFn: async () => {
      if (!claimTenantId || !isUuid(claimVehicleId)) return null;
      const { data, error } = await supabase.from("vehicles")
        .select("id,brand,model,plate_number,plate_letters,plate_country,year,color,vin,vin_number,vehicle_cover_image_url,vehicle_thumbnail_url")
        .eq("tenant_id", claimTenantId).eq("id", claimVehicleId).is("deleted_at", null).maybeSingle();
      if (error) throw error;
      return data;
    },
  });
  const { data: insuranceCo } = useInsuranceCompany(companyId || undefined);
  const queryClient = useQueryClient();
  const claimEstimateLifecycle = useMemo(
    () => readClaimEstimateLifecycle(existing),
    [existing],
  );
  const vehicleEntryByClaimQuery = useQuery({
    queryKey: queryKeys.vehicleEntries.byClaim(isNew ? null : id),
    queryFn: () => getVehicleEntryByClaimId(id!),
    enabled: !isNew && !!id,
    staleTime: 30_000,
  });

  // Hydrate from DB
  const persistedInspection = useQuery({
    queryKey: ["claim_inspection", existing?.tenant_id, id, existing?.inspection_id],
    queryFn: () => loadClaimInspection(id!, existing!.inspection_id!),
    enabled: Boolean(!isNew && id && existing?.inspection_id), retry: false,
  });
  useEffect(() => {
    inspectionLinkRequest.current += 1;
    setLinkedInspection(null);
    return () => { inspectionLinkRequest.current += 1; };
  }, [id]);
  useEffect(() => {
    if (persistedInspection.data) setLinkedInspection(persistedInspection.data);
  }, [persistedInspection.data]);

  useEffect(() => {
    if (!existing) return;
    setCompany(existing.insurance_company || "");
    setCompanyId((existing as any).insurance_company_id ?? null);
    setInsuranceEmployeeId((existing as any).insurance_employee_id ?? null);
    setClaimNumber(existing.claim_number || "");
    setCustomerId(existing.customer_id || "");
    setVehicleId(existing.vehicle_id || "");
    setOwnerName(existing.vehicle_owner_name ?? "");
    setOwnerPhone(existing.vehicle_owner_phone ?? "");
    setEstimatedCost(String(existing.estimated_cost ?? existing.estimated_amount ?? ""));
    setApprovedAmount(String(existing.approved_amount ?? ""));
    setEstimationType(normalizeClaimEstimationType((existing as any).estimation_type));
    setUplItems(((existing as any).upl_items as UplItem[]) ?? []);
    setVehicleMake((existing as any).vehicle_make ?? "");
    setVehicleModel((existing as any).vehicle_model ?? "");
    setVehiclePlate((existing as any).vehicle_plate ?? "");
    setVehicleYear((existing as any).vehicle_year ? String((existing as any).vehicle_year) : "");
    setVehicleColor((existing as any).vehicle_color ?? "");
    setVehicleVin((existing as any).vehicle_vin ?? "");
    setStatus(existing.status);
    setRejectionReason(existing.rejection_reason ?? "");
    const rawNotes = existing.notes ?? "";
    const lpoMatch = rawNotes.match(/\[LPO:([^\]]+)\]/);
    const lpoDateMatch = rawNotes.match(/\[LPO_DATE:([^\]]+)\]/);
    const lpoAmountMatch = rawNotes.match(/\[LPO_AMOUNT:([^\]]+)\]/);
    const lpoNoteMatch = rawNotes.match(/\[LPO_NOTE:([^\]]+)\]/);
    setLpoNumber(lpoMatch ? lpoMatch[1].trim() : String((existing as any)?.lpo_number || ""));
    setLpoDate(lpoDateMatch ? lpoDateMatch[1].trim() : "");
    setLpoAmount(lpoAmountMatch ? lpoAmountMatch[1].trim() : "");
    setLpoNote(lpoNoteMatch ? lpoNoteMatch[1].trim() : "");
    setNotes(rawNotes);
    setDamagePhotos(existing.damage_photos ?? []);
    setDocuments(existing.documents ?? []);
    setNeededParts(existing.needed_parts ?? []);
    setLinkedWorkOrderId(existing.job_order_id);
    const createdAtStr = existing.created_at ? String(existing.created_at).slice(0, 10) : "";
    setEstimateDate((existing as any).estimate_date ?? createdAtStr);
    setWorkshopArrivalDate(dateOnly((existing as any).workshop_arrival_date));
    const ws = (existing as any).work_started_at;
    setWorkStartedAt(ws ? String(ws).slice(0, 10) : "");
    const wc = (existing as any).work_completed_at;
    setWorkCompletedAt(wc ? String(wc).slice(0, 10) : "");
    setCancelledHandoverReceiverName((existing as any).receiver_name ?? "");
    setCancelledHandoverReceiverIdNumber((existing as any).receiver_id_number ?? "");
    setCancelledHandoverReceiverNotes((existing as any).delivery_notes ?? "");
    setCancelledHandoverSignature((existing as any).cancelled_handover_signature_data_url ?? "");
  }, [existing]);

  useEffect(() => {
    if (isNew || claimMediaLoading) return;
    setDamagePhotos(mediaToLegacyPhotoUrls(claimMedia));
    setDocuments(mediaToLegacyDocuments(claimMedia));
  }, [claimMedia, claimMediaLoading, isNew]);

  const customer = customers?.find((c) => c.id === customerId);
  // The claim's financial customer can differ from the registered vehicle owner.
  const vehicle = linkedVehicle === undefined ? existing?.vehicle : linkedVehicle;
  const claimCopyReference = useMemo(() => buildClaimCopyReference({
    claimNumber,
    vehicleMake: vehicle?.brand || vehicleMake,
    vehicleModel: vehicle?.model || vehicleModel,
    plateNumber: vehicle?.plate_number || vehiclePlate,
    plateLetters: vehicle?.plate_letters,
  }), [claimNumber, vehicle, vehicleMake, vehicleModel, vehiclePlate]);

  const copyClaimReference = async () => {
    if (!claimCopyReference) return;
    try {
      await navigator.clipboard.writeText(claimCopyReference);
      toast.success("تم نسخ بيانات المطالبة والمركبة");
    } catch {
      toast.error("تعذر نسخ بيانات المطالبة والمركبة");
    }
  };

  // Auto-fill owner from selected customer
  useEffect(() => {
    if (customer && !ownerName) setOwnerName(customer.name);
    if (customer?.phone && !ownerPhone) setOwnerPhone(customer.phone);
  }, [customer]); // eslint-disable-line

  // ── Upload helpers ──
  // Files are scoped to claims/{claim_id}/{category}/ so storage RLS can verify
  // they belong to a real claim in the same tenant. We also write to claim_audit_logs.

  /*
   * Claim media single source of truth:
   * insurance_claims.damage_photos and insurance_claims.documents are deprecated
   * for operational writes. New files are stored in vehicle_media only.
   */
  const uploadFile = async (
    file: File,
    category: "photos" | "docs" | "delivery" | "satisfaction" | "receiver_id",
  ): Promise<string | null> => {
    if (isNew || !id) {
      toast.error("احفظ المطالبة أولًا قبل رفع الملفات");
      return null;
    }
    setUploading(true);
    try {
      const media = await uploadClaimMedia.mutateAsync({
        claimId: id,
        tenantId: (existing as any)?.tenant_id,
        workOrderId: linkedWorkOrderId || (existing as any)?.job_order_id || (existing as any)?.auto_job_order_id || null,
        vehicleId: vehicleId || (existing as any)?.vehicle_id || null,
        file,
        mediaType: category === "docs" ? "document" : "image",
        category: category === "photos" ? "damage_photo" : category,
        source: "claim_detail",
      });
      return media.url || media.public_url || media.storage_path;
    } catch (error: any) {
      toast.error(error?.message || "تعذر رفع الملف");
      return null;
    } finally {
      setUploading(false);
    }
  };

  const handlePhotoUpload = async (files: FileList | null) => {
    if (!files?.length) return;
    if (isNew || !id) {
      toast.error("احفظ المطالبة أولًا قبل رفع الصور");
      return;
    }
    for (const f of Array.from(files)) {
      await uploadClaimMedia.mutateAsync({
        claimId: id,
        tenantId: (existing as any)?.tenant_id,
        workOrderId: linkedWorkOrderId || (existing as any)?.job_order_id || (existing as any)?.auto_job_order_id || null,
        vehicleId: vehicleId || (existing as any)?.vehicle_id || null,
        file: f,
        mediaType: "image",
        category: "damage_photo",
        source: "claim_detail",
      });
    }
    await writeClaimAudit("claim_media_uploaded", {
      media_type: "image",
      count: files.length,
      category: "damage_photo",
    }, "media");
  };

  const handleDocUpload = async (files: File[], type: string): Promise<boolean> => {
    if (!files.length) return false;
    if (isNew || !id) {
      toast.error("احفظ المطالبة أولًا قبل رفع المستندات");
      return false;
    }
    setUploading(true);
    let saved = 0;
    try {
      // Reject an invalid batch before uploading any file. Scanner output is a
      // PDF and follows this same validated, single-copy cloud path.
      const validated = await Promise.all(files.map(async (file) => {
        const mime = await validateDocumentFile(file);
        return file.type === mime ? file : new File([file], file.name, { type: mime, lastModified: file.lastModified });
      }));
      for (const file of validated) {
        try {
          await uploadClaimMedia.mutateAsync({
            claimId: id,
            tenantId: (existing as any)?.tenant_id,
            workOrderId: linkedWorkOrderId || (existing as any)?.job_order_id || (existing as any)?.auto_job_order_id || null,
            vehicleId: vehicleId || (existing as any)?.vehicle_id || null,
            file,
            mediaType: "document",
            category: type || "other",
            source: "claim_detail",
          });
          saved += 1;
        } catch (caught) {
          console.warn("Claim document upload failed", caught);
        }
      }
      if (saved) {
        // Reconcile the optimistic cache with the committed vehicle_media rows.
        // A claim-media read that started before the upload must not make the
        // newly saved document disappear when it finishes later.
        await queryClient.invalidateQueries({ queryKey: queryKeys.claimMedia.list(id) });
        try {
          await writeClaimAudit("claim_media_uploaded", { media_type: "document", count: saved, category: type || "other" }, "media");
        } catch (caught) {
          console.warn("Document saved but audit event failed", caught);
          toast.warning("حُفظ الملف، لكن تعذر تسجيل حدث الأرشفة في السجل الزمني");
        }
      }
      if (saved !== files.length) toast.error(`حُفظ ${saved} من ${files.length} مستندات. تحقق من الملفات المتبقية وأعد المحاولة.`);
      if (saved === files.length && type === "lpo") toast.success("تم حفظ أمر الشراء (LPO) مع المطالبة.");
      return saved === files.length;
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "تعذر التحقق من المستند");
      return false;
    } finally {
      setUploading(false);
    }
  };

  const handleDeleteDocument = async (document: ClaimGeneratedDoc) => {
    if (!id || !isUuid(document.id)) throw new Error("لا يمكن حذف مستند غير مرتبط بالسجل السحابي");
    await deleteClaimMedia.mutateAsync({ id: document.id, claimId: id });
    try {
      await writeClaimAudit("claim_media_deleted", {
        media_id: document.id, media_type: "document", category: document.category,
      }, "media");
    } catch (caught) {
      console.warn("Document removed but audit event failed", caught);
      toast.warning("أُزيل المستند، لكن تعذر تسجيل الحدث في السجل الزمني");
    }
  };

  const handleDeleteMediaByUrl = async (url: string, fallback: "image" | "document", index: number) => {
    if (!id) return;
    const media = findMediaByUrl(url);
    if (media?.id && isUuid(media.id)) {
      await deleteClaimMedia.mutateAsync({ id: media.id, claimId: id });
      await writeClaimAudit("claim_media_deleted", {
        media_id: media.id,
        media_type: media.media_type,
        category: media.category,
      }, "media");
      return;
    }
    if (fallback === "image") {
      setDamagePhotos((photos) => photos.filter((_, idx) => idx !== index));
    } else {
      setDocuments((docs) => docs.filter((_, idx) => idx !== index));
    }
  };

  // Parts
  const addPart = () => setNeededParts((p) => [...p, { name: "", quantity: 1, notes: "" }]);
  const updatePart = (i: number, patch: Partial<ClaimNeededPart>) =>
    setNeededParts((p) => p.map((x, idx) => (idx === i ? { ...x, ...patch } : x)));
  const removePart = (i: number) => setNeededParts((p) => p.filter((_, idx) => idx !== i));

  // ── Inspection import ──
  const applyInspection = async (summary: InspectionRecord): Promise<boolean> => {
    const request = ++inspectionLinkRequest.current;
    try {
      // Picker/getAll rows are summaries. Hydrate only the explicitly attached
      // record before the claim PDF consumes item marks and annotated images.
      let ins = await inspectionsStore.loadById(summary.id);
      if (!ins) throw new Error(i18n.language.startsWith("ar") ? "لم يتم العثور على تقرير الفحص" : "Inspection report not found");
      if (ins.kind === "insurance" && !ins.details?.insuranceInspectionReport) {
        const legacyReport = await insuranceInspectionStore.load(ins.id);
        if (legacyReport) ins = { ...ins, details: { ...ins.details, insuranceInspectionReport: legacyReport } };
      }
      if (request !== inspectionLinkRequest.current) return false;
      const attached = ins;
      setLinkedInspection(attached);
      if (attached.damageType) {
        setNotes((n) => {
          const tag = `[فحص ${attached.id}] نوع الضرر: ${attached.damageType}`;
          return n.includes(attached.id) ? n : (n ? `${n}\n${tag}` : tag);
        });
      }
      toast.success(`تم ربط تقرير الفحص ${attached.id}`);
      return true;
    } catch (error: any) {
      if (request === inspectionLinkRequest.current) toast.error(error?.message || (i18n.language.startsWith("ar") ? "تعذر تحميل تقرير الفحص" : "Could not load inspection report"));
      return false;
    }
  };

  const openNewInspection = () => {
    setInspectionsBefore(inspectionsStore.getAll().map((i) => i.id));
    setShowNewInspection(true);
  };

  // After the new-inspection dialog closes, link the freshly created record.
  useEffect(() => {
    if (showNewInspection) return;
    if (inspectionsBefore.length === 0) return;
    const all = inspectionsStore.getAll();
    const beforeSet = new Set(inspectionsBefore);
    const created = all.find((i) => !beforeSet.has(i.id));
    if (created) void applyInspection(created);
    setInspectionsBefore([]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showNewInspection]);

  // ── Smart owner: find or create a customer in Supabase by name/phone ──
  const findOrCreateCustomer = async (
    name: string,
    phone: string,
    tenantId: string,
  ): Promise<string | null> => {
    const trimmed = name.trim();
    if (!trimmed) return null;
    const matchLocal = customers?.find(
      (c) => c.name.trim().toLowerCase() === trimmed.toLowerCase(),
    );
    if (matchLocal) {
      const { data: verifiedLocal, error: verifyLocalError } = await supabase
        .from("customers")
        .select("id,phone")
        .eq("tenant_id", tenantId)
        .eq("id", matchLocal.id)
        .is("deleted_at", null)
        .maybeSingle();
      if (verifyLocalError) throw verifyLocalError;
      if ((verifiedLocal as any)?.id) {
        if (phone && !(verifiedLocal as any).phone) {
          await supabase.from("customers").update({ phone }).eq("id", matchLocal.id);
        }
        return matchLocal.id;
      }
    }
    const { data: existingByName, error: existingByNameError } = await supabase
      .from("customers")
      .select("id,phone")
      .eq("tenant_id", tenantId)
      .ilike("name", trimmed)
      .is("deleted_at", null)
      .limit(1)
      .maybeSingle();
    if (existingByNameError) throw existingByNameError;
    if ((existingByName as any)?.id) {
      if (phone && !(existingByName as any).phone) {
        await supabase.from("customers").update({ phone }).eq("id", (existingByName as any).id);
      }
      return (existingByName as any).id;
    }
    const { data, error } = await supabase
      .from("customers")
      .insert({ name: trimmed, phone: phone || null, tenant_id: tenantId })
      .select("id")
      .single();
    if (error) {
      toast.error("تعذّر إنشاء العميل: " + error.message);
      return null;
    }
    queryClient.invalidateQueries({ queryKey: queryKeys.customers.all });
    toast.success(`تم إضافة "${trimmed}" إلى قائمة العملاء`);
    return data.id;
  };

  const ensureClaimCustomerId = async (currentId: string, tenantId: string): Promise<string | null> => {
    if (currentId && isUuid(currentId)) {
      const { data, error } = await supabase
        .from("customers")
        .select("id")
        .eq("tenant_id", tenantId)
        .eq("id", currentId)
        .is("deleted_at", null)
        .maybeSingle();
      if (error) throw error;
      if ((data as any)?.id) return currentId;
    }
    if (!ownerName.trim()) return null;
    const resolvedId = await findOrCreateCustomer(ownerName, ownerPhone, tenantId);
    if (!resolvedId) return null;
    setCustomerId(resolvedId);
    return resolvedId;
  };

  const repairVehicleCustomerIfPreviousCustomerMissing = async (
    targetVehicleId: string,
    targetCustomerId: string,
    tenantId: string,
  ) => {
    if (!targetVehicleId || !isUuid(targetVehicleId)) return;
    const { data: vehicleRow, error: vehicleError } = await supabase
      .from("vehicles")
      .select("id,customer_id")
      .eq("tenant_id", tenantId)
      .eq("id", targetVehicleId)
      .maybeSingle();
    if (vehicleError) throw vehicleError;
    const currentVehicleCustomerId = (vehicleRow as any)?.customer_id;
    if (!currentVehicleCustomerId || currentVehicleCustomerId === targetCustomerId) return;

    const { data: existingOwner, error: ownerError } = await supabase
      .from("customers")
      .select("id")
      .eq("tenant_id", tenantId)
      .eq("id", currentVehicleCustomerId)
      .is("deleted_at", null)
      .maybeSingle();
    if (ownerError) throw ownerError;
    if ((existingOwner as any)?.id) return;

    await supabase
      .from("vehicles")
      .update({ customer_id: targetCustomerId } as any)
      .eq("tenant_id", tenantId)
      .eq("id", targetVehicleId);
    queryClient.invalidateQueries({ queryKey: queryKeys.vehicles.all });
  };

  // Computed UPL total
  const uplTotal = useMemo(
    () => uplItems.reduce((s, it) => s + (Number(it.quantity) || 0) * (Number(it.unit_price) || 0), 0),
    [uplItems]
  );
  const effectiveEstimate = estimationType === "upl" ? uplTotal : (parseMoneyInput(estimatedCost) || 0);

  useEffect(() => {
    if (estimationType === "upl" && uplItems.length === 0) {
      setUplItems(DEFAULT_UPL_ITEMS.map((item) => ({ ...item })));
    }
  }, [estimationType, uplItems.length]);

  const claimEstimateNumberKey = queryKeys.claimEstimateNumber(existing?.tenant_id, id);
  const { data: claimEstimateNumberState } = useQuery({
    queryKey: claimEstimateNumberKey,
    enabled: !!id && !isNew && !!existing?.tenant_id && !!claimEstimateLifecycle.estimateNumber,
    queryFn: () => getClaimEstimateNumberState(id!),
  });
  const claimEstimateNumber = claimEstimateNumberState?.number || claimEstimateLifecycle.estimateNumber;

  async function prepareClaimEstimateNumber() {
    if (!id || isNew) throw new Error(workspaceText("احفظ المطالبة أولاً", "Save the claim first"));
    const reserved = await getClaimEstimateNumberState(id, !claimEstimateNumber && canSaveEstimate && !hasUnsavedChanges
      && !!existing && !["cancelled", "rejected"].includes(existing.status));
    await queryClient.cancelQueries({ queryKey: claimEstimateNumberKey, exact: true });
    queryClient.setQueryData(claimEstimateNumberKey, reserved);
    if (reserved.historical_conflict) {
      throw new Error(workspaceText("رقم التقدير التاريخي مكرر. الوثيقة المحفوظة متاحة في المستندات للمراجعة.", "This historical estimate number is shared by multiple claims. Open the preserved document from Documents to review it."));
    }
    if (!reserved.number && hasUnsavedChanges) return "DRAFT";
    if (!reserved.number) throw new Error(workspaceText("تعذر حجز رقم التقدير", "Could not reserve the estimate number"));
    return reserved.number;
  }

  async function resolveEstimate(number: string) {
    if (hasUnsavedChanges || !canSaveEstimate || !existing || ["cancelled", "rejected"].includes(existing.status)) {
      return { html: buildPdf(number), saved: null };
    }
    const document = await prepareRepairEstimate(id!, {
      number, language: estimateLanguage, terms: termsReady ? estimateTerms : undefined, showBadge: showEstimateBadgeInPdf,
    });
    if (document.archiveUnavailable) toast.warning(workspaceText("المعاينة والتنزيل متاحان محليًا فقط. لم يُحفظ PDF في الأرشيف.", "Local preview and download only. The PDF was not archived."));
    if (document.saved && !document.saved.reused) refreshClaimMedia();
    return document;
  }

  async function openClaimEstimatePreview() {
    if (estimateLock.current || !id) return;
    estimateLock.current = true;
    setPreparingEstimate(true);
    try {
      const number = await prepareClaimEstimateNumber();
      const { html, saved } = await resolveEstimate(number);
      setEstimatePreview({ claimId: id, number, html, blob: saved?.blob, draft: hasUnsavedChanges, language: estimateLanguage });
    } catch {
      toast.error(workspaceText("تعذر تأكيد حفظ التقدير. حدّث المطالبة وتحقق من صلاحية الحفظ ورقم التقدير.", "Could not verify the estimate. Refresh the claim and check permissions and the estimate number."));
    } finally {
      estimateLock.current = false;
      setPreparingEstimate(false);
    }
  }

  // ── Save ──
  const buildPayload = async () => {
    const { data: tenant } = await supabase.rpc("get_user_tenant_id");
    if (!tenant) {
      toast.error("لم يتم التعرف على الورشة");
      return null;
    }
    if (!isUuid(customerId)) throw new Error("Customer must be saved before creating the claim.");
    if (vehicleId && !isUuid(vehicleId)) throw new Error("Vehicle must be saved before creating the claim.");
    return {
      tenant_id: tenant as string,
      customer_id: customerId,
      vehicle_id: vehicleId || null,
      job_order_id: linkedWorkOrderId && isUuid(linkedWorkOrderId) ? linkedWorkOrderId : null,
      claim_number: claimNumber,
      insurance_company: company,
      insurance_company_id: companyId,
      insurance_employee_id: insuranceEmployeeId,
      estimated_amount: effectiveEstimate,
      estimated_cost: effectiveEstimate,
      approved_amount: parseMoneyInput(approvedAmount) || 0,
      vehicle_owner_name: ownerName || null,
      vehicle_owner_phone: ownerPhone || null,
      vehicle_make: vehicleMake || null,
      vehicle_model: vehicleModel || null,
      vehicle_plate: vehiclePlate || null,
      vehicle_year: vehicleYear ? parseInt(vehicleYear) : null,
      vehicle_color: vehicleColor || null,
      vehicle_vin: vehicleVin.trim() || null,
      estimation_type: estimationType,
      upl_items: estimationType === "upl" ? uplItems : [],
      notes: buildNotesWithLpo(),
      needed_parts: neededParts.filter((p) => p.name.trim()),
    };
  };

  const writeClaimAudit = async (action: string, details: Record<string, unknown>, category = "workflow") => {
    if (!id || isNew) return;
    const tenantId = (existing as any)?.tenant_id;
    if (!tenantId) return;
    await insertClaimAuditWithVehicle({
      tenant_id: tenantId,
      claim_id: id,
      vehicle_id: vehicleId && isUuid(vehicleId) ? vehicleId : null,
      action,
      category,
      details: details as any,
    });
    await queryClient.invalidateQueries({ queryKey: queryKeys.claimAudit(id) });
  };

  const syncClaimOperationalFile = async (params: {
    claimId?: string | null;
    tenantId?: string | null;
    workOrderId?: string | null;
    vehicleId?: string | null;
    patch?: Record<string, any>;
  } = {}) => {
    const tenantId = params.tenantId || (existing as any)?.tenant_id;
    const claimId = params.claimId || id;
    if (!tenantId || !claimId || !isUuid(claimId)) return;
    const workOrderId =
      params.workOrderId ||
      (linkedWorkOrderId && isUuid(linkedWorkOrderId) ? linkedWorkOrderId : null) ||
      ((existing as any)?.job_order_id && isUuid((existing as any).job_order_id) ? (existing as any).job_order_id : null) ||
      ((existing as any)?.auto_job_order_id && isUuid((existing as any).auto_job_order_id) ? (existing as any).auto_job_order_id : null);
    const { data: auth } = await supabase.auth.getUser();
    await upsertUnifiedOperationalState({
      tenantId: String(tenantId),
      claimId,
      workOrderId,
      vehicleId: params.vehicleId === undefined ? (isUuid(vehicleId) ? vehicleId : null) : params.vehicleId,
      customerId: customerId && isUuid(customerId) ? customerId : null,
      changedFrom: "claim",
      changedBy: auth.user?.id || null,
      patch: {
        vehicle_received_at: workshopArrivalDate || undefined,
        work_started_at: workStartedAt ? new Date(workStartedAt).toISOString() : undefined,
        work_completed_at: workCompletedAt ? new Date(workCompletedAt).toISOString() : undefined,
        insurance_approval_status: status || undefined,
        operational_notes: notes || undefined,
        parts_required: neededParts.filter((p) => p.name.trim()),
        ...(params.patch || {}),
      },
    });
  };

  const openClaimArrival = () => {
    setArrivalForm({ claimId: id, runningStatus: "unknown", deliveredByName: "" });
    setConfirmedActualArrival(false);
    setConfirmArrivalOpen(true);
  };

  const handleRegisterVehicleEntry = async () => {
    if (!id || isNew || !existing || !canConfirmArrival || arrivalSubmission.current) return;
    if (!vehicleId && !vehiclePlate.trim()) {
      toast.error(workspaceText("يجب ربط مركبة أو إدخال رقم اللوحة قبل تسجيل الدخول", "Link a vehicle or enter its plate before recording arrival."));
      return;
    }
    arrivalSubmission.current = true;
    setRegisteringVehicleEntry(true);
    try {
      const { data: auth } = await supabase.auth.getUser();
      const result = await ensureVehicleEntryForClaim({
        claimId: id,
        arrival: {
          runningStatus: arrivalForm.runningStatus,
          deliveredByName: arrivalForm.deliveredByName,
          deliveryType: arrivalForm.deliveryType,
        },
        customerId: customerId || null,
        vehicleId: vehicleId || null,
        insuranceCompanyId: companyId || null,
        workOrderId: linkedWorkOrderId || (existing as any)?.job_order_id || (existing as any)?.auto_job_order_id || null,
        receivedByName: auth.user?.user_metadata?.full_name || auth.user?.email || "",
        customer: {
          name: ownerName || customer?.name || "",
          phone: ownerPhone || customer?.phone || "",
        },
        vehicle: {
          plate_number: vehicle?.plate_number || vehiclePlate,
          plate_letters: (vehicle as any)?.plate_letters || "",
          plate_country: (vehicle as any)?.plate_country || "OM",
          make: vehicle?.brand || vehicleMake,
          model: vehicle?.model || vehicleModel,
          year: String(vehicle?.year || vehicleYear || ""),
          color: (vehicle as any)?.color || vehicleColor,
          vin: (vehicle as any)?.vin_number || vehicleVin,
          current_owner_name: ownerName || customer?.name || "",
        },
        insurance: {
          company_name: insuranceCo?.name || company,
          claim_number: claimNumber,
          policy_number: (existing as any)?.policy_number || "",
          lpo_number: lpoNumber,
        },
      }, auth.user?.id || null);

      if (!result.created) {
        await queryClient.invalidateQueries({ queryKey: queryKeys.vehicleEntries.all });
        setConfirmArrivalOpen(false);
        toast.info(workspaceText(`المركبة مسجلة مسبقًا برقم ${result.entry.entry_number}`, `The vehicle already has an intake record: ${result.entry.entry_number}`));
        navigate(`/vehicle-entry/${result.entry.id}`);
        return;
      }

      const arrivalDate = String(result.entry.arrival_date || new Date().toISOString().slice(0, 10));
      const arrivalTime = String(result.entry.arrival_time || "00:00").slice(0, 5);
      const receivedAt = new Date(`${arrivalDate}T${arrivalTime}:00`).toISOString();
      const { data: savedClaim, error: claimError } = await supabase
        .from("insurance_claims")
        .update({ workshop_arrival_date: arrivalDate } as any)
        .eq("tenant_id", (existing as any).tenant_id)
        .eq("id", id)
        .select("id,workshop_arrival_date")
        .single();
      if (claimError) throw claimError;

      await syncClaimOperationalFile({
        patch: {
          vehicle_received_at: receivedAt,
          vehicle_presence_status: "in_workshop",
          vehicle_location_section: "داخل الورشة",
          vehicle_location_bay: result.entry.vehicle_location_bay || null,
          vehicle_location_updated_at: new Date().toISOString(),
          vehicle_location_updated_by: auth.user?.id || null,
          operational_status: "received",
        },
      });
      setWorkshopArrivalDate((savedClaim as any)?.workshop_arrival_date || arrivalDate);
      await writeClaimAudit("vehicle_entry.registered", {
        entry_number: result.entry.entry_number,
        vehicle_entry_id: result.entry.id,
        created: result.created,
        vehicle_presence_status: "in_workshop",
      }, "vehicle_entry");
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.vehicleEntries.all }),
        queryClient.invalidateQueries({ queryKey: queryKeys.insuranceClaims.detail(id) }),
        linkedWorkOrderId
          ? queryClient.invalidateQueries({ queryKey: queryKeys.jobOrders.detail(linkedWorkOrderId) })
          : Promise.resolve(),
      ]);
      setConfirmArrivalOpen(false);
      toast.success(workspaceText(`تم تسجيل دخول المركبة برقم ${result.entry.entry_number}`, `Vehicle arrival recorded: ${result.entry.entry_number}`));
    } catch (error: any) {
      toast.error(error?.message || workspaceText("تعذر تسجيل دخول المركبة", "Could not record the vehicle's arrival."));
    } finally {
      arrivalSubmission.current = false;
      setRegisteringVehicleEntry(false);
    }
  };

  const hydrateFromVerifiedClaim = (verified: any) => {
    if (!verified?.id) return;
    setStatus(verified.status ?? status);
    setApprovedAmount(String(verified.approved_amount ?? approvedAmount ?? ""));
    if ("insurance_employee_id" in verified) {
      setInsuranceEmployeeId(verified.insurance_employee_id ?? null);
    }
    setWorkshopArrivalDate(dateOnly(verified.workshop_arrival_date));
    setWorkStartedAt(dateOnly(verified.work_started_at));
    setWorkCompletedAt(dateOnly(verified.work_completed_at));
    if (verified.estimate_date) setEstimateDate(dateOnly(verified.estimate_date));
  };

  const getLpoValues = useCallback(() => ({
    number: lpoNumberRef.current?.value || lpoNumber || "",
    date: lpoDateRef.current?.value || lpoDate || "",
    amount: lpoAmountRef.current?.value || lpoAmount || "",
    note: lpoNoteRef.current?.value || lpoNote || "",
  }), [lpoNumber, lpoDate, lpoAmount, lpoNote]);

  const buildNotesWithLpo = useCallback(() => {
    const lpo = getLpoValues();
    const cleaned = (notes || "")
      .replace(/\[LPO:[^\]]+\]\n?/g, "")
      .replace(/\[LPO_DATE:[^\]]+\]\n?/g, "")
      .replace(/\[LPO_AMOUNT:[^\]]+\]\n?/g, "")
      .replace(/\[LPO_NOTE:[^\]]+\]\n?/g, "")
      .trim();
    const lpoTags = [
      lpo.number.trim() ? `[LPO:${lpo.number.trim()}]` : "",
      lpo.date.trim() ? `[LPO_DATE:${lpo.date.trim()}]` : "",
      lpo.amount.trim() ? `[LPO_AMOUNT:${lpo.amount.trim()}]` : "",
      lpo.note.trim() ? `[LPO_NOTE:${lpo.note.trim()}]` : "",
    ].filter(Boolean);
    return [cleaned, ...lpoTags].filter(Boolean).join("\n") || undefined;
  }, [notes, getLpoValues]);

  const handleSave = async () => {
    if (!company || !claimNumber) {
      toast.error("يرجى إدخال: شركة التأمين ورقم المطالبة");
      return;
    }

    const { data: tenant } = await supabase.rpc("get_user_tenant_id");
    if (!tenant) {
      toast.error("لم يتم التعرف على الورشة");
      return;
    }

    // Smart customer: verify Supabase customer even when a UUID is already present.
    let cId: string | null = null;
    try {
      cId = await ensureClaimCustomerId(customerId, tenant as string);
    } catch (e: any) {
      toast.error(e?.message || "تعذر التحقق من العميل في Supabase");
      return;
    }
    if (!cId) {
      toast.error("يرجى اختيار عميل موجود أو إدخال اسم مالك السيارة لإنشاء عميل في Supabase");
      return;
    }
    if (!isUuid(cId)) {
      toast.error("Customer must be saved before creating the claim.");
      return;
    }
    if (vehicleId && !isUuid(vehicleId)) {
      toast.error("Vehicle must be saved before creating the claim.");
      return;
    }
    try {
      if (isNew && vehicleId && isUuid(vehicleId)) {
        await repairVehicleCustomerIfPreviousCustomerMissing(vehicleId, cId, tenant as string);
      }
    } catch (e: any) {
      toast.error(e?.message || "تعذر التحقق من ربط المركبة بالعميل");
      return;
    }

    // Smart insurance company: auto-create if user typed name but didn't pick one
    let insCompanyId = companyId;
    if (!insCompanyId && company.trim()) {
      try {
        insCompanyId = await findOrCreateInsuranceCompany(company, tenant as string);
        if (insCompanyId) setCompanyId(insCompanyId);
      } catch (e: any) {
        console.warn("Insurance company auto-create failed:", e.message);
      }
    }

    const payload = {
      tenant_id: tenant as string,
      customer_id: cId,
      vehicle_id: vehicleId || null,
      job_order_id: linkedWorkOrderId && isUuid(linkedWorkOrderId) ? linkedWorkOrderId : null,
      claim_number: claimNumber,
      insurance_company: company,
      insurance_company_id: insCompanyId,
      insurance_employee_id: insuranceEmployeeId,
      estimated_amount: effectiveEstimate,
      estimated_cost: effectiveEstimate,
      approved_amount: parseMoneyInput(approvedAmount) || 0,
      vehicle_owner_name: ownerName || null,
      vehicle_owner_phone: ownerPhone || null,
      vehicle_make: vehicleMake || null,
      vehicle_model: vehicleModel || null,
      vehicle_plate: vehiclePlate || null,
      vehicle_year: vehicleYear ? parseInt(vehicleYear) : null,
      vehicle_color: vehicleColor || null,
      vehicle_vin: vehicleVin.trim() || null,
      estimation_type: estimationType,
      upl_items: estimationType === "upl" ? uplItems : [],
      notes: buildNotesWithLpo(),
      needed_parts: neededParts.filter((p) => p.name.trim()),
      estimate_date: estimateDate || null,
      workshop_arrival_date: workshopArrivalDate || null,
      work_started_at: workStartedAt ? new Date(workStartedAt).toISOString() : null,
    };

    if (isNew) {
      createClaim.mutate(payload, {
        onSuccess: async (d: any) => {
          await syncClaimOperationalFile({
            claimId: d.id,
            tenantId: d.tenant_id || (payload as any).tenant_id,
            workOrderId: d.job_order_id || null,
          }).catch((error) => console.warn("[claim operational sync] skipped", error));
          navigate(`/insurance/${d.id}`, { replace: true });
        },
      });
    } else {
      try {
        // The visit workflow owns custody dates and the verified link workflow owns vehicle identity.
        // Omit both from detail saves so stale form values cannot overwrite either.
        const { workshop_arrival_date: _arrival, work_started_at: _started, vehicle_id: _vehicle, ...claimDetails } = payload;
        const verified = await updateClaim.mutateAsync({
          id: id!,
          updates: claimDetails,
        });
        let verifiedClaim: any = verified;
        const lpo = getLpoValues();
        const expectedNotes = buildNotesWithLpo();
        const hasLpoInput = !!(lpo.number.trim() || lpo.date.trim() || lpo.amount.trim() || lpo.note.trim());
        const expectedLpoMarker = lpo.number.trim() || (lpo.amount.trim() ? `[LPO_AMOUNT:${lpo.amount.trim()}]` : "");
        const notesMissingLpo =
          hasLpoInput &&
          expectedNotes &&
          expectedLpoMarker &&
          !String(verifiedClaim?.notes || "").includes(expectedLpoMarker);
        if (notesMissingLpo) {
          const { data: lpoVerified, error: lpoError } = await supabase
            .from("insurance_claims" as any)
            .update({ notes: expectedNotes })
            .eq("id", id!)
            .select("*")
            .single();
          if (lpoError) throw lpoError;
          verifiedClaim = lpoVerified;
        }
        queryClient.setQueryData(queryKeys.insuranceClaims.detail(id), verifiedClaim);
        hydrateFromVerifiedClaim(verifiedClaim);
        await syncClaimOperationalFile({
          claimId: id,
          tenantId: (payload as any).tenant_id,
          workOrderId: (verifiedClaim as any)?.job_order_id || linkedWorkOrderId || null,
          vehicleId: verifiedClaim.vehicle_id,
        }).catch((error) => console.warn("[claim operational sync] skipped", error));
        await writeClaimAudit("claim_details_saved", {
          estimate_date: claimDetails.estimate_date || null,
        });
        return verifiedClaim;
      } catch (e: any) {
        toast.error(e?.message || "فشل حفظ المطالبة");
        return false;
      }
    }
  };

  // Invoice issuance also calls handleSave. Only the explicit save action
  // should refresh a working estimate, after the claim audit has succeeded.
  const saveClaimAndEstimate = async () => {
    const verifiedClaim = await handleSave();
    if (!id || !verifiedClaim || isNew) return;
    if (canSaveEstimate && verifiedClaim.claim_estimate_number && verifiedClaim.claim_estimate_revision > 0
      && !isCurrentRepairEstimate(verifiedClaim) && verifiedClaim.status === "pending") {
      try {
        const doc = await prepareRepairEstimate(id!, {
          number: verifiedClaim.claim_estimate_number, language: estimateLanguage, terms: estimateTerms,
          showBadge: showEstimateBadgeInPdf,
        });
        if (doc.archiveUnavailable) throw new Error("CLAIM_ESTIMATE_ARCHIVE_UNAVAILABLE");
        refreshClaimMedia();
      } catch {
        toast.warning(workspaceText("حُفظت المطالبة ولم يتأكد تحديث ملف التقدير. أعد فتح التقدير للمحاولة.", "Claim saved. Estimate PDF update unconfirmed. Open the estimate to retry."));
      }
    }
  };

  const handleDelete = () => {
    if (!id || isNew) return;
    if (!confirm("هل أنت متأكد من حذف هذه المطالبة؟")) return;
    deleteClaim.mutate(id, { onSuccess: () => navigate("/insurance") });
  };

  // ── Approve ──
  // عند الموافقة: trigger في DB ينشئ أمر العمل تلقائياً ويربطه بـ auto_job_order_id.
  // بعدها: (1) نزامن بيانات السيارة المُدخلة في المطالبة على سجل vehicles
  // (2) لا ننتقل تلقائياً — نترك المستخدم يختار "عرض هنا" أو "فتح في الصفحة" أو "متابعة للتسليم".
  const openApproveDialog = useCallback(() => {
    if (!id || isNew) {
      toast.error("احفظ المطالبة أولاً");
      return;
    }
    const current = parseMoneyInput(approvedAmount);
    if (!current) {
      const fallback = parseMoneyInput(estimatedCost);
      if (fallback) setApprovedAmount(fallback.toFixed(3));
    }
    setShowApproveDialog(true);
  }, [id, isNew, approvedAmount, estimatedCost]);

  const reviewInsurance = useCallback(() => {
    setDetailsOpen(true);
    setInsuranceSectionOpen(true);
    requestAnimationFrame(() => {
      const section = document.getElementById("claim-insurer-review");
      section?.focus({ preventScroll: true });
      section?.scrollIntoView?.({ block: "center" });
    });
  }, []);

  useEffect(() => {
    if (isNew || !existing || existing.id !== id || searchParams.get("review") !== "insurance") return;
    const next = new URLSearchParams(searchParams);
    next.delete("review");
    setSearchParams(next, { replace: true });
    reviewInsurance();
  }, [existing, id, isNew, reviewInsurance, searchParams, setSearchParams]);

  // The center's green shortcut opens this exact approval dialog. It never
  // writes claim status directly or bypasses vehicle/amount validation.
  const requestedVisitAction = searchParams.get("visitAction");
  useEffect(() => {
    if (!requestedVisitAction) { approvalShortcutHandled.current = null; return; }
    if (!["approve", "arrival", "undoDelivery"].includes(requestedVisitAction) || !existing || isNew
      || claimNumber !== existing.claim_number) return;
    const shortcutKey = `${id}:${requestedVisitAction}`;
    if (approvalShortcutHandled.current === shortcutKey) return;
    approvalShortcutHandled.current = shortcutKey;
    const next = new URLSearchParams(searchParams);
    next.delete("visitAction");
    setSearchParams(next, { replace: true });
    if (requestedVisitAction === "approve" && existing.status === "pending") openApproveDialog();
    if (requestedVisitAction === "undoDelivery" && existing.delivered_at && hasRole("admin", "manager")) setShowUndoDeliveryDialog(true);
    if (requestedVisitAction === "arrival") {
      toast.info(t("vehicleVisit.confirmPhysicalArrival"));
      requestAnimationFrame(() => document.getElementById("claim-record-vehicle-arrival")?.scrollIntoView({ behavior: "smooth", block: "center" }));
    }
  }, [requestedVisitAction, existing, isNew, id, claimNumber, searchParams, setSearchParams, openApproveDialog, t, hasRole]);

  const handleApprove = async () => {
    if (!id || isNew) {
      toast.error("احفظ المطالبة أولاً");
      return;
    }
    if (!approvedAmount) {
      toast.error("أدخل المبلغ الموافق عليه");
      return;
    }
    if (!workshopArrivalDate) {
      toast.warning("تحذير: لم يتم إدخال تاريخ وصول السيارة للورشة — يُفضّل إدخاله قبل اعتماد المطالبة.");
      // نستمر في الاعتماد لكن نحذر فقط
    }
    try {
      const resolvedVehicleId = await resolveClaimVehicleForWorkOrder({
        claimId: id,
        customerId,
        vehicleId,
        plate: vehicle?.plate_number || vehiclePlate,
        make: vehicle?.brand || vehicleMake,
        model: vehicle?.model || vehicleModel,
        year: vehicle?.year || vehicleYear,
        color: (vehicle as any)?.color || vehicleColor,
        vin: (vehicle as any)?.vin_number || (vehicle as any)?.vin || vehicleVin,
      });
      setVehicleId(resolvedVehicleId);
    } catch (error: any) {
      const message = String(error?.message || error || "");
      toast.error(/failed to fetch|networkerror|fetch/i.test(message)
        ? "تعذر الاتصال بقاعدة البيانات أثناء ربط المركبة. تحقق من الاتصال ثم حاول مرة أخرى."
        : (message || "تعذر إنشاء أو ربط المركبة في Supabase قبل اعتماد المطالبة"));
      return;
    }
    updateStatus.mutate(
      { id, status: "approved", approved_amount: parseMoneyInput(approvedAmount), expected_status: "pending" },
      {
        onSuccess: async (verified: any) => {
          setShowApproveDialog(false);
          hydrateFromVerifiedClaim(verified);
          if (verified?.id === id && verified?.tenant_id === existing?.tenant_id && verified?.status === "approved") {
            setVisitMessageClaimId(id);
          }
          await queryClient.invalidateQueries({ queryKey: queryKeys.claimAudit(id) });
          await queryClient.invalidateQueries({ queryKey: queryKeys.insuranceClaims.detail(id) });
          // اقرأ المطالبة المحدّثة من DB لمعرفة WO المُنشأ
          let r: any = verified || {};
          try {
            const { data: refreshed, error: refreshError } = await supabase
              .from("insurance_claims" as any)
              .select("auto_job_order_id, job_order_id, vehicle_id")
              .eq("id", id)
              .maybeSingle();
            if (refreshError) console.warn("[claim approve refresh] skipped", refreshError.message);
            if (refreshed) r = refreshed as any;
          } catch (refreshError: any) {
            console.warn("[claim approve refresh] skipped", refreshError?.message || refreshError);
          }
          const woId = r?.auto_job_order_id || r?.job_order_id;

          // ── مزامنة بيانات السيارة من حقول المطالبة على سجل السيارة المرتبطة ──
          if (r?.vehicle_id) {
            const vehiclePatch: any = {};
            if (vehicleMake)  vehiclePatch.brand = vehicleMake;
            if (vehicleModel) vehiclePatch.model = vehicleModel;
            if (vehiclePlate) {
              const plateParts=parseFullPlate(vehiclePlate);
              vehiclePatch.plate_number=plateParts.digits;
              // A digits-only legacy display must not erase known letters.
              if(plateParts.letters) vehiclePatch.plate_letters=plateParts.letters;
            }
            if (vehicleYear)  vehiclePatch.year = parseInt(vehicleYear) || null;
            if (vehicleColor) vehiclePatch.color = vehicleColor;
            if (Object.keys(vehiclePatch).length) {
              const { error: vErr } = await supabase
                .from("vehicles")
                .update(vehiclePatch)
                .eq("tenant_id", (existing as any).tenant_id)
                .eq("id", r.vehicle_id)
                .is("deleted_at", null);
              if (vErr) console.warn("vehicle sync failed:", vErr.message);
            }
          }

          if (woId) {
            setLinkedWorkOrderId(woId);
            await syncClaimOperationalFile({
              claimId: id,
              workOrderId: woId,
              patch: {
                insurance_approval_status: "approved",
                operational_status: workshopArrivalDate ? "received" : "pending_approval",
                vehicle_received_at: workshopArrivalDate || undefined,
              },
            }).catch((syncError) => console.warn("[claim approve operational sync] skipped", syncError));
            setTab("workorder"); // الانتقال لتبويب أمر العمل (لكن بدون فتح صفحة منفصلة)
            toast.success("تمت الموافقة وتم إنشاء أمر العمل تلقائياً", {
              description: "اختر: عرض هنا، فتح صفحة كاملة، أو الانتقال للتسليم",
              duration: 8000,
            });
          } else {
            toast.success("تمت الموافقة على المطالبة");
            setTab("workorder");
          }
        },
        onError: (error: any) => {
          toast.error(error?.message || "تعذر اعتماد المطالبة");
        },
      }
    );
  };

  const handleReject = () => {
    if (!id || isNew) return;
    if (!rejectionReason.trim()) {
      toast.error("أدخل سبب الرفض");
      return;
    }
    updateStatus.mutate(
      { id, status: "rejected", rejection_reason: rejectionReason },
      { onSuccess: () => setStatus("rejected") }
    );
  };

  // ── Convert to Work Order ──
  const handleConvertToWorkOrder = async () => {
    let enforce = requirementsEnabled;
    if (!enforce) {
      try {
        const tenantId = (existing as any)?.tenant_id || await getCurrentTenantId();
        if (!tenantId) throw new Error("WORKFLOW_POLICY_SCOPE_CHANGED");
        enforce = (await readWorkflowRequirementPolicy(tenantId)).requirements_enabled;
      } catch (error) {
        toast.error(error instanceof Error ? error.message : workspaceText("تعذر التحقق من شروط سير العمل", "Could not confirm workflow requirements"));
        return;
      }
    }
    if (enforce && !["approved", "paid"].includes(status)) {
      toast.error("يجب الموافقة على المطالبة أولاً");
      return;
    }
    if (!id || !isUuid(id) || isNew) {
      toast.error(i18n.t("claimWorkOrder.claimMissing"));
      return;
    }
    try {
      const tenantId = (existing as any)?.tenant_id || await getCurrentTenantId();
      if (!tenantId) throw new Error(i18n.t("claimWorkOrder.claimMissing"));
      const linked = await findPrimaryClaimWorkOrder(tenantId, id);
      if (linked) {
        setLinkedWorkOrderId(linked.id);
        toast.info(i18n.t("claimWorkOrder.existingOpened", { number: linked.order_number }));
        navigate(`/work-orders/${linked.id}`);
        return;
      }
    } catch (error: any) {
      toast.error(error?.message || i18n.t("claimWorkOrder.claimMissing"));
      return;
    }
    // ── Smart fallback: use inline claim fields when relational vehicle/customer are missing
    const effectivePlate = (vehicle?.plate_number || vehiclePlate || "").trim();
    const effectiveMake  = (vehicle?.brand        || vehicleMake  || "").trim();
    const effectiveModel = (vehicle?.model        || vehicleModel || "").trim();
    const effectiveYear  = String(vehicle?.year ?? vehicleYear ?? "").trim();
    const effectiveCustomerName = (customer?.name || ownerName || "").trim();
    const effectivePhone        = (ownerPhone || customer?.phone || "").trim();

    // Validate with precise messages so the user knows EXACTLY what's missing
    const missing: string[] = [];
    if (!effectivePlate)        missing.push("رقم لوحة السيارة");
    if (!effectiveMake)         missing.push("ماركة السيارة");
    if (!effectiveCustomerName) missing.push("اسم مالك السيارة");
    if (!company)               missing.push("شركة التأمين");
    if (!claimNumber)           missing.push("رقم المطالبة");
    if (missing.length > 0) {
      toast.error(`الحقول الناقصة: ${missing.join("، ")}`, {
        description: "أكمل البيانات في تبويب «معلومات المطالبة» ثم أعد المحاولة.",
        duration: 7000,
      });
      return;
    }

    let resolvedVehicleId: string;
    try {
      resolvedVehicleId = await resolveClaimVehicleForWorkOrder({
        claimId: id,
        customerId,
        vehicleId,
        plate: effectivePlate,
        make: effectiveMake,
        model: effectiveModel,
        year: effectiveYear,
        color: (vehicle as any)?.color || vehicleColor,
        vin: (vehicle as any)?.vin_number || (vehicle as any)?.vin || vehicleVin,
      });
      setVehicleId(resolvedVehicleId);
    } catch (error: any) {
      toast.error(error?.message || "تعذر إنشاء أو ربط المركبة في Supabase قبل حفظ أمر العمل");
      return;
    }

    const newId = nextWorkOrderNumber("insurance");
    const partsForOrder: NeededPart[] = neededParts
      .filter((p) => p.name.trim())
      .map((p, i) => ({
        id: `${newId}-p${i}`,
        name: p.name,
        quantity: p.quantity || 1,
        notes: p.notes,
        status: "pending",
      }));

    const order: WorkOrder = {
      id: newId,
      customer: company || effectiveCustomerName, // payer = insurance company
      phone: effectivePhone,
      customerId,
      vehicleId: resolvedVehicleId,
      claimId: id && isUuid(id) ? id : undefined,
      workOrderType: "insurance",
      plate: effectivePlate,
      vehicleType: effectiveMake,
      model: effectiveModel,
      year: effectiveYear,
      vin: "",
      insurance: company,
      claimNumber: claimNumber,
      entryDate: new Date().toISOString().slice(0, 10),
      technician: "",
      serviceType: "إصلاح تأمين",
      status: "بانتظار قطع الغيار",
      totalCost: parseMoneyInput(approvedAmount) || 0,
      description: `محوّل من مطالبة تأمين ${claimNumber} — ${company}\nمالك السيارة: ${effectiveCustomerName} (${effectivePhone || "—"})`,
      partsCost: 0,
      laborCost: 0,
      partsNeeded: partsForOrder,
      // Embed damage photos as stage photos under "inspection".
      // Filter out missing/empty URLs and preserve original order so the
      // claim's gallery matches the work order's inspection phase exactly.
      photos: damagePhotos
        .filter((url) => typeof url === "string" && url.trim().length > 0)
        .map((url, i) => ({
          id: `${newId}-ph${i}`,
          phase: "inspection" as const,
          dataUrl: url,
          caption: `صورة ضرر ${i + 1} — مطالبة ${claimNumber}`,
          uploadedAt: new Date().toISOString(),
        })),
    };

    const validCount = damagePhotos.filter((u) => u && u.trim()).length;
    const missingCount = damagePhotos.length - validCount;
    if (missingCount > 0) {
      toast.warning(`تم تجاهل ${missingCount} صورة بروابط مفقودة عند نقلها لأمر العمل`);
    }

    let savedOrder: WorkOrder;
    try {
      savedOrder = await saveWorkOrderToCloud(order);
    } catch (error: any) {
      toast.error(error?.message || "تعذر حفظ أمر العمل في Supabase");
      return;
    }

    const linkNote = `\n\n[تم إنشاء أمر عمل: ${savedOrder.id}]`;
    if (id && !isNew) {
      await updateClaim.mutateAsync({
        id,
        updates: {
          notes: (notes || "") + linkNote,
          job_order_id: savedOrder.cloudId || null,
        },
      });
      setNotes((notes || "") + linkNote);
      setLinkedWorkOrderId(savedOrder.cloudId || savedOrder.id);
    }

    toast.success(`تم إنشاء أمر العمل ${savedOrder.id} بنجاح`);
    navigate(`/work-orders/${savedOrder.id}`);
  };


  // ── PDF ──
  // ── Inspection report PDF (uses the linked inspection + claim's photos) ──
  // For insurance-kind inspections we use the dedicated Al Madina Takaful template
  // (which renders item-level comments + REPAIR/SUSPECT/REPLACE marks correctly),
  // and we always append a final page gallery with all damage photos.
  const buildInspectionPdf = () => {
    const ins = linkedInspection;
    const veh = vehicle
      ? `${vehicle.brand} ${vehicle.model}${vehicle.year ? ` - ${vehicle.year}` : ""} • ${vehicle.plate_number}`
      : ins?.vehicle || "—";

    // Damage photos page (appended to whichever template we use)
    const photosGallery = damagePhotos.length
      ? `<div class="page" style="page-break-before:always;">
          <h2 style="text-align:center;font-size:18px;margin-bottom:14px;color:#1a1a2e;">
            صور الأضرار / Damage Photos (${damagePhotos.length})
          </h2>
          <div style="display:grid;grid-template-columns:repeat(2,1fr);gap:10px;">
            ${damagePhotos.map((url, i) => `
              <div style="border:1px solid #e2e8f0;border-radius:6px;overflow:hidden;background:#fafafa;page-break-inside:avoid;">
                <img src="${url}" style="width:100%;height:220px;object-fit:cover;display:block;"
                     onerror="this.style.display='none';this.nextElementSibling.style.display='flex';"/>
                <div style="display:none;height:220px;align-items:center;justify-content:center;color:#94a3b8;font-size:11px;">
                  ⚠️ تعذّر تحميل الصورة
                </div>
                <div style="padding:6px;font-size:10.5px;text-align:center;color:#64748b;">صورة ${i + 1} / Photo ${i + 1}</div>
              </div>
            `).join("")}
          </div>
        </div>`
      : "";

    // ── Insurance-kind: use Al Madina Takaful template with full saved payload ──
    const insurancePayload = ins?.details?.insuranceInspectionReport || (ins ? insuranceInspectionStore.get(ins.id) : null);
    if (ins?.kind === "insurance" || insurancePayload) {
      const payload = insurancePayload || {
        reportNo: ins?.id || `INS-${claimNumber || "TMP"}`,
        date: ins?.date || new Date().toISOString().slice(0, 10),
        claimNo: claimNumber || "",
        regNo: vehicle?.plate_number || vehiclePlate || "",
        gatePass: "",
        garageName: "Alwafa Integrated Services",
        makeModel: veh,
        modelYear: vehicle?.year ? String(vehicle.year) : (vehicleYear || ""),
        area: "",
        type: "",
        workshopGrade: "A",
        insuranceCompany: company || "",
        remarks: notes || "",
        surveyorName: "",
        sections: [],
        annotatedImages: [],
      } as any;
      const html = buildInsuranceInspectionHtml(payload);
      return photosGallery ? html.replace("</body>", `${photosGallery}</body>`) : html;
    }

    // ── Fallback: legacy general inspection template ──
    const html = getInspectionHtml({
      inspectionId: ins?.id || `INS-${claimNumber || "TMP"}`,
      workOrderId: ins?.workOrder && ins.workOrder !== "—" ? ins.workOrder : `مطالبة ${claimNumber}`,
      date: ins?.date || new Date().toISOString().slice(0, 10),
      customerName: ownerName || ins?.customer || company,
      vehicleInfo: veh,
      damageType: ins?.damageType || "—",
      photoCount: damagePhotos.length,
      status: ins?.status || "قيد الفحص",
      notes: notes || undefined,
    } as any);

    const ownerBlock = `
      <div style="margin:14px 0;padding:12px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;font-size:12px;">
        <div style="font-weight:700;color:#1e3a8a;margin-bottom:6px;">بيانات المالك وشركة التأمين / Owner & Insurer</div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;">
          <div><strong>المالك:</strong> ${ownerName || "—"}</div>
          <div><strong>الهاتف:</strong> ${ownerPhone || "—"}</div>
          <div><strong>شركة التأمين:</strong> ${company || "—"}</div>
          <div><strong>رقم المطالبة:</strong> ${claimNumber || "—"}</div>
        </div>
      </div>`;

    let withOwner = html.replace("</div>\n\n    ${sectionTitle", `</div>${ownerBlock}\n\n    \${sectionTitle`);
    if (withOwner === html) withOwner = html.replace("</body>", `${ownerBlock}</body>`);
    return photosGallery ? withOwner.replace("</body>", `${photosGallery}</body>`) : withOwner;
  };

  const buildPdf = useMemo(() => (estimateNumber: string) => {
    return buildRepairEstimateHtml({
      ...existing, vehicle, claim_number: claimNumber, insurance_company: company, vehicle_owner_name: ownerName,
      vehicle_owner_phone: ownerPhone, vehicle_make: vehicleMake, vehicle_model: vehicleModel, vehicle_plate: vehiclePlate,
      vehicle_year: vehicleYear, vehicle_color: vehicleColor, vehicle_vin: vehicleVin, estimated_cost: parseMoneyInput(estimatedCost) || 0,
      approved_amount: approvedAmount ? parseMoneyInput(approvedAmount) : null, estimation_type: estimationType,
      upl_items: uplItems, notes, estimate_date: estimateDate,
    }, { number: estimateNumber, language: isEnglish ? "en" : "ar", terms: estimateTerms,
      showBadge: showEstimateBadgeInPdf, previewPhotos: damagePhotos });
  }, [existing, vehicle, claimNumber, company, ownerName, ownerPhone, vehicleMake, vehicleModel, vehiclePlate, vehicleYear, vehicleColor, vehicleVin, estimatedCost, approvedAmount, estimationType, uplItems, notes, estimateTerms, damagePhotos, estimateDate, showEstimateBadgeInPdf, isEnglish]);

  // ── ملخص شامل للمطالبة (مختلف عن "تقدير المطالبة") ──
  const { data: claimPayments = [] } = usePaymentsByClaim(id);
  const { data: claimDocs = [] } = useClaimDocuments(isNew ? undefined : id, existing ? (isCurrentRepairEstimate(existing) ? claimEstimateLifecycle.storagePath : null) : undefined);
  const { data: claimAudit = [] } = useQuery({
    queryKey: queryKeys.claimAudit(id),
    enabled: !isNew && !!id,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("claim_audit_logs")
        .select("id, action, category, details, created_at, user_id")
        .eq("claim_id", id!)
        .order("created_at", { ascending: false })
        .limit(50);
      if (error) throw error;
      return (data || []) as any[];
    },
  });
  const [, refreshExpenses] = useState(0);
  useEffect(() => expensesStore.subscribe(() => refreshExpenses((n) => n + 1)), []);
  const claimExpenses = useMemo(() => {
    if (!existing?.id && !linkedWorkOrderId) return [];
    const seen = new Set<string>();
    return expensesStore.getAll().filter((expense) => {
      if (expense.deletedAt || expense.archivedAt) return false;
      const linked =
        expense.claimId === existing?.id ||
        expense.sourceClaimId === existing?.id ||
        (!!linkedWorkOrderId && (expense.linkedWorkOrderId === linkedWorkOrderId || expense.sourceWorkOrderId === linkedWorkOrderId));
      if (!linked || seen.has(expense.id)) return false;
      seen.add(expense.id);
      return true;
    });
  }, [existing?.id, linkedWorkOrderId]);
  const claimExpensesTotal = useMemo(
    () => claimExpenses.reduce((sum, expense) => sum + (Number(expense.amount) || 0), 0),
    [claimExpenses],
  );
  const buildSummaryPdf = useMemo(() => () => {
    const tpl = getTemplateSettings();
    const fmt = (n: number) => new Intl.NumberFormat("ar-OM", { minimumFractionDigits: 3, maximumFractionDigits: 3 }).format(n || 0);
    const safe = (v: any) => (v === null || v === undefined || v === "" ? "—" : String(v));
    const dateStr = (d: any) => formatDateLatin(d);

    const vehLine = (vehicle ? `${vehicle.brand} ${vehicle.model}${vehicle.year ? ` - ${vehicle.year}` : ""}` : `${vehicleMake} ${vehicleModel}${vehicleYear ? ` - ${vehicleYear}` : ""}`).trim() || "—";
    const plate = vehicle?.plate_number || vehiclePlate || "—";
    const color = (vehicle as any)?.color || vehicleColor || "—";

    const totalPaid = (claimPayments || [])
      .filter((p: any) => p.status === "cleared")
      .reduce((s: number, p: any) => s + (Number(p.amount) || 0), 0);
    const approvedNum = parseMoneyInput(approvedAmount) || 0;
    const estimatedNum = parseMoneyInput(estimatedCost) || 0;
    const remaining = Math.max(0, approvedNum - totalPaid);
    const statusLabel = ({ pending: "بانتظار الموافقة", approved: "تمت الموافقة", rejected: "مرفوضة", paid: "مدفوعة", cancelled: "ملغاة" } as any)[status] || status;

    const partsRows = (neededParts || []).filter((p) => p.name?.trim()).map((p, i) => `<tr><td style="text-align:center">${i + 1}</td><td>${safe(p.name)}</td><td style="text-align:center">${p.quantity || 1}</td><td>${safe(p.notes)}</td></tr>`).join("") || `<tr><td colspan="4" style="text-align:center;color:#888">لا توجد قطع مسجلة</td></tr>`;

    const docsRows = (documents || []).map((d, i) => `<tr><td style="text-align:center">${i + 1}</td><td>${safe(d.name)}</td><td style="text-align:center">${docTypeLabels[d.type] || d.type}</td></tr>`).join("") || `<tr><td colspan="3" style="text-align:center;color:#888">لا توجد مستندات</td></tr>`;

    const paymentRows = (claimPayments || []).map((p: any, i: number) => `<tr><td style="text-align:center">${i + 1}</td><td style="text-align:center">${dateStr(p.payment_date)}</td><td style="text-align:center">${PAYMENT_METHOD_LABELS[p.payment_method] || p.payment_method}</td><td style="text-align:center">${PAYMENT_STATUS_LABELS[p.status] || p.status}</td><td style="text-align:center">${safe(p.reference_number)}</td><td style="text-align:left;font-weight:600">${fmt(Number(p.amount))} ر.ع</td></tr>`).join("") || `<tr><td colspan="6" style="text-align:center;color:#888">لا توجد دفعات</td></tr>`;

    const photosBlock = damagePhotos.length ? `<div class="section"><h3>صور الأضرار (${damagePhotos.length})</h3><div style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px">${damagePhotos.slice(0, 9).map((u, i) => `<div style="border:1px solid #ddd;border-radius:4px;overflow:hidden"><img src="${u}" style="width:100%;height:120px;object-fit:cover;display:block" crossorigin="anonymous"/><div style="font-size:10px;text-align:center;padding:3px;background:#f7f7f7">صورة ${i + 1}</div></div>`).join("")}</div></div>` : "";

    return `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"/><title>ملخص مطالبة ${claimNumber}</title>
<style>
@page { size: A4; margin: 12mm; }
* { box-sizing: border-box; }
body { font-family: 'Tajawal','Cairo',Arial,sans-serif; color:#1a1a1a; margin:0; padding:0; font-size:12px; line-height:1.55; }
.page { padding: 8mm; background:#fff; }
.hd { display:flex; justify-content:space-between; align-items:center; border-bottom:3px double #1e3a8a; padding-bottom:10px; margin-bottom:14px; }
.hd h1 { margin:0; font-size:20px; color:#1e3a8a; }
.hd .meta { font-size:11px; color:#555; text-align:left; }
.badge { display:inline-block; padding:2px 10px; border-radius:14px; font-size:11px; font-weight:700; }
.b-pending { background:#fff3cd; color:#a36b00; }
.b-approved { background:#d4edda; color:#0f6b3a; }
.b-rejected { background:#f8d7da; color:#a02234; }
.b-paid { background:#cfe9ff; color:#0a4f8c; }
.b-cancelled { background:#e9ecef; color:#666; text-decoration:line-through; }
.section { margin-bottom:14px; page-break-inside: avoid; }
.section h3 { background:linear-gradient(90deg,#1e3a8a,#2563eb); color:#fff; padding:6px 12px; margin:0 0 8px; font-size:13px; border-radius:4px; }
.grid2 { display:grid; grid-template-columns:1fr 1fr; gap:8px 16px; }
.grid3 { display:grid; grid-template-columns:1fr 1fr 1fr; gap:8px 16px; }
.field { display:flex; gap:6px; padding:4px 0; border-bottom:1px dashed #e3e3e3; }
.field b { color:#444; min-width:120px; }
table { width:100%; border-collapse:collapse; font-size:11px; }
th, td { border:1px solid #d0d0d0; padding:5px 7px; }
th { background:#f0f4ff; color:#1e3a8a; font-weight:700; }
.totals { display:grid; grid-template-columns:1fr 1fr 1fr; gap:8px; margin-top:10px; }
.totals .box { border:1px solid #d0d0d0; border-radius:6px; padding:8px 10px; background:#fafbff; }
.totals .box .lbl { font-size:10px; color:#666; }
.totals .box .val { font-size:14px; font-weight:800; color:#1e3a8a; }
.ft { margin-top:18px; border-top:1px solid #ccc; padding-top:8px; font-size:10px; color:#666; text-align:center; }
</style></head><body>
<div class="page">
  <div class="hd">
    <div>
      <h1>ملخص مطالبة تأمين</h1>
      <div style="font-size:11px;color:#555;margin-top:4px">${tpl.companyName || "ورشة"} ${tpl.vatNumber ? `• الرقم الضريبي: ${tpl.vatNumber}` : ""}</div>
    </div>
    <div class="meta">
      <div><b>رقم المطالبة:</b> ${safe(claimNumber)}</div>
      <div><b>تاريخ الطباعة:</b> ${formatDateLatin(new Date())}</div>
      <div style="margin-top:4px"><span class="badge b-${status}">${statusLabel}</span></div>
    </div>
  </div>

  <div class="section"><h3>بيانات شركة التأمين</h3>
    <div class="grid2">
      <div class="field"><b>الشركة:</b> ${safe(company)}</div>
      <div class="field"><b>السجل التجاري:</b> ${safe(insuranceCo?.commercial_registration)}</div>
      <div class="field"><b>الرقم الضريبي:</b> ${safe(insuranceCo?.tax_number)}</div>
      <div class="field"><b>الهاتف:</b> ${safe(insuranceCo?.phone)}</div>
      <div class="field"><b>البريد:</b> ${safe(insuranceCo?.email)}</div>
      <div class="field"><b>صندوق البريد:</b> ${safe(insuranceCo?.po_box)}</div>
      <div class="field"><b>المعاين (Adjuster):</b> ${safe((existing as any)?.adjuster_name)}</div>
      <div class="field"><b>هاتف المعاين:</b> ${safe((existing as any)?.adjuster_phone)}</div>
      <div class="field"><b>رقم الوثيقة:</b> ${safe((existing as any)?.policy_number)}</div>
      <div class="field"><b>انتهاء الوثيقة:</b> ${dateStr((existing as any)?.policy_expiry_date)}</div>
    </div>
  </div>

  <div class="section"><h3>بيانات مالك المركبة</h3>
    <div class="grid2">
      <div class="field"><b>الاسم:</b> ${safe(ownerName)}</div>
      <div class="field"><b>الهاتف:</b> ${safe(ownerPhone)}</div>
    </div>
  </div>

  <div class="section"><h3>بيانات المركبة</h3>
    <div class="grid3">
      <div class="field"><b>النوع/الموديل:</b> ${vehLine}</div>
      <div class="field"><b>اللوحة:</b> ${plate}</div>
      <div class="field"><b>اللون:</b> ${color}</div>
      <div class="field"><b>رقم الشاصي (VIN):</b> ${safe((vehicle as any)?.vin_number)}</div>
      <div class="field"><b>سنة الصنع:</b> ${safe(vehicle?.year || vehicleYear)}</div>
    </div>
  </div>

  <div class="section"><h3>تفاصيل الحادث</h3>
    <div class="grid2">
      <div class="field"><b>تاريخ التقدير:</b> ${dateStr(estimateDate || (existing as any)?.estimate_date || (existing as any)?.incident_date || (existing as any)?.created_at)}</div>
      <div class="field"><b>موقع الحادث:</b> ${safe((existing as any)?.incident_location)}</div>
    </div>
    <div class="field" style="margin-top:4px"><b>الوصف:</b> ${safe((existing as any)?.incident_description)}</div>
  </div>

  ${linkedInspection ? `<div class="section"><h3>تقرير الفحص المرتبط</h3>
    <div class="grid2">
      <div class="field"><b>رقم الفحص:</b> ${safe(linkedInspection.id)}</div>
      <div class="field"><b>تاريخ الفحص:</b> ${safe(linkedInspection.date)}</div>
      <div class="field"><b>نوع الضرر:</b> ${safe(linkedInspection.damageType)}</div>
      <div class="field"><b>المركبة:</b> ${safe(linkedInspection.vehicle)}</div>
    </div>
  </div>` : ""}

  <div class="section"><h3>قطع الغيار المطلوبة (${neededParts.filter((p) => p.name?.trim()).length})</h3>
    <table><thead><tr><th style="width:6%">#</th><th>اسم القطعة</th><th style="width:10%">الكمية</th><th>ملاحظات</th></tr></thead><tbody>${partsRows}</tbody></table>
  </div>

  <div class="section"><h3>التقدير المالي والموافقة</h3>
    <div class="grid2">
      <div class="field"><b>نوع التقدير:</b> ${estimationType === "upl" ? "UPL (قائمة بنود)" : estimationType === "auto" ? "تقدير أولي تلقائي" : "Lump Sum (مبلغ مقطوع)"}</div>
      <div class="field"><b>التحمل (Deductible):</b> ${fmt(Number((existing as any)?.deductible_amount) || 0)} ر.ع</div>
    </div>
    <div class="totals">
      <div class="box"><div class="lbl">المبلغ المقدّر</div><div class="val">${fmt(estimatedNum)} ر.ع</div></div>
      <div class="box"><div class="lbl">المبلغ المعتمد</div><div class="val">${fmt(approvedNum)} ر.ع</div></div>
      <div class="box"><div class="lbl">المتبقي للسداد</div><div class="val">${fmt(remaining)} ر.ع</div></div>
    </div>
    ${rejectionReason ? `<div style="margin-top:8px;padding:8px;background:#fff5f5;border:1px solid #f5c2c7;border-radius:4px;color:#a02234"><b>سبب الرفض:</b> ${safe(rejectionReason)}</div>` : ""}
    ${notes ? `<div style="margin-top:8px;padding:8px;background:#fffbe6;border:1px solid #ffe69c;border-radius:4px"><b>ملاحظات:</b> ${safe(notes)}</div>` : ""}
  </div>

  <div class="section"><h3>المستندات (${documents.length})</h3>
    <table><thead><tr><th style="width:6%">#</th><th>الاسم</th><th style="width:25%">النوع</th></tr></thead><tbody>${docsRows}</tbody></table>
  </div>

  <div class="section"><h3>الدفعات (${claimPayments.length}) — إجمالي مدفوع: ${fmt(totalPaid)} ر.ع</h3>
    <table><thead><tr><th style="width:5%">#</th><th>التاريخ</th><th>الطريقة</th><th>الحالة</th><th>المرجع</th><th style="width:18%">المبلغ</th></tr></thead><tbody>${paymentRows}</tbody></table>
  </div>

  ${photosBlock}

  <div class="ft">هذا الملخص أُنشئ تلقائياً من نظام ${tpl.companyName || "إدارة المطالبات"} • ${new Date().toLocaleString("ar-OM")}</div>
</div>
</body></html>`;
  }, [
    claimNumber, status, company, insuranceCo, ownerName, ownerPhone,
    vehicle, vehicleMake, vehicleModel, vehiclePlate, vehicleYear, vehicleColor,
    linkedInspection, neededParts, estimationType, estimatedCost, approvedAmount,
    rejectionReason, notes, documents, damagePhotos, existing, claimPayments, estimateDate,
  ]);

  /** يولّد فاتورة تأمين ضريبية رسمية مع QR ZATCA TLV — لا تصدر قبل تسجيل LPO. */
  const hasLpoDocument = documents.some((d) => d.type === "lpo") || claimDocs.some((d) => d.category === "lpo");
  const hasRegisteredLpo = !!lpoNumber.trim() || hasLpoDocument;
  const hasFinalDelivery = !!(existing?.delivered_at || (existing as any)?.vehicle_delivered_at);
  const canIssueTaxInvoice = hasRegisteredLpo && hasFinalDelivery
    && (existing?.status === "approved" || existing?.status === "paid");

  const resolveInsuranceInvoiceDate = () => {
    const base = lpoDate ? new Date(`${lpoDate}T12:00:00`) : new Date();
    if (invoiceDateMode === "custom" && customInvoiceDate) return new Date(`${customInvoiceDate}T12:00:00`);
    if (invoiceDateMode === "lpo_plus_one") {
      const next = new Date(base);
      next.setDate(next.getDate() + 1);
      return next;
    }
    return base;
  };

  // فاتورة نشطة مرتبطة بهذه المطالبة (Single Source of Truth)
  const { data: activeInvoice } = useQuery({
    queryKey: queryKeys.claimActiveInvoice(existing?.id),
    enabled: !!existing?.id,
    queryFn: () => readActiveClaimInsuranceInvoice(existing!.id),
  });
  const hasActiveInvoice = !!activeInvoice;

  const generateTaxInvoice = async () => {
    if (!id || !existing?.tenant_id) return;
    if (!insuranceCo) {
      toast.error("يرجى اختيار شركة التأمين أولاً");
      return;
    }
    const missing: string[] = [];
    if (!insuranceCo.commercial_registration?.trim()) missing.push("السجل التجاري");
    if (!insuranceCo.tax_number?.trim()) missing.push("الرقم الضريبي");
    if (missing.length) {
      toast.error(
        `لإصدار فاتورة ضريبية رسمية يجب أن يكون لدى شركة "${insuranceCo.name}" بيانات: ${missing.join(" و")}. عدّل بطاقة الشركة أولاً.`,
        { duration: 6000 },
      );
      return;
    }

    // Use the same billing amounts that the database validates at issuance.
    const lpo = getLpoValues();
    const evidence = await readInsuranceBillingEvidence(id);
    const { subtotal, vat, total } = evidence;
    const invoiceIssueDate = resolveInsuranceInvoiceDate();

    // QR (ZATCA TLV) من بيانات الورشة (البائع) — لا من بيانات شركة التأمين.
    const tpl = getTemplateSettings();
    let qrDataUrl: string | undefined;
    try {
      qrDataUrl = await buildZatcaQrDataUrl({
        sellerName: tpl.companyName,
        vatNumber: tpl.vatNumber,
        timestamp: invoiceIssueDate.toISOString(),
        total,
        vat,
      });
    } catch (e) {
      console.warn("QR generation failed", e);
    }

    const veh = vehicle ? `${vehicle.brand} ${vehicle.model}${vehicle.year ? ` - ${vehicle.year}` : ""}` : "";

    // ── بناء بنود الفاتورة الضريبية بنفس منطق "تقدير الإصلاح" حتى تتطابق المستندات ──
    // إذا كان التقدير UPL وفيه أسعار → نستخدم نفس بنود التقدير (مع تحجيمها للمبلغ المعتمد عند الاختلاف).
    // وإلا → بند مقطوع واحد بقيمة المبلغ المعتمد.
    let invoiceItems: Array<{ description: string; quantity: number; unitPrice: number; discount: number; tax: number }> = [];
    if (estimationType === "upl" && (uplItems || []).some((u: any) => (Number(u.unit_price) || 0) > 0)) {
      const rawSum = (uplItems || []).reduce(
        (s: number, u: any) => s + (Number(u.quantity) || 0) * (Number(u.unit_price) || 0),
        0,
      );
      const scale = rawSum > 0 && Math.abs(rawSum - subtotal) > 0.01 ? subtotal / rawSum : 1;
      invoiceItems = (uplItems || [])
        .filter((u: any) => (u.description || "").trim())
        .map((u: any) => ({
          description: u.description,
          quantity: Number(u.quantity) || 1,
          unitPrice: +(((Number(u.unit_price) || 0)) * scale).toFixed(3),
          discount: 0,
          tax: OMAN_VAT_RATE * 100,
        }));
    }
    if (invoiceItems.length === 0) {
      invoiceItems = [{
        description: `خدمات إصلاح بموجب المطالبة ${claimNumber}${veh ? ` — ${veh}` : ""}`,
        quantity: 1,
        unitPrice: subtotal,
        discount: 0,
        tax: OMAN_VAT_RATE * 100,
      }];
    }

    const dueDays = insuranceCo.payment_terms_days || 90;
    const due = new Date(invoiceIssueDate);
    due.setDate(due.getDate() + dueDays);
    const invoice = await issueInsuranceInvoice.mutateAsync({
      tenant_id: existing.tenant_id,
      claim_id: id,
      insurance_company_id: insuranceCo.id,
      insurance_company_name: insuranceCo.name,
      vehicle_make: vehicle?.brand ?? vehicleMake ?? null,
      vehicle_model: vehicle?.model ?? vehicleModel ?? null,
      vehicle_plate: vehicle?.plate_number ?? vehiclePlate ?? null,
      subtotal,
      vat,
      total,
      status: "issued",
      invoice_date: invoiceIssueDate.toISOString().slice(0, 10),
      issued_at: invoiceIssueDate.toISOString(),
      due_date: due.toISOString().slice(0, 10),
      notes: [notes, lpo.note ? `LPO Note: ${lpo.note}` : ""].filter(Boolean).join("\n") || null,
      lpo_number: evidence.lpo_number,
      items: invoiceItems.map((item) => ({ description: item.description, quantity: item.quantity, unit_price: item.unitPrice })),
    });
    const invNumber = invoice.invoice_number;

    const html = getInsuranceTaxInvoiceHtml({
      docType: "invoice",
      template: "default",
      number: invNumber,
      invoiceNumber: invNumber,
      issueDate: formatDateLatin(invoiceIssueDate),
      paymentDueDate: formatDateLatin(due),
      customerName: ownerName || company,
      customFields: [],
      items: invoiceItems,
      subtotal,
      discountTotal: 0,
      taxTotal: vat,
      total,
      notes: notes || undefined,
      insuranceCompany: company,
      claimNumber,
      vehiclePlate: vehicle?.plate_number,
      vehicleInfo: veh,
      insuranceCommercialRegistration: insuranceCo.commercial_registration ?? undefined,
      insuranceTaxNumber: insuranceCo.tax_number ?? undefined,
      insurancePoBox: insuranceCo.po_box ?? undefined,
      insuranceBranchCity: insuranceCo.branch_city ?? undefined,
      insuranceAddress: insuranceCo.address ?? undefined,
      insurancePhone: insuranceCo.phone ?? undefined,
      insuranceEmail: insuranceCo.email ?? undefined,
      insuranceBankName: (insuranceCo as any).bank_name ?? undefined,
      insuranceIban: (insuranceCo as any).iban ?? undefined,
      insuranceBankAccountName: (insuranceCo as any).bank_account_name ?? undefined,
      qrDataUrl,
      lpoNumber: invoice.lpo_number || undefined,
    });

    setTaxInvoiceHtml(html);
    setTaxInvoiceNumber(invNumber);
    setShowTaxInvoice(true);

  };

  async function saveAndIssueTaxInvoice() {
    if (invoiceSubmission.current) return;
    invoiceSubmission.current = true;
    setIssuingInvoice(true);
    try {
      const savedClaim = await handleSave();
      if (!savedClaim) return;
      if ((savedClaim.vehicle_id || "") !== vehicleId) {
        toast.error(workspaceText(
          "تغيّر ربط المركبة أثناء الحفظ. راجع بيانات المركبة المحدّثة ثم أعد إصدار الفاتورة.",
          "The linked vehicle changed during save. Review the updated vehicle details and try issuing the invoice again.",
        ));
        return;
      }
      await generateTaxInvoice();
    } catch (error) {
      toast.error(insuranceInvoiceError(error, isEnglish));
    } finally {
      invoiceSubmission.current = false;
      setIssuingInvoice(false);
    }
  }

  const hasUnsavedChanges = useMemo(() => {
    if (!existing || isNew) return false;
    const rawNotes = buildNotesWithLpo() || "";
    const createdAtStr = existing.created_at ? String(existing.created_at).slice(0, 10) : "";
    return [
      company !== (existing.insurance_company || ""),
      companyId !== ((existing as any).insurance_company_id ?? null),
      insuranceEmployeeId !== ((existing as any).insurance_employee_id ?? null),
      claimNumber !== (existing.claim_number || ""),
      customerId !== (existing.customer_id || ""),
      vehicleId !== (existing.vehicle_id || ""),
      ownerName !== (existing.vehicle_owner_name ?? ""),
      ownerPhone !== (existing.vehicle_owner_phone ?? ""),
      String(parseMoneyInput(estimatedCost) || 0) !== String(Number(existing.estimated_cost ?? existing.estimated_amount ?? 0) || 0),
      String(parseMoneyInput(approvedAmount) || 0) !== String(Number(existing.approved_amount ?? 0) || 0),
      estimationType !== normalizeClaimEstimationType((existing as any).estimation_type),
      JSON.stringify(uplItems) !== JSON.stringify((existing as any).upl_items ?? []),
      JSON.stringify(neededParts) !== JSON.stringify(existing.needed_parts ?? []),
      vehicleMake !== ((existing as any).vehicle_make ?? ""),
      vehicleModel !== ((existing as any).vehicle_model ?? ""),
      vehiclePlate !== ((existing as any).vehicle_plate ?? ""),
      vehicleYear !== ((existing as any).vehicle_year ? String((existing as any).vehicle_year) : ""),
      vehicleColor !== ((existing as any).vehicle_color ?? ""),
      vehicleVin.trim() !== ((existing as any).vehicle_vin ?? ""),
      estimateDate !== ((existing as any).estimate_date ?? createdAtStr),
      workshopArrivalDate !== dateOnly((existing as any).workshop_arrival_date),
      workStartedAt !== dateOnly((existing as any).work_started_at),
      rawNotes !== (existing.notes ?? ""),
    ].some(Boolean);
  }, [
    existing, isNew, company, companyId, insuranceEmployeeId, claimNumber, customerId, vehicleId,
    ownerName, ownerPhone, estimatedCost, approvedAmount, vehicleMake, vehicleModel, vehiclePlate,
    estimationType, uplItems, neededParts,
    vehicleYear, vehicleColor, vehicleVin, estimateDate, workshopArrivalDate, workStartedAt,
    buildNotesWithLpo,
  ]);

  useEffect(() => {
    const scope = `insurance-claim-detail:${id || "new"}`;
    if (hasUnsavedChanges) markDirty(scope);
    else markClean(scope);
    return () => markClean(scope);
  }, [hasUnsavedChanges, id]);

  const confirmLeaveIfDirty = () => {
    if (!hasUnsavedChanges) return true;
    return window.confirm("هناك تعديلات غير محفوظة. هل تريد الخروج بدون حفظ؟");
  };

  const resetUnsavedChanges = () => {
    if (!existing) return;
    queryClient.setQueryData(queryKeys.insuranceClaims.detail(id), existing);
    setCompany(existing.insurance_company || "");
    setCompanyId((existing as any).insurance_company_id ?? null);
    setInsuranceEmployeeId((existing as any).insurance_employee_id ?? null);
    setClaimNumber(existing.claim_number || "");
    setCustomerId(existing.customer_id || "");
    setVehicleId(existing.vehicle_id || "");
    setOwnerName(existing.vehicle_owner_name ?? "");
    setOwnerPhone(existing.vehicle_owner_phone ?? "");
    setEstimatedCost(String(existing.estimated_cost ?? existing.estimated_amount ?? ""));
    setApprovedAmount(String(existing.approved_amount ?? ""));
    setEstimationType(normalizeClaimEstimationType((existing as any).estimation_type));
    setUplItems(((existing as any).upl_items as UplItem[]) ?? []);
    setVehicleMake((existing as any).vehicle_make ?? "");
    setVehicleModel((existing as any).vehicle_model ?? "");
    setVehiclePlate((existing as any).vehicle_plate ?? "");
    setVehicleYear((existing as any).vehicle_year ? String((existing as any).vehicle_year) : "");
    setVehicleColor((existing as any).vehicle_color ?? "");
    setVehicleVin((existing as any).vehicle_vin ?? "");
    setStatus(existing.status);
    setRejectionReason(existing.rejection_reason ?? "");
    const rawNotes = existing.notes ?? "";
    const lpoMatch = rawNotes.match(/\[LPO:([^\]]+)\]/);
    const lpoDateMatch = rawNotes.match(/\[LPO_DATE:([^\]]+)\]/);
    const lpoAmountMatch = rawNotes.match(/\[LPO_AMOUNT:([^\]]+)\]/);
    const lpoNoteMatch = rawNotes.match(/\[LPO_NOTE:([^\]]+)\]/);
    setLpoNumber(lpoMatch ? lpoMatch[1].trim() : "");
    setLpoDate(lpoDateMatch ? lpoDateMatch[1].trim() : "");
    setLpoAmount(lpoAmountMatch ? lpoAmountMatch[1].trim() : "");
    setLpoNote(lpoNoteMatch ? lpoNoteMatch[1].trim() : "");
    setNotes(rawNotes);
    setDamagePhotos(existing.damage_photos ?? []);
    setDocuments(existing.documents ?? []);
    setNeededParts(existing.needed_parts ?? []);
    setLinkedWorkOrderId(existing.job_order_id);
    const createdAtStr = existing.created_at ? String(existing.created_at).slice(0, 10) : "";
    setEstimateDate((existing as any).estimate_date ?? createdAtStr);
    setWorkshopArrivalDate(dateOnly((existing as any).workshop_arrival_date));
    const ws = (existing as any).work_started_at;
    setWorkStartedAt(ws ? String(ws).slice(0, 10) : "");
    const wc = (existing as any).work_completed_at;
    setWorkCompletedAt(wc ? String(wc).slice(0, 10) : "");
    markClean(`insurance-claim-detail:${id || "new"}`);
  };

  const handleUndoDelivery = async () => {
    if (!id || isNew || !(existing as any)?.delivered_at || undoingDelivery) return;
    const reason = undoDeliveryReason.trim();
    if (!reason) {
      toast.error("اذكر سبب إلغاء التسليم وعودة المركبة");
      return;
    }

    setUndoingDelivery(true);
    try {
      const changedAt = new Date().toISOString();
      const previousDeliveredAt = (existing as any).delivered_at;
      const { data: auth } = await supabase.auth.getUser();
      const operationalPatch = buildReopenDeliveredVehiclePatch({
        reason,
        changedAt,
        changedBy: auth.user?.id || null,
      });
      const workOrderCloudId = [
        linkedWorkOrderId,
        (existing as any)?.job_order_id,
        (existing as any)?.auto_job_order_id,
      ].find((value) => value && isUuid(String(value))) || null;

      // Preserve the finalized handover document as cancelled history before
      // reopening the vehicle. The record is never deleted or overwritten.
      await cancelLatestFinalizedVehicleHandover({
        workOrderId: workOrderCloudId,
        claimId: id,
        visitId: (existing as typeof existing & { vehicle_entry_id?: string })?.vehicle_entry_id ?? null,
        reason,
      });

      // Update the shared operational record first so the claim and its linked
      // work order observe the same delivery state.
      await syncClaimOperationalFile({
        claimId: id,
        workOrderId: workOrderCloudId,
        patch: operationalPatch,
      });

      // Confirm the authoritative claim row was cleared even when an older
      // deployment does not yet expose every optional unified column.
      const { data: verified, error } = await supabase
        .from("insurance_claims" as any)
        .update({
          delivered_at: null,
          vehicle_delivered_at: null,
          vehicle_presence_status: "in_workshop",
          repair_stage: "ready",
          vehicle_location_note: operationalPatch.vehicle_location_note,
          vehicle_location_updated_at: changedAt,
          vehicle_location_updated_by: auth.user?.id || null,
          updated_at: changedAt,
        })
        .eq("id", id)
        .eq("tenant_id", (existing as any).tenant_id)
        .select("id,status,estimate_date,workshop_arrival_date,work_started_at,work_completed_at,delivered_at,updated_at")
        .single();
      if (error) throw error;

      if (workOrderCloudId) {
        const { error: workOrderError } = await supabase
          .from("job_orders" as any)
          .update({
            status: "completed",
            vehicle_delivered_at: null,
            vehicle_presence_status: "in_workshop",
            vehicle_location_note: operationalPatch.vehicle_location_note,
          })
          .eq("id", workOrderCloudId)
          .eq("tenant_id", (existing as any).tenant_id);
        if (workOrderError) throw workOrderError;
      }

      queryClient.setQueryData(queryKeys.insuranceClaims.detail(id), (current: any) => ({
        ...(current || existing || {}),
        ...((verified as any) || {}),
        delivered_at: null,
        vehicle_delivered_at: null,
        vehicle_presence_status: "in_workshop",
        repair_stage: "ready",
      }));
      hydrateFromVerifiedClaim(verified);

      await writeClaimAudit("claim_delivery_cancelled", {
        reason,
        previous_delivered_at: previousDeliveredAt,
        reopened_at: changedAt,
        vehicle_presence_status: "داخل الورشة",
        resulting_stage: "جاهزة للتسليم",
        linked_work_order_id: workOrderCloudId,
      }, "delivery");

      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.insuranceClaims.detail(id) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.insuranceClaims.all }),
        queryClient.invalidateQueries({ queryKey: queryKeys.claimOperation(id) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.jobOrders.all }),
        workOrderCloudId
          ? queryClient.invalidateQueries({ queryKey: queryKeys.jobOrders.detail(workOrderCloudId) })
          : Promise.resolve(),
      ]);

      setShowUndoDeliveryDialog(false);
      setUndoDeliveryReason("");
      toast.success("تم إلغاء التسليم وإعادة المركبة إلى داخل الورشة");
    } catch (error: any) {
      toast.error(error?.message || "تعذر إلغاء التسليم");
    } finally {
      setUndoingDelivery(false);
    }
  };

  const handleReopenCancelledClaim = async ({
    reason,
    targetStatus,
  }: {
    reason: string;
    targetStatus: ReopenClaimTargetStatus;
  }) => {
    if (!id || isNew || status !== "cancelled" || reopeningClaim) return;
    if ((existing as any)?.deleted_at) {
      toast.error("لا يمكن إعادة مطالبة محذوفة أو مؤرشفة من هذه الصفحة");
      return;
    }

    let patch;
    try {
      patch = buildReopenCancelledClaimPatch({ reason, targetStatus });
    } catch (error: any) {
      toast.error(error?.message || "تحقق من بيانات إعادة المطالبة");
      return;
    }

    setReopeningClaim(true);
    try {
      const tenantId = String((existing as any)?.tenant_id || "");
      if (!tenantId) throw new Error("تعذر تحديد حساب المطالبة");

      const { data: verified, error } = await supabase
        .from("insurance_claims" as any)
        .update(patch as any)
        .eq("id", id)
        .eq("tenant_id", tenantId)
        .eq("status", "cancelled")
        .is("deleted_at", null)
        .select("*")
        .maybeSingle();
      if (error) throw error;
      if (!(verified as any)?.id || (verified as any).status !== targetStatus) {
        throw new Error("لم تتم إعادة المطالبة؛ ربما تغيرت حالتها بواسطة مستخدم آخر");
      }

      const verifiedClaim = {
        ...(existing as any),
        ...(verified as any),
        customer: (verified as any)?.customer || (existing as any)?.customer,
        vehicle: (verified as any)?.vehicle || (existing as any)?.vehicle,
        job_order: (verified as any)?.job_order || (existing as any)?.job_order,
      };
      queryClient.setQueryData(queryKeys.insuranceClaims.detail(id), verifiedClaim);
      hydrateFromVerifiedClaim(verifiedClaim);
      const followUpWarnings: string[] = [];
      try {
        await writeClaimAudit("claim_reopened", {
          from: "cancelled",
          to: targetStatus,
          reason: reason.trim(),
          previous_cancellation_reason: rejectionReason || (existing as any)?.rejection_reason || null,
          cancellation_document_preserved: true,
          related_records_preserved: true,
        });
      } catch {
        followUpWarnings.push("تعذر تسجيل حدث الإعادة في سجل التدقيق");
      }
      try {
        await syncClaimOperationalFile({
          patch: { insurance_approval_status: targetStatus },
        });
      } catch {
        followUpWarnings.push("تعذر تحديث ملف التشغيل الموحد");
      }

      await Promise.allSettled([
        queryClient.invalidateQueries({ queryKey: queryKeys.insuranceClaims.detail(id) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.insuranceClaims.all }),
        queryClient.invalidateQueries({ queryKey: queryKeys.claimOperation(id) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.jobOrders.all }),
        queryClient.invalidateQueries({ queryKey: queryKeys.vehicleEntries.all }),
        queryClient.invalidateQueries({ queryKey: ["vehicle_visit"] }),
      ]);

      setStatus(targetStatus);
      setRejectionReason("");
      setShowReopenClaimDialog(false);
      setTab(targetStatus === "approved" ? "workorder" : "inspect");
      toast.success(targetStatus === "approved"
        ? workspaceText("تمت إعادة المطالبة بحالة معتمدة", "Claim reopened as approved")
        : workspaceText("تمت إعادة المطالبة وبانتظار الموافقة", "Claim reopened and awaiting approval"));
      const linkedEntryId = vehicleEntryByClaimQuery.data?.id;
      if (verifiedClaim.cancelled_handover_signed_at && linkedEntryId) {
        toast.info(workspaceText(
          "يوجد محضر تسليم موقّع عند الإلغاء. افتح ملف المركبة لتسجيل عودتها عند وصولها الفعلي.",
          "A signed cancellation handover is on file. Open the vehicle file to record its return once it physically arrives.",
        ), { action: {
          label: workspaceText("فتح ملف المركبة", "Open vehicle file"),
          onClick: () => navigate(`/vehicle-entry/${linkedEntryId}`),
        } });
      }
      if (followUpWarnings.length) toast.warning(followUpWarnings.join(" — "));
    } catch (error: any) {
      toast.error(error?.message || "تعذر إعادة المطالبة");
    } finally {
      setReopeningClaim(false);
    }
  };

  const handlePrepareCancelledClaimHandover = async () => {
    if (!id || isNew || status !== "cancelled" || savingCancelledHandover) return;
    const receiverName = cancelledHandoverReceiverName.trim();
    const receiverIdNumber = cancelledHandoverReceiverIdNumber.trim();
    if (!receiverName) {
      toast.error("اسم المستلم مطلوب قبل إصدار ورقة التسليم");
      return;
    }
    if (!receiverIdNumber) {
      toast.error("رقم هوية أو جواز المستلم مطلوب قبل إصدار ورقة التسليم");
      return;
    }
    if (!cancelledHandoverAcknowledged) {
      toast.error("يجب تأكيد معاينة واستلام المركبة والمحتويات والقطع قبل إصدار الورقة");
      return;
    }
    if (!cancelledHandoverSignature.startsWith("data:image/png;base64,")) {
      toast.error("توقيع المستلم الإلكتروني مطلوب قبل إصدار ورقة التسليم");
      return;
    }
    const tenantId = String((existing as any)?.tenant_id || "");
    if (!tenantId) {
      toast.error("تعذر تحديد حساب المطالبة");
      return;
    }

    setSavingCancelledHandover(true);
    try {
      const receiverNotes = cancelledHandoverReceiverNotes.trim();
      const { data: saved, error } = await supabase
        .from("insurance_claims")
        .update({
          receiver_name: receiverName,
          receiver_id_number: receiverIdNumber,
          delivery_notes: receiverNotes || null,
          cancelled_handover_signature_data_url: cancelledHandoverSignature,
        } as never)
        .eq("id", id)
        .eq("tenant_id", tenantId)
        .eq("status", "cancelled")
        .is("deleted_at", null)
        .select("id,receiver_name,receiver_id_number,delivery_notes,cancelled_handover_signature_data_url,cancelled_handover_signed_at")
        .maybeSingle();
      if (error) throw error;
      if (!(saved as any)?.id) throw new Error("تعذر تثبيت بيانات المستلم؛ ربما تغيرت حالة المطالبة");

      queryClient.setQueryData(queryKeys.insuranceClaims.detail(id), (current: any) => ({
        ...(current || existing || {}),
        ...(saved as any),
      }));
      await writeClaimAudit("cancelled_claim_handover_prepared", {
        receiver_name: receiverName,
        receiver_id_number: receiverIdNumber,
        receiver_reservations: receiverNotes || "none",
        acknowledgement_version: "cancelled-claim-handover-v2",
        contents_and_removed_parts_acknowledged: true,
        electronically_signed: true,
        signed_at: (saved as any).cancelled_handover_signed_at,
      }, "delivery");
      setShowCancelledHandover(true);
      toast.success("تم حفظ بيانات المستلم وتجهيز ورقة التسليم");
    } catch (error: any) {
      toast.error(error?.message || "تعذر حفظ بيانات ورقة التسليم");
    } finally {
      setSavingCancelledHandover(false);
    }
  };


  if (!isNew && isLoading) {
    return <div className="p-8 text-center text-muted-foreground">جاري التحميل...</div>;
  }

  // Status pill
  const statusMeta: Record<string, { label: string; cls: string }> = {
    pending: { label: workspaceText("بانتظار الموافقة", "Awaiting approval"), cls: "bg-warning/15 text-warning" },
    approved: { label: workspaceText("تمت الموافقة", "Approved"), cls: "bg-success/15 text-success" },
    rejected: { label: workspaceText("مرفوضة", "Rejected"), cls: "bg-destructive/15 text-destructive" },
    paid: { label: workspaceText("مدفوعة", "Paid"), cls: "bg-info/15 text-info" },
    cancelled: { label: workspaceText("ملغاة", "Cancelled"), cls: "bg-muted text-muted-foreground line-through" },
  };
  const invoiceTotal = Number((activeInvoice as any)?.total || 0);
  const paidTotal = (activeInvoice as any)?.paid_amount != null
    ? Number((activeInvoice as any).paid_amount || 0)
    : claimPayments.filter((p) => p.status === "cleared").reduce((sum, p) => sum + Number(p.amount || 0), 0);
  const settlementDiscountTotal = Number((activeInvoice as any)?.settlement_discount_amount || 0);
  const paymentRemaining = Math.max(0, invoiceTotal > 0 ? invoiceTotal - paidTotal - settlementDiscountTotal : Number(approvedAmount || estimatedCost || 0) - paidTotal);
  const paymentStatusLabel = paymentRemaining <= 0 && paidTotal > 0 ? "مدفوع" : paidTotal > 0 ? "مدفوع جزئيًا" : "غير مدفوع";
  const hasLinkedWorkOrder = !!(linkedWorkOrderId || (existing as any)?.auto_job_order_id || (existing as any)?.job_order_id);
  const effectiveWorkOrderId = linkedWorkOrderId || (existing as any)?.auto_job_order_id || (existing as any)?.job_order_id || "";
  const linkedWorkOrderStatus = (existing as any)?.job_order?.status || "—";
  const isClosedClaim = status === "cancelled" || status === "rejected";
  const isDeliveredClaim = !!(existing as any)?.delivered_at;
  const isReadyForDelivery = !!workCompletedAt && !isDeliveredClaim && !isClosedClaim;
  const isAwaitingApproval = !isNew && status === "pending";
  const insuranceFinancialStatus = isDeliveredClaim
    ? paymentRemaining <= 0 && paidTotal > 0
      ? "Closed - Paid"
      : !hasRegisteredLpo
        ? "Delivered - Waiting LPO"
        : !activeInvoice
          ? "Delivered - LPO Received"
          : paymentRemaining > 0
            ? "Delivered - Awaiting Insurance Payment"
            : "Delivered - Invoice Issued"
    : "";
  const financialStatusText = ({
    "Closed - Paid": workspaceText("مسلّمة ومدفوعة", "Delivered and paid"),
    "Delivered - Waiting LPO": workspaceText("مسلّمة وبانتظار LPO", "Delivered · awaiting LPO"),
    "Delivered - LPO Received": workspaceText("مسلّمة وLPO مستلم", "Delivered · LPO received"),
    "Delivered - Awaiting Insurance Payment": workspaceText("مسلّمة وبانتظار دفع التأمين", "Delivered · awaiting insurance payment"),
    "Delivered - Invoice Issued": workspaceText("مسلّمة والفاتورة صادرة", "Delivered · invoice issued"),
  } as Record<string, string>)[insuranceFinancialStatus] || insuranceFinancialStatus;
  const auditActionLabels: Record<string, string> = {
    claim_details_saved: "تم حفظ بيانات المطالبة",
    claim_workflow_dates_updated: "تم تحديث تواريخ سير العملية",
    claim_vehicle_stage_changed: "تم تغيير مرحلة المركبة",
    claim_delivery_cancelled: "تم إلغاء التسليم وإعادة المركبة للورشة",
    operational_dates_updated: "تم تحديث التواريخ التشغيلية",
    claim_approved: "تم اعتماد المطالبة",
    claim_lpo_saved: "تم حفظ بيانات LPO",
    insurance_invoice_created: "تم إنشاء فاتورة التأمين",
    insurance_invoice_replaced: workspaceText("تم تصحيح فاتورة التأمين وإصدار البديل", "Insurance invoice corrected and replaced"),
    insurance_invoice_replacement_reversed: workspaceText("أعيدت فاتورة التأمين الأصلية وأُلغي البديل", "Original insurance invoice restored and replacement cancelled"),
    insurance_invoice_amended_same_number: workspaceText("صُحّحت بنود فاتورة التأمين بنفس الرقم", "Insurance invoice items corrected under the same number"),
    document_generated: "تم إنشاء مستند للمطالبة",
    claim_estimate_sent: "تم تسجيل إرسال تقدير الإصلاح",
  };
  const auditCategoryLabels: Record<string, string> = {
    workflow: "سير العمل",
    claim_estimate: "تقدير الإصلاح",
    claim_summary: "ملخص المطالبة",
    inspection: "الفحص",
    audit: "تدقيق",
    delivery: "التسليم",
  };
  const auditFieldLabels: Record<string, string> = {
    estimate_date: "تاريخ التقدير",
    workshop_arrival_date: "تاريخ وصول المركبة",
    requested_workshop_arrival_date: "تاريخ الوصول المطلوب",
    work_started_at: "تاريخ بدء العمل",
    work_completed_at: "تاريخ اكتمال العمل",
    vehicle_received_at: "تاريخ وصول المركبة",
    vehicle_delivered_at: "تاريخ التسليم",
    claim_number: "رقم المطالبة",
    insurance_employee_id: "موظف التأمين",
    to_stage: "المرحلة الجديدة",
    to_label: "اسم المرحلة",
    changed_at: "تاريخ التغيير",
    note: "ملاحظة",
    old: "قبل التعديل",
    new: "بعد التعديل",
    url: "رابط المستند",
    file_name: "اسم الملف",
    mime_type: "نوع الملف",
    document_type: "نوع المستند",
    reason: "سبب إلغاء التسليم",
    previous_delivered_at: "تاريخ التسليم السابق",
    reopened_at: "تاريخ عودة المركبة",
    vehicle_presence_status: "موقع المركبة",
    resulting_stage: "المرحلة بعد الإلغاء",
    linked_work_order_id: "أمر العمل المرتبط",
  };
  const renderAuditValue = (value: unknown): string => {
    if (value === null || value === undefined || value === "") return "—";
    if (typeof value === "string") return value;
    if (typeof value === "number" || typeof value === "boolean") return String(value);
    if (Array.isArray(value)) return value.length ? value.map(renderAuditValue).join("، ") : "—";
    if (typeof value === "object") {
      return Object.entries(value as Record<string, unknown>)
        .map(([key, val]) => `${auditFieldLabels[key] || key}: ${renderAuditValue(val)}`)
        .join(" | ");
    }
    return String(value);
  };
  const renderAuditDetails = (details: unknown, action: string) => {
    if (!details || typeof details !== "object") return [];
    const data = details as Record<string, unknown>;
    if (action === "insurance_invoice_replaced") {
      return [
        { label: workspaceText("الفاتورة الأصلية", "Original invoice"), value: renderAuditValue(data.original_invoice_number) },
        { label: workspaceText("الفاتورة البديلة", "Replacement invoice"), value: renderAuditValue(data.replacement_invoice_number) },
        { label: workspaceText("سبب التصحيح", "Correction reason"), value: renderAuditValue(data.reason) },
      ];
    }
    if (action === "insurance_invoice_replacement_reversed" || action === "insurance_invoice_amended_same_number") {
      return [
        { label: workspaceText("الفاتورة السارية", "Active invoice"), value: renderAuditValue(data.invoice_number) },
        ...(action === "insurance_invoice_replacement_reversed" ? [
          { label: workspaceText("البديل الملغى", "Cancelled replacement"), value: renderAuditValue(data.replacement_invoice_number) },
        ] : []),
        { label: workspaceText("مرجع التعديل", "Amendment reference"), value: renderAuditValue(data.amendment_number) },
        { label: workspaceText("سبب التصحيح", "Correction reason"), value: renderAuditValue(data.reason) },
      ];
    }
    return Object.entries(data).map(([key, value]) => ({
      label: auditFieldLabels[key] || key,
      value: renderAuditValue(value),
    }));
  };

  // LPO metadata is edited in its own fields and reattached by the existing
  // save serializer; keep those internal markers out of the user's notes box.
  const displayEstimateNotes = (notes || "").replace(/\[(?:LPO|LPO_DATE|LPO_AMOUNT|LPO_NOTE):[^\]]+\]\n?/g, "");
  const lpoInvoiceSection = (
      <Card className="min-w-0 p-4 space-y-3 border-primary/20">
        <div className="flex flex-col gap-2 md:flex-row md:items-center md:justify-between">
          <div>
            <div className="flex items-center gap-2 text-sm font-bold text-primary">
              <FileUp size={16} /> LPO / أمر الشراء من شركة التأمين
            </div>
            <p className="text-xs text-muted-foreground">سجل بيانات LPO ثم أنشئ فاتورة التأمين الضريبية من نفس القسم.</p>
          </div>
          <Badge variant={hasRegisteredLpo ? "default" : "outline"}>
            {hasRegisteredLpo ? "LPO مسجل" : "بانتظار LPO"}
          </Badge>
        </div>
        <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <div className="space-y-1.5">
            <Label className="text-xs">رقم LPO</Label>
            <Input ref={lpoNumberRef} value={lpoNumber} onChange={(e) => setLpoNumber(e.target.value)} placeholder="LPO-2026-0001" dir="ltr" />
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs">تاريخ LPO</Label>
            <Input ref={lpoDateRef} type="date" value={lpoDate} onChange={(e) => setLpoDate(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs">مبلغ LPO</Label>
            <Input ref={lpoAmountRef} type="text" inputMode="decimal" value={lpoAmount} onChange={(e) => setLpoAmount(e.target.value)} placeholder="0.000" />
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs">تاريخ فاتورة التأمين</Label>
            <Select value={invoiceDateMode} onValueChange={(value) => setInvoiceDateMode(value as "lpo" | "lpo_plus_one" | "custom")}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="lpo">نفس تاريخ LPO</SelectItem>
                <SelectItem value="lpo_plus_one">اليوم التالي لـ LPO</SelectItem>
                <SelectItem value="custom">تاريخ مخصص</SelectItem>
              </SelectContent>
            </Select>
          </div>
          {invoiceDateMode === "custom" && (
            <div className="space-y-1.5">
              <Label className="text-xs">التاريخ المخصص</Label>
              <Input type="date" value={customInvoiceDate} onChange={(e) => setCustomInvoiceDate(e.target.value)} />
            </div>
          )}
          <div className="space-y-1.5 sm:col-span-2">
            <Label className="text-xs">ملاحظة LPO</Label>
            <Input ref={lpoNoteRef} value={lpoNote} onChange={(e) => setLpoNote(e.target.value)} placeholder="ملاحظة داخلية اختيارية" />
          </div>
        </div>
        <div className="flex flex-wrap justify-end gap-2 border-t pt-2">
          <TemplatePicker docType="insurance_tax_invoice" size="sm" />
          <Button onClick={saveAndIssueTaxInvoice} disabled={isNew || updateClaim.isPending || issuingInvoice || !canIssueTaxInvoice || hasActiveInvoice} className="min-h-11 gap-2 whitespace-normal">
            <FileText size={16} /> إنشاء الفاتورة الضريبية
          </Button>
          {!isNew && !hasFinalDelivery && (
            <p className="basis-full text-xs text-muted-foreground">{workspaceText("تصدر فاتورة التأمين بعد تسجيل التسليم النهائي.", "Insurance invoices can be issued after final delivery is recorded.")}</p>
          )}
          {activeInvoice && (
            <Button variant="outline" onClick={() => navigate(`/insurance/accounting?invoice=${(activeInvoice as any).id || ""}`)} className="min-h-11 gap-2 whitespace-normal">
              <FileText size={16} /> فتح الفاتورة
            </Button>
          )}
        </div>
      </Card>
  );

  return (
    <div className="min-w-0 space-y-4 pb-12" dir={isEnglish ? "ltr" : "rtl"}>
      <WorkflowRequirementsBanner requirementsEnabled={requirementsEnabled} policy={workflowPolicy} />
      {/* ── Unified Claim Management Center ── */}
      <Card className="min-w-0 overflow-hidden border-primary/20">
        <div className="flex items-start gap-3 border-b bg-primary/5 p-4 sm:p-5">
          <Button variant="ghost" size="icon" className="h-11 w-11 shrink-0" aria-label={workspaceText("رجوع", "Back")} onClick={() => { if (confirmLeaveIfDirty()) smartBack(navigate, "/insurance"); }}>
            <ArrowRight size={18} className={isEnglish ? "rotate-180" : ""} />
          </Button>
          <div className="min-w-0 flex-1 space-y-2">
            <div className="text-xs font-semibold text-primary">{workspaceText("مركز إدارة المطالبة", "Claim Management Center")}</div>
            <h1 className="flex min-w-0 items-center gap-2 text-xl font-bold sm:text-2xl">
              <Shield size={22} className="shrink-0 text-primary" />
              <span className="break-words">{isNew ? workspaceText("مطالبة تأمين جديدة", "New insurance claim") : claimNumber || "—"}</span>
            </h1>
            {!isNew && <div className="flex flex-wrap items-center gap-2">
              <Badge className={statusMeta[status]?.cls}>{statusMeta[status]?.label || status}</Badge>
              <ClaimEstimateStatusBadge claim={existing} compact />
              {isDeliveredClaim && <Badge className="gap-1 border-0 bg-emerald-600 text-white"><PackageCheck size={12} />{workspaceText("تم التسليم", "Delivered")} · {formatDateLatin((existing as any)?.delivered_at)}</Badge>}
              {isReadyForDelivery && <Badge variant="outline" className="border-emerald-300 text-emerald-700">{workspaceText("جاهزة للتسليم", "Ready for delivery")}</Badge>}
              {insuranceFinancialStatus && <Badge variant="outline" className="whitespace-normal border-amber-300 text-amber-700">{financialStatusText}</Badge>}
            </div>}
          </div>
        </div>
        {!isNew && <div className="space-y-4 p-4 sm:p-5">
          <div className="flex min-w-0 items-start gap-3">
            <VehicleAvatar
              size="lg"
              vehicleId={vehicleId || (vehicle as any)?.id || (existing as any)?.vehicle_id}
              tenantId={(existing as any)?.tenant_id}
              claimId={id}
              workOrderId={linkedWorkOrderId || (existing as any)?.job_order_id || (existing as any)?.auto_job_order_id}
              imageUrl={(vehicle as any)?.vehicle_thumbnail_url || (vehicle as any)?.vehicle_cover_image_url}
              fallbackPhotos={damagePhotos}
              label={`${vehicle?.brand || vehicleMake} ${vehicle?.model || vehicleModel}`.trim() || claimNumber}
            />
            <div className="min-w-0 flex-1 space-y-1">
              <h2 className="break-words font-semibold">{vehicle?.brand || vehicleMake || "—"} {vehicle?.model || vehicleModel || ""}</h2>
              <p className="break-all text-start font-mono text-sm" dir="ltr">{vehicle?.plate_number || vehiclePlate || "—"}</p>
              <p className="break-all text-xs text-muted-foreground" dir="ltr">VIN: {(vehicle as any)?.vin_number || vehicleVin || "—"}</p>
            </div>
            {claimCopyReference && <Button type="button" variant="outline" size="icon" className="h-11 w-11 shrink-0" title={claimCopyReference} onClick={() => void copyClaimReference()} aria-label={workspaceText("نسخ بيانات المطالبة والمركبة", "Copy claim and vehicle reference")}><Copy size={15} /></Button>}
          </div>
          <dl className="grid min-w-0 grid-cols-2 gap-3 rounded-lg bg-muted/30 p-3 lg:grid-cols-4">
            <div className="min-w-0"><dt className="text-xs text-muted-foreground">{workspaceText("شركة التأمين", "Insurer")}</dt><dd className="mt-1 break-words text-sm font-medium">{company || "—"}</dd></div>
            <div className="min-w-0"><dt className="text-xs text-muted-foreground">{workspaceText("العميل", "Customer")}</dt><dd className="mt-1 break-words text-sm font-medium">{ownerName || customer?.name || "—"}</dd></div>
            <div className="min-w-0"><dt className="text-xs text-muted-foreground">{workspaceText("رمز العميل", "Customer code")}</dt><dd className="mt-1 break-all font-mono text-xs" dir="ltr">{displayCustomerCode(customer || (existing as any)?.customer || { id: customerId })}</dd></div>
            <div className="min-w-0"><dt className="text-xs text-muted-foreground">{workspaceText("أمر العمل", "Work order")}</dt><dd className="mt-1 break-all font-mono text-xs" dir="ltr">{(existing as any)?.job_order?.order_number || (linkedWorkOrderId && !isUuid(linkedWorkOrderId) ? linkedWorkOrderId : hasLinkedWorkOrder ? workspaceText("مرتبط", "Linked") : "—")}</dd></div>
          </dl>
          <div className="flex flex-col gap-3 border-t pt-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0 space-y-2">
              <div className="text-xs text-muted-foreground">{workspaceText("وصول المركبة", "Vehicle arrival")}: <span className="font-medium text-foreground">{workshopArrivalDate ? formatDateLatin(workshopArrivalDate) : workspaceText("لم يُسجل بعد", "Not recorded yet")}</span></div>
              <VehicleVisitBadge source="claim" id={id} interactive={false} />
            </div>
            {vehicleEntryByClaimQuery.data ? <Button variant="outline" className="min-h-11 gap-2 whitespace-normal" onClick={() => navigate(`/vehicle-entry/${vehicleEntryByClaimQuery.data.id}`)}><Car size={16} className="shrink-0" />{workspaceText("فتح ملف المركبة", "Open vehicle file")}</Button> : <Button id="claim-record-vehicle-arrival" variant="outline" className="min-h-11 gap-2 whitespace-normal" onClick={openClaimArrival} disabled={registeringVehicleEntry || vehicleEntryByClaimQuery.isLoading || vehicleEntryByClaimQuery.isError || status === "cancelled"}><Car size={16} className="shrink-0" />{registeringVehicleEntry ? workspaceText("جارٍ تسجيل الدخول...", "Recording arrival…") : workspaceText("تسجيل دخول المركبة", "Record vehicle arrival")}</Button>}
          </div>
          {vehicleEntryByClaimQuery.isError && <p role="alert" className="text-sm text-destructive">{t("vehicleVisit.entryLinkReview")}</p>}
          <VehicleVisitNotes source="claim" sourceId={id} compact />
        </div>}
      </Card>

      <div role="region" aria-label={workspaceText("إجراءات المطالبة", "Claim actions")} className="sticky top-16 z-20 flex flex-wrap items-center gap-2 rounded-xl border bg-background/95 p-3 shadow-sm backdrop-blur-sm">
        <div className={hasUnsavedChanges ? "flex min-w-0 basis-full items-center justify-between gap-2 text-xs sm:basis-auto sm:flex-1" : "hidden sm:block sm:flex-1"}>
          {hasUnsavedChanges && <><Badge variant="outline" className="whitespace-normal border-amber-300 bg-amber-50 text-amber-700">{workspaceText("تعديلات غير محفوظة", "Unsaved changes")}</Badge><Button variant="ghost" size="sm" className="min-h-11 whitespace-normal" onClick={resetUnsavedChanges}>{workspaceText("إلغاء التعديلات", "Discard changes")}</Button></>}
        </div>
        <Button onClick={saveClaimAndEstimate} disabled={createClaim.isPending || updateClaim.isPending || uploading} className="min-h-11 gap-2 whitespace-normal"><Save size={16} className="shrink-0" />{workspaceText("حفظ", "Save")}</Button>
        {!isNew && <Button variant="outline" size="sm" className="min-h-11 gap-2 whitespace-normal" onClick={() => setShowSendEmail(true)}><Send size={15} className="shrink-0" />{workspaceText("التواصل", "Communication")}</Button>}
        {!isNew && canEmailEngineer && <div className="min-w-0"><Button variant="outline" size="sm" className="min-h-11 gap-2 whitespace-normal" disabled={hasUnsavedChanges || !existing?.id} onClick={() => setShowEngineerEmail(true)}><Mail size={15} className="shrink-0" />{workspaceText("نماذج إرسال المهندس", "Engineer email templates")}</Button>{hasUnsavedChanges && <p className="mt-1 text-xs text-muted-foreground">{workspaceText("احفظ تعديلات المطالبة قبل تحضير مستندات المهندس.", "Save claim changes before preparing engineer documents.")}</p>}</div>}
        {!isNew && <DropdownMenu dir={isEnglish ? "ltr" : "rtl"}>
          <DropdownMenuTrigger asChild><Button variant="outline" size="sm" className="min-h-11 gap-2"><MoreHorizontal size={17} />{workspaceText("المزيد", "More")}</Button></DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-64">
            <DropdownMenuItem className="min-h-11 gap-2" onSelect={() => navigate(`/insurance/${id}/archive`)}><FolderArchive size={16} />{workspaceText("أرشيف المطالبة", "Claim archive")}</DropdownMenuItem>
            <DropdownMenuItem className="min-h-11 gap-2" onSelect={() => { const params = new URLSearchParams(); if (existing?.id) params.set("claim_id", existing.id); if (linkedWorkOrderId) params.set("work_order_id", linkedWorkOrderId); if (customerId) params.set("customer_id", customerId); if (vehicleId) params.set("vehicle_id", vehicleId); navigate(`/accounting/expenses?${params.toString()}`); }}><DollarSign size={16} />{workspaceText("المصروفات المرتبطة", "Related expenses")}</DropdownMenuItem>
            <DropdownMenuItem className="min-h-11 gap-2" onSelect={() => navigate("/vehicle-entry")}><Car size={16} />{workspaceText("مركز دورة المركبة", "Vehicle cycle center")}</DropdownMenuItem>
            {status === "cancelled" && <DropdownMenuItem className="min-h-11 gap-2" onSelect={() => setShowCancelledHandover(true)}><FileText size={16} />{workspaceText("ورقة تسليم المطالبة الملغاة", "Cancelled claim handover")}</DropdownMenuItem>}
            <DropdownMenuSeparator />
            {status !== "cancelled" && status !== "paid" && <DropdownMenuItem className="min-h-11 gap-2 text-destructive" onSelect={() => setShowCancelDialog(true)}><XCircle size={16} />{workspaceText("إغلاق أو إلغاء المطالبة", "Close or cancel claim")}</DropdownMenuItem>}
            {status === "cancelled" && !(existing as any)?.deleted_at && <DropdownMenuItem className="min-h-11 gap-2" onSelect={() => setShowReopenClaimDialog(true)}><Undo2 size={16} />{workspaceText("إعادة المطالبة", "Reopen claim")}</DropdownMenuItem>}
            <Can module="Insurance/Claims" action="Delete"><DropdownMenuItem className="min-h-11 gap-2 text-destructive" onSelect={handleDelete}><Trash2 size={16} />{workspaceText("حذف المطالبة", "Delete claim")}</DropdownMenuItem></Can>
          </DropdownMenuContent>
        </DropdownMenu>}
      </div>

      {!isNew && <ClaimAmountSummary items={[
        { label: workspaceText("تقدير الإصلاح", "Repair estimate"), value: amountText(effectiveEstimate), detail: estimationType === "upl" ? "UPL" : estimationType === "lump_sum" ? "Lump Sum" : workspaceText("تقدير أولي", "Initial estimate") },
        { label: workspaceText("المبلغ المعتمد", "Approved amount"), value: approvedAmount ? amountText(parseMoneyInput(approvedAmount)) : "—", tone: "success" },
        { label: activeInvoice ? workspaceText("فاتورة التأمين", "Insurance invoice") : workspaceText("أمر الشراء النهائي LPO", "Final LPO"), value: activeInvoice ? amountText(invoiceTotal) : lpoAmount ? amountText(parseMoneyInput(lpoAmount)) : "—", detail: activeInvoice && lpoAmount ? `LPO: ${amountText(parseMoneyInput(lpoAmount))}` : hasRegisteredLpo ? workspaceText("LPO مسجّل", "LPO recorded") : workspaceText("بانتظار LPO", "Awaiting LPO") },
        { label: workspaceText("المتبقي على المطالبة", "Claim balance"), value: amountText(paymentRemaining), detail: `${workspaceText("المحصّل", "Collected")}: ${amountText(paidTotal)}${settlementDiscountTotal > 0 ? ` · ${workspaceText("خصم التسوية", "Settlement discount")}: ${amountText(settlementDiscountTotal)}` : ""}`, tone: paymentRemaining > 0 ? "warning" : "success" },
      ]} />}

      <Collapsible open={detailsOpen} onOpenChange={setDetailsOpen}>
        <Card className="min-w-0 overflow-hidden">
          <CollapsibleTrigger asChild>
            <Button variant="ghost" className="h-auto min-h-14 w-full justify-between gap-3 whitespace-normal rounded-none p-4 text-start">
              <span className="space-y-1"><span className="block font-semibold">{workspaceText("بيانات المطالبة والتأمين والمركبة", "Claim, insurer and vehicle details")}</span><span className="block text-xs font-normal text-muted-foreground">{workspaceText("مراجعة بيانات شركة التأمين والموظف المسؤول والعميل والمركبة", "Review the insurer, responsible contact, customer and vehicle")}</span></span>
              <ChevronDown className={`h-4 w-4 shrink-0 transition-transform ${detailsOpen ? "rotate-180" : ""}`} />
            </Button>
          </CollapsibleTrigger>
          <CollapsibleContent forceMount className="space-y-3 border-t p-3 data-[state=closed]:hidden sm:p-4">
      <Card className="p-5 grid md:grid-cols-2 gap-5 bg-gradient-to-l from-primary/5 to-transparent">
        {/* Insurance company (primary) */}
        <Collapsible open={insuranceSectionOpen} onOpenChange={setInsuranceSectionOpen} className="space-y-3">
          <CollapsibleTrigger asChild>
            <Button id="claim-insurer-review" type="button" variant="ghost" className="h-auto min-h-12 w-full justify-between gap-3 whitespace-normal px-0 text-start text-primary hover:bg-transparent">
              <span className="flex min-w-0 items-start gap-2 text-start text-sm font-bold">
                <Building2 size={16} className="shrink-0" />{workspaceText("التأمين والموظف المسؤول", "Insurer and responsible contact")}
              </span>
              <ChevronDown className={`h-4 w-4 transition-transform ${insuranceSectionOpen ? "rotate-180" : ""}`} />
            </Button>
          </CollapsibleTrigger>
          <CollapsibleContent className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label className="text-xs" htmlFor="claim-insurer">{workspaceText("شركة التأمين", "Insurance company")} *</Label>
              <InsuranceCompanyAutocomplete
                id="claim-insurer"
                value={company}
                companyId={companyId}
                onChange={(name, cid) => { setCompany(name); setCompanyId(cid); if (!cid || cid !== companyId) setInsuranceEmployeeId(null); }}
              />
              {!!company.trim() && !companyId && <p className="text-xs text-amber-700 dark:text-amber-300" role="status">
                {workspaceText("اختر الشركة من القائمة لتفعيل اختيار المهندس.", "Select the insurer from the list to enable engineer selection.")}
              </p>}
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs" htmlFor="claim-engineer">{workspaceText("موظف التأمين", "Insurance contact")}</Label>
              <InsuranceEmployeeSelect
                id="claim-engineer"
                companyId={companyId}
                value={insuranceEmployeeId}
                onChange={setInsuranceEmployeeId}
                placeholder={workspaceText("الموظف المسؤول", "Responsible contact")}
              />
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs">{workspaceText("رقم المطالبة", "Claim number")} *</Label>
              <Input value={claimNumber} onChange={(e) => setClaimNumber(e.target.value)} placeholder="CLM-001" />
            </div>
          </div>
          </CollapsibleContent>
        </Collapsible>

        {/* Vehicle owner (secondary) — smart autocomplete */}
        <Collapsible open={ownerSectionOpen} onOpenChange={setOwnerSectionOpen} className="space-y-3 border-s-0 md:border-s md:ps-5 border-border">
          <CollapsibleTrigger asChild>
            <Button type="button" variant="ghost" className="h-auto min-h-12 w-full justify-between gap-3 whitespace-normal px-0 text-start text-muted-foreground hover:bg-transparent">
              <span className="flex min-w-0 items-start gap-2 text-start text-sm font-bold">
                <User size={16} className="shrink-0" />{workspaceText("العميل ومالك المركبة", "Customer and vehicle owner")}
              </span>
              <ChevronDown className={`h-4 w-4 transition-transform ${ownerSectionOpen ? "rotate-180" : ""}`} />
            </Button>
          </CollapsibleTrigger>
          <CollapsibleContent className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5 col-span-2">
              <Label className="text-xs">اسم المالك</Label>
              <OwnerAutocomplete
                value={ownerName}
                onChange={(v) => {
                  setOwnerName(v);
                  // If user clears or types a different name, drop the linked customer
                  if (customer && customer.name !== v) {
                    setCustomerId("");
                  }
                }}
                onSelect={(c) => {
                  setCustomerId(c.id);
                  setOwnerName(c.name);
                  if (c.phone) setOwnerPhone(c.phone);
                }}
                customers={customers || []}
              />
              <p className="text-[10px] text-muted-foreground">
                {customerId ? (
                  <span className="text-success inline-flex items-center gap-1">
                    <CheckCircle2 size={10} /> عميل موجود في النظام
                  </span>
                ) : ownerName.trim() ? (
                  <span className="text-info inline-flex items-center gap-1">
                    <Sparkles size={10} /> سيُضاف كعميل جديد عند الحفظ
                  </span>
                ) : (
                  "ابحث بالاسم أو أدخل اسماً جديداً"
                )}
              </p>
            </div>
            <div className="space-y-1.5 col-span-2">
              <Label className="text-xs">هاتف المالك</Label>
              <Input value={ownerPhone} onChange={(e) => setOwnerPhone(e.target.value)} placeholder="+968 ..." dir="ltr" />
            </div>
          </div>
          </CollapsibleContent>
        </Collapsible>
      </Card>

      {/* ── Vehicle data (inline, optional, saved with claim) ── */}
      <Card className="p-5">
        <Collapsible open={vehicleSectionOpen} onOpenChange={setVehicleSectionOpen} className="space-y-3">
          <CollapsibleTrigger asChild>
            <Button type="button" variant="ghost" className="h-auto min-h-12 w-full justify-between gap-3 whitespace-normal px-0 text-start hover:bg-transparent">
              <span className="flex min-w-0 items-start gap-2 text-start text-sm font-bold text-muted-foreground">
                <Car size={16} className="shrink-0" />{workspaceText("بيانات المركبة", "Vehicle details")}
              </span>
              <ChevronDown className={`h-4 w-4 transition-transform ${vehicleSectionOpen ? "rotate-180" : ""}`} />
            </Button>
          </CollapsibleTrigger>
          <CollapsibleContent>
            <VehicleMakeModelPicker
              make={vehicleMake}
              model={vehicleModel}
              plate={vehiclePlate}
              year={vehicleYear}
              color={vehicleColor}
              vin={vehicleVin}
              onChange={(patch) => {
                if (patch.make !== undefined) setVehicleMake(patch.make);
                if (patch.model !== undefined) setVehicleModel(patch.model);
                if (patch.plate !== undefined) setVehiclePlate(patch.plate);
                if (patch.year !== undefined) setVehicleYear(patch.year);
                if (patch.color !== undefined) setVehicleColor(patch.color);
                if (patch.vin !== undefined) setVehicleVin(patch.vin);
              }}
            />
          </CollapsibleContent>
        </Collapsible>
      </Card>


            {isNew && lpoInvoiceSection}
          </CollapsibleContent>
        </Card>
      </Collapsible>

      {/* ── Workflow Tabs ── */}
      <Tabs value={tab} onValueChange={setTab} dir={isEnglish ? "ltr" : "rtl"} className="min-w-0 space-y-4">
        <ClaimWorkspaceNavigation isNew={isNew} />

        {/* ── 1) Inspection: damage photos + needed parts (the "inspection result") ── */}
        <TabsContent value="inspect" className="space-y-4 mt-4">
          {/* Linked inspection report */}
          <Card className="p-5 space-y-3">
            {persistedInspection.error && <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">
              <span>{t("vehicleEntryInspection:linkedLoadFailed")}</span>
              <Button size="sm" variant="outline" onClick={() => void persistedInspection.refetch()}>{t("vehicleEntryInspection:retry")}</Button>
            </div>}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
                <ClipboardCheck size={16} className="text-primary" /> تقرير الفحص الفني
              </div>
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" size="sm" className="gap-1" onClick={() => setShowInspectionPicker(true)}>
                  <Search size={13} /> استيراد فحص موجود
                </Button>
                <Button variant="default" size="sm" className="gap-1" onClick={openNewInspection}>
                  <Plus size={13} /> فحص جديد
                </Button>
              </div>
            </div>

            {linkedInspection ? (
              <div className="space-y-3">
                <div className="p-3 bg-success/10 border border-success/30 rounded-lg flex items-center justify-between">
                  <div className="flex items-center gap-3 min-w-0">
                    <LinkIcon size={16} className="text-success shrink-0" />
                    <div className="min-w-0">
                      <div className="text-sm font-medium text-foreground truncate">
                        {linkedInspection.id} — {linkedInspection.customer}
                      </div>
                      <div className="text-[11px] text-muted-foreground truncate">
                        {linkedInspection.vehicle} • {linkedInspection.damageType} • {linkedInspection.date}
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-1">
                    <Button
                      variant="outline"
                      size="sm"
                      className="gap-1"
                      onClick={() => setShowInspectionPdf(true)}
                    >
                      <Printer size={13} /> تصدير PDF
                    </Button>
                    <Button variant="ghost" size="icon" className="h-7 w-7 text-destructive" onClick={() => setLinkedInspection(null)}>
                      <X size={14} />
                    </Button>
                  </div>
                </div>
                {damagePhotos.length > 0 && (
                  <div className="text-[11px] text-muted-foreground flex items-center gap-1.5">
                    <Camera size={11} className="text-primary" />
                    سيتم تضمين {damagePhotos.length} صورة من صور الأضرار في PDF التقرير، وستنتقل بنفس الترتيب إلى أمر العمل عند التحويل.
                  </div>
                )}
              </div>
            ) : (
              <div className="text-center py-4 text-muted-foreground text-xs border-2 border-dashed border-border rounded-lg">
                اربط تقرير فحص من قسم الفحص والمعاينة، أو أنشئ فحصاً جديداً
              </div>
            )}
          </Card>

          {/* Damage photos */}
          <Card className="p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
                <Camera size={16} className="text-primary" /> صور الأضرار ({damagePhotos.length})
              </div>
              <label className="cursor-pointer">
                <input type="file" multiple accept="image/*" className="hidden" onChange={(e) => handlePhotoUpload(e.target.files)} disabled={uploading} />
                <Button variant="outline" size="sm" className="gap-1" asChild>
                  <span><Upload size={14} /> رفع صور</span>
                </Button>
              </label>
            </div>
            {claimMediaLoading ? (
              <div className="text-center py-8 text-muted-foreground text-sm border-2 border-dashed border-border rounded-lg">
                Loading claim photos...
              </div>
            ) : damagePhotos.length === 0 ? (
              <div className="text-center py-8 text-muted-foreground text-sm border-2 border-dashed border-border rounded-lg">
                لا توجد صور بعد. ارفع صور الأضرار لتوثيق حالة السيارة.
              </div>
            ) : (
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                {damagePhotos.map((url, i) => (
                  <div key={i} className="relative group rounded-lg overflow-hidden border border-border">
                    <img
                      src={url}
                      alt={`damage-${i}`}
                      className="w-full h-32 object-cover bg-muted"
                      loading="lazy"
                      onError={(e) => {
                        const img = e.currentTarget;
                        img.style.display = "none";
                        const fallback = img.nextElementSibling as HTMLElement | null;
                        if (fallback) fallback.style.display = "flex";
                      }}
                    />
                    <div className="hidden absolute inset-0 items-center justify-center bg-muted text-muted-foreground text-xs flex-col gap-1" style={{ display: "none" }}>
                      <span>⚠️</span>
                      <span>صورة مفقودة</span>
                    </div>
                    <button
                      onClick={() => handleDeleteMediaByUrl(url, "image", i)}
                      className="absolute top-1 left-1 w-6 h-6 rounded-full bg-destructive text-destructive-foreground opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center"
                    >
                      <X size={12} />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </Card>

          {!isNew && id ? <ClaimDocumentsPanel
            claimId={id}
            estimatePath={existing && isCurrentRepairEstimate(existing) ? claimEstimateLifecycle.storagePath : null}
            estimateRevision={claimEstimateLifecycle.revision}
            claimNumber={claimNumber}
            insuranceEmail={insuranceCo?.email ?? undefined}
            onUpload={handleDocUpload}
            onDelete={handleDeleteDocument}
          /> : <Card className="p-5 text-sm text-muted-foreground">احفظ المطالبة أولًا لرفع المستندات أو مسحها وحفظ نسخة PDF.</Card>}

          <div className="flex justify-end">
            <Button onClick={() => setTab("estimate")} className="gap-2">
              {workspaceText("التالي: التقدير", "Next: Estimate")} <ArrowLeftRight size={14} />
            </Button>
          </div>
        </TabsContent>

        {/* ── 2) Estimate: needed parts + cost estimate ── */}
        <TabsContent value="estimate" className="space-y-4 mt-4">
          {!isNew && <Card className="min-w-0 space-y-3 p-4 sm:p-5">
            <div><h2 className="font-semibold">{workspaceText("مستند تقدير الإصلاح", "Repair estimate document")}</h2><p className="mt-1 text-xs text-muted-foreground">{workspaceText("راجع التقدير الحالي ثم نزّله أو أرسله من قسم التواصل.", "Review the current estimate, download it, or send it through Communication.")}</p></div>
            <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
              <div className="flex items-center gap-2 rounded-md border bg-background px-3 py-1.5 text-xs">
                <Switch
                  id="claim-estimate-badge-toggle"
                  dir="ltr"
                  checked={showEstimateBadgeInPdf}
                  onCheckedChange={setShowEstimateBadgeInPdf}
                />
                <Label htmlFor="claim-estimate-badge-toggle" className="cursor-pointer whitespace-normal text-xs">
                  {workspaceText("إظهار شعار UPL / Lump Sum", "Show UPL / Lump Sum badge")}
                </Label>
              </div>
              <Button variant="outline" size="sm" disabled={preparingEstimate} onClick={openClaimEstimatePreview} className="min-h-11 gap-1.5 whitespace-normal">
                <Printer size={14} /> {hasUnsavedChanges ? workspaceText("معاينة المسودة", "Preview draft") : claimEstimateLifecycle.status === "not_created" ? workspaceText("إنشاء/معاينة تقدير الإصلاح", "Create / preview estimate") : workspaceText("فتح/تحديث تقدير الإصلاح", "Open / update estimate")}
              </Button>
              {id && <ClaimEstimateDownloads key={`${id}-${hasUnsavedChanges}-${estimateLanguage}`}
                claimId={id} lifecycle={claimEstimateLifecycle} media={claimMedia} draft={hasUnsavedChanges}
                prepareNumber={prepareClaimEstimateNumber} buildPdf={buildPdf}
                obtainPdf={async (number, html) => {
                  if (hasUnsavedChanges) return renderRepairEstimatePdf(html, number);
                  const doc = await resolveEstimate(number);
                  return doc.saved?.blob ?? renderRepairEstimatePdf(doc.html, number);
                }} />}
              {claimEstimateNumberState?.historical_conflict && (
                <p role="status" className="basis-full rounded-md border border-amber-300 px-3 py-2 text-xs">
                  {workspaceText("رقم التقدير التاريخي مكرر. افتح النسخة المحفوظة من المستندات.", "This historical estimate number is shared by multiple claims. Open the preserved document from Documents.")}
                </p>
              )}
              {claimEstimateLifecycle.status === "modified_after_send" && (
                <div className="basis-full rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-medium text-amber-800">
                  تم تعديل بيانات التقدير بعد آخر إرسال. افتح التقدير لمراجعة النسخة الحالية ثم أعد إرسالها لشركة التأمين.
                </div>
              )}

              <Button variant="ghost" className="min-h-11 gap-2 whitespace-normal" onClick={() => setShowEstimateTerms(true)}><FileText size={15} />{workspaceText("شروط وملاحظات التقدير", "Estimate terms and notes")}</Button>
            </div>
          </Card>}
          <Card className="p-4">
            <Label htmlFor="claim-estimate-date">{t("vehicleVisit.estimateDate")}</Label>
            <Input id="claim-estimate-date" className="mt-2 max-w-xs" type="date" value={estimateDate} onChange={(event) => setEstimateDate(event.target.value)} />
          </Card>
          <Card className="p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
                <Car size={16} className="text-primary" /> قطع الغيار المطلوبة ({neededParts.length})
              </div>
              <Button variant="outline" size="sm" className="gap-1" onClick={addPart}>
                <Plus size={14} /> إضافة قطعة
              </Button>
            </div>
            {neededParts.length === 0 ? (
              <div className="text-center py-6 text-muted-foreground text-sm border-2 border-dashed border-border rounded-lg">
                أضف قائمة القطع المطلوبة لشركة التأمين.
              </div>
            ) : (
              <div className="space-y-2">
                {neededParts.map((p, i) => (
                  <div key={i} className="grid min-w-0 grid-cols-2 items-end gap-3 rounded-lg border p-3 md:grid-cols-12">
                    <div className="col-span-2 min-w-0 space-y-1 md:col-span-5">
                      <Label className="text-xs">اسم القطعة</Label>
                      <Input value={p.name} onChange={(e) => updatePart(i, { name: e.target.value })} placeholder="مثال: مصد أمامي" />
                    </div>
                    <div className="min-w-0 space-y-1 md:col-span-2">
                      <Label className="text-xs">الكمية</Label>
                      <Input type="number" min={1} value={p.quantity} onChange={(e) => updatePart(i, { quantity: parseInt(e.target.value) || 1 })} />
                    </div>
                    <div className="min-w-0 space-y-1 md:col-span-4">
                      <Label className="text-xs">ملاحظات</Label>
                      <Input value={p.notes ?? ""} onChange={(e) => updatePart(i, { notes: e.target.value })} placeholder="جديد / مستعمل ..." />
                    </div>
                    <div className="col-span-2 flex justify-end md:col-span-1">
                      <Button variant="ghost" size="icon" aria-label={workspaceText("حذف قطعة الغيار", "Remove required part")} className="h-11 w-11 shrink-0 text-destructive" onClick={() => removePart(i)}>
                        <Trash2 size={14} />
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </Card>

          {/* Cost estimate */}
          <Card className="p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
                <Calculator size={16} className="text-primary" /> تقدير التكلفة
              </div>
              <div className="flex items-center gap-2">
                <Label className="text-xs">نوع التقدير:</Label>
                <Select value={estimationType} onValueChange={(v) => {
                  const next = normalizeClaimEstimationType(v);
                  setEstimationType(next);
                  if (next === "upl" && uplItems.length === 0) {
                    setUplItems(DEFAULT_UPL_ITEMS.map((item) => ({ ...item })));
                  }
                }}>
                  <SelectTrigger className="w-[160px] h-9"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="auto">تقدير أولي تلقائي</SelectItem>
                    <SelectItem value="lump_sum">Lump Sum (مبلغ مقطوع)</SelectItem>
                    <SelectItem value="upl">UPL (قائمة بنود)</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            {estimationType !== "upl" ? (
              <div className="grid md:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <Label>المبلغ المقدر للإصلاح (ر.ع)</Label>
                        <Input type="text" inputMode="decimal" value={estimatedCost} onChange={(e) => setEstimatedCost(e.target.value)} placeholder="0.00" className="text-lg font-semibold" />
                  <p className="text-xs text-muted-foreground">سيُستخدم في PDF التقدير المُرسل لشركة التأمين.</p>
                </div>
                <div className="space-y-1.5">
                  <Label>ملاحظات</Label>
                  <Textarea value={displayEstimateNotes} onChange={(e) => setNotes(e.target.value)} rows={2} placeholder={workspaceText("ملاحظات على التقدير...", "Notes about the estimate…")} />
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                <UplItemsEditor items={uplItems} onChange={setUplItems} suggestedAmount={parseMoneyInput(estimatedCost) || 0} />
                <div className="space-y-1.5">
                  <Label>ملاحظات</Label>
                  <Textarea value={displayEstimateNotes} onChange={(e) => setNotes(e.target.value)} rows={2} placeholder={workspaceText("ملاحظات على التقدير...", "Notes about the estimate…")} />
                </div>
              </div>
            )}
          </Card>

          <div className="flex justify-between">
            <Button variant="outline" onClick={() => setTab("inspect")}>{workspaceText("السابق", "Previous")}</Button>
            <div className="flex gap-2 flex-wrap items-center">
              <Button onClick={() => setTab("approval")} className="gap-2">
                {workspaceText("التالي: الموافقة", "Next: Approval")} <ArrowLeftRight size={14} />
              </Button>
            </div>
          </div>
        </TabsContent>

        {/* ── 3) Approval ── */}
        <TabsContent value="approval" className="space-y-4 mt-4">
          <Card className="p-5 space-y-4">
            <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
              <CheckCircle2 size={16} className="text-primary" /> موافقة شركة التأمين
            </div>

            <div className="grid md:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <Label>المبلغ المقدر</Label>
                  <Input value={effectiveEstimate.toFixed(3)} disabled className="bg-muted/40" data-amount="true" />
                </div>
                <div className="space-y-1.5">
                  <Label>المبلغ الموافق عليه (ر.ع) *</Label>
                        <Input type="text" inputMode="decimal" value={approvedAmount} onChange={(e) => setApprovedAmount(e.target.value)} placeholder="0.00" className="text-lg font-semibold text-success" data-amount="true" />
                </div>
            </div>

            {status === "rejected" && (
              <div className="space-y-1.5">
                <Label>سبب الرفض</Label>
                <Textarea value={rejectionReason} onChange={(e) => setRejectionReason(e.target.value)} rows={2} />
              </div>
            )}

            <div className="flex flex-wrap gap-2 pt-2">
              {isAwaitingApproval && <Button onClick={openApproveDialog} disabled={updateStatus.isPending} className="min-h-11 gap-2 bg-success text-success-foreground hover:bg-success/90"><CheckCircle2 size={16} />{workspaceText("اعتماد المطالبة", "Approve claim")}</Button>}
              <Button variant="outline" onClick={() => setStatus("rejected")} disabled={status === "rejected" || isNew}>
                رفض
              </Button>
              {status === "rejected" && (
                <Button variant="destructive" onClick={handleReject} disabled={updateStatus.isPending}>
                  تأكيد الرفض
                </Button>
              )}
            </div>

            {status === "approved" && (
              <div className="p-3 bg-success/10 border border-success/30 rounded-lg flex items-center gap-2 text-success text-sm">
                <CheckCircle2 size={16} /> تمت الموافقة. يمكنك الآن إنشاء أمر العمل من التبويب التالي.
              </div>
            )}
          </Card>

          <div className="flex justify-between">
            <Button variant="outline" onClick={() => setTab("estimate")}>{workspaceText("السابق", "Previous")}</Button>
            {(["approved", "paid"].includes(status) || !requirementsEnabled) && (
              <Button onClick={() => setTab("workorder")} className="gap-2">
                {workspaceText("التالي: أمر العمل", "Next: Work order")} <ArrowLeftRight size={14} />
              </Button>
            )}
          </div>
        </TabsContent>

        {/* ── 4) Convert to Work Order ── */}
        <TabsContent value="workorder" className="space-y-4 mt-4">
          <Card className="p-5 space-y-4">
            <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
              <Wrench size={16} className="text-primary" /> تحويل إلى أمر عمل
            </div>
            <p className="text-sm text-muted-foreground">
              سيتم إنشاء أمر عمل جديد يحتوي على: السيارة، صور الأضرار (في مرحلة الفحص)، قطع الغيار المطلوبة، والمبلغ الموافق عليه كتقدير أولي.
              شركة التأمين <strong className="text-foreground">{company}</strong> ستكون الجهة الدافعة.
            </p>

            <div className="grid md:grid-cols-3 gap-3 text-sm">
              <div className="p-3 bg-secondary/40 rounded-lg">
                <div className="text-xs text-muted-foreground mb-1">السيارة</div>
                <div className="font-medium">{vehicle ? `${vehicle.brand} ${vehicle.model} — ${vehicle.plate_number}` : "—"}</div>
              </div>
              <div className="p-3 bg-secondary/40 rounded-lg">
                <div className="text-xs text-muted-foreground mb-1">صور وقطع</div>
                <div className="font-medium">{damagePhotos.length} صور • {neededParts.filter(p => p.name.trim()).length} قطعة</div>
              </div>
              <div className="p-3 bg-success/10 rounded-lg">
                <div className="text-xs text-muted-foreground mb-1">المبلغ الموافق</div>
                <div className="font-bold text-success" data-amount="true">{parseMoneyInput(approvedAmount || "0").toFixed(3)} ر.ع</div>
              </div>
            </div>

            {/* عند وجود أمر عمل تلقائي مرتبط بالموافقة → 3 خيارات */}
            {hasLinkedWorkOrder ? (
              <div className="space-y-3">
                <div className="p-3 bg-emerald-500/10 border border-emerald-500/30 rounded-lg flex items-center gap-2 text-emerald-700 dark:text-emerald-400 text-sm">
                  <CheckCircle2 size={16} />
                  أمر العمل تم إنشاؤه تلقائياً عند الموافقة وبيانات السيارة تمت مزامنتها. اختر الإجراء التالي:
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button
                    onClick={() => setShowWorkOrderInline((v) => !v)}
                    variant={showWorkOrderInline ? "default" : "outline"}
                    className="h-auto min-h-11 gap-2 whitespace-normal"
                    size="sm"
                  >
                    <Wrench size={16} /> {showWorkOrderInline ? "إخفاء العرض هنا" : "فتح أمر العمل هنا"}
                  </Button>
                  <Button
                    onClick={() => navigate(`/work-orders/${effectiveWorkOrderId}`)}
                    variant="outline"
                    className="h-auto min-h-11 gap-2 whitespace-normal"
                    size="sm"
                  >
                    <LinkIcon size={16} /> الانتقال لصفحة أمر العمل
                  </Button>
                  <Button
                    onClick={() => setTab("delivery")}
                    variant="outline"
                    className="h-auto min-h-11 gap-2 whitespace-normal"
                    size="sm"
                  >
                    <PackageCheck size={16} /> الانتقال للتسليم
                  </Button>
                </div>
                {/* عرض الملخص inline داخل نفس الصفحة */}
                {showWorkOrderInline && <InlineWorkOrderSummary workOrderId={effectiveWorkOrderId} />}
              </div>
            ) : (
              <Button
                onClick={handleConvertToWorkOrder}
                disabled={requirementsEnabled && !["approved", "paid"].includes(status)}
                variant="outline"
                className="h-auto min-h-11 gap-2 whitespace-normal"
                size="sm"
              >
                <Wrench size={18} /> إنشاء أمر العمل هنا
              </Button>
            )}

            {!workshopArrivalDate && (
              <div className="p-3 bg-destructive/10 border border-destructive/30 rounded-lg flex items-center gap-2 text-destructive text-sm">
                <AlertCircle size={16} />
                {workspaceText("لم يُسجّل وصول المركبة إلى الورشة بعد. استخدم تسجيل دخول المركبة في ملخص الملف عند وصولها فعليًا.", "Vehicle arrival has not been recorded. Use Record vehicle arrival in the file summary once it actually arrives.")}
              </div>
            )}
            {requirementsEnabled && workshopArrivalDate && status !== "approved" && status !== "paid" && (
              <div className="p-3 bg-warning/10 border border-warning/30 rounded-lg flex items-center gap-2 text-warning text-sm">
                <AlertCircle size={16} /> يجب الموافقة على المطالبة أولاً قبل التحويل لأمر عمل.
              </div>
            )}
          </Card>
        </TabsContent>

        {/* ── 5) Delivery tab ── */}
        <TabsContent value="delivery" className="space-y-4 mt-4">
          {!isNew && id && status === "cancelled" ? (
            <Card className="p-5 border-red-200 bg-red-50/40 space-y-4">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <h3 className="font-bold text-red-800">تسليم المركبة بعد إلغاء المطالبة</h3>
                  <p className="mt-1 text-sm text-muted-foreground">أدخل بيانات الشخص الذي استلم المركبة فعليًا. تحفظ البيانات في المطالبة وتظهر في الورقة المؤرشفة.</p>
                </div>
                <Button onClick={handlePrepareCancelledClaimHandover} disabled={savingCancelledHandover} className="gap-2">
                  <Printer size={16} /> معاينة وطباعة الورقة
                </Button>
              </div>
              <div className="grid gap-3 md:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="cancelled-handover-receiver-name">اسم المستلم *</Label>
                  <Input
                    id="cancelled-handover-receiver-name"
                    value={cancelledHandoverReceiverName}
                    onChange={(event) => {
                      setCancelledHandoverReceiverName(event.target.value);
                      setCancelledHandoverSignature("");
                    }}
                    placeholder="الاسم الكامل كما في الهوية"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="cancelled-handover-receiver-id">رقم الهوية أو الجواز *</Label>
                  <Input
                    id="cancelled-handover-receiver-id"
                    dir="ltr"
                    value={cancelledHandoverReceiverIdNumber}
                    onChange={(event) => {
                      setCancelledHandoverReceiverIdNumber(event.target.value);
                      setCancelledHandoverSignature("");
                    }}
                    placeholder="ID / Passport No."
                  />
                </div>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="cancelled-handover-reservations">تحفظات أو نواقص يذكرها المستلم عند التسليم</Label>
                <Textarea
                  id="cancelled-handover-reservations"
                  value={cancelledHandoverReceiverNotes}
                  onChange={(event) => {
                    setCancelledHandoverReceiverNotes(event.target.value);
                    setCancelledHandoverSignature("");
                  }}
                  placeholder="اتركها فارغة إذا لا توجد تحفظات"
                  rows={2}
                />
              </div>
              <label className="flex items-start gap-2 rounded-lg border border-red-200 bg-white p-3 text-sm leading-6 cursor-pointer">
                <input
                  type="checkbox"
                  className="mt-1 h-4 w-4 accent-primary"
                  checked={cancelledHandoverAcknowledged}
                  onChange={(event) => setCancelledHandoverAcknowledged(event.target.checked)}
                />
                <span>تمت معاينة واستلام المركبة ومفاتيحها ومستنداتها ومحتوياتها المسجلة، وكافة القطع القديمة أو المفكوكة والمتاحة المعروضة عند التسليم، وأي نقص أو تحفظ مذكور في الحقل أعلاه.</span>
              </label>
              <ElectronicSignaturePad
                value={cancelledHandoverSignature}
                onChange={setCancelledHandoverSignature}
                title="توقيع المستلم الإلكتروني *"
                description="يؤكد المستلم أن بياناته والإقرار والتحفظات أعلاه صحيحة عند التسليم."
                disabled={savingCancelledHandover}
              />
            </Card>
          ) : !isNew && id ? (
            <ClaimDeliverySection
              claimId={id}
              workOrderId={linkedWorkOrderId || undefined}
              vehicleId={vehicleId || null}
              initial={{
                delivery_photos: (existing as any)?.delivery_photos ?? [],
                satisfaction_photos: (existing as any)?.satisfaction_photos ?? [],
                receiver_id_photo: (existing as any)?.receiver_id_photo ?? null,
                receiver_name: (existing as any)?.receiver_name ?? null,
                receiver_id_number: (existing as any)?.receiver_id_number ?? null,
                delivered_at: (existing as any)?.delivered_at ?? null,
                delivery_notes: (existing as any)?.delivery_notes ?? null,
              }}
              onSaved={() => queryClient.invalidateQueries({ queryKey: queryKeys.insuranceClaims.detail(id) })}
            />
          ) : null}
        </TabsContent>

        {/* ── 6) Payments tab ── */}
        <TabsContent value="payments" className="space-y-4 mt-4">
          {!isNew && lpoInvoiceSection}


          {!isNew && id && (
            <PaymentsSection
              claimId={id}
              insuranceCompanyId={companyId}
              approvedAmount={parseMoneyInput(approvedAmount) || 0}
              estimatedAmount={parseMoneyInput(estimatedCost) || 0}
              status={status}
              onAllPaid={() => updateStatus.mutate({ id, status: "paid" }, { onSuccess: () => setStatus("paid") })}
            />
          )}
        </TabsContent>

      </Tabs>

      {!isNew && (
        <Collapsible open={auditOpen} onOpenChange={setAuditOpen}>
        <Card className="min-w-0 p-4 sm:p-5">
          <CollapsibleTrigger asChild>
            <Button variant="ghost" className="h-auto min-h-12 w-full justify-between gap-3 whitespace-normal px-0 text-start">
              <span><span className="block font-semibold">{workspaceText("سجل المطالبة", "Claim history")}</span><span className="mt-1 block text-xs font-normal text-muted-foreground">{workspaceText("الإجراءات والتعديلات المحفوظة", "Recorded actions and changes")}</span></span>
              <span className="flex shrink-0 items-center gap-2"><Badge variant="outline">{claimAudit.length}</Badge><ChevronDown className={`h-4 w-4 transition-transform ${auditOpen ? "rotate-180" : ""}`} /></span>
            </Button>
          </CollapsibleTrigger>
          <CollapsibleContent className="mt-4">
          <div className="space-y-2 max-h-80 overflow-y-auto">
            {claimAudit.length === 0 ? (
              <div className="text-sm text-muted-foreground border rounded-lg p-4 text-center">لا توجد أحداث مسجلة بعد</div>
            ) : claimAudit.map((item: any) => {
              const details = renderAuditDetails(item.details, item.action);
              return (
                <div key={item.id} className="flex items-start gap-3 rounded-lg border border-border bg-secondary/20 p-3">
                  <div className="mt-1 h-2.5 w-2.5 rounded-full bg-primary shrink-0" />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-sm text-foreground">{auditActionLabels[item.action] || item.action || "إجراء على المطالبة"}</span>
                      <Badge variant="secondary" className="text-[10px]">{auditCategoryLabels[item.category] || item.category || "تدقيق"}</Badge>
                    </div>
                    <div className="text-xs text-muted-foreground mt-1">
                      {formatDateLatin(item.created_at)} — المستخدم: {item.user_id || "—"}
                    </div>
                    {details.length > 0 && (
                      <div className="mt-2 grid gap-1 rounded bg-background/70 p-2 text-[11px] text-muted-foreground">
                        {details.map((detail, index) => (
                          <div key={`${item.id}-${detail.label}-${index}`} className="flex flex-wrap gap-1">
                            <span className="font-semibold text-foreground">{detail.label}:</span>
                            <span>{detail.value}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
          </CollapsibleContent>
        </Card>
        </Collapsible>
      )}

      {estimatePreview && estimatePreview.claimId === id && estimatePreview.language === estimateLanguage && (
        <PdfPreviewDialog
          open onOpenChange={open => { if (!open) setEstimatePreview(undefined); }}
          htmlContent={estimatePreview.html} preparedBlob={estimatePreview.blob}
          prepareSharedPdf={async () => {
            if (hasUnsavedChanges || estimatePreview.draft) throw new Error(workspaceText("احفظ التعديلات قبل المشاركة.", "Save your changes before sharing."));
            const file = await shareEstimatePreview(estimatePreview.claimId, estimatePreview.number, estimatePreview.html, estimateLanguage, showEstimateBadgeInPdf);
            refreshClaimMedia();
            return file;
          }}
          title={`${estimatePreview.draft ? workspaceText("مسودة تقدير المطالبة", "Draft claim estimate") : workspaceText("تقدير المطالبة", "Claim estimate")} ${claimNumber}`}
          fileName={`Estimate-${estimatePreview.number}${estimatePreview.draft ? "-draft" : ""}`}
        />
      )}

      {/* Comprehensive Claim Summary PDF — auto-saves as claim_summary */}
      {!isNew && id && showSummary && (() => {
        const html = buildSummaryPdf();
        return (
          <PdfPreviewDialog
            open={showSummary}
            onOpenChange={setShowSummary}
            htmlContent={html}
            title={`ملخص المطالبة ${claimNumber}`}
            fileName={`Claim-Summary-${claimNumber}`}
            autoSave={async () => saveClaimDocument({
              claimId: id,
              category: "claim_summary",
              fileBaseName: `Claim-Summary-${claimNumber}`,
              htmlContent: html,
              meta: { claim_number: claimNumber },
            })}
            onSaved={refreshClaimMedia}
          />
        );
      })()}

      {/* Vehicle handover document for cancelled claims only */}
      {!isNew && id && status === "cancelled" && showCancelledHandover && (() => {
        const html = buildCancelledClaimVehicleHandoverHtml({
          claimNumber,
          cancelledAt: (existing as any)?.updated_at,
          cancellationReason: rejectionReason || (existing as any)?.rejection_reason,
          customerName: ownerName || customer?.name,
          customerPhone: ownerPhone || customer?.phone,
          insuranceCompany: insuranceCo?.name || company,
          vehicleMake: vehicle?.brand || vehicleMake,
          vehicleModel: vehicle?.model || vehicleModel,
          vehicleYear: vehicle?.year || vehicleYear,
          plateNumber: vehicle?.plate_number || vehiclePlate,
          plateLetters: (vehicle as any)?.plate_letters,
          plateCountry: (vehicle as any)?.plate_country,
          vin: (vehicle as any)?.vin_number || vehicleVin,
          workshopArrivalDate,
          receiverName: cancelledHandoverReceiverName,
          receiverIdNumber: cancelledHandoverReceiverIdNumber,
          receiverNotes: cancelledHandoverReceiverNotes,
          receiverSignatureDataUrl: cancelledHandoverSignature,
          handoverAt: new Date().toISOString(),
        }, getTemplateSettings());
        return (
          <PdfPreviewDialog
            open={showCancelledHandover}
            onOpenChange={setShowCancelledHandover}
            htmlContent={html}
            title={`تسليم مركبة بعد إلغاء المطالبة ${claimNumber}`}
            fileName={`Cancelled-Claim-Handover-${claimNumber}`}
            autoSave={async () => saveClaimDocument({
              claimId: id,
              category: "cancelled_delivery_proof",
              fileBaseName: `Cancelled-Claim-Handover-${claimNumber}`,
              htmlContent: html,
              meta: {
                claim_number: claimNumber,
                cancellation_reason: rejectionReason || (existing as any)?.rejection_reason || null,
                receiver_name: cancelledHandoverReceiverName.trim(),
                receiver_id_number: cancelledHandoverReceiverIdNumber.trim(),
                receiver_reservations: cancelledHandoverReceiverNotes.trim() || null,
                acknowledgement_version: "cancelled-claim-handover-v2",
                electronically_signed: true,
                signed_at: (existing as any)?.cancelled_handover_signed_at || new Date().toISOString(),
              },
            })}
            onSaved={refreshClaimMedia}
          />
        );
      })()}

      {/* Tax Invoice PDF (with ZATCA-style QR) — auto-saves */}
      {showTaxInvoice && taxInvoiceHtml && id && (
        <PdfPreviewDialog
          open={showTaxInvoice}
          onOpenChange={setShowTaxInvoice}
          htmlContent={taxInvoiceHtml}
          title={`فاتورة ضريبية ${taxInvoiceNumber}`}
          fileName={`Tax-Invoice-${taxInvoiceNumber}`}
          autoSave={async () => saveClaimDocument({
            claimId: id,
            category: "tax_invoice",
            fileBaseName: `TaxInvoice-${taxInvoiceNumber}`,
            htmlContent: taxInvoiceHtml,
            meta: { invoice_number: taxInvoiceNumber },
          })}
          onSaved={refreshClaimMedia}
        />
      )}

      {/* Inspection report PDF — auto-saves */}
      {linkedInspection && id && showInspectionPdf && (() => {
        const html = buildInspectionPdf();
        return (
          <PdfPreviewDialog
            open={showInspectionPdf}
            onOpenChange={setShowInspectionPdf}
            htmlContent={html}
            title={`تقرير فحص ${linkedInspection.id}`}
            fileName={`Inspection-${linkedInspection.id}`}
            autoSave={async () => saveClaimDocument({
              claimId: id,
              category: "inspection",
              fileBaseName: `Inspection-${linkedInspection.id}`,
              htmlContent: html,
              meta: { inspection_id: linkedInspection.id },
            })}
            onSaved={refreshClaimMedia}
          />
        );
      })()}

      {/* Inspection picker dialog */}
      <InspectionPickerDialog
        open={showInspectionPicker}
        onOpenChange={(open) => {
          if (!open) inspectionLinkRequest.current += 1;
          setShowInspectionPicker(open);
        }}
        onPick={async (ins) => {
          if (await applyInspection(ins)) setShowInspectionPicker(false);
        }}
      />

      {/* New insurance inspection dialog (Al Madina Takaful style) */}
      <InsuranceInspectionDialog
        open={showNewInspection}
        onOpenChange={setShowNewInspection}
        preselectOrderId={linkedWorkOrderId || undefined}
      />


      <Dialog open={confirmArrivalOpen && arrivalForm.claimId === id} onOpenChange={(open) => { if (!registeringVehicleEntry) setConfirmArrivalOpen(open); }}>
        <DialogContent dir={i18n.language.startsWith("ar") ? "rtl" : "ltr"} className="max-h-[90dvh] max-w-md overflow-y-auto">
          <DialogHeader><DialogTitle>{t("vehicleVisit.confirmActualArrivalTitle")}</DialogTitle></DialogHeader>
          <p className="text-sm text-muted-foreground">{t("vehicleVisit.confirmActualArrivalHint")}</p>
          <VehicleRunningStatusField
            value={arrivalForm.runningStatus}
            onChange={(runningStatus) => setArrivalForm((form) => ({ ...form, runningStatus }))}
            allowUnknown={!requirementsEnabled}
            disabled={registeringVehicleEntry}
          />
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="min-w-0 space-y-1.5">
              <Label htmlFor="claim-arrival-delivery-type">{t("vehicleIntakeWizard.views.arrivalMethod")}</Label>
              <Select dir={isEnglish ? "ltr" : "rtl"} value={arrivalForm.deliveryType ?? ""} disabled={registeringVehicleEntry}
                onValueChange={(deliveryType: VehicleEntryDeliveryType) => setArrivalForm((form) => ({ ...form, deliveryType }))}>
                <SelectTrigger id="claim-arrival-delivery-type"><SelectValue placeholder={workspaceText("اختر طريقة الوصول", "Select arrival method")} /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="owner">{t("vehicleIntakeWizard.views.arrivalOwner")}</SelectItem>
                  <SelectItem value="driver">{t("vehicleIntakeWizard.views.arrivalDriver")}</SelectItem>
                  <SelectItem value="tow">{t("vehicleIntakeWizard.views.arrivalTow")}</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="min-w-0 space-y-1.5">
              <Label htmlFor="claim-arrival-delivered-by">{t("vehicleIntakeWizard.views.customerPersonName")}</Label>
              <Input id="claim-arrival-delivered-by" value={arrivalForm.deliveredByName} maxLength={200}
                required={requirementsEnabled} disabled={registeringVehicleEntry}
                onChange={(event) => setArrivalForm((form) => ({ ...form, deliveredByName: event.target.value }))} />
            </div>
          </div>
          <label className="flex items-center gap-2 text-sm">
            <Checkbox checked={confirmedActualArrival} disabled={registeringVehicleEntry} onCheckedChange={(checked) => setConfirmedActualArrival(checked === true)} />
            {t("vehicleVisit.physicallyArrived")}
          </label>
          <div className="flex justify-end gap-2">
            <Button variant="outline" disabled={registeringVehicleEntry} onClick={() => setConfirmArrivalOpen(false)}>{t("common.cancel")}</Button>
            <Button disabled={!canConfirmArrival || registeringVehicleEntry} onClick={() => void handleRegisterVehicleEntry()}>{registeringVehicleEntry ? t("vehicleIntakeWizard.saving") : t("vehicleVisit.recordArrivalInClaim")}</Button>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog
        open={showUndoDeliveryDialog}
        onOpenChange={(open) => {
          if (undoingDelivery) return;
          setShowUndoDeliveryDialog(open);
          if (!open) setUndoDeliveryReason("");
        }}
      >
        <DialogContent dir="rtl" className="max-w-md">
          <DialogHeader>
            <DialogTitle>إلغاء تسليم المركبة</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div className="rounded-lg border border-warning/30 bg-warning/10 p-3 text-sm">
              ستعود المركبة إلى <strong>داخل الورشة</strong> ومرحلة <strong>جاهزة للتسليم</strong>.
              لن يُحذف تاريخ التسليم السابق؛ سيبقى محفوظًا في سجل التدقيق مع السبب.
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="undo-delivery-reason">سبب إلغاء التسليم وعودة المركبة *</Label>
              <Textarea
                id="undo-delivery-reason"
                value={undoDeliveryReason}
                onChange={(event) => setUndoDeliveryReason(event.target.value)}
                rows={4}
                placeholder="مثال: عادت المركبة لمعالجة ملاحظة بعد التسليم"
                disabled={undoingDelivery}
              />
            </div>
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                disabled={undoingDelivery}
                onClick={() => {
                  setShowUndoDeliveryDialog(false);
                  setUndoDeliveryReason("");
                }}
              >
                إلغاء
              </Button>
              <Button
                type="button"
                variant="destructive"
                disabled={undoingDelivery || !undoDeliveryReason.trim()}
                onClick={handleUndoDelivery}
              >
                {undoingDelivery ? "جاري الحفظ..." : "تأكيد إلغاء التسليم"}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(visitMessageClaimId && visitMessageClaimId === id)} onOpenChange={(open) => { if (!open) setVisitMessageClaimId(null); }}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader><DialogTitle>{i18n.t("vehicleVisitMessages.title")}</DialogTitle>
            <DialogDescription>{i18n.t("vehicleVisitMessages.manual")}</DialogDescription></DialogHeader>
          <p role="status" className="text-sm text-success">{workspaceText("حُفظ اعتماد المطالبة.", "Claim approval saved.")}</p>
          {visitMessageClaimId === id && <SupervisorVisitMessages key={visitMessageClaimId} claimId={visitMessageClaimId} />}
        </DialogContent>
      </Dialog>

      <Dialog open={showApproveDialog} onOpenChange={setShowApproveDialog}>
        <DialogContent dir="rtl" className="max-w-md">
          <DialogHeader>
            <DialogTitle>اعتماد المطالبة</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div className="rounded-lg border border-success/25 bg-success/5 p-3 text-sm">
              <div className="font-semibold text-success">المبلغ الموافق عليه من شركة التأمين</div>
              <div className="mt-1 text-xs text-muted-foreground">
                سيتم حفظ هذا المبلغ كقيمة الاعتماد الحالية. يمكن تعديله لاحقاً من قسم الصور والتقدير أسفل الصفحة قبل إصدار الفاتورة.
              </div>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="claim-approved-amount-dialog">المبلغ الموافق عليه (OMR)</Label>
              <Input
                id="claim-approved-amount-dialog"
                type="text"
                inputMode="decimal"
                value={approvedAmount}
                onChange={(e) => setApprovedAmount(e.target.value)}
                placeholder="0.000"
                className="text-lg font-semibold text-success"
                data-amount="true"
              />
              {!!parseMoneyInput(estimatedCost) && (
                <p className="text-xs text-muted-foreground">
                  المبلغ التقديري الحالي: {parseMoneyInput(estimatedCost).toFixed(3)} OMR
                </p>
              )}
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setShowApproveDialog(false)} disabled={updateStatus.isPending}>
                إلغاء
              </Button>
              <Button
                onClick={handleApprove}
                disabled={updateStatus.isPending || parseMoneyInput(approvedAmount) <= 0}
                className="gap-1.5 bg-success hover:bg-success/90 text-success-foreground"
              >
                <CheckCircle2 size={14} />
                {updateStatus.isPending ? "جاري الاعتماد..." : "اعتماد المطالبة"}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Send Insurance Email Dialog */}
      {!isNew && canEmailEngineer && existing?.id && <ClaimEngineerEmailDialog open={showEngineerEmail && !hasUnsavedChanges} onOpenChange={setShowEngineerEmail} claimId={existing.id} allowOwnerTest={hasRole("admin")} onReviewInsurance={reviewInsurance} />}
      {!isNew && id && (
        <SendInsuranceEmailDialog
          open={showSendEmail}
          onOpenChange={setShowSendEmail}
          defaultEmail={insuranceCo?.email ?? ""}
          claimNumber={claimNumber}
          insuranceCompany={company}
          vehiclePlate={vehiclePlate || vehicle?.plate_number}
          vehicleInfo={`${vehicleMake || vehicle?.brand || ""} ${vehicleModel || vehicle?.model || ""}`.trim()}
          damagePhotos={damagePhotos}
          savedDocs={claimDocs.map(d => ({ id: d.id, file_path: d.file_path, category: d.category, created_at: d.created_at }))}
          buildAndSaveEstimatePdf={async (selectedPath) => {
            if (hasUnsavedChanges) throw new Error(workspaceText("احفظ تعديلات المطالبة قبل مشاركة التقدير.", "Save claim changes before sharing."));
            const number = await prepareClaimEstimateNumber();
            const ref = selectedPath
              ? { path: selectedPath, revision: claimEstimateLifecycle.revision }
              : (await prepareRepairEstimate(id, {
                number, language: estimateLanguage, terms: estimateTerms, showBadge: showEstimateBadgeInPdf,
              }, true)).saved;
            if (!ref) return null;
            await sealRepairEstimate(id, ref);
            const url = await estimateSignedUrl(ref.path, ref.revision, 7 * 86400);
            refreshClaimMedia();
            return { url, path: ref.path, revision: ref.revision };
          }}
          buildAndSaveSummaryPdf={async () => {
            const html = buildSummaryPdf();
            const res = await saveClaimDocument({
              claimId: id, category: "claim_summary",
              fileBaseName: `Claim-Summary-${claimNumber}`,
              htmlContent: html, meta: { claim_number: claimNumber, estimate_number: claimEstimateNumber, sent_via: "email" },
            });
            refreshClaimMedia();
            return res?.url ?? null;
          }}
          onEstimateSent={async ref => {
            await sealRepairEstimate(id, ref, true);
            refreshClaimMedia();
          }}
        />
      )}

      {/* Cancel/Close claim dialog */}
      {!isNew && existing && (
        <CancelClaimDialog
          open={showCancelDialog}
          onClose={() => setShowCancelDialog(false)}
          claim={existing}
          approvedAmount={parseMoneyInput(approvedAmount) || 0}
          estimatedAmount={parseMoneyInput(estimatedCost) || 0}
          isSubmitting={updateStatus.isPending}
          onConfirm={async ({ reason }) => {
            await new Promise<void>((resolve, reject) => {
              updateStatus.mutate(
                { id: id!, status: "cancelled", rejection_reason: reason },
                {
                  onSuccess: () => {
                    setStatus("cancelled");
                    setRejectionReason(reason);
                    setTab("delivery");
                    toast.success("تم إلغاء المطالبة، وأصبحت ورقة تسليم المركبة الملغاة متاحة");
                    resolve();
                  },
                  onError: (e) => reject(e),
                },
              );
            });
          }}
        />
      )}

      {!isNew && existing && status === "cancelled" && !(existing as any)?.deleted_at && (
        <ReopenClaimDialog
          open={showReopenClaimDialog}
          onOpenChange={setShowReopenClaimDialog}
          claimNumber={claimNumber}
          approvedAmount={parseMoneyInput(approvedAmount) || 0}
          submitting={reopeningClaim}
          onConfirm={handleReopenCancelledClaim}
        />
      )}

      {/* تحرير شروط/ملاحظات تقدير الإصلاح */}
      <Dialog open={showEstimateTerms} onOpenChange={setShowEstimateTerms}>
        <DialogContent dir="rtl" className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>{workspaceText("شروط تقدير الإصلاح", "Repair estimate terms")}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <p className="text-xs text-muted-foreground">
              {workspaceText("تظهر هذه الشروط أسفل تقديرات المطالبات القادمة.", "These terms appear at the end of future claim estimates.")}
            </p>
            <Textarea
              disabled={!termsReady || savingTerms}
              value={isEnglish && estimateTerms === DEFAULT_ESTIMATE_TERMS ? DEFAULT_ESTIMATE_TERMS_EN : estimateTerms}
              onChange={(e) => editTerms(e.target.value)}
              rows={10}
              className="font-mono text-sm"
              placeholder={workspaceText("اكتب شروط التقدير، سطر لكل شرط…", "Enter one term per line…")}
            />
            <div className="flex justify-between gap-2">
              <Button variant="ghost" size="sm" disabled={!termsReady || savingTerms} onClick={() => editTerms(DEFAULT_ESTIMATE_TERMS)}>
                {workspaceText("استعادة الافتراضي", "Restore default")}
              </Button>
              <Button disabled={!termsReady || savingTerms} onClick={async () => {
                setSavingTerms(true);
                try {
                  await persistTerms(estimateTerms);
                  setShowEstimateTerms(false);
                  toast.success(workspaceText("تم حفظ الشروط", "Terms saved"));
                } catch {
                  toast.error(workspaceText("تعذّر حفظ الشروط. أعد المحاولة.", "Terms not saved. Retry."));
                } finally { setSavingTerms(false); }
              }}>
                {workspaceText("حفظ", "Save")}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

// ════════════════════════════════════════════════════════════════════════
// Owner autocomplete — searches the tenant customers list and lets the
// user keep typing a brand-new name (which will be auto-created on save).
// ════════════════════════════════════════════════════════════════════════
interface OwnerAutoProps {
  value: string;
  onChange: (v: string) => void;
  onSelect: (c: { id: string; name: string; phone: string | null }) => void;
  customers: { id: string; name: string; phone: string | null }[];
}

function OwnerAutocomplete({ value, onChange, onSelect, customers }: OwnerAutoProps) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function onClick(e: MouseEvent) {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", onClick);
    return () => document.removeEventListener("mousedown", onClick);
  }, []);

  const matches = useMemo(() => {
    const q = value.trim().toLowerCase();
    if (!q) return customers.slice(0, 6);
    return customers
      .filter((c) => c.name.toLowerCase().includes(q) || (c.phone || "").includes(q))
      .slice(0, 8);
  }, [value, customers]);

  return (
    <div ref={wrapRef} className="relative">
      <Input
        value={value}
        onChange={(e) => { onChange(e.target.value); setOpen(true); }}
        onFocus={() => setOpen(true)}
        placeholder="ابحث أو أدخل اسم مالك جديد"
        autoComplete="off"
      />
      {open && matches.length > 0 && (
        <div className="absolute z-50 mt-1 w-full bg-popover border border-border rounded-lg shadow-lg max-h-60 overflow-y-auto">
          {matches.map((c) => (
            <button
              key={c.id}
              type="button"
              onClick={() => { onSelect(c); setOpen(false); }}
              className="w-full text-right px-3 py-2 hover:bg-secondary/60 border-b border-border/40 last:border-b-0 flex items-center justify-between gap-3"
            >
              <div className="flex items-center gap-2 min-w-0">
                <User size={13} className="text-primary shrink-0" />
                <div className="min-w-0">
                  <div className="text-sm text-foreground truncate">{c.name}</div>
                  {c.phone && (
                    <div className="text-[10px] text-muted-foreground flex items-center gap-1" dir="ltr">
                      <Phone size={9} /> {c.phone}
                    </div>
                  )}
                </div>
              </div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// ════════════════════════════════════════════════════════════════════════
// Inspection picker dialog — displays cloud-backed inspection summaries
// (same data shown on the Inspection page) so the user can attach one.
// ════════════════════════════════════════════════════════════════════════
interface PickerProps {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  onPick: (ins: InspectionRecord) => void | Promise<void>;
}

function InspectionPickerDialog({ open, onOpenChange, onPick }: PickerProps) {
  const [search, setSearch] = useState("");
  const [tick, setTick] = useState(0);
  const [pickingId, setPickingId] = useState<string | null>(null);

  useEffect(() => inspectionsStore.subscribe(() => setTick((t) => t + 1)), []);

  const list = useMemo(() => {
    void tick;
    const all = inspectionsStore.getAll();
    if (!search.trim()) return all;
    const q = search.toLowerCase();
    return all.filter(
      (i) =>
        i.id.toLowerCase().includes(q) ||
        i.customer.toLowerCase().includes(q) ||
        i.vehicle.toLowerCase().includes(q) ||
        (i.workOrder || "").toLowerCase().includes(q),
    );
  }, [search, tick]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl bg-card" dir="rtl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ClipboardCheck size={18} className="text-primary" /> اختر تقرير فحص
          </DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <div className="relative">
            <Search size={14} className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="ابحث برقم الفحص، العميل، السيارة، أو أمر العمل"
              className="pr-9"
            />
          </div>
          <div className="max-h-[400px] overflow-y-auto space-y-2">
            {list.length === 0 ? (
              <div className="text-center py-8 text-sm text-muted-foreground">
                لا توجد تقارير فحص — أنشئ فحصاً جديداً من زر "فحص جديد"
              </div>
            ) : (
              list.map((ins) => (
                <button
                  key={ins.id}
                  disabled={pickingId !== null}
                  aria-busy={pickingId === ins.id}
                  onClick={async () => {
                    setPickingId(ins.id);
                    try { await onPick(ins); } finally { setPickingId(null); }
                  }}
                  className="w-full text-right p-3 rounded-lg border border-border hover:border-primary hover:bg-secondary/40 transition-all"
                >
                  <div className="flex items-center justify-between gap-2 mb-1">
                    <span className="text-sm font-bold text-foreground">{ins.id}</span>
                    <Badge variant="secondary" className="text-[10px]">{ins.status}</Badge>
                  </div>
                  <div className="text-xs text-muted-foreground space-y-0.5">
                    <div><User size={10} className="inline mr-1" /> {ins.customer}</div>
                    <div><Car size={10} className="inline mr-1" /> {ins.vehicle}</div>
                    <div className="flex items-center gap-3">
                      <span>📅 {ins.date}</span>
                      <span>🔧 {ins.damageType}</span>
                      {ins.workOrder && ins.workOrder !== "—" && <span>📋 {ins.workOrder}</span>}
                    </div>
                  </div>
                </button>
              ))
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ── Payments Section (used inside the Payments tab) ──
function PaymentsSection({
  claimId,
  insuranceCompanyId,
  approvedAmount,
  estimatedAmount,
  status,
  onAllPaid,
}: {
  claimId: string;
  insuranceCompanyId: string | null;
  approvedAmount: number;
  estimatedAmount: number;
  status: string;
  onAllPaid: () => void;
}) {
  const { hasRole } = useAuth();
  const canEditPayments = hasRole("admin", "manager");
  const { data: payments } = usePaymentsByClaim(claimId);
  const del = useDeleteClaimPayment();
  const [showDialog, setShowDialog] = useState(false);
  const [chequeToClear, setChequeToClear] = useState<any>(null);
  const [paymentToEdit, setPaymentToEdit] = useState<ClaimPayment | null>(null);

  // ── المصدر المالي الموحّد: نقرأ من الفاتورة المرتبطة (إن وُجدت) ──
  // وإلا نحسب من المطالبة (المعتمد/المُقدّر + VAT) للحفاظ على التوافق.
  const { data: linkedInvoice } = useQuery({
    queryKey: queryKeys.claimActiveInvoice(claimId),
    enabled: !!claimId,
    queryFn: async () => {
      const { data } = await supabase
        .from("insurance_invoices" as any)
        .select("id,invoice_number,total,subtotal,vat,paid_amount,settlement_discount_amount,status")
        .eq("claim_id", claimId)
        .neq("status", "cancelled")
        .maybeSingle();
      return (data as any) || null;
    },
  });

  const taxSettings = getTemplateSettings();
  const vatRate = taxSettings.taxEnabled === false ? 0 : (Number(taxSettings.vatRate) || 0) / 100;

  // الأولوية للفاتورة المرتبطة
  const fallbackClaimTotal = approvedAmount > 0 ? approvedAmount : estimatedAmount;
  const fallbackBreakdown = splitVatInclusiveAmount(fallbackClaimTotal, vatRate);
  const approvedNet = linkedInvoice
    ? Number(linkedInvoice.subtotal) || 0
    : fallbackBreakdown.subtotalBeforeVat;
  const vatAmount = linkedInvoice
    ? Number(linkedInvoice.vat) || 0
    : fallbackBreakdown.vatAmount;
  const baseAmount = linkedInvoice
    ? Number(linkedInvoice.total) || 0
    : fallbackBreakdown.totalIncludingVat;

  const totalPaid = linkedInvoice
    ? Number(linkedInvoice.paid_amount) || 0
    : (payments ?? [])
        .filter((p) => p.status === "cleared")
        .reduce((s, p) => s + Number(p.amount), 0);
  const settlementDiscount = linkedInvoice ? Number((linkedInvoice as any).settlement_discount_amount || 0) : 0;
  const remaining = Math.max(0, baseAmount - totalPaid - settlementDiscount);

  // Auto-mark as paid when fully settled
  useEffect(() => {
    if (baseAmount > 0 && remaining <= 0.01 && status === "approved") {
      onAllPaid();
    }
  }, [remaining, baseAmount, status]); // eslint-disable-line

  return (
    <Card className="p-5 space-y-4">
      <div className="flex items-center justify-between flex-wrap gap-2">
        <div className="flex items-center gap-2 text-sm font-bold">
          <DollarSign size={16} className="text-primary" /> دفعات شركة التأمين
          {linkedInvoice && (
            <Badge
              className={`text-[10px] ${
                linkedInvoice.status === "paid"
                  ? "bg-green-700 text-white"
                  : linkedInvoice.status === "partial"
                  ? "bg-amber-500 text-white"
                  : "bg-blue-500 text-white"
              }`}
            >
              فاتورة #{linkedInvoice.invoice_number} —{" "}
              {linkedInvoice.status === "paid"
                ? "مدفوعة بالكامل"
                : linkedInvoice.status === "partial"
                ? `مدفوعة جزئياً (متبقي ${Math.max(0, Number(linkedInvoice.total) - Number(linkedInvoice.paid_amount) - Number((linkedInvoice as any).settlement_discount_amount || 0)).toFixed(3)})`
                : "مُصدرة"}
            </Badge>
          )}
        </div>
        <Can module="Insurance Payments" action="Record payment">
          <Button
            size="sm"
            onClick={() => setShowDialog(true)}
            disabled={(status !== "approved" && status !== "paid") || remaining <= 0}
            className="gap-1.5"
          >
            <Plus size={14} /> تسجيل دفعة
          </Button>
        </Can>

      </div>

      {status !== "approved" && status !== "paid" && (
        <div className="p-3 bg-warning/10 border border-warning/30 rounded-lg flex items-center gap-2 text-warning text-sm">
          <AlertCircle size={16} /> يجب الموافقة على المطالبة أولاً قبل تسجيل دفعات.
        </div>
      )}

      <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-sm">
        <div className="p-3 bg-secondary/40 rounded-lg" data-amount="true">
          <div className="text-xs text-muted-foreground mb-1">المعتمد (صافي)</div>
          <div className="font-bold">{approvedNet.toLocaleString()} ر.ع</div>
        </div>
        <div className="p-3 bg-secondary/40 rounded-lg" data-amount="true">
          <div className="text-xs text-muted-foreground mb-1">
            ضريبة {(vatRate * 100).toFixed(0)}%
          </div>
          <div className="font-bold">{vatAmount.toLocaleString()} ر.ع</div>
        </div>
        <div className="p-3 bg-success/10 rounded-lg" data-amount="true">
          <div className="text-xs text-muted-foreground mb-1">المدفوع</div>
          <div className="font-bold text-success">{totalPaid.toLocaleString()} ر.ع</div>
        </div>
        <div className={`p-3 rounded-lg ${remaining > 0 ? "bg-warning/10" : "bg-success/10"}`} data-amount="true">
          <div className="text-xs text-muted-foreground mb-1">
            المتبقي (شامل الضريبة)
          </div>
          <div className={`font-bold ${remaining > 0 ? "text-warning" : "text-success"}`}>
            {remaining.toLocaleString()} ر.ع
          </div>
        </div>
      </div>

      <div role="region" aria-label={i18n.language.startsWith("en") ? "Insurance payments" : "مدفوعات التأمين"} tabIndex={0} className="max-w-full overflow-x-auto rounded-lg border border-border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
        <table className="w-full min-w-[720px] text-sm">
          <thead>
            <tr className="bg-secondary/30 border-b border-border">
              <th className="text-right py-2 px-3 text-xs text-muted-foreground">رقم</th>
              <th className="text-right py-2 px-3 text-xs text-muted-foreground">التاريخ</th>
              <th className="text-right py-2 px-3 text-xs text-muted-foreground">الطريقة / مصدر الخصم</th>
              <th className="text-right py-2 px-3 text-xs text-muted-foreground">المرجع</th>
              <th className="text-right py-2 px-3 text-xs text-muted-foreground">المبلغ</th>
              <th className="text-right py-2 px-3 text-xs text-muted-foreground">المتبقي بعدها</th>
              <th className="text-right py-2 px-3 text-xs text-muted-foreground">الحالة</th>
              <th className="text-right py-2 px-3 text-xs text-muted-foreground"></th>
            </tr>
          </thead>
          <tbody>
            {!payments?.length ? (
              <tr><td colSpan={8} className="py-6 text-center text-muted-foreground text-sm">لا توجد دفعات بعد</td></tr>
            ) : (() => {
              // ترتيب من الأقدم للأحدث لحساب الرصيد المتراكم
              const sorted = [...payments].sort((a, b) => new Date(a.payment_date).getTime() - new Date(b.payment_date).getTime());
              let running = baseAmount;
              const rowsWithBalance = sorted.map((p) => {
                if (p.status === "cleared") running -= Number(p.amount) + Number(p.settlement_discount_amount || 0);
                return { p, balanceAfter: running };
              });
              // اعرض من الأحدث للأقدم
              return rowsWithBalance.reverse().map(({ p, balanceAfter }) => (
                <tr key={p.id} className="border-b border-border/50 hover:bg-secondary/10">
                  <td className="py-2 px-3 font-mono text-xs text-primary">{p.payment_number}</td>
                  <td className="py-2 px-3">{formatDateLatin(p.payment_date)}</td>
                  <td className="py-2 px-3">
                    <div className="flex items-center gap-1.5">
                      {p.payment_method === "offset" && <ArrowLeftRight size={12} className="text-warning" />}
                      <span>{PAYMENT_METHOD_LABELS[p.payment_method]}</span>
                    </div>
                    {p.payment_method === "offset" && p.notes && (
                      <div className="text-[11px] text-warning mt-1 leading-snug">↳ {p.notes}</div>
                    )}
                  </td>
                  <td className="py-2 px-3 text-xs text-muted-foreground">
                    {p.reference_number ?? "-"}
                    {p.bank_name && <div>{p.bank_name}</div>}
                  </td>
                  <td className="py-2 px-3 font-semibold text-success">
                    {Number(p.amount).toLocaleString()} ر.ع
                    {Number(p.settlement_discount_amount || 0) > 0 && (
                      <div className="text-[11px] font-normal text-amber-700">خصم تسوية: {Number(p.settlement_discount_amount).toFixed(3)} ر.ع</div>
                    )}
                  </td>
                  <td className={`py-2 px-3 font-semibold ${balanceAfter > 0 ? "text-warning" : "text-success"}`}>
                    {balanceAfter.toLocaleString()} ر.ع
                  </td>
                  <td className="py-2 px-3">
                    <span className={`text-xs px-2 py-0.5 rounded-full ${
                      p.status === "cleared" ? "bg-success/15 text-success" :
                      p.status === "bounced" ? "bg-destructive/15 text-destructive" :
                      "bg-warning/15 text-warning"
                    }`}>{PAYMENT_STATUS_LABELS[p.status]}</span>
                  </td>
                  <td className="py-2 px-3">
                    {p.payment_method === "cheque" && p.status === "pending" && (
                      <Button
                        variant="outline" size="sm" className="me-1 min-h-11 gap-1 text-success"
                        onClick={() => setChequeToClear(p)}
                      >
                        <CheckCircle2 size={13} /> تحصيل
                      </Button>
                    )}
                    {canEditPayments && (
                      <Button
                        variant="outline" size="sm" className="me-1 min-h-11 gap-1"
                        onClick={() => setPaymentToEdit(p)}
                      >
                        <Pencil size={13} /> تعديل
                      </Button>
                    )}
                    <Button
                      variant="ghost" size="icon" className="h-11 w-11 text-destructive" aria-label={i18n.language.startsWith("en") ? "Delete payment" : "حذف الدفعة"}
                      onClick={() => { if (confirm("حذف هذه الدفعة؟")) del.mutate(p.id); }}
                    >
                      <Trash2 size={14} />
                    </Button>
                  </td>
                </tr>
              ));
            })()}
          </tbody>
        </table>
      </div>

      <ClaimPaymentDialog
        open={showDialog}
        onOpenChange={setShowDialog}
        claimId={claimId}
        insuranceCompanyId={insuranceCompanyId}
        remainingAmount={remaining}
      />
      <ChequeClearanceDialog
        open={!!chequeToClear}
        onOpenChange={(open) => !open && setChequeToClear(null)}
        payment={chequeToClear}
      />
      <EditClaimPaymentDialog
        open={!!paymentToEdit}
        onOpenChange={(open) => !open && setPaymentToEdit(null)}
        payment={paymentToEdit}
      />
    </Card>
  );
}
