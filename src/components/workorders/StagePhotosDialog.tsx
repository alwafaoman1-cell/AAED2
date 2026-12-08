import { useRef, useState, useEffect } from "react";
import { useTranslation } from "react-i18next";
import { Trash2, Camera, Save, ImageIcon, Check, Repeat, AlertCircle, Maximize2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { STAGE_LABELS, StagePhase, StagePhoto, WorkOrder, getWorkOrderById, updateWorkOrderInCloud } from "@/lib/workOrdersStore";
import { toast } from "sonner";
import PhotoLightbox, { type LightboxPhoto } from "@/components/vehicles/PhotoLightbox";
import { refreshSignedPhotoUrls, uploadStagePhoto } from "@/lib/workOrderPhotosStorage";
import { pdfControlledLabel } from "@/lib/pdfDisplayLabels";

interface Props {
  orderId: string | null;
  open: boolean;
  onClose: () => void;
  /** Photos are evidence, not canonical visit transitions, in the tablet workspace. */
  updateOrderStatus?: boolean;
}

const PHASES: StagePhase[] = ["received", "inspection", "in_progress", "quality", "delivery"];
const MAX_PHOTOS_PER_PHASE = 9;

// خريطة المرحلة → حالة أمر العمل (تُحدَّث تلقائياً عند رفع/حفظ صور المرحلة)
const PHASE_TO_STATUS: Record<StagePhase, string> = {
  received: "تحت الفحص",
  inspection: "تحت الفحص",
  in_progress: "تحت الإصلاح",
  quality: "ضبط الجودة",
  delivery: "جاهز للتسليم",
};

// ترتيب المراحل لتحديد "الأحدث"
const PHASE_ORDER: StagePhase[] = ["received", "inspection", "in_progress", "quality", "delivery"];

function deriveStatusFromPhotos(photos: StagePhoto[]): string | null {
  if (!photos || photos.length === 0) return null;
  // أعلى مرحلة فيها صور = الحالة الحالية
  for (let i = PHASE_ORDER.length - 1; i >= 0; i--) {
    const ph = PHASE_ORDER[i];
    if (photos.some(p => p.phase === ph)) return PHASE_TO_STATUS[ph];
  }
  return null;
}

export default function StagePhotosDialog({ orderId, open, onClose, updateOrderStatus = true }: Props) {
  const { i18n } = useTranslation();
  const language = i18n.language?.startsWith("en") ? "en" : "ar";
  const text = (ar: string, en: string) => language === "en" ? en : ar;
  const statusLabel = (status: string) => pdfControlledLabel(status, "workOrderStatus", language);
  const [order, setOrder] = useState<WorkOrder | undefined>();
  const [activePhase, setActivePhase] = useState<StagePhase>("received");
  const [caption, setCaption] = useState("");
  const [pending, setPending] = useState<StagePhoto[]>([]);
  const [dirty, setDirty] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [continuousMode, setContinuousMode] = useState(true);
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [lightboxStart, setLightboxStart] = useState(0);
  const [lightboxPhotos, setLightboxPhotos] = useState<LightboxPhoto[]>([]);
  const [displayUrls, setDisplayUrls] = useState<Record<string, string>>({});
  const galleryInput = useRef<HTMLInputElement>(null);
  const cameraInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let active = true;
    if (orderId && open) {
      const found = getWorkOrderById(orderId);
      setOrder(found);
      setDisplayUrls({});
      if (found?.photos?.length) {
        void refreshSignedPhotoUrls(found.photos).then((resolved) => {
          if (active && resolved) setDisplayUrls(Object.fromEntries(resolved.map((photo) => [photo.id, photo.dataUrl])));
        }).catch((error) => console.warn("[stage photos] URL refresh failed", error));
      }
      setPending([]);
      setDirty(false);
    }
    return () => { active = false; };
  }, [orderId, open]);

  if (!order) return null;

  const allPhotos = [...(order.photos || []).map((photo) => ({ ...photo, dataUrl: displayUrls[photo.id] || photo.dataUrl })), ...pending];
  const photos = allPhotos.filter((p) => p.phase === activePhase);
  const phaseCount = photos.length;
  const remaining = Math.max(0, MAX_PHOTOS_PER_PHASE - phaseCount);
  const atLimit = remaining === 0;

  async function readFiles(files: FileList | null, fromCamera: boolean) {
    if (!files || files.length === 0) return;
    if (uploading) return;
    if (atLimit) {
      toast.error(text(`تم بلوغ الحد الأقصى ${MAX_PHOTOS_PER_PHASE} صور لهذه المرحلة`, `This stage already has the maximum of ${MAX_PHOTOS_PER_PHASE} photos`));
      return;
    }
    const allowed = Array.from(files).slice(0, remaining);
    const dropped = files.length - allowed.length;
    setUploading(true);
    const newPhotos: StagePhoto[] = [];
    let failed = 0;
    try {
      // One camera image at a time keeps browser memory and Storage traffic bounded.
      for (const file of allowed) {
        if (!file.type.startsWith("image/")) { failed++; continue; }
        const photoId = Math.random().toString(36).slice(2, 9);
        try {
          const uploaded = await uploadStagePhoto({ orderId: order!.id, photoId, file });
          if (!uploaded) { failed++; continue; }
          newPhotos.push({
            id: photoId,
            phase: activePhase,
            dataUrl: uploaded.url,
            storagePath: uploaded.path,
            caption: caption.trim() || undefined,
            uploadedAt: new Date().toISOString(),
          });
        } catch {
          failed++;
        }
      }
      if (newPhotos.length) {
        setPending((prev) => [...prev, ...newPhotos]);
        setDirty(true);
        setCaption("");
        const msg = text(`تمت إضافة ${newPhotos.length} صورة`, `Photos added: ${newPhotos.length}`)
          + (dropped ? text(`، تم تجاهل ${dropped} لتجاوز الحد`, `. Skipped ${dropped} over the limit.`) : "");
        toast.success(msg);
      }
      if (failed) toast.error(text(`فشل رفع ${failed} صورة إلى التخزين السحابي. أعد المحاولة.`, `Cloud upload failed for ${failed} photos. Please retry.`));

      // التقاط متتابع: إعادة فتح الكاميرا تلقائياً إذا لم نصل للحد
      if (!failed && fromCamera && continuousMode) {
        const willRemain = remaining - newPhotos.length;
        if (willRemain > 0) {
          setTimeout(() => cameraInput.current?.click(), 350);
        } else {
          toast.info(text("اكتمل الحد الأقصى للمرحلة", "This stage has reached its photo limit"));
        }
      }
    } finally {
      setUploading(false);
    }
  }

  function removePhoto(id: string, isPending: boolean) {
    if (isPending) {
      setPending((prev) => prev.filter((p) => p.id !== id));
    } else {
      const updated = (order!.photos || []).filter((p) => p.id !== id);
      setOrder({ ...order!, photos: updated });
      setDirty(true);
    }
  }

  async function handleSave() {
    if (uploading) return;
    const finalPhotos = [...(order!.photos || []), ...pending];
    const derivedStatus = deriveStatusFromPhotos(finalPhotos);
    const patch: Partial<WorkOrder> = { photos: finalPhotos };
    let statusChanged = false;
    if (updateOrderStatus && derivedStatus && derivedStatus !== order!.status) {
      patch.status = derivedStatus;
      statusChanged = true;
    }
    try {
      const saved = await updateWorkOrderInCloud(order!.cloudId || order!.id, patch, order!.cloudUpdatedAt);
      setOrder(saved);
      setPending([]);
      setDirty(false);
      if (saved.operationalSyncPending) toast.warning(text("حُفظت الصور على أمر العمل. تعذّر تأكيد تحديث السجلات المرتبطة.", "Photos were saved. The linked records could not be confirmed."));
      if (statusChanged && derivedStatus) {
        const label = statusLabel(derivedStatus);
        toast.success(text(`حُفظت الصور وحُدّثت الحالة إلى «${label}»`, `Photos saved and status updated to ${label}`));
      } else {
        toast.success(text("تم حفظ الصور بنجاح", "Photos saved"));
      }
      onClose();
    } catch (error: any) {
      toast.error(error?.message || text("تعذّر حفظ الصور", "Could not save photos"));
    }
  }

  function handleClose() {
    if (uploading) {
      toast.info(text("يُرجى انتظار اكتمال رفع الصور قبل الإغلاق", "Wait for the photo upload before closing"));
      return;
    }
    if (dirty && !confirm(text("لديك تغييرات غير محفوظة. هل تريد الإغلاق دون حفظ؟", "Close without saving your changes?"))) return;
    onClose();
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && handleClose()}>
      <DialogContent layout="safe" hideCloseButton dir={i18n.dir()} className="max-w-3xl gap-0 overflow-hidden bg-card p-0">
        <DialogHeader className="shrink-0 border-b border-border px-3 py-3 text-start sm:px-5">
          <DialogTitle className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm sm:text-base">
            <Camera size={16} className="shrink-0 text-primary" aria-hidden="true" />
            {text("صور أمر العمل", "Work order photos")}
            <bdi className="break-all font-mono text-xs text-primary sm:text-sm">{order.id}</bdi>
          </DialogTitle>
        </DialogHeader>

        <div className="min-h-0 space-y-3 overflow-y-auto overscroll-contain p-3 sm:p-5">

          {/* Phase tabs — scrollable on mobile */}
          <div role="group" aria-label={text("مرحلة الصور", "Photo stage")} className="overflow-x-auto border-b border-border pb-2">
            <div className="flex gap-1.5 min-w-max">
              {PHASES.map((p) => {
                const count = allPhotos.filter((ph) => ph.phase === p).length;
                const active = activePhase === p;
                return (
                  <button
                    key={p}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setActivePhase(p)}
                    className={`min-h-11 shrink-0 px-2.5 rounded-lg text-[11px] sm:text-xs font-medium border transition-all flex items-center gap-1 ${active ? "border-primary bg-primary/10 text-primary" : "border-border text-muted-foreground hover:border-primary/40"}`}
                  >
                    {STAGE_LABELS[p][language]}
                    {count > 0 && (
                      <span className={`text-[9px] px-1.5 py-0.5 rounded-full ${active ? "bg-primary text-primary-foreground" : "bg-secondary"}`}>
                        {count}/{MAX_PHOTOS_PER_PHASE}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          <DialogDescription className="flex items-start gap-2 rounded-lg border border-primary/20 bg-primary/5 p-2 text-xs leading-relaxed">
            <AlertCircle size={14} className="mt-0.5 shrink-0 text-primary" aria-hidden="true" />
            <span>{updateOrderStatus ? text(
              `قد يؤدي حفظ الصور إلى تحديث حالة أمر العمل إلى «${statusLabel(PHASE_TO_STATUS[activePhase])}».`,
              `Saving photos may update the work order status to ${statusLabel(PHASE_TO_STATUS[activePhase])}.`,
            ) : text("تُحفظ الصور للمرحلة المحددة. استخدم «تحديث المرحلة» لتغيير مرحلة الزيارة.",
              "Photos are saved for the selected stage. Use Update stage to change the visit stage.")}</span>
          </DialogDescription>

          {/* Upload controls */}
          <div className="bg-secondary/30 border border-dashed border-border rounded-lg p-3 space-y-3">
            <Input
              value={caption}
              onChange={(e) => setCaption(e.target.value)}
              placeholder={text("وصف اختياري للصور التالية", "Optional caption for the next photos")}
              aria-label={text("وصف الصور", "Photo caption")}
              className="h-11 text-base sm:text-sm"
            />

            {/* Continuous mode toggle */}
            <label className="flex items-center gap-2 text-xs cursor-pointer select-none">
              <input
                type="checkbox"
                checked={continuousMode}
                onChange={(e) => setContinuousMode(e.target.checked)}
                className="w-4 h-4 accent-primary"
              />
              <Repeat size={12} className="text-primary" />
              <span className="text-foreground">{text("التقاط متتابع بعد كل صورة", "Reopen the camera after each photo")}</span>
            </label>

            <div className="grid grid-cols-2 gap-2">
              <Button
                onClick={() => cameraInput.current?.click()}
                disabled={atLimit || uploading}
                className="gradient-gold text-primary-foreground gap-1.5 hover:opacity-90 h-11 text-sm disabled:opacity-50"
              >
                <Camera size={14} aria-hidden="true" /> {text("كاميرا", "Camera")}
              </Button>
              <Button
                onClick={() => galleryInput.current?.click()}
                disabled={atLimit || uploading}
                variant="outline"
                className="gap-1.5 h-11 text-sm disabled:opacity-50"
              >
                <ImageIcon size={14} aria-hidden="true" /> {text("المعرض", "Gallery")}
              </Button>
              <input
                ref={cameraInput}
                type="file"
                accept="image/*"
                capture="environment"
                className="hidden"
                onChange={(e) => { readFiles(e.target.files, true); e.target.value = ""; }}
              />
              <input
                ref={galleryInput}
                type="file"
                accept="image/*"
                multiple
                className="hidden"
                onChange={(e) => { readFiles(e.target.files, false); e.target.value = ""; }}
              />
            </div>
            <p className="text-xs text-muted-foreground text-center" role="status">
              {uploading ? text("جارٍ ضغط الصور ورفعها…", "Preparing and uploading photos…") : null}
            </p>
            <p className="text-[10px] sm:text-[11px] text-muted-foreground text-center">
              {STAGE_LABELS[activePhase][language]} · <span className={atLimit ? "font-semibold text-destructive" : ""}>{text(`متبقي ${remaining} من ${MAX_PHOTOS_PER_PHASE}`, `${remaining} of ${MAX_PHOTOS_PER_PHASE} remaining`)}</span>
            </p>
          </div>

          {/* Gallery */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <h4 className="text-xs sm:text-sm font-semibold text-foreground flex items-center gap-1.5">
                <ImageIcon size={13} className="text-primary" />
                {text("صور المرحلة", "Stage photos")} ({photos.length})
              </h4>
              {pending.filter(p => p.phase === activePhase).length > 0 && (
                <span className="text-[9px] sm:text-[10px] px-2 py-0.5 rounded-full bg-warning/20 text-warning border border-warning/30">
                  {pending.filter(p => p.phase === activePhase).length} {text("غير محفوظة", "unsaved")}
                </span>
              )}
            </div>
            {photos.length === 0 ? (
              <div className="text-center py-5 text-muted-foreground text-xs sm:text-sm border border-dashed border-border rounded-lg bg-secondary/20">
                <ImageIcon size={28} className="mx-auto mb-2 opacity-40" />
                {text("لا توجد صور لهذه المرحلة", "No photos for this stage")}
              </div>
            ) : (
              <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 gap-2">
                {photos.map((p, idx) => {
                  const isPending = pending.some(pp => pp.id === p.id);
                  return (
                    <div key={p.id} className={`relative group rounded-lg overflow-hidden border bg-secondary/30 ${isPending ? "border-warning/60 ring-2 ring-warning/20" : "border-border"}`}>
                      <button
                        type="button"
                        onClick={() => {
                          const lb: LightboxPhoto[] = photos.map((ph) => ({
                            id: ph.id,
                            dataUrl: ph.dataUrl,
                            caption: ph.caption,
                            phase: ph.phase,
                            phaseLabel: STAGE_LABELS[ph.phase as StagePhase]?.[language],
                            orderId: order!.id,
                            date: ph.uploadedAt?.slice(0, 10),
                          }));
                          setLightboxPhotos(lb);
                          setLightboxStart(idx);
                          setLightboxOpen(true);
                        }}
                        className="block w-full"
                        aria-label={text("عرض الصورة بالحجم الكامل", "View full-size photo")}
                      >
                        <img src={p.dataUrl} alt={p.caption || ""} className="w-full aspect-square object-cover hover:opacity-90 transition cursor-zoom-in" />
                      </button>
                      <span className="absolute top-1 end-1 p-1 rounded-full bg-black/60 text-white opacity-0 group-hover:opacity-100 transition-opacity pointer-events-none" aria-hidden="true">
                        <Maximize2 size={10} />
                      </span>
                      {isPending && (
                        <div className="absolute top-1 end-8 px-1.5 py-0.5 rounded text-[8px] bg-warning text-warning-foreground font-bold pointer-events-none">
                          {text("جديد", "New")}
                        </div>
                      )}
                      <button
                        onClick={(e) => { e.stopPropagation(); removePhoto(p.id, isPending); }}
                        className="absolute top-1 start-1 grid size-9 place-items-center rounded-full bg-destructive/90 text-destructive-foreground transition-opacity [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 focus-visible:opacity-100"
                        aria-label={text("حذف الصورة", "Delete photo")}
                      >
                        <Trash2 size={11} />
                      </button>
                      {p.caption && (
                        <div className="absolute bottom-0 inset-x-0 bg-black/70 text-white text-[9px] p-1 truncate pointer-events-none">
                          {p.caption}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

        </div>

        <div className="flex shrink-0 gap-2 border-t border-border bg-card px-3 py-2 sm:px-5">
          <Button
            onClick={handleSave}
            disabled={!dirty || uploading}
            className="gradient-gold text-primary-foreground flex-1 gap-2 hover:opacity-90 disabled:opacity-50 h-11"
          >
            {uploading ? text("جارٍ رفع الصور…", "Uploading…") : dirty
              ? <><Save size={15} aria-hidden="true" />{text("حفظ التغييرات", "Save changes")}</>
              : <><Check size={15} aria-hidden="true" />{text("محفوظ", "Saved")}</>}
          </Button>
          <Button onClick={handleClose} variant="outline" className="h-11">
            {text("إغلاق", "Close")}
          </Button>
        </div>
      </DialogContent>

      <PhotoLightbox
        open={lightboxOpen}
        onOpenChange={setLightboxOpen}
        photos={lightboxPhotos}
        startIndex={lightboxStart}
      />
    </Dialog>
  );
}
