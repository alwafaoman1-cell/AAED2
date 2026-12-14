import { useEffect, useRef, useState, type ReactNode } from "react";
import { Camera, CheckCircle2, ChevronDown, FileCheck2, FileUp, Gauge, IdCard, Loader2, RotateCw, ShieldCheck, Trash2, UserRound } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import ElectronicSignaturePad from "@/components/ElectronicSignaturePad";
import PdfPreviewDialog from "@/components/PdfPreviewDialog";
import VehiclePortalPhotoCarousel from "./VehiclePortalPhotoCarousel";
import { readVehiclePortalMedia, VehiclePortalError, type VehiclePortalData, type VehiclePortalMedia } from "@/lib/unifiedVehiclePortal";
import { readPortalDeliveryPhotos } from "@/lib/vehicleSignatureMedia";
import { workshopDateTime } from "@/lib/workshopDateTime";
import { confirmPortalDelivery, deliveryRecipient, readPortalDelivery, readPortalDeliveryDocument,
  type DeliveryConfirmation, type PortalDelivery, type DeliveryRecipient } from "@/lib/portalDelivery";
import { buildPortalDeliveryDocument, deliveryConfirmationText } from "@/lib/portalDeliveryDocument";

type Language = "ar" | "en";
type Props = {
  token: string;
  session: string;
  data: VehiclePortalData;
  target: string | null;
  language: Language;
  onAccessError: (cause: unknown) => void;
  original: ReactNode;
};
const translate = (language: Language) => (ar: string, en: string) => language === "ar" ? ar : en;

