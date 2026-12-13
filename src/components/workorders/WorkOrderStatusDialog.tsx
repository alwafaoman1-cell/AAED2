import { useEffect, useRef, useState } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Check, ChevronLeft, Camera, Image as ImageIcon, Send, Save, Trash2, Loader2 } from "lucide-react";
import { WORK_ORDER_STATUSES, normalizeWorkOrderStatus, updateWorkOrderInCloud, type WorkOrder, type StagePhase, type StagePhoto } from "@/lib/workOrdersStore";
import { toast } from "sonner";
import { sendWhatsAppMessage } from "@/lib/partsWhatsApp";
import { isWhatsAppDraft } from "@/lib/messaging/whatsappDraft";
import WorkOrderClosingReview from "@/components/workorders/WorkOrderClosingReview";
import { isClosingStatus } from "@/components/workorders/workOrderClosingStatus";
import { buildCustomerPortalUrl } from "@/lib/customerPortalTokens";
import { useWorkOrderPortalToken } from "@/hooks/useWorkOrderPortalToken";
import { useTranslation } from "react-i18next";
import { useWorkflowRequirements } from "@/hooks/useWorkflowRequirements";
import { readWorkflowRequirementPolicy } from "@/lib/workflowRequirements";
import { getCurrentTenantId } from "@/lib/cloud/createCloudStore";
import { uploadStagePhoto } from "@/lib/workOrderPhotosStorage";
import { isUuid } from "@/lib/uuid";
import { resolveWorkOrderListAction } from "@/lib/workOrderListActions";

interface Props {
  order: WorkOrder | null;
  open: boolean;
  onOpenChange: (o: boolean) => void;
  cloudJobOrderId?: string | null;
  onUpdated?: () => void;
  onRequestHandover?: () => void;
}

const statusColor: Record<string, string> = {
  "تحت الفحص": "bg-primary/15 text-primary border-primary/30",
  "بانتظار الموافقة": "bg-info/15 text-info border-info/30",
  "بانتظار قطع الغيار": "bg-warning/15 text-warning border-warning/30",
  "تحت الإصلاح": "bg-warning/15 text-warning border-warning/30",
  "ضبط الجودة": "bg-info/15 text-info border-info/30",
  "جاهز للتسليم": "bg-success/15 text-success border-success/30",
  "تم التسليم": "bg-success/25 text-success border-success/40",
  "مغلق": "bg-muted text-muted-foreground border-border",
};

const STATUS_TO_PHASE: Record<string, StagePhase> = {
  "تحت الفحص": "inspection",
  "بانتظار الموافقة": "inspection",
  "بانتظار قطع الغيار": "in_progress",
  "تحت الإصلاح": "in_progress",
  "ضبط الجودة": "quality",
  "جاهز للتسليم": "delivery",
  "تم التسليم": "delivery",
  "مغلق": "delivery",
};

function getStatusColor(status: string): string {
  const normalized = normalizeWorkOrderStatus(status);
  const colors: Record<string, string> = {
    "تحت الفحص": "bg-primary/15 text-primary border-primary/30",
    "بانتظار الموافقة": "bg-info/15 text-info border-info/30",
    "بانتظار قطع الغيار": "bg-warning/15 text-warning border-warning/30",
    "تحت الإصلاح": "bg-warning/15 text-warning border-warning/30",
    "ضبط الجودة": "bg-info/15 text-info border-info/30",
    "جاهز للتسليم": "bg-success/15 text-success border-success/30",
    "تم التسليم": "bg-success/25 text-success border-success/40",
    "مغلق": "bg-muted text-muted-foreground border-border",
  };
  return colors[normalized] || statusColor[status] || "bg-primary/15 text-primary border-primary";
}

function getStatusPhase(status: string): StagePhase {
  const normalized = normalizeWorkOrderStatus(status);
  const phases: Record<string, StagePhase> = {
    "تحت الفحص": "inspection",
    "بانتظار الموافقة": "inspection",
    "بانتظار قطع الغيار": "in_progress",
    "تحت الإصلاح": "in_progress",
    "ضبط الجودة": "quality",
    "جاهز للتسليم": "delivery",
    "تم التسليم": "delivery",
    "مغلق": "delivery",
  };
  return phases[normalized] || STATUS_TO_PHASE[status] || "in_progress";
}

