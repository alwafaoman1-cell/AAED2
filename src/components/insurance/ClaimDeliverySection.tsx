import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { supabase } from "@/integrations/supabase/client";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Upload, X, Loader2, PackageCheck, FileSignature } from "lucide-react";
import { toast } from "sonner";
import type { WorkOrder } from "@/lib/workOrdersStore";
import { fetchWorkOrderFromCloudByIdentifier } from "@/lib/workOrdersStore";
import AiExtractButton from "@/components/ai/AiExtractButton";
import { resolveVehicleMediaUrls } from "@/lib/vehicleMediaUrls";

interface Props {
  claimId: string;
  workOrderId?: string;
  vehicleId?: string | null;
  initial?: {
    delivery_photos?: string[];
    satisfaction_photos?: string[];
    receiver_id_photo?: string | null;
    receiver_name?: string | null;
    receiver_id_number?: string | null;
    delivered_at?: string | null;
    delivery_notes?: string | null;
  };
  onSaved?: () => void;
}

type SlotKey = "delivery_photos" | "satisfaction_photos" | "receiver_id_photo";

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

export default function ClaimDeliverySection({ claimId, workOrderId, vehicleId, initial, onSaved }: Props) {
  const navigate = useNavigate();
  const { i18n } = useTranslation();
  const isArabic = i18n.language.startsWith("ar");
  const tr = (ar: string, en: string) => isArabic ? ar : en;
  const [deliveryPhotos, setDeliveryPhotos] = useState<string[]>(initial?.delivery_photos ?? []);
  const [satisfactionPhotos, setSatisfactionPhotos] = useState<string[]>(initial?.satisfaction_photos ?? []);
  const [receiverIdPhoto, setReceiverIdPhoto] = useState<string | null>(initial?.receiver_id_photo ?? null);
  const [displayUrls, setDisplayUrls] = useState<Record<string, string>>({});
  const [receiverName, setReceiverName] = useState(initial?.receiver_name ?? "");
  const [receiverIdNumber, setReceiverIdNumber] = useState(initial?.receiver_id_number ?? "");
  const [notes, setNotes] = useState(initial?.delivery_notes ?? "");
  const [deliveryDate, setDeliveryDate] = useState<string>(
    initial?.delivered_at ? new Date(initial.delivered_at).toISOString().slice(0, 10) : new Date().toISOString().slice(0, 10),
  );
  const [uploading, setUploading] = useState<SlotKey | null>(null);
  const [saving, setSaving] = useState(false);

  const [loadingWo, setLoadingWo] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const references = Array.from(new Set([...deliveryPhotos, ...satisfactionPhotos, receiverIdPhoto].filter((value): value is string => !!value)));
    void resolveVehicleMediaUrls(references.map((reference) => ({ storage_bucket: "insurance-docs", storage_path: reference })))
      .then((rows) => {
        if (!cancelled) setDisplayUrls(Object.fromEntries(references.map((reference, index) => [reference, rows[index].url])));
      });
    return () => { cancelled = true; };
  }, [deliveryPhotos, satisfactionPhotos, receiverIdPhoto]);

  /** Verify the linked order in Supabase before opening an editable handover. */
  async function ensureWorkOrder(): Promise<WorkOrder | null> {
    if (!workOrderId) {
      toast.error(tr("لا يوجد أمر عمل مرتبط بهذه المطالبة", "No work order is linked to this claim"));
      return null;
    }
    setLoadingWo(true);
    try {
      const order = await fetchWorkOrderFromCloudByIdentifier(workOrderId);
      if (!order) {
        toast.error(tr("تعذر تحميل أمر العمل", "Unable to load the work order"));
        return null;
      }
      if (order.deletedAt) {
        toast.error(tr("أمر العمل المرتبط محذوف في Supabase. تحقّق من سبب الحذف قبل استعادته أو إصدار إقرار تسليم.", "The linked work order has been deleted. Review the deletion before restoring it or issuing a handover."));
        return null;
      }
      return order;
    } catch (error) {
      toast.error(error instanceof Error ? error.message : tr("تعذر تحميل أمر العمل", "Unable to load the work order"));
      return null;
    } finally {
      setLoadingWo(false);
    }
  }

  async function openReceiptDialog() {
    const wo = await ensureWorkOrder();
    if (!wo) return;
    navigate(`/work-orders/${encodeURIComponent(wo.displayNumber || wo.id)}/delivery`, {
      state: {
        returnTo: `/insurance/${claimId}`,
        deliveryDraft: {
          date: deliveryDate,
          receiverType: "customer",
          receiverName,
          receiverIdNumber,
          satisfactionNotes: notes,
          idPhotoDataUrl: receiverIdPhoto,
          deliveryPhotoUrls: deliveryPhotos,
        },
      },
    });
  }

  const upload = async (file: File, category: "delivery" | "satisfaction" | "receiver_id"): Promise<string | null> => {
    const isPdf = file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf");
    let toUpload: File = file;
    let ext = (file.name.split(".").pop() || "bin").toLowerCase();
    if (!isPdf && file.type.startsWith("image/")) {
      const { convertImageToWebp } = await import("@/lib/imageToWebp");
      toUpload = await convertImageToWebp(file);
      ext = toUpload.name.split(".").pop() || "webp";
    }
    const path = `claims/${claimId}/${category}/${Date.now()}-${Math.random().toString(36).slice(2)}.${ext}`;
    const { error } = await supabase.storage.from("insurance-docs").upload(path, toUpload, { contentType: toUpload.type });
    if (error) {
      toast.error(tr("فشل الرفع: ", "Upload failed: ") + error.message);
      return null;
    }
    try {
      const { data: tenant, error: tenantError } = await supabase.rpc("get_user_tenant_id");
      if (tenantError) throw tenantError;
      if (tenant) {
        await insertClaimAuditWithVehicle({
          tenant_id: tenant as string,
          claim_id: claimId,
          vehicle_id: vehicleId || null,
          action: "upload_photo",
          category,
          file_path: path,
          details: { name: file.name, size: file.size, kind: isPdf ? "pdf" : "image" },
        });
      }
    } catch {
      toast.warning(tr("رُفع المرفق، وتعذر تأكيد تسجيله في التدقيق.", "The attachment was uploaded, but its audit entry could not be confirmed."));
    }
    return path;
  };

  const handleMulti = async (slot: "delivery_photos" | "satisfaction_photos", files: FileList | null) => {
    if (!files?.length) return;
    setUploading(slot);
    const category = slot === "delivery_photos" ? "delivery" : "satisfaction";
    try {
      for (const file of Array.from(files)) {
        const stored = await upload(file, category);
        if (!stored) continue;
        if (slot === "delivery_photos") setDeliveryPhotos((previous) => [...previous, stored]);
        else setSatisfactionPhotos((previous) => [...previous, stored]);
      }
    } catch {
      toast.error(tr("تعذر إكمال رفع المرفقات.", "The attachment upload could not finish."));
    } finally {
      setUploading(null);
    }
  };

  const handleSingle = async (file: File | undefined) => {
    if (!file) return;
    setUploading("receiver_id_photo");
    try {
      const stored = await upload(file, "receiver_id");
      if (stored) setReceiverIdPhoto(stored);
    } catch {
      toast.error(tr("تعذر رفع مرفق هوية المستلم.", "The recipient ID attachment could not be uploaded."));
    } finally {
      setUploading(null);
    }
  };

  async function handleSave() {
    if (saving) return;
    setSaving(true);
    const deliveredAtIso = (() => {
      if (!deliveryDate) return null;
      const d = new Date(deliveryDate + "T12:00:00");
      return isNaN(d.getTime()) ? null : d.toISOString();
    })();
    const payload: Record<string, unknown> = {
      delivery_photos: deliveryPhotos,
      satisfaction_photos: satisfactionPhotos,
      receiver_id_photo: receiverIdPhoto,
      receiver_name: receiverName || null,
      receiver_id_number: receiverIdNumber || null,
      delivery_notes: notes || null,
    };
    try {
      const { data: saved, error } = await supabase.from("insurance_claims")
        .update(payload as never)
        .eq("id", claimId)
        .is("deleted_at", null)
        .select("id")
        .maybeSingle();
      if (error) throw error;
      if (saved?.id !== claimId) throw new Error(tr("تعذر تأكيد حفظ المطالبة.", "The claim draft save could not be confirmed."));
      try {
        const { data: tenant, error: tenantError } = await supabase.rpc("get_user_tenant_id");
        if (tenantError) throw tenantError;
        if (tenant) {
          await insertClaimAuditWithVehicle({
            tenant_id: tenant as string,
            claim_id: claimId,
            vehicle_id: vehicleId || null,
            action: "delivery_draft_media_saved",
            category: "delivery",
            details: {
              intended_delivery_at: deliveredAtIso,
              receiver_name: receiverName || null,
              receiver_id_number: receiverIdNumber || null,
              delivery_photos_count: deliveryPhotos.length,
              satisfaction_photos_count: satisfactionPhotos.length,
              has_receiver_id: !!receiverIdPhoto,
            },
          });
        }
        toast.success(tr("تم حفظ صور وملاحظات مسودة التسليم", "Delivery draft photos and notes saved"));
      } catch {
        toast.warning(tr("حُفظت المسودة، وتعذر تأكيد سجل التدقيق.", "The draft was saved, but its audit entry could not be confirmed."));
      }
      onSaved?.();
    } catch (error) {
      const message = (error as { message?: string })?.message || tr("تعذر تأكيد الحفظ.", "The save could not be confirmed.");
      toast.error(tr("فشل الحفظ: ", "Save failed: ") + message);
    } finally {
      setSaving(false);
    }
  }

  const isPdfUrl = (u: string) => /\.pdf(\?|$)/i.test(u);
  const PhotoGrid = ({ urls, onRemove }: { urls: string[]; onRemove: (i: number) => void }) => (
    <div className="grid grid-cols-2 min-[400px]:grid-cols-3 sm:grid-cols-4 gap-2 mt-2">
      {urls.map((u, i) => (
        <div key={i} className="relative group aspect-square rounded-lg overflow-hidden border border-border bg-muted">
          {isPdfUrl(u) ? (
            <a href={displayUrls[u] || u} target="_blank" rel="noreferrer" className="w-full h-full flex flex-col items-center justify-center text-xs gap-1 p-2 text-center">
              <span className="text-2xl">📄</span>
              <span className="truncate w-full">PDF</span>
            </a>
          ) : (
            <img src={displayUrls[u] || u} alt="" className="w-full h-full object-cover" />
          )}
          <button
            type="button"
            onClick={() => onRemove(i)}
            aria-label={`${tr("إزالة المرفق", "Remove attachment")} ${i + 1}`}
            className="absolute top-1 left-1 inline-flex h-11 w-11 items-center justify-center rounded-full bg-destructive/90 text-destructive-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      ))}
    </div>
  );

  return (
    <Card className="border-emerald-500/30" dir={isArabic ? "rtl" : "ltr"}>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2 text-lg">
          <PackageCheck className="w-5 h-5 shrink-0 text-emerald-600" />
          <span className="min-w-0 break-words">{tr("تسليم المركبة", "Vehicle delivery")}</span>
          {initial?.delivered_at && (
            <span className="text-xs font-normal text-emerald-600">
              ({tr("تم التسليم", "Delivered")}: {new Date(initial.delivered_at).toLocaleString(isArabic ? "ar-OM" : "en-GB")})
            </span>
          )}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-5" dir={isArabic ? "rtl" : "ltr"}>
        {/* One entry point to the canonical signed handover page. */}
        <div className="space-y-2 p-3 rounded-lg bg-emerald-500/5 border border-emerald-500/30">
          <Button
            type="button"
            onClick={openReceiptDialog}
            disabled={saving || loadingWo || !workOrderId}
            className="h-auto min-h-11 w-full justify-start gap-2 whitespace-normal px-4 py-3 text-start bg-emerald-600 hover:bg-emerald-700 text-white"
          >
            {loadingWo ? <Loader2 className="w-4 h-4 shrink-0 animate-spin" /> : <FileSignature className="w-4 h-4 shrink-0" />}
            {tr("متابعة واعتماد الخروج والتسليم", "Continue to vehicle handover")}
          </Button>
          <p className="text-xs leading-relaxed text-muted-foreground">
            {tr("يفتح نموذج خروج وتسليم المركبة لمراجعة بيانات المستلم والتوقيع واعتماد التسليم.", "Open the vehicle handover form to review recipient details, sign and finalize delivery.")}
          </p>
          {!workOrderId && (
            <p className="text-xs text-muted-foreground">
              {tr("يلزم وجود أمر عمل مرتبط بالمطالبة لإصدار إقرار التسليم وتجهيز أوراق التسليم.", "A linked work order is required to prepare the vehicle handover documents.")}
            </p>
          )}
        </div>

        <div className="p-3 rounded-lg border border-primary/30 bg-primary/5">
          <AiExtractButton
            schema="delivery_receipt"
            label={tr("استخراج بيانات التسليم بالذكاء", "Extract delivery details with AI")}
            hint={tr("ارفع صورة الهوية أو إقرار التسليم — سيتم تعبئة اسم المستلم ورقم الهوية وتاريخ التسليم تلقائياً.", "Upload the recipient's ID or handover form to fill in their name, ID number and delivery date.")}
            className="h-auto min-h-11 whitespace-normal text-start"
            onExtracted={(data) => {
              if (data.receiver_name) setReceiverName(data.receiver_name);
              if (data.receiver_id_number) setReceiverIdNumber(data.receiver_id_number);
              if (data.delivered_at && /^\d{4}-\d{2}-\d{2}$/.test(data.delivered_at)) {
                setDeliveryDate(data.delivered_at);
              }
              if (data.delivery_notes) {
                setNotes((prev) => (prev ? prev + "\n" : "") + data.delivery_notes);
              }
            }}
          />
        </div>

        <div className="grid sm:grid-cols-2 gap-3">
          <div>
            <Label htmlFor="claim-delivery-date">{tr("تاريخ التسليم", "Delivery date")}</Label>
            <Input id="claim-delivery-date" className="min-h-11" type="date" value={deliveryDate} onChange={(e) => setDeliveryDate(e.target.value)} />
          </div>
          <div>
            <Label htmlFor="claim-delivery-recipient">{tr("اسم المستلم", "Recipient name")}</Label>
            <Input id="claim-delivery-recipient" className="min-h-11" value={receiverName} onChange={(e) => setReceiverName(e.target.value)} placeholder={tr("الاسم الكامل", "Full name")} />
          </div>
          <div className="sm:col-span-2">
            <Label htmlFor="claim-delivery-recipient-id">{tr("رقم هوية المستلم", "Recipient ID number")}</Label>
            <Input
              id="claim-delivery-recipient-id"
              className="min-h-11"
              dir="ltr"
              value={receiverIdNumber}
              onChange={(e) => setReceiverIdNumber(e.target.value)}
              placeholder="00000000"
            />
          </div>
        </div>

        {/* Delivery photos */}
        <div>
          <Label>{tr("صور التسليم (المركبة بعد التسليم)", "Delivery photos (vehicle after delivery)")}</Label>
          <input
            id="del-photos"
            type="file"
            multiple
            accept="image/*,application/pdf"
            className="hidden"
            onChange={(e) => handleMulti("delivery_photos", e.target.files)}
          />
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="mt-1 h-auto min-h-11 gap-2 whitespace-normal py-2"
            onClick={() => document.getElementById("del-photos")?.click()}
            disabled={uploading === "delivery_photos"}
          >
            {uploading === "delivery_photos" ? <Loader2 className="w-4 h-4 shrink-0 animate-spin" /> : <Upload className="w-4 h-4 shrink-0" />}
            {tr("رفع صور / PDF", "Upload photos / PDF")}
          </Button>
          <PhotoGrid urls={deliveryPhotos} onRemove={(i) => setDeliveryPhotos((p) => p.filter((_, x) => x !== i))} />
        </div>

        {/* Satisfaction photos */}
        <div>
          <Label>{tr("صور إقرار رضا العميل", "Customer satisfaction acknowledgment photos")}</Label>
          <input
            id="sat-photos"
            type="file"
            multiple
            accept="image/*,application/pdf"
            className="hidden"
            onChange={(e) => handleMulti("satisfaction_photos", e.target.files)}
          />
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="mt-1 h-auto min-h-11 gap-2 whitespace-normal py-2"
            onClick={() => document.getElementById("sat-photos")?.click()}
            disabled={uploading === "satisfaction_photos"}
          >
            {uploading === "satisfaction_photos" ? <Loader2 className="w-4 h-4 shrink-0 animate-spin" /> : <Upload className="w-4 h-4 shrink-0" />}
            {tr("رفع صور / PDF", "Upload photos / PDF")}
          </Button>
          <PhotoGrid urls={satisfactionPhotos} onRemove={(i) => setSatisfactionPhotos((p) => p.filter((_, x) => x !== i))} />
        </div>

        {/* Receiver ID */}
        <div>
          <Label>{tr("صورة هوية المستلم", "Recipient ID attachment")}</Label>
          <input
            id="id-photo"
            type="file"
            accept="image/*,application/pdf"
            className="hidden"
            onChange={(e) => handleSingle(e.target.files?.[0])}
          />
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="mt-1 h-auto min-h-11 gap-2 whitespace-normal py-2"
            onClick={() => document.getElementById("id-photo")?.click()}
            disabled={uploading === "receiver_id_photo"}
          >
            {uploading === "receiver_id_photo" ? <Loader2 className="w-4 h-4 shrink-0 animate-spin" /> : <Upload className="w-4 h-4 shrink-0" />}
            {tr("رفع صورة / PDF", "Upload photo / PDF")}
          </Button>
          {receiverIdPhoto && (
            <div className="relative mt-2 inline-block">
              {isPdfUrl(receiverIdPhoto) ? (
                <a href={displayUrls[receiverIdPhoto] || receiverIdPhoto} target="_blank" rel="noreferrer" className="flex h-32 w-32 flex-col items-center justify-center rounded-lg border border-border bg-muted text-sm">
                  <span className="text-3xl">📄</span>
                  PDF
                </a>
              ) : (
                <img src={displayUrls[receiverIdPhoto] || receiverIdPhoto} alt="" className="h-32 rounded-lg border border-border" />
              )}
              <button
                type="button"
                onClick={() => setReceiverIdPhoto(null)}
                aria-label={tr("إزالة مرفق هوية المستلم", "Remove recipient ID attachment")}
                className="absolute top-1 left-1 inline-flex h-11 w-11 items-center justify-center rounded-full bg-destructive text-destructive-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          )}
        </div>

        <div>
          <Label htmlFor="claim-delivery-notes">{tr("ملاحظات التسليم", "Delivery notes")}</Label>
          <Textarea id="claim-delivery-notes" value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} />
        </div>

        <div className="flex flex-wrap gap-2 pt-2 border-t">
          <Button type="button" variant="outline" onClick={() => handleSave()} disabled={saving} className="h-auto min-h-11 w-full gap-2 whitespace-normal py-2 sm:w-auto">
            {saving && <Loader2 className="w-4 h-4 shrink-0 animate-spin" />}
            {tr("حفظ المسودة", "Save draft")}
          </Button>
        </div>
      </CardContent>

    </Card>
  );
}
