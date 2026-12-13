import { useState, useRef, useEffect, type ElementType } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { useWorkflowRequirements } from "@/hooks/useWorkflowRequirements";
import { Printer, FileSignature, Trash2, Eraser, FileCheck2, Save, Loader2, CheckCircle2, LockKeyhole } from "lucide-react";
import { ResponsiveDialog, ResponsiveDialogHeader, ResponsiveDialogTitle, ResponsiveDialogFooter } from "@/components/ui/responsive-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import PdfPreviewDialog from "@/components/PdfPreviewDialog";
import { getVehicleDeliveryReceiptHtml } from "@/lib/pdfGenerator";
import {
  buildDeliveryReceiptData,
  DEFAULT_HANDOVER_DECLARATION_AR,
  DEFAULT_HANDOVER_DECLARATION_EN,
  finalizeVehicleDeliveryReceipt,
  getDefaultDeliveryWarrantyNotes,
  getDeliveredDateInputValue,
  getDeliveredTimeInputValue,
  combineDeliveryDateTime,
  linkLegacyVehicleDeliveryReceiptDraft,
  listVehicleHandoverHistory,
  loadVehicleDeliveryReceiptDraft,
  saveVehicleDeliveryReceiptDraft,
  type VehicleDeliveryReceiptDraft,
  type VehicleHandoverRecipientType,
  type VehicleHandoverSignatureMethod,
} from "@/lib/vehicleDeliveryReceipt";
import { syncWorkOrderInvoiceFromExpenses, isInsuranceWorkOrder } from "@/lib/workOrderInvoiceSync";
import { salesStore } from "@/lib/salesStore";
import { supabase } from "@/integrations/supabase/client";
import { ShieldCheck } from "lucide-react";
import type { WorkOrder } from "@/lib/workOrdersStore";
import { cn } from "@/lib/utils";
import { isAdminOrManager } from "@/lib/permissions";
import { toast } from "sonner";
import "@/lib/i18n/vehicleVisitWorkspace";
import VehicleIntakeReceiptForOrder from "@/components/vehicle-entry/VehicleIntakeReceiptForOrder";
import { resolveImageReferences } from "@/lib/vehicleMediaUrls";

interface Props {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  order: WorkOrder;
  deliveryDraft?: VehicleDeliveryReceiptDraft;
  onFinalized?: (record: VehicleDeliveryReceiptDraft) => void;
  presentation?: "dialog" | "page";
  supervisor?: boolean;
}