function VehiclePhotos({ row, token, session, data, language, onAccessError }: Omit<Props, "target" | "original"> & { row: PortalDelivery }) {
  const text = translate(language);
  const [photos, setPhotos] = useState<{ delivery: VehiclePortalMedia[]; intake: VehiclePortalMedia[]; partial: boolean } | null>(null);
  const [retry, setRetry] = useState(0);
  const { entry_id, handover_id, has_delivery_photos } = row;
  const revision = data.entries.find(entry => entry.id === entry_id)?.revision;
  useEffect(() => {
    let alive = true;
    setPhotos(null);
    void Promise.allSettled([
      has_delivery_photos ? readPortalDeliveryPhotos(token, session, entry_id, handover_id) : Promise.resolve([]),
      revision ? readVehiclePortalMedia(token, session, entry_id, revision) : Promise.resolve([]),
    ]).then(([delivery, intake]) => {
      if (!alive) return;
      for (const result of [delivery, intake]) {
        if (result.status === "rejected" && result.reason instanceof VehiclePortalError && result.reason.code === "session") {
          onAccessError(result.reason); return;
        }
      }
      setPhotos({ delivery: delivery.status === "fulfilled" ? delivery.value : [],
        intake: intake.status === "fulfilled" ? intake.value : [], partial: delivery.status === "rejected" || intake.status === "rejected" });
    });
    return () => { alive = false; };
  }, [token, session, entry_id, handover_id, has_delivery_photos, revision, retry, onAccessError]);
  const order = data.order;
  const work = row.photo_order_id && order?.enabled && row.photo_order_id === order.id
    ? (order.tracking?.photos || []).filter(item => /^https:\/\//i.test(item.url) || /^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/=\r\n]+$/.test(item.url))
      .map((item, i) => ({ id: "work-" + i, url: item.url, caption: item.caption || "" })) : [];
  const groups = [
    { label: text("صور التسليم", "Delivery photos"), items: photos?.delivery || [] },
    { label: text("صور أمر العمل", "Work order photos"), items: work },
    { label: text("صور الدخول", "Intake photos"), items: photos?.intake || [] },
  ].filter(group => group.items.length);
  const [active, setActive] = useState("");
  const selected = groups.find(group => group.label === active) || groups[0];
  return <div className="min-w-0 space-y-2">
    {!photos && <p role="status" className="text-sm text-muted-foreground">{text("جارٍ جلب صور المركبة…", "Loading vehicle photos…")}</p>}
    {selected && <>
      {groups.length > 1 && <div className="flex flex-wrap gap-2">{groups.map(group => <Button key={group.label} type="button" className="min-h-11 gap-2" size="sm"
        variant={selected === group ? "secondary" : "outline"} aria-pressed={selected === group} onClick={() => setActive(group.label)}>
        <Camera className="size-4" />{group.label} ({group.items.length})
      </Button>)}</div>}
      <VehiclePortalPhotoCarousel key={selected.label + retry} photos={selected.items} language={language}
        title={groups.length === 1 ? selected.label + " (" + selected.items.length + ")" : undefined} />
    </>}
    {(photos?.partial || photos?.delivery.length || photos?.intake.length) ? <Button type="button" variant="ghost" className="h-auto min-h-11 gap-2 whitespace-normal" onClick={() => setRetry(n => n + 1)}>
      <RotateCw className="size-4 shrink-0" />{photos?.partial ? text("تعذّر جلب بعض الصور. إعادة المحاولة", "Some photos could not load. Retry") : text("تحديث الصور", "Refresh photos")}
    </Button> : null}
  </div>;
}

function RecipientForm({ row, language, busy, onConfirm }: {
  row: PortalDelivery; language: Language; busy: boolean; onConfirm: (input: DeliveryConfirmation) => void;
}) {
  const text = translate(language);
  const saved = { recipient_name: row.recipient_name || "", recipient_phone: row.recipient_phone || "", recipient_id_number: row.recipient_id_number || "" };
  const [recipient, setRecipient] = useState<DeliveryRecipient>(saved);
  const [other, setOther] = useState(false);
  const [images, setImages] = useState<string[]>([]);
  const [processing, setProcessing] = useState(false);
  const [fileError, setFileError] = useState("");
  const [signature, setSignature] = useState("");
  const [consent, setConsent] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const valid = !!deliveryRecipient(recipient);
  const disabled = busy || processing;
  const ready = !disabled && valid && signature && consent && !fileError;
  const resetConsent = () => { setSignature(""); setConsent(false); };
  const resetAttachment = () => { setImages([]); setFileError(""); resetConsent(); };
  const change = (key: keyof DeliveryRecipient, value: string) => {
    setRecipient(previous => ({ ...previous, [key]: value }));
    resetConsent();
  };
  async function chooseFile(file?: File) {
    if (!file || disabled) return;
    setProcessing(true); resetAttachment();
    try {
      const { prepareDeliveryIdentity } = await import("@/lib/deliveryIdentityImages");
      setImages(await prepareDeliveryIdentity(file));
    } catch (error) {
      const code = error instanceof Error ? error.message : "";
      setFileError(code === "size" ? text("حجم الملف أو أبعاد الصورة كبيرة جدًا.", "The file or image dimensions are too large.")
        : code === "pages" ? text("اختر ملف PDF من صفحة أو صفحتين.", "Choose a one- or two-page PDF.")
          : text("تعذّرت قراءة الملف. اختر صورة واضحة أو ملف PDF غير محمي.", "Choose a readable image or an unencrypted PDF."));
    } finally { setProcessing(false); }
  }
  return <form autoComplete="off" className="space-y-5" onSubmit={event => {
    event.preventDefault();
    if (ready) onConfirm({ ...recipient, signature, images, language, consent });
  }}>
    <fieldset disabled={disabled} className="min-w-0 space-y-3">
      <legend className="flex items-center gap-2 font-semibold"><UserRound className="size-5 text-primary" />{text("بيانات المستلم الفعلي", "Actual recipient")}</legend>
      <label className="flex min-h-11 items-center gap-3 rounded-lg bg-muted/60 px-3 py-2 text-sm">
        <input type="checkbox" className="size-5 shrink-0 accent-primary" checked={other} onChange={event => {
          const checked = event.currentTarget.checked;
          setOther(checked); resetAttachment();
          setRecipient(checked ? { recipient_name: "", recipient_phone: "", recipient_id_number: "" } : saved);
        }} />{text("استلم المركبة شخص آخر", "Someone else collected the vehicle")}
      </label>
      <div className="grid gap-3 sm:grid-cols-2">
        {([
          ["recipient_name", text("اسم المستلم الكامل", "Recipient's full name"), 160],
          ["recipient_phone", text("رقم الهاتف", "Phone number"), 24],
          ["recipient_id_number", text("رقم البطاقة", "ID number"), 80],
        ] as const).map(([key, label, limit]) => <label key={key} className={key === "recipient_name" ? "sm:col-span-2" : ""}>
          <span className="mb-1 block text-sm font-medium">{label} <span aria-hidden="true" className="text-destructive">*</span></span>
          <Input required type={key === "recipient_phone" ? "tel" : "text"} dir={key === "recipient_name" ? "auto" : "ltr"} maxLength={limit}
            value={recipient[key]} onChange={event => change(key, event.target.value)} className="min-h-11 text-base" />
        </label>)}
      </div>
      {recipient.recipient_phone && !/^\+?[0-9٠-٩۰-۹]{7,15}$/.test(recipient.recipient_phone.replace(/[\s()-]/g, "")) &&
        <p className="text-sm text-destructive">{text("أدخل رقم هاتف صحيحًا من 7 إلى 15 رقمًا.", "Enter a phone number with 7 to 15 digits.")}</p>}
      <div className="space-y-2 rounded-xl border border-dashed p-3">
        <div className="flex items-center gap-2 font-medium"><IdCard className="size-5 text-primary" />{text("بطاقة الهوية الوطنية", "National ID card")}
          <span className="text-xs text-muted-foreground">{text("اختياري", "Optional")}</span></div>
        <p className="text-xs leading-5 text-muted-foreground">{text("صورة JPG أو PNG أو WebP أو ملف PDF من صفحة أو صفحتين، حتى 8 ميجابايت. تُحفظ صورة البطاقة مع توقيعك وتظهر في مستند التسليم.", "JPG, PNG, WebP or a one- or two-page PDF, up to 8 MB. The card image is saved with your signature and appears on the delivery document.")}</p>
        <input ref={inputRef} type="file" className="hidden" accept="image/jpeg,image/png,image/webp,application/pdf,.pdf" aria-label={text("ملف الهوية", "ID file")}
          onChange={event => { const file = event.target.files?.[0]; event.target.value = ""; void chooseFile(file); }} />
        {images.length > 0 && <div className="flex flex-wrap gap-2">{images.map((image, i) => <img key={i} className="max-h-36 max-w-full rounded-md border object-contain" src={image} alt={text("معاينة البطاقة", "Card preview") + " " + (i + 1)} />)}</div>}
        {fileError && <p role="alert" className="text-sm text-destructive">{fileError}</p>}
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" className="min-h-11 gap-2" onClick={() => inputRef.current?.click()}>
            {processing ? <Loader2 className="size-4 animate-spin" /> : <FileUp className="size-4" />}
            {processing ? text("جارٍ تجهيز البطاقة…", "Preparing ID…") : images.length ? text("استبدال الملف", "Replace file") : text("إرفاق صورة أو PDF", "Attach image or PDF")}
          </Button>
          {(images.length > 0 || fileError) && <Button type="button" variant="ghost" className="min-h-11 gap-2" onClick={resetAttachment}>
            <Trash2 className="size-4" />{text("إزالة", "Remove")}
          </Button>}
        </div>
      </div>
    </fieldset>
    <ElectronicSignaturePad value={signature} onChange={setSignature} disabled={disabled} requireStroke
      title={text("توقيع المستلم", "Recipient signature")} description={text("وقّع بإصبعك أو بالفأرة داخل المربع.", "Sign inside the box using your finger or mouse.")}
      clearLabel={text("مسح التوقيع", "Clear signature")} savedLabel={text("التوقيع جاهز للحفظ.", "Signature ready to save.")} emptyLabel={text("التوقيع مطلوب", "Signature required")} />
    <label className="flex min-h-11 items-start gap-3 text-sm leading-6">
      <input type="checkbox" required disabled={disabled} checked={consent} onChange={event => setConsent(event.target.checked)} className="mt-1 size-5 shrink-0 accent-primary" />
      <span>{deliveryConfirmationText[language]}</span>
    </label>
    <Button type="submit" disabled={!ready} className="h-auto min-h-12 w-full gap-2 whitespace-normal">
      {busy ? <Loader2 className="size-4 animate-spin" /> : <ShieldCheck className="size-5" />}
      {busy ? text("جارٍ حفظ التأكيد والتحقق منه…", "Saving and checking…") : text("توقيع وتأكيد استلام المركبة", "Sign and confirm vehicle receipt")}
    </Button>
  </form>;
}

export default function PortalDeliveryPanel(props: Props) {
  const { token, session, target, data, language, onAccessError, original } = props;
  const text = translate(language);
  const [row, setRow] = useState<PortalDelivery | null>(null);
  const [preview, setPreview] = useState("");
  const [error, setError] = useState<"load" | "confirm" | "document" | "changed" | null>(null);
  const [retry, setRetry] = useState(0);
  const [busy, setBusy] = useState(false);
  const working = useRef(false);
  const alive = useRef(true);
  const heading = useRef<HTMLHeadingElement>(null);
  const receipt = data.delivery?.receipt_number || "";
  useEffect(() => {
    alive.current = true;
    let current = true;
    setError(null); setRow(null); setPreview("");
    void readPortalDelivery(token, session, target, receipt).then(result => {
      if (current) setRow(result);
    }).catch(cause => {
      if (!current) return;
      if (cause instanceof VehiclePortalError && cause.code === "session") onAccessError(cause);
      else setError(cause instanceof VehiclePortalError && cause.code === "changed" ? "changed" : "load");
    });
    return () => { alive.current = false; current = false; };
  }, [token, session, target, receipt, retry, onAccessError]);
  useEffect(() => {
    if (!target || !heading.current) return;
    // Avoid re-centering the page when a delivery link opens an already visible heading.
    heading.current.focus({ preventScroll: true });
    heading.current.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [target]);

  async function openDocument(input?: DeliveryConfirmation) {
    if (!row || working.current) return;
    working.current = true; setBusy(true); setError(null);
    try {
      const result = input ? await confirmPortalDelivery(token, session, row, input)
        : { confirmed: row, document: await readPortalDeliveryDocument(token, session, row) };
      if (!alive.current) return;
      setRow(result.confirmed);
      setPreview(buildPortalDeliveryDocument(result.document, language));
    } catch (cause) {
      if (!alive.current) return;
      if (cause instanceof VehiclePortalError && cause.code === "session") onAccessError(cause);
      else setError(cause instanceof VehiclePortalError && cause.code === "changed" ? "changed" : input ? "confirm" : "document");
    } finally {
      working.current = false;
      if (alive.current) setBusy(false);
    }
  }
  const fields = row ? [
    [text("حالة المركبة عند التسليم", "Vehicle condition at delivery"), row.vehicle_condition],
    [text("الأعمال المنفذة", "Work completed"), row.work_summary],
    [text("القطع المستبدلة", "Replaced parts"), row.parts_replaced],
    [text("الملاحظات", "Notes"), row.satisfaction_notes],
    [text("شروط الضمان", "Warranty terms"), row.warranty_notes],
    [text("إقرار التسليم", "Handover declaration"), language === "ar" ? row.declaration_ar : row.declaration_en],
  ] : [];
  const missing = text("غير مسجّل", "Not recorded");
  return <Card className="min-w-0 space-y-5 p-4 sm:p-6">
    <h2 ref={heading} tabIndex={-1} className="flex scroll-mt-4 items-center gap-2 text-lg font-semibold">
      <FileCheck2 className="size-5 shrink-0 text-primary" />{text("تأكيد استلام وخروج المركبة", "Vehicle delivery confirmation")}
    </h2>
    {!row && !error && <p role="status" className="flex items-center gap-2 text-sm"><Loader2 className="size-4 animate-spin" />{text("جارٍ التحقق من محضر التسليم…", "Checking handover…")}</p>}
    {row && <>
      <dl className="grid grid-cols-2 gap-3 rounded-xl bg-muted/60 p-3 text-sm">
        {[[text("رقم التسليم", "Handover number"), row.receipt_number], [text("رقم الدخول", "Visit"), row.entry_number],
          [text("التسليم بتوقيت عُمان", "Delivery in Oman time"), Object.values(workshopDateTime(row.delivered_at)).join("  ")],
          [text("قراءة العداد عند التسليم (كم)", "Odometer at delivery (km)"), row.mileage_out]].map(([label, value], index) =>
          <div key={label} className="min-w-0"><dt className="mb-1 flex items-center gap-1 text-xs text-muted-foreground">
            {index === 3 && <Gauge className="size-4 shrink-0" />}{label}</dt><dd className="break-words font-semibold"><bdi>{value || missing}</bdi></dd></div>)}
      </dl>
      <dl className="divide-y text-sm">{fields.map(([label, content]) => <div key={label} className="grid gap-1 py-3 sm:grid-cols-[10rem_1fr]">
        <dt className="font-semibold">{label}</dt><dd className="whitespace-pre-wrap break-words leading-6">{content?.trim() || missing}</dd>
      </div>)}</dl>
      <VehiclePhotos {...props} row={row} />
    </>}
    {(!target || row) && <details className="rounded-lg border p-3">
      <summary className="flex min-h-10 cursor-pointer items-center justify-between gap-2 text-sm font-medium">
        {text("محضر الورشة الأصلي", "Original workshop record")} <bdi>{data.delivery?.recipient_name}</bdi><ChevronDown className="size-4" />
      </summary>{original}
    </details>}
    {row?.signed_at ? <div className="space-y-3 rounded-xl border border-emerald-600/30 bg-emerald-500/5 p-4">
      <h3 role="status" className="flex items-center gap-2 font-semibold"><CheckCircle2 className="size-6 text-emerald-600" />{text("تم حفظ تأكيد الاستلام", "Receipt confirmed")}</h3>
      <p className="text-sm">{row.can_view_document ? text("نزّل نسختك قبل إغلاق البوابة. لحماية الهوية، المستند متاح في جلسة التوقيع فقط.", "Download your copy before closing. To protect your ID, the document is only available in the signing session.")
        : text("حُفظ التوقيع سابقًا. لحماية بيانات المستلم لا تظهر نسخة الهوية في جلسة أخرى.", "Already signed. The recipient’s ID is private to the signing session.")}</p>
      {row.can_view_document && <Button type="button" className="h-auto min-h-11 gap-2 whitespace-normal" disabled={busy} onClick={() => void openDocument()}>
        <FileCheck2 className="size-4" />{text("معاينة وتنزيل مستند التسليم النهائي", "View and download final delivery document")}
      </Button>}
    </div> : row && error !== "changed" && <RecipientForm key={row.digest + language} row={row} language={language} busy={busy} onConfirm={input => void openDocument(input)} />}
    {error && <div role="alert" className="space-y-2 rounded-lg border border-destructive/30 p-3 text-sm">
      <p>{error === "changed" ? text("تغيّر المحضر أو سبق تأكيد الاستلام. حدّث البيانات قبل المتابعة.", "The record changed or was already confirmed. Reload before continuing.")
        : error === "confirm" ? text("تعذّر التحقق من حفظ التأكيد. تحقّق من الحالة قبل إعادة التوقيع.", "Confirmation could not be verified. Check its status before signing again.")
          : error === "document" ? text("تعذّر فتح المستند. حاول مرة أخرى في جلسة التوقيع.", "The document could not be opened. Retry in the signing session.")
            : text("تعذّر التحقق من محضر التسليم المطلوب. حدّث البيانات أو تواصل مع الورشة.", "The requested handover could not be verified. Retry or contact the workshop.")}</p>
      <Button type="button" variant="outline" className="min-h-11 gap-2" disabled={busy} onClick={() => setRetry(n => n + 1)}>
        <RotateCw className="size-4" />{text("تحديث حالة التسليم", "Refresh delivery status")}
      </Button>
    </div>}
    <PdfPreviewDialog open={!!preview} htmlContent={preview} onOpenChange={open => { if (!open) setPreview(""); }}
      title={text("مستند التسليم النهائي", "Final delivery document")} fileName={"delivery-" + receipt} allowShare={false} allowDataExport={false} />
  </Card>;
}