const englishStatuses: Record<string, string> = {
  "تحت الفحص": "Under inspection",
  "بانتظار الموافقة": "Awaiting approval",
  "بانتظار قطع الغيار": "Awaiting parts",
  "تحت الإصلاح": "Under repair",
  "ضبط الجودة": "Quality check",
  "جاهز للتسليم": "Ready for pickup",
  "تم التسليم": "Delivered",
  "مغلق": "Closed",
};

function defaultMessage(status: string, customer: string, orderNo: string, en: boolean): string {
  const normalizedStatus = normalizeWorkOrderStatus(status);
  if (en) {
    const greet = customer ? `Hello ${customer},\n` : "";
    return `${greet}Vehicle status: ${englishStatuses[normalizedStatus] ?? "Updated"}\nWork order: ${orderNo}`;
  }
  const readableMessages: Record<string, string> = {
    "تحت الفحص": "نود إعلامكم أن مركبتكم حالياً تحت الفحص في الورشة.",
    "بانتظار الموافقة": "مركبتكم بانتظار اعتماد التقدير من شركة التأمين.",
    "بانتظار قطع الغيار": "مركبتكم بانتظار وصول قطع الغيار المطلوبة.",
    "تحت الإصلاح": "مركبتكم حالياً قيد الإصلاح.",
    "ضبط الجودة": "مركبتكم في مرحلة فحص الجودة النهائي.",
    "جاهز للتسليم": "مركبتكم جاهزة للاستلام. يسعدنا استقبالكم في الورشة.",
    "تم التسليم": "تم تسليم مركبتكم. شكراً لثقتكم بنا.",
    "مغلق": "تم إغلاق أمر العمل الخاص بكم.",
  };
  const greet = customer ? `مرحباً ${customer}،\n` : "";
  const body = readableMessages[normalizedStatus] || `تم تحديث حالة أمر العمل إلى: ${status}`;
  return `${greet}${body}\nرقم أمر العمل: ${orderNo}`;
}