export default function VehicleDeliveryReceiptDialog({ open, onOpenChange, order, deliveryDraft, onFinalized, presentation = "dialog", supervisor = false }: Props) {
  const { requirementsEnabled } = useWorkflowRequirements();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { t, i18n } = useTranslation();
  const [date, setDate] = useState(() => getDeliveredDateInputValue(deliveryDraft?.deliveredAt || deliveryDraft?.date));
  const [deliveryTime, setDeliveryTime] = useState(() => getDeliveredTimeInputValue(deliveryDraft?.deliveredAt || deliveryDraft?.date));
  const [recordId, setRecordId] = useState<string | null>(deliveryDraft?.recordId || null);
  const [receiptNumber, setReceiptNumber] = useState<string | null>(deliveryDraft?.receiptNumber || null);
  const [recordStatus, setRecordStatus] = useState(deliveryDraft?.status || "draft");
  const [custodyReceiptId, setCustodyReceiptId] = useState<string | null>(deliveryDraft?.custodyReceiptId || null);
  const [legacyReceiptReason, setLegacyReceiptReason] = useState(deliveryDraft?.legacyReceiptReason || "");
  const [workflowRequirementOverrideId, setWorkflowRequirementOverrideId] = useState(deliveryDraft?.workflowRequirementOverrideId || null);
  const [cancellationReason, setCancellationReason] = useState(deliveryDraft?.cancellationReason || "");
  const [receiverType, setReceiverType] = useState<VehicleHandoverRecipientType>(deliveryDraft?.receiverType || "customer");
  const [receiverName, setReceiverName] = useState(deliveryDraft?.receiverName || "");
  const [receiverPhone, setReceiverPhone] = useState(deliveryDraft?.receiverPhone || order.phone || "");
  const [receiverIdNumber, setReceiverIdNumber] = useState(deliveryDraft?.receiverIdNumber || "");
  const [receiverRelationship, setReceiverRelationship] = useState(deliveryDraft?.receiverRelationship || "");
  const [customerIdNumber, setCustomerIdNumber] = useState(deliveryDraft?.customerIdNumber || "");
  const [mileageOut, setMileageOut] = useState(deliveryDraft?.mileageOut || "");
  const [vehicleCondition, setVehicleCondition] = useState(deliveryDraft?.vehicleCondition || "");
  const [workshopRepresentative, setWorkshopRepresentative] = useState(deliveryDraft?.workshopRepresentative || "");
  const [workSummary, setWorkSummary] = useState(deliveryDraft?.workSummary || "");
  const [partsReplaced, setPartsReplaced] = useState(deliveryDraft?.partsReplaced || "");
  const [warrantyNotes, setWarrantyNotes] = useState(deliveryDraft?.warrantyNotes || getDefaultDeliveryWarrantyNotes());
  const [satisfactionNotes, setSatisfactionNotes] = useState(deliveryDraft?.satisfactionNotes || "");
  const [declarationAr, setDeclarationAr] = useState(deliveryDraft?.declarationAr || DEFAULT_HANDOVER_DECLARATION_AR);
  const [declarationEn, setDeclarationEn] = useState(deliveryDraft?.declarationEn || DEFAULT_HANDOVER_DECLARATION_EN);
  const [deliveryPhotoUrls, setDeliveryPhotoUrls] = useState<string[]>(deliveryDraft?.deliveryPhotoUrls || []);
  const [idPhoto, setIdPhoto] = useState<string | null>(deliveryDraft?.idPhotoDataUrl || null);
  const [idPhotoDisplay, setIdPhotoDisplay] = useState("");
  const [signature, setSignature] = useState<string | null>(deliveryDraft?.signatureDataUrl || null);
  const [signatureMethod, setSignatureMethod] = useState<VehicleHandoverSignatureMethod>(deliveryDraft?.signatureMethod || "electronic");
  const [paperSignatureConfirmed, setPaperSignatureConfirmed] = useState(deliveryDraft?.paperSignatureConfirmed === true);

  const [pdfOpen, setPdfOpen] = useState(false);
  const [pdfDocument, setPdfDocument] = useState<{ html: string; title: string; fileName: string } | null>(null);
  const [loadingDraft, setLoadingDraft] = useState(true);
  const [draftLoadError,setDraftLoadError]=useState<string|null>(null);
  const [draftReadAttempt,setDraftReadAttempt]=useState(0);
  const [savingDraft, setSavingDraft] = useState(false);
  const [linkingDraft, setLinkingDraft] = useState(false);
  const linkingRequest = useRef(false);
  const [finalizing, setFinalizing] = useState(false);
  const [history, setHistory] = useState<VehicleDeliveryReceiptDraft[]>([]);
  const [selectedRecord, setSelectedRecord] = useState<VehicleDeliveryReceiptDraft | null>(null);
  const requiresVisitLink = selectedRecord?.requiresVisitLink === true;
  const isReadOnly = recordStatus !== "draft" || requiresVisitLink || linkingDraft;
  const canLinkDraft = isAdminOrManager();
  const en = (i18n.resolvedLanguage || i18n.language).startsWith("en");
  const workOrderId = order.cloudId || order.id;
  const frozen = recordStatus !== "draft" ? selectedRecord?.documentSnapshot : undefined;

  function applyDraft(draft?: VehicleDeliveryReceiptDraft | null) {
    setSelectedRecord(draft || null);
    setCustodyReceiptId(draft?.custodyReceiptId || null);
    setLegacyReceiptReason(draft?.legacyReceiptReason || "");
    setWorkflowRequirementOverrideId(draft?.workflowRequirementOverrideId || null);
    setRecordId(draft?.recordId || null);
    setReceiptNumber(draft?.receiptNumber || null);
    setRecordStatus(draft?.status || "draft");
    setCancellationReason(draft?.cancellationReason || "");
    setDate(getDeliveredDateInputValue(draft?.deliveredAt || draft?.date));
    setDeliveryTime(getDeliveredTimeInputValue(draft?.deliveredAt || draft?.date));
    setReceiverType(draft?.receiverType || "customer");
    setReceiverName(draft?.receiverName || "");
    setReceiverPhone(draft?.receiverPhone ?? (draft?.status && draft.status !== "draft" ? "" : order.phone || ""));
    setReceiverIdNumber(draft?.receiverIdNumber || "");
    setReceiverRelationship(draft?.receiverRelationship || "");
    setCustomerIdNumber(draft?.customerIdNumber || "");
    setMileageOut(draft?.mileageOut || "");
    setVehicleCondition(draft?.vehicleCondition || "");
    setWorkshopRepresentative(draft?.workshopRepresentative || "");
    setWorkSummary(draft?.workSummary || "");
    setPartsReplaced(draft?.partsReplaced || "");
    setWarrantyNotes(draft?.warrantyNotes || getDefaultDeliveryWarrantyNotes());
    setSatisfactionNotes(draft?.satisfactionNotes || "");
    setDeclarationAr(draft?.declarationAr || DEFAULT_HANDOVER_DECLARATION_AR);
    setDeclarationEn(draft?.declarationEn || DEFAULT_HANDOVER_DECLARATION_EN);
    setDeliveryPhotoUrls(draft?.deliveryPhotoUrls || []);
    setIdPhoto(draft?.idPhotoDataUrl || null);
    setSignature(draft?.signatureDataUrl || null);
    setSignatureMethod(draft?.signatureMethod || "electronic");
    setPaperSignatureConfirmed(draft?.paperSignatureConfirmed === true);
  }

  useEffect(() => {
    if (!open) return;
    let active = true;
    setLoadingDraft(true);
    setDraftLoadError(null);
    void Promise.all([
      loadVehicleDeliveryReceiptDraft({ id: workOrderId, orderNumber: order.displayNumber }),
      listVehicleHandoverHistory({ id: workOrderId, orderNumber: order.displayNumber }),
    ])
      .then(([saved, savedHistory]) => {
        if (!active) return;
        setHistory(savedHistory);
        applyDraft(saved ? { ...deliveryDraft, ...saved } : deliveryDraft);
      })
      .catch((error: any) => {
        if (!active) return;
        applyDraft(deliveryDraft);
        setDraftLoadError(error?.message || "تعذر تحميل بيانات إقرار التسليم المحفوظة");
        toast.error(error?.message || "تعذر تحميل بيانات إقرار التسليم المحفوظة");
      })
      .finally(() => {
        if (active) setLoadingDraft(false);
      });
    return () => { active = false; };
  }, [open, workOrderId, order.displayNumber,draftReadAttempt]); // eslint-disable-line react-hooks/exhaustive-deps

  // Pre-fill parts replaced from work order parts
  useEffect(() => {
    if (open && !partsReplaced && (order.partsNeeded || []).length) {
      const lines = (order.partsNeeded || [])
        .filter((p) => p.fulfilled !== false)
        .map((p) => `• ${p.name}${p.quantity > 1 ? ` ×${p.quantity}` : ""}`)
        .join("\n");
      if (lines) setPartsReplaced(lines);
    }
    if (open && !workSummary && order.diagnosis) {
      setWorkSummary(order.diagnosis);
    }
    if (open && !mileageOut && order.mileage) setMileageOut(order.mileage);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const orderDisplay = order.displayNumber || order.id;
  // ====== Signature pad ======
  const sigCanvas = useRef<HTMLCanvasElement | null>(null);
  const drawing = useRef(false);
  function startDraw(e: React.PointerEvent) {
    const canvas = sigCanvas.current!;
    canvas.setPointerCapture(e.pointerId);
    const rect = canvas.getBoundingClientRect();
    const ctx = canvas.getContext("2d")!;
    ctx.strokeStyle = "#0f172a";
    ctx.lineWidth = 2;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(e.clientX - rect.left, e.clientY - rect.top);
    drawing.current = true;
  }
  function moveDraw(e: React.PointerEvent) {
    if (!drawing.current) return;
    const canvas = sigCanvas.current!;
    const rect = canvas.getBoundingClientRect();
    const ctx = canvas.getContext("2d")!;
    ctx.lineTo(e.clientX - rect.left, e.clientY - rect.top);
    ctx.stroke();
  }
  function endDraw() {
    if (!drawing.current) return;
    drawing.current = false;
    const canvas = sigCanvas.current!;
    setSignature(canvas.toDataURL("image/png"));
  }
  function clearSig() {
    drawing.current = false;
    setSignature(null);
    const canvas = sigCanvas.current;
    if (!canvas) return;
    canvas.getContext("2d")?.clearRect(0, 0, canvas.width, canvas.height);
  }

  function invalidateSignature() {
    if (signature) clearSig();
    if (paperSignatureConfirmed) setPaperSignatureConfirmed(false);
  }

  function updateSignedField(setter: (value: string) => void, value: string) {
    invalidateSignature();
    setter(value);
  }

  useEffect(() => {
    if (!open || loadingDraft || !signature || !sigCanvas.current) return;
    const canvas = sigCanvas.current;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const image = new Image();
    image.onload = () => {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    };
    image.src = signature;
    return () => { image.onload = null; };
  }, [open, recordId, signature, loadingDraft]);

  useEffect(() => {
    let active = true;
    setIdPhotoDisplay("");
    if (open && idPhoto) {
      void resolveImageReferences([idPhoto], "insurance-docs").then(([url]) => {
        if (active) setIdPhotoDisplay(url || "");
      }).catch(() => {
        if (active) setIdPhotoDisplay("");
      });
    }
    return () => { active = false; };
  }, [open, idPhoto]);

  async function handleIdPhoto(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    const { fileToWebpDataUrl } = await import("@/lib/imageToWebp");
    const dataUrl = await fileToWebpDataUrl(file);
    invalidateSignature();
    setIdPhoto(dataUrl);
  }

  function currentDraft(): VehicleDeliveryReceiptDraft {
    return {
      custodyReceiptId,
      legacyReceiptReason,
      workflowRequirementOverrideId,
      recordId,
      visitId: selectedRecord?.visitId,
      reviewReturnId: selectedRecord?.reviewReturnId,
      receiptNumber,
      status: recordStatus,
      date,
      deliveredAt: combineDeliveryDateTime(date, deliveryTime),
      receiverType,
      customerIdNumber,
      receiverName,
      receiverPhone,
      receiverIdNumber,
      receiverRelationship,
      mileageOut,
      vehicleCondition,
      workshopRepresentative,
      workSummary,
      partsReplaced,
      warrantyNotes,
      satisfactionNotes,
      declarationAr,
      declarationEn,
      deliveryPhotoUrls,
      signatureDataUrl: signature,
      signatureMethod,
      paperSignatureConfirmed,
      idPhotoDataUrl: idPhoto,
    };
  }

  async function handleLinkDraft() {
    if (!canLinkDraft || !requiresVisitLink || !selectedRecord || linkingRequest.current) return;
    linkingRequest.current = true;
    setLinkingDraft(true);
    try {
      const linked = await linkLegacyVehicleDeliveryReceiptDraft(
        { id: workOrderId, orderNumber: order.displayNumber }, selectedRecord,
      );
      applyDraft(linked);
      toast.success(en ? "Draft linked. Review the delivery details before completing the handover." : "تم ربط المسودة. راجع بيانات التسليم قبل اعتماد المحضر.");
    } catch (error: unknown) {
      toast.error(error instanceof Error ? error.message : (en ? "Could not link the saved draft." : "تعذّر ربط المسودة المحفوظة."));
    } finally {
      linkingRequest.current = false;
      setLinkingDraft(false);
    }
  }

  async function handleSave(showSuccess = true): Promise<VehicleDeliveryReceiptDraft | null> {
    if (loadingDraft || draftLoadError || savingDraft || finalizing || requiresVisitLink || linkingDraft) return null;
    if (isReadOnly) {
      if (showSuccess) toast.info("المستند نهائي ومحفوظ للقراءة فقط");
      return selectedRecord;
    }
    setSavingDraft(true);
    try {
      const saved = await saveVehicleDeliveryReceiptDraft(
        { id: workOrderId, orderNumber: order.displayNumber },
        currentDraft(),
      );
      applyDraft(saved);
      if (showSuccess) toast.success("تم حفظ مسودة خروج وتسليم المركبة");
      return saved;
    } catch (error: any) {
      toast.error(error?.message || "فشل حفظ بيانات إقرار استلام السيارة");
      return null;
    } finally {
      setSavingDraft(false);
    }
  }

  async function handleFinalize() {
    if (loadingDraft || draftLoadError || savingDraft || finalizing || isReadOnly) return;
    if (requirementsEnabled && !receiverName.trim()) {
      toast.error("اسم المستلم مطلوب قبل اعتماد التسليم");
      return;
    }
    if (requirementsEnabled && signatureMethod === "electronic" && !signature) {
      toast.error(t("vehicleDelivery.electronicSignatureRequired"));
      return;
    }
    if (requirementsEnabled && signatureMethod === "paper" && (!paperSignatureConfirmed || !receiverIdNumber.trim() || !workshopRepresentative.trim())) {
      toast.error(t("vehicleDelivery.paperConfirmationRequired"));
      return;
    }
    setFinalizing(true);
    try {
      const finalized = await finalizeVehicleDeliveryReceipt(
        { id: workOrderId, orderNumber: order.displayNumber },
        currentDraft(),
      );
      applyDraft(finalized);
      void qc.invalidateQueries({ queryKey: ["vehicle-intake-receipts"] });
      void qc.invalidateQueries({ queryKey: ["intake-receipt-history"] });
      toast.success(`تم اعتماد خروج وتسليم المركبة${finalized.receiptNumber ? ` — ${finalized.receiptNumber}` : ""}`);
      onFinalized?.(finalized);
    } catch (error: any) {
      toast.error(error?.message || "تعذر اعتماد خروج وتسليم المركبة");
    } finally {
      setFinalizing(false);
    }
  }

  async function handlePreview() {
    const saved = requiresVisitLink ? selectedRecord : await handleSave(false);
    if (!saved) return;
    const language = (i18n.resolvedLanguage || i18n.language).startsWith("en") ? "en" : "ar";
    const data = buildDeliveryReceiptData(order, saved);
    try {
      const photoRefs = data.deliveryPhotoUrls || [];
      const refs = data.idPhotoDataUrl ? [...photoRefs, data.idPhotoDataUrl] : photoRefs;
      const urls = await resolveImageReferences(refs, "insurance-docs");
      if (urls.some((url) => !url)) {
        toast.warning(language === "en" ? "Some attached files could not be displayed." : "تعذر عرض بعض المرفقات.");
      }
      const html = getVehicleDeliveryReceiptHtml({
        ...data,
        deliveryPhotoUrls: urls.slice(0, photoRefs.length).filter(Boolean),
        idPhotoDataUrl: data.idPhotoDataUrl ? urls.at(-1) || undefined : undefined,
      }, language);
      setPdfDocument({
        html,
        title: `${language === "en" ? "Vehicle handover" : "خروج وتسليم المركبة"} ${data.plateNumber}`,
        fileName: `vehicle-handover-${saved.receiptNumber || data.workOrderNumber || "draft"}-${data.date}`,
      });
      setPdfOpen(true);
    } catch {
      toast.error(language === "en" ? "The handover preview could not load the attachments." : "تعذر تحميل المرفقات في معاينة محضر التسليم.");
    }
  }

  /**
   * إصدار الفاتورة الضريبية مباشرة من صفحة التسليم.
   * - يجمّع قطع غيار سندات الصرف للأمر + يُنشئ/يحدّث فاتورة مبيعات
   * - يربط الفاتورة تلقائياً بـ (العميل، اللوحة، الـVIN، شركة التأمين عبر notes)
   * - يُرحّل القيد المحاسبي فوراً
   */
  async function handleIssueInvoice() {
    try {
      const result = syncWorkOrderInvoiceFromExpenses(order);
      if (!result.invoice) {
        toast.error("لا توجد قطع غيار بسعر بيع لإصدار فاتورة. أضف بنوداً يدوياً من شاشة الفاتورة.");
        return;
      }
      let inv = result.invoice;
      // ربط شركة التأمين في الملاحظات (إن وُجدت)
      if (order.insurance && order.insurance !== "-") {
        const tag = `#INS:${order.insurance}`;
        if (!(inv.notes || "").includes(tag)) {
          inv.notes = `${inv.notes || ""} ${tag}`.trim();
        }
      }
      inv = await salesStore.issueInvoice(inv);
      toast.success(
        result.created
          ? `تم إصدار الفاتورة الضريبية ${inv.number} (${result.partsCount} بند)`
          : `تم تحديث الفاتورة ${inv.number} (${result.partsCount} بند)`
      );
      onOpenChange(false);
      navigate(`/sales/invoices/${inv.id}`);
    } catch (err: any) {
      toast.error(err?.message || "فشل إصدار الفاتورة");
    }
  }

  const standalone = presentation === "page";
  const HeaderComponent: ElementType = standalone ? "div" : ResponsiveDialogHeader;
  const TitleComponent: ElementType = standalone ? "h1" : ResponsiveDialogTitle;
  const FooterComponent: ElementType = standalone ? "div" : ResponsiveDialogFooter;

  const receiptContent = (
    <>
          <HeaderComponent className={standalone ? "border-b border-border px-5 py-4" : undefined}>
            <TitleComponent className={cn("flex flex-wrap items-center gap-2", standalone && "text-xl font-semibold")}>
              <FileSignature size={18} className="shrink-0 text-success" />
              {en ? "Vehicle Exit & Handover Form" : "نموذج خروج وتسليم المركبة"}
              {recordStatus === "finalized" && <Badge className="gap-1 bg-emerald-600"><LockKeyhole size={11} /> {en ? "Finalized" : "نهائي"}</Badge>}
              {recordStatus === "cancelled" && <Badge variant="destructive" className="gap-1"><LockKeyhole size={11} /> {en ? "Cancelled and saved" : "ملغي ومحفوظ"}</Badge>}
            </TitleComponent>
            {receiptNumber && (
              <p className="mt-2 flex flex-wrap items-baseline gap-x-2 gap-y-1 text-sm text-muted-foreground">
                <span>{en ? "Delivery number" : "رقم التسليم"}</span>
                <bdi dir="ltr" className="break-all font-mono text-base font-bold text-foreground">{receiptNumber}</bdi>
              </p>
            )}
          </HeaderComponent>

          <div className={cn("space-y-4 py-2 pr-1", standalone ? "px-5 py-5" : "max-h-[70vh] overflow-y-auto")}>
            {requiresVisitLink && (
              <div role="status" className="space-y-2 rounded-lg border border-warning/40 bg-warning/5 p-3 text-sm">
                <p>{en
                  ? "A saved handover draft matches this work order. A manager can link it to the current visit while preserving its details and signature."
                  : "توجد مسودة محضر تسليم محفوظة لهذا الأمر. يمكن للمدير ربطها بالزيارة الحالية مع حفظ بياناتها وتوقيعها."}</p>
                {canLinkDraft && (
                  <Button type="button" variant="outline" disabled={linkingDraft} onClick={() => void handleLinkDraft()}>
                    {linkingDraft ? (en ? "Linking…" : "جارٍ الربط…") : (en ? "Link draft to visit" : "ربط المسودة بالزيارة")}
                  </Button>
                )}
              </div>
            )}
            {(!requirementsEnabled || workflowRequirementOverrideId) && <p role="status" className="rounded border border-warning/40 p-3 text-sm">{i18n.language.startsWith("en") ? "Documented workflow exception. Unrecorded fields and signatures stay blank; a selected receipt must still be valid for this visit." : "استثناء سير عمل موثق. تبقى الحقول والتواقيع غير المسجلة فارغة؛ وأي وصل تختاره يجب أن يكون صالحًا لنفس الزيارة."}</p>}
            {!loadingDraft && !draftLoadError && <VehicleIntakeReceiptForOrder orderId={workOrderId} orderNumber={order.displayNumber} recordVisitId={isReadOnly ? selectedRecord?.visitId : undefined} receiptId={custodyReceiptId} legacyReason={legacyReceiptReason} workflowRequirementOverrideId={workflowRequirementOverrideId} readOnly={isReadOnly} onChange={(id, reason) => { invalidateSignature(); setCustodyReceiptId(id); setLegacyReceiptReason(reason); }} />}
            {loadingDraft && (
              <div className="flex items-center justify-center gap-2 rounded-md border border-border bg-muted/40 p-2 text-xs text-muted-foreground">
                <Loader2 size={14} className="animate-spin" /> تحميل بيانات الإقرار المحفوظة…
              </div>
            )}
            {history.length > 0 && (
              <div className="rounded-lg border border-border bg-muted/20 p-3">
                <div className="mb-2 flex items-center justify-between gap-2">
                  <div className="text-xs font-semibold">سجل مستندات الخروج السابقة</div>
                  {recordStatus === "cancelled" && (
                    <Button type="button" size="sm" variant="outline" onClick={() => applyDraft(deliveryDraft)}>
                      إنشاء مسودة تسليم جديدة
                    </Button>
                  )}
                </div>
                <div className="flex flex-wrap gap-2">
                  {history.map((item) => (
                    <Button key={item.recordId || item.receiptNumber} type="button" size="sm" variant={item.recordId === recordId ? "default" : "outline"} onClick={() => applyDraft(item)}>
                      {item.receiptNumber || "مستند سابق"} · {item.status === "cancelled" ? "ملغي" : "نهائي"}
                      {item.reviewReturnId && (i18n.language.startsWith("en") ? " · Review visit" : " · زيارة مراجعة")}
                    </Button>
                  ))}
                </div>
                {recordStatus === "cancelled" && cancellationReason && <p className="mt-2 text-xs text-destructive">سبب الإلغاء: {cancellationReason}</p>}
              </div>
            )}
            {/* Header summary */}
            <div className="bg-success/5 border border-success/30 rounded-lg p-3 text-xs space-y-1">
              <div><strong>أمر العمل:</strong> {frozen ? frozen.workOrderNumber || "—" : orderDisplay}</div>
              <div><strong>العميل:</strong> {frozen ? frozen.customerName || "—" : order.customer} — {frozen ? frozen.customerPhone : order.phone}</div>
              <div><strong>المركبة:</strong> {frozen ? frozen.vehicleType : order.vehicleType} {frozen ? frozen.model : order.model} {frozen ? frozen.year : order.year} · {frozen ? frozen.plateNumber || "—" : order.plate}</div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div>
                <Label className="text-xs">تاريخ التسليم</Label>
                <Input disabled={isReadOnly} type="date" value={date} onChange={(e) => updateSignedField(setDate, e.target.value)} />
              </div>
              <div className="space-y-1">
                <Label htmlFor="vehicle-handover-delivery-time" className="text-xs">{t("vehicleHandoverLinks.deliveryTime")}</Label>
                <Input id="vehicle-handover-delivery-time" disabled={isReadOnly} type="time" step="1" value={deliveryTime} onChange={(e) => updateSignedField(setDeliveryTime, e.target.value)} />
              </div>
              <div>
                <Label className="text-xs">قراءة العداد عند الخروج</Label>
                <Input disabled={isReadOnly} value={mileageOut} onChange={(e) => updateSignedField(setMileageOut, e.target.value)} placeholder="مثال: 45,500 كم" />
              </div>
              <div>
                <Label className="text-xs">صفة المستلم</Label>
                <Select disabled={isReadOnly} value={receiverType} onValueChange={(value) => {
                  invalidateSignature();
                  const next = value as VehicleHandoverRecipientType;
                  setReceiverType(next);
                  if (next === "customer" || next === "owner") {
                    setReceiverName(order.customer || "");
                    setReceiverPhone(order.phone || "");
                    setReceiverRelationship(next === "owner" ? "المالك" : "العميل");
                  }
                }}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="customer">العميل</SelectItem>
                    <SelectItem value="owner">مالك المركبة</SelectItem>
                    <SelectItem value="representative">مندوب عن العميل</SelectItem>
                    <SelectItem value="driver">سائق</SelectItem>
                    <SelectItem value="tow_truck">سائق رافعة</SelectItem>
                    <SelectItem value="insurance_representative">مندوب شركة التأمين</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label className="text-xs">اسم المستلم *</Label>
                <Input disabled={isReadOnly} value={receiverName} onChange={(e) => updateSignedField(setReceiverName, e.target.value)} placeholder={order.customer} />
              </div>
              <div>
                <Label className="text-xs">رقم هاتف المستلم</Label>
                <Input disabled={isReadOnly} dir="ltr" value={receiverPhone} onChange={(e) => updateSignedField(setReceiverPhone, e.target.value)} />
              </div>
              <div>
                <Label className="text-xs">رقم هوية المستلم</Label>
                <Input disabled={isReadOnly} value={receiverIdNumber} onChange={(e) => updateSignedField(setReceiverIdNumber, e.target.value)} />
              </div>
              <div>
                <Label className="text-xs">العلاقة أو الصفة</Label>
                <Input disabled={isReadOnly} value={receiverRelationship} onChange={(e) => updateSignedField(setReceiverRelationship, e.target.value)} />
              </div>
              <div>
                <Label className="text-xs">موظف الورشة المسؤول عن الخروج</Label>
                <Input disabled={isReadOnly} value={workshopRepresentative} onChange={(e) => updateSignedField(setWorkshopRepresentative, e.target.value)} />
              </div>
              <div className="md:col-span-2">
                <Label className="text-xs">حالة المركبة عند الخروج</Label>
                <Input disabled={isReadOnly} value={vehicleCondition} onChange={(e) => updateSignedField(setVehicleCondition, e.target.value)} />
              </div>
            </div>

            <div>
              <Label className="text-xs">ملخص الأعمال المنفذة</Label>
              <Textarea disabled={isReadOnly} rows={3} value={workSummary} onChange={(e) => updateSignedField(setWorkSummary, e.target.value)} />
            </div>
            <div>
              <Label className="text-xs">القطع المستبدلة</Label>
              <Textarea disabled={isReadOnly} rows={3} value={partsReplaced} onChange={(e) => updateSignedField(setPartsReplaced, e.target.value)} />
            </div>
            <div>
              <Label className="text-xs">شروط الضمان والملاحظات</Label>
              <Textarea disabled={isReadOnly} rows={2} value={warrantyNotes} onChange={(e) => updateSignedField(setWarrantyNotes, e.target.value)} />
            </div>
            <div>
              <Label className="text-xs">ملاحظات العميل عن الرضا (اختياري)</Label>
              <Textarea disabled={isReadOnly} rows={2} value={satisfactionNotes} onChange={(e) => updateSignedField(setSatisfactionNotes, e.target.value)} />
            </div>

            <div className="grid gap-3 rounded-lg border border-border p-3">
              <div><Label className="text-xs">نص الإقرار بالعربية</Label><Textarea disabled={isReadOnly} rows={3} value={declarationAr} onChange={(e) => updateSignedField(setDeclarationAr, e.target.value)} /></div>
              <div><Label className="text-xs">Declaration in English</Label><Textarea disabled={isReadOnly} dir="ltr" rows={3} value={declarationEn} onChange={(e) => updateSignedField(setDeclarationEn, e.target.value)} /></div>
            </div>

            <div>
              <Label className="text-xs">صورة هوية المستلم (اختياري)</Label>
              <Input disabled={isReadOnly} type="file" accept="image/*" capture="environment" onChange={handleIdPhoto} />
              {idPhoto && (
                <div className="mt-2 relative inline-block">
                  {idPhotoDisplay ? <img src={idPhotoDisplay} alt="id" className="max-h-32 rounded border border-border" />
                    : <p className="text-xs text-muted-foreground">{i18n.language.startsWith("en") ? "Recipient ID attachment" : "مرفق هوية المستلم"}</p>}
                  <Button disabled={isReadOnly} size="icon" variant="destructive" className="absolute -top-2 -left-2 h-6 w-6" onClick={() => { invalidateSignature(); setIdPhoto(null); }}>
                    <Trash2 size={12} />
                  </Button>
                </div>
              )}
            </div>

            <div className="space-y-3 rounded-lg border border-border p-3">
              <Label>{t("vehicleDelivery.signatureMethod")}</Label>
              <Select disabled={isReadOnly} value={signatureMethod} onValueChange={(value) => {
                setSignatureMethod(value as VehicleHandoverSignatureMethod);
                setPaperSignatureConfirmed(false);
                if (value === "paper") setSignature(null);
              }}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="electronic">{t("vehicleDelivery.electronic")}</SelectItem>
                  <SelectItem value="paper">{t("vehicleDelivery.paper")}</SelectItem>
                </SelectContent>
              </Select>
              {signatureMethod === "paper" && <>
                <p className="text-sm text-muted-foreground">{t("vehicleDelivery.paperInstructions")}</p>
                <label className="flex items-start gap-2 text-sm">
                  <Checkbox disabled={isReadOnly} checked={paperSignatureConfirmed} onCheckedChange={(checked) => setPaperSignatureConfirmed(checked === true)} />
                  <span>{t("vehicleDelivery.paperAttestation")}</span>
                </label>
              </>}
            </div>

            {/* The digital pad is optional when the customer signs the printed original. */}
            {signatureMethod === "electronic" && <div>
              <div className="flex items-center justify-between mb-1">
                <Label className="text-xs">توقيع المستلم</Label>
                <Button disabled={isReadOnly} type="button" variant="ghost" size="sm" onClick={clearSig} className="h-7 gap-1">
                  <Eraser size={12} /> مسح
                </Button>
              </div>
              <canvas
                key={recordId || "new-handover"}
                ref={sigCanvas}
                aria-disabled={isReadOnly}
                width={600}
                height={140}
                onPointerDown={(event) => { if (!isReadOnly) startDraw(event); }}
                onPointerMove={moveDraw}
                onPointerUp={endDraw}
                onPointerLeave={endDraw}
                className="w-full bg-background border-2 border-dashed border-border rounded-md touch-none cursor-crosshair"
                style={{ height: 140 }}
              />
              <p className="text-[10px] text-muted-foreground mt-1">ارسم التوقيع بالإصبع أو الفأرة</p>
            </div>}
          </div>

          <FooterComponent className={cn("flex min-w-0 flex-col gap-2 sm:flex-row sm:flex-wrap [&_button]:min-w-0 [&_button]:h-auto [&_button]:min-h-10 [&_button]:whitespace-normal [&_button]:py-2", standalone && "sticky bottom-0 z-10 border-t border-border bg-card/95 px-5 py-4 backdrop-blur")}>
            <Button variant="outline" onClick={() => onOpenChange(false)} className="sm:flex-1">إلغاء</Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => void handleSave(true)}
              disabled={savingDraft || loadingDraft || isReadOnly}
              className="sm:flex-1 gap-2"
            >
              {savingDraft ? <Loader2 size={16} className="animate-spin" /> : <Save size={16} />}
              حفظ المسودة
            </Button>
            {!isReadOnly && (
              <Button disabled={savingDraft || loadingDraft || finalizing} onClick={() => void handleFinalize()} className="sm:flex-1 gap-2 bg-emerald-600 hover:bg-emerald-700 text-white">
                {finalizing ? <Loader2 size={16} className="animate-spin" /> : <CheckCircle2 size={16} />}
                اعتماد الخروج والتسليم
              </Button>
            )}
            {!supervisor && (isInsuranceWorkOrder(order) ? (
              <Button
                onClick={async () => {
                  try {
                    const { data } = await supabase
                      .from("insurance_claims")
                      .select("id")
                      .or(`auto_job_order_id.eq.${order.id},job_order_id.eq.${order.id},claim_number.eq.${order.claimNumber}`)
                      .limit(1)
                      .maybeSingle();
                    if (data?.id) {
                      navigate(`/insurance/${data.id}`);
                    } else {
                      toast.info("افتح المطالبة من قائمة التأمين لإصدار الفاتورة الضريبية");
                      navigate("/insurance/list");
                    }
                  } catch {
                    navigate("/insurance/list");
                  }
                }}
                variant="default"
                className="sm:flex-1 gap-2"
              >
                <ShieldCheck size={16} /> فتح المطالبة لإصدار الفاتورة
              </Button>
            ) : (
              <Button onClick={handleIssueInvoice} variant="default" className="sm:flex-1 gap-2">
                <FileCheck2 size={16} /> إصدار فاتورة ضريبية
              </Button>
            ))}
            <Button disabled={savingDraft || loadingDraft} onClick={() => void handlePreview()} className="sm:flex-1 gap-2 bg-success hover:bg-success/90 text-white">
              <Printer size={16} /> معاينة وطباعة الإقرار
            </Button>
          </FooterComponent>
    </>
  );

  // A late draft read must never replace recipient data already being typed.
  // Failed reads stay explicit and retryable rather than editing an unverified draft.
  const visibleContent=loadingDraft||draftLoadError?<>
    <HeaderComponent><TitleComponent>{t("common.loading")}</TitleComponent></HeaderComponent>
    <div role={draftLoadError?"alert":"status"} className="space-y-3 p-4 text-sm">
      <p>{draftLoadError||t("common.loading")}</p>
      {draftLoadError&&<Button variant="outline" onClick={()=>{setLoadingDraft(true);setDraftReadAttempt(value=>value+1);}}>{t("vehicleDelivery.retry")}</Button>}
    </div>
  </>:receiptContent;
  return (
    <>
      {standalone ? (
        <section className="shrink-0 overflow-hidden rounded-xl border border-border bg-card shadow-sm">
          {visibleContent}
        </section>
      ) : (
        <ResponsiveDialog open={open} onOpenChange={onOpenChange} className="max-w-3xl">
          {visibleContent}
        </ResponsiveDialog>
      )}

      <PdfPreviewDialog
        open={pdfOpen}
        onOpenChange={setPdfOpen}
        htmlContent={pdfDocument?.html || ""}
        title={pdfDocument?.title || ""}
        fileName={pdfDocument?.fileName || "vehicle-handover"}
      />
    </>
  );
}