export default function WorkOrderStatusDialog({ order, open, onOpenChange, cloudJobOrderId, onUpdated, onRequestHandover }: Props) {
  const { requirementsEnabled } = useWorkflowRequirements();
  const [selected, setSelected] = useState<string>(order?.status || "");
  const [message, setMessage] = useState("");
  const [pendingPhotos, setPendingPhotos] = useState<StagePhoto[]>([]);
  const [uploading, setUploading] = useState(false);
  const [saving, setSaving] = useState<null | "save" | "send">(null);
  const savingRef = useRef(false);
  const [closingReview, setClosingReview] = useState<WorkOrder["closingReview"] | null>(null);
  const savedOrderId = [cloudJobOrderId, order?.cloudId, order?.id].find(isUuid) || "";
  const portal = useWorkOrderPortalToken(open ? savedOrderId : "");
  const { i18n } = useTranslation(); const en = i18n.language.startsWith("en");
  const label = (ar: string, english: string) => en ? english : ar;
  const portalHint = en ? "The protected customer portal link is included when you send. Customers enter their own plate number and letters to review and sign documents." : "يُرفق رابط بوابة العميل المحمية عند الإرسال. يدخل العميل رقم لوحته وحروفها لمراجعة المستندات وتوقيعها.";
  const cameraInput = useRef<HTMLInputElement>(null);
  const galleryInput = useRef<HTMLInputElement>(null);
  const initializedOrderId = useRef<string | null>(null);

  useEffect(() => {
    if (!open || !order) {
      initializedOrderId.current = null;
      return;
    }
    if (initializedOrderId.current === order.id) return;
    initializedOrderId.current = order.id;
    const normalizedStatus = normalizeWorkOrderStatus(order.status);
    setSelected(normalizedStatus);
    setMessage(defaultMessage(normalizedStatus, order.customer || "", order.id, en));
    setPendingPhotos([]);
    setClosingReview(null);
  }, [open, order, en]);

  useEffect(() => {
    if (open && order) {
      setMessage(defaultMessage(selected || order.status, order.customer || "", order.id, en));
      setClosingReview(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected, en]);

  if (!order) return null;

  const normalizedOrderStatus = normalizeWorkOrderStatus(order.status);
  const currentIdx = WORK_ORDER_STATUSES.indexOf(normalizedOrderStatus);
  const statusChanged = selected && selected !== normalizedOrderStatus;
  const hasPhotos = pendingPhotos.length > 0;
  const requiresClosingReview = requirementsEnabled && !!statusChanged && isClosingStatus(selected);
  function requestHandover() {
    // The caller owns the transition between dialogs and the selected order.
    if (onRequestHandover) onRequestHandover();
    else onOpenChange(false);
  }

  async function handleFiles(files: FileList | null) {
    if (!files || files.length === 0) return;
    setUploading(true);
    try {
      const phase = getStatusPhase(selected || order!.status);
      const newOnes: StagePhoto[] = [];
      let failed = 0;
      for (const f of Array.from(files).slice(0, 6)) {
        if (!f.type.startsWith("image/")) continue;
        try {
          const photoId = Math.random().toString(36).slice(2, 9);
          const uploaded = await uploadStagePhoto({ orderId: order!.id, photoId, file: f });
          if (!uploaded) { failed++; continue; }
          newOnes.push({
            id: photoId, phase, dataUrl: uploaded.url, storagePath: uploaded.path,
            uploadedAt: new Date().toISOString(),
          } as StagePhoto);
        } catch {
          failed++;
        }
      }
      setPendingPhotos((p) => [...p, ...newOnes]);
      if (newOnes.length) toast.success(label(`تمت إضافة ${newOnes.length} صورة`, `Added ${newOnes.length} photos`));
      if (failed) toast.error(label(`تعذر رفع ${failed} صورة. أعد المحاولة.`, `Could not upload ${failed} photos. Try again.`));
    } catch (e: any) {
      toast.error(e.message || label("فشل رفع الصور", "Could not upload the photos."));
    } finally {
      setUploading(false);
    }
  }

  async function persist(): Promise<boolean> {
    const targetStatus = normalizeWorkOrderStatus(selected);
    if (
      statusChanged
      && (targetStatus === "تم التسليم" || targetStatus === "مغلق")
      && normalizedOrderStatus !== "تم التسليم"
      && normalizedOrderStatus !== "مغلق"
    ) {
      toast.error(label("اعتماد التسليم يتم من نموذج خروج وتسليم المركبة", "Confirm delivery on the vehicle handover form."));
      requestHandover();
      return false;
    }
    const patch: Partial<WorkOrder> = {};
    if (statusChanged) patch.status = normalizeWorkOrderStatus(selected);
    const tenantId = await getCurrentTenantId();
    if (!tenantId) throw new Error("TENANT_NOT_FOUND");
    const policy = await readWorkflowRequirementPolicy(tenantId);
    if (policy.requirements_enabled && statusChanged && isClosingStatus(selected)) {
      if (!closingReview) {
        toast.error(label("اعتمد مراجعة إغلاق أمر العمل قبل حفظ الحالة النهائية.", "Confirm the closing review before saving the final status."));
        return false;
      }
      patch.closingReview = closingReview;
    }
    if (hasPhotos) patch.photos = [...(order!.photos || []), ...pendingPhotos];
    if (Object.keys(patch).length === 0) return true;
    const saved = await updateWorkOrderInCloud(savedOrderId || order!.id, patch, order!.cloudUpdatedAt);
    if (saved.operationalSyncPending) toast.warning(label(
      "حُفظ أمر العمل. تعذّر تأكيد تحديث بعض البيانات التابعة.",
      "The work order was saved. Some related records could not be confirmed.",
    ));
    return true;
  }

  async function handleSave() {
    if (savingRef.current) return;
    if (!statusChanged && !hasPhotos) { onOpenChange(false); return; }
    savingRef.current = true;
    setSaving("save");
    try {
      const saved = await persist();
      if (!saved) return;
      toast.success(label("تم الحفظ", "Saved"));
      onUpdated?.();
      onOpenChange(false);
    } catch (error: any) {
      toast.error(error?.message || label("تعذر حفظ حالة أمر العمل", "Could not save the work order status."));
    } finally { savingRef.current = false; setSaving(null); }
  }

  async function handleSaveAndSend() {
    if (savingRef.current) return;
    const phone = (order!.phone || "").replace(/\D/g, "");
    if (!phone) { toast.error(label("لا يوجد رقم هاتف للعميل", "Customer phone number is missing.")); return; }
    savingRef.current = true;
    setSaving("send");
    let saved = false;
    try {
      const tenantId = await getCurrentTenantId();
      if (!tenantId || !savedOrderId) throw new Error("WORK_ORDER_READ_SCOPE_CHANGED");
      if (!await persist()) return;
      saved = true;
      const verifyRecipient = async () => {
        const fresh = await resolveWorkOrderListAction(savedOrderId, tenantId);
        if (fresh.cloudId !== savedOrderId || !isUuid(fresh.customerId) || !isUuid(fresh.vehicleId)
          || fresh.customerId !== order!.customerId || fresh.vehicleId !== order!.vehicleId
          || (fresh.phone || "").replace(/\D/g, "") !== phone) {
          throw new Error(label("تغير عميل أمر العمل أو رقم هاتفه. افتح التحديث مجددًا.", "The work order customer or phone changed. Reopen the update."));
        }
        return fresh;
      };
      const recipient = await verifyRecipient();
      const info = await portal.ensure();
      if (info.enabled === false || (info.expires_at && !(Date.parse(info.expires_at) > Date.now()))) throw new Error(en ? "The customer portal is unavailable" : "بوابة العميل غير متاحة");
      const confirmedRecipient = await verifyRecipient();
      if (confirmedRecipient.cloudUpdatedAt !== recipient.cloudUpdatedAt)
        throw new Error(label("تغير أمر العمل أثناء تجهيز الرابط. افتح التحديث مجددًا.", "The order changed while preparing the link. Reopen the update."));
      let text = message.trim();
      const portalUrl = buildCustomerPortalUrl(info.token);
      if (portalUrl) text += `\n\n${en ? "Customer portal" : "بوابة العميل"}: ${portalUrl}\n${en ? "Open it using your vehicle plate number and letters; English letters are accepted." : "افتحها برقم لوحة مركبتك وحروفها، ويمكن كتابة الحروف بالإنجليزية."}`;
      const result = await sendWhatsAppMessage({
        message: text,
        phone,
        workOrderId: savedOrderId,
        kind: "custom",
        recipientName: recipient.customer,
        recipientType: "customer",
      });
      toast.success(isWhatsAppDraft(result)
        ? label("حُفظ أمر العمل", "Work order saved")
        : label("تم الحفظ والإرسال عبر واتساب", "Saved and sent via WhatsApp"));
    } catch (error: any) {
      if (saved) toast.warning(label("حُفظ أمر العمل. تعذر إرسال تحديث واتساب.", "The work order was saved. The WhatsApp update could not be sent."), { description: error?.message });
      else toast.error(error?.message || label("تعذر حفظ حالة أمر العمل", "Could not save the work order status."));
    } finally {
      savingRef.current = false;
      setSaving(null);
      if (saved) {
        onUpdated?.();
        onOpenChange(false);
      }
    }
  }

  return (
    <Dialog open={open} onOpenChange={next => { if (!savingRef.current) onOpenChange(next); }}>
      <DialogContent className="max-w-2xl bg-card border-border max-h-[95vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="text-foreground">
            {label("تحديث أمر العمل", "Update work order")} <span className="text-primary font-mono text-sm">{order.id}</span>
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-4">
          <div className="text-sm text-muted-foreground">
            {label("العميل", "Customer")} <span className="text-foreground">{order.customer}</span> · {label("السيارة", "Vehicle")} <span className="text-foreground">{order.vehicleType} {order.model}</span>
          </div>

          {/* 1) Status picker */}
          <div>
            <p className="text-xs text-muted-foreground mb-2">{label("اختر الحالة الجديدة", "Choose the new status")}</p>
            <div className="space-y-1.5">
              {WORK_ORDER_STATUSES.map((s, i) => {
                const isSelected = normalizeWorkOrderStatus(selected || normalizedOrderStatus) === s;
                const isPast = i < currentIdx;
                const isCurrent = i === currentIdx;
                return (
                  <button
                    key={s}
                    type="button"
                    onClick={() => {
                      if ((s === "تم التسليم" || s === "مغلق") && normalizedOrderStatus !== "تم التسليم" && normalizedOrderStatus !== "مغلق") {
                        toast.info(label("استخدم نموذج خروج وتسليم المركبة لاعتماد الحالة النهائية", "Use the vehicle handover form to confirm delivery."));
                        requestHandover();
                        return;
                      }
                      setSelected(s);
                    }}
                    className={`w-full flex items-center justify-between gap-3 px-3 py-2 rounded-lg border transition-all text-start ${
                      isSelected
                        ? `${getStatusColor(s)} ring-2 ring-primary/40`
                        : isPast
                        ? "bg-success/5 border-border text-muted-foreground hover:bg-secondary"
                        : "bg-secondary/40 border-border text-foreground hover:bg-secondary"
                    }`}
                  >
                    <span className="flex items-center gap-2">
                      <span className={`w-5 h-5 rounded-full border-2 flex items-center justify-center text-[10px] ${
                        isPast || isCurrent ? "bg-success border-success text-success-foreground" : "border-border"
                      }`}>
                        {(isPast || isCurrent) ? <Check size={10} /> : i + 1}
                      </span>
                      <span className="text-sm font-medium">{en ? englishStatuses[s] ?? s : s}</span>
                    </span>
                    {isCurrent && <span className="text-[10px] px-2 py-0.5 rounded-full bg-primary/20 text-primary">{label("الحالية", "Current")}</span>}
                  </button>
                );
              })}
            </div>
          </div>

          {requiresClosingReview && (
            <WorkOrderClosingReview
              order={order}
              targetStatus={selected}
              onCancel={() => setSelected(normalizedOrderStatus)}
              onConfirm={(review) => {
                setClosingReview(review);
                toast.success(label("تم اعتماد مراجعة الإغلاق. اضغط حفظ لإتمام تغيير الحالة.", "Closing review confirmed. Save to apply the new status."));
              }}
            />
          )}

          {/* 2) Optional photos */}
          <div className="border border-dashed border-border rounded-lg p-3 bg-secondary/20 space-y-2">
            <p className="text-xs text-foreground flex items-center gap-1.5">
              <Camera size={13} className="text-primary" />
              {label("إرفاق صور", "Attach photos")} <span className="text-muted-foreground">{label("(اختياري)", "(optional)")}</span>
            </p>
            <div className="grid grid-cols-2 gap-2">
              <Button size="sm" variant="outline" disabled={uploading} onClick={() => cameraInput.current?.click()} className="h-9 gap-1.5 text-xs">
                {uploading ? <Loader2 size={13} className="animate-spin" /> : <Camera size={13} />} {label("كاميرا", "Camera")}
              </Button>
              <Button size="sm" variant="outline" disabled={uploading} onClick={() => galleryInput.current?.click()} className="h-9 gap-1.5 text-xs">
                <ImageIcon size={13} /> {label("المعرض", "Gallery")}
              </Button>
              <input ref={cameraInput} type="file" accept="image/*" capture="environment" className="hidden" onChange={(e) => { handleFiles(e.target.files); e.target.value = ""; }} />
              <input ref={galleryInput} type="file" accept="image/*" multiple className="hidden" onChange={(e) => { handleFiles(e.target.files); e.target.value = ""; }} />
            </div>
            {pendingPhotos.length > 0 && (
              <div className="grid grid-cols-4 sm:grid-cols-6 gap-2">
                {pendingPhotos.map((p) => (
                  <div key={p.id} className="relative group rounded overflow-hidden border border-warning/40 ring-1 ring-warning/20">
                    <img src={p.dataUrl} alt="" className="w-full aspect-square object-cover" />
                    <button
                      onClick={() => setPendingPhotos((arr) => arr.filter(x => x.id !== p.id))}
                      className="absolute top-0.5 left-0.5 p-1 rounded-full bg-destructive/90 text-destructive-foreground"
                      aria-label={label("حذف", "Remove")}
                    >
                      <Trash2 size={10} />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* 3) Customer message + signature gate */}
          <div>
            <p className="text-xs text-muted-foreground mb-2">{label("رسالة العميل (تُرسل عند الضغط على «حفظ وإرسال»)", "Customer message for Save and send")}</p>
            <Textarea
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              rows={4}
              className="text-sm"
              placeholder={label("نص الرسالة...", "Message text…")}
            />
            <div className="mt-2 rounded-md border border-info/30 bg-info/10 px-2.5 py-2 text-[11px] text-info">{portalHint}</div>
            <p className="text-[10px] text-muted-foreground mt-1">
              {order.phone ? label(`واتساب العميل ${order.phone}`, `Customer WhatsApp ${order.phone}`) : label("لا يوجد رقم هاتف للعميل", "Customer phone number is missing.")}
            </p>
          </div>

          {/* Footer */}
          <div className="flex flex-col sm:flex-row gap-2 pt-3 border-t border-border sticky bottom-0 bg-card">
            <Button variant="outline" onClick={() => onOpenChange(false)} className="border-border sm:w-auto">{label("إلغاء", "Cancel")}</Button>
            <Button
              onClick={handleSave}
              disabled={saving !== null}
              variant="secondary"
              className="flex-1 gap-1.5 h-11"
            >
              {saving === "save" ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
              {label("حفظ", "Save")}
            </Button>
            <Button
              onClick={handleSaveAndSend}
              disabled={saving !== null || !order.phone || !savedOrderId}
              className="flex-1 gradient-gold text-primary-foreground gap-1.5 h-11"
            >
              {saving === "send" ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />}
              {label("حفظ وإرسال للعميل", "Save and send")}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}


