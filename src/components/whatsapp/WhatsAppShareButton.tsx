// زر/حوار موحّد لمشاركة مستند PDF عبر واتساب من أي مكان في الموقع.
// - يدعم منتقي بادئة الدولة (يُقرأ افتراضياً من الإعدادات).
// - يضع رقم العميل تلقائياً ويسمح بإرسال نفس الرسالة لرقم آخر عبر تبويب.
// - يُحوّل HTML إلى PDF حقيقي ثم يرفعه ويأخذ رابطاً موقّعاً.
// - يعرض خيار الورشة المحفوظ ويفصل مشاركة الرابط اليدوية عن إرسال الملف عبر المزوّد.

import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useWhatsAppMode } from "@/lib/messaging/whatsappMode";
import { withWhatsAppWindow } from "@/lib/messaging/whatsappDraft";
import { toEnglishDigits } from "@/lib/formatters/numberFormat";
import { MessageCircle, Send, Loader2, Copy, ExternalLink, CheckCircle2, User2, Phone } from "lucide-react";
import { Button } from "@/components/ui/button";
import { buttonVariants } from "@/components/ui/buttonVariants";
import { ResponsiveDialog, ResponsiveDialogHeader, ResponsiveDialogTitle, ResponsiveDialogDescription } from "@/components/ui/responsive-dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { htmlToPdfBlob, uploadPdfBlob, isMetaWhatsAppEnabled, sendPdfViaMetaCloud, openWhatsAppShareLink } from "@/lib/whatsappShare";
import { normalizePhone } from "@/lib/phoneUtils";
import { COUNTRY_DIALS, getDefaultCountryCode, splitPhone } from "@/lib/countries";

interface Props {
  triggerLabel?: string;
  triggerClassName?: string;
  triggerVariant?: "default" | "outline" | "ghost" | "secondary";
  size?: "default" | "sm" | "lg" | "icon";
  iconOnly?: boolean;
  /** HTML to convert to PDF (preferred) */
  htmlContent?: string;
  /** Or pass a ready-made Blob */
  blob?: Blob;
  prepareSharedPdf?: () => Promise<import("@/lib/whatsappShare").UploadPdfResult>;
  fileBaseName: string;
  subFolder?: string;
  /** رقم العميل المرتبط بالمستند — تُستخرج منه البادئة والرقم تلقائياً */
  defaultPhone?: string;
  defaultMessage?: string;
  recipientName?: string;
  title?: string;
}

type Mode = "customer" | "other";

function PhoneRow({
  country, setCountry, local, setLocal,
}: {
  country: string; setCountry: (v: string) => void;
  local: string; setLocal: (v: string) => void;
}) {
  const { i18n } = useTranslation();
  const en = i18n.language.startsWith("en");
  return (
    <div className="flex gap-2" dir="ltr">
      <Select value={country} onValueChange={setCountry}>
        <SelectTrigger className="w-[120px] bg-secondary border-border text-xs">
          <SelectValue />
        </SelectTrigger>
        <SelectContent className="max-h-[300px]">
          {COUNTRY_DIALS.map(c => (
            <SelectItem key={c.iso} value={c.code} className="text-xs">
                <span className="me-1">{c.flag}</span>+{c.code} <span className="text-muted-foreground ms-1">{en ? c.nameEn : c.nameAr}</span>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Input
        dir="ltr"
        inputMode="tel"
        placeholder={en ? "Local phone number" : "رقم بدون البادئة"}
        value={local}
        onChange={(e) => setLocal(toEnglishDigits(e.target.value).replace(/\D/g, ""))}
        className="bg-secondary border-border flex-1"
      />
    </div>
  );
}

export default function WhatsAppShareButton({
  triggerLabel,
  triggerClassName,
  triggerVariant = "outline",
  size = "sm",
  iconOnly = false,
  htmlContent,
  blob,
  prepareSharedPdf,
  fileBaseName,
  subFolder = "shared",
  defaultPhone = "",
  defaultMessage = "",
  recipientName,
  title,
}: Props) {
  const { i18n } = useTranslation();
  const en = i18n.language.startsWith("en");
  const sendMode = useWhatsAppMode();
  const manual = sendMode === "manual";
  const dialogTitle = title || (en ? "Share via WhatsApp" : "إرسال عبر واتساب");
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<Mode>("customer");

  // Customer phone (from prop)
  const [custCountry, setCustCountry] = useState<string>(getDefaultCountryCode());
  const [custLocal, setCustLocal] = useState<string>("");
  // Other phone
  const [otherCountry, setOtherCountry] = useState<string>(getDefaultCountryCode());
  const [otherLocal, setOtherLocal] = useState<string>("");

  const [msg, setMsg] = useState(defaultMessage);
  const [busy, setBusy] = useState(false);
  const [doneUrl, setDoneUrl] = useState<string | null>(null);
  const [metaReady, setMetaReady] = useState(false);

  useEffect(() => {
    if (!open) return;
    const split = splitPhone(defaultPhone);
    setCustCountry(split.country);
    setCustLocal(split.local);
    setOtherCountry(getDefaultCountryCode());
    setOtherLocal("");
    setMsg(defaultMessage);
    setDoneUrl(null);
    setMode(split.local ? "customer" : "other");
  }, [open, defaultPhone, defaultMessage]);

  useEffect(() => {
    let current = true;
    setMetaReady(false);
    if (open && !manual) void isMetaWhatsAppEnabled().then(value => { if (current) setMetaReady(value); });
    return () => { current = false; };
  }, [open, manual]);

  const phoneClean = useMemo(() => {
    const c = mode === "customer" ? custCountry : otherCountry;
    const l = mode === "customer" ? custLocal : otherLocal;
    if (!l) return "";
    return normalizePhone(`+${c}${l.replace(/^0+/, "")}`);
  }, [mode, custCountry, custLocal, otherCountry, otherLocal]);

  async function buildBlob(): Promise<Blob | null> {
    if (blob) return blob;
    if (htmlContent) {
      try { return await htmlToPdfBlob(htmlContent, fileBaseName); }
      catch { toast.error(en ? "Could not create the PDF." : "تعذّر إنشاء PDF."); return null; }
    }
    toast.error(en ? "No document to share." : "لا يوجد محتوى لإرساله");
    return null;
  }

  async function handleSend() {
    if (busy || !phoneClean || (!manual && !metaReady)) return;
    setBusy(true);
    try {
      await withWhatsAppWindow(sendMode, async intent => {
        const b = prepareSharedPdf ? null : await buildBlob();
        if (!prepareSharedPdf && !b) return;
        const uploaded = prepareSharedPdf ? await prepareSharedPdf() : await uploadPdfBlob(b!, fileBaseName, subFolder);
        if (!uploaded?.url) throw new Error(en ? "Document upload failed." : "تعذّر رفع الملف.");
        setDoneUrl(uploaded.url);
        if (manual) {
          await openWhatsAppShareLink({ phone: phoneClean, caption: msg, pdfUrl: uploaded.url }, intent);
          return;
        }
        const result = await sendPdfViaMetaCloud({ to: phoneClean, pdfUrl: uploaded.url, fileName: uploaded.fileName,
          caption: msg || undefined, storagePath: uploaded.path, fileSize: uploaded.size });
        if (!result.ok) throw new Error(result.error);
        toast.success(en ? "WhatsApp accepted the PDF." : "قبل واتساب ملف PDF.");
      });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : en ? "Unable to share the PDF." : "تعذّرت مشاركة الملف.");
    } finally {
      setBusy(false);
    }
  }

  function copyLink() {
    if (!doneUrl) return;
    navigator.clipboard.writeText(doneUrl);
    toast.success(en ? "Link copied" : "تم نسخ الرابط");
  }

  const hasCustomerPhone = !!custLocal;

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className={cn(
          buttonVariants({ variant: triggerVariant, size }),
          "gap-1.5 text-emerald-600 hover:text-emerald-500 border-emerald-500/30 hover:border-emerald-500/60 hover:bg-emerald-500/10",
          triggerClassName,
        )}
        title={dialogTitle}
      >
        <MessageCircle size={size === "icon" ? 16 : 14} />
        {!iconOnly && <span>{triggerLabel || (en ? "WhatsApp" : "واتساب")}</span>}
      </button>

      <ResponsiveDialog open={open} onOpenChange={setOpen}>
        <ResponsiveDialogHeader>
          <ResponsiveDialogTitle className="flex items-center gap-2">
            <MessageCircle size={16} className="text-emerald-500" />
            {dialogTitle}
          </ResponsiveDialogTitle>
          {recipientName && (
            <ResponsiveDialogDescription>
              {en ? "Customer" : "العميل"} <b>{recipientName}</b>
              {hasCustomerPhone && <> — +{custCountry} {custLocal}</>}
            </ResponsiveDialogDescription>
          )}
        </ResponsiveDialogHeader>

        <div className="space-y-3 p-1">
          <Tabs value={mode} onValueChange={(v) => setMode(v as Mode)}>
            <TabsList className="grid grid-cols-2 w-full">
              <TabsTrigger value="customer" className="gap-1.5 text-xs">
                <User2 size={12} /> {en ? "Customer" : "رقم العميل"}
              </TabsTrigger>
              <TabsTrigger value="other" className="gap-1.5 text-xs">
                <Phone size={12} /> {en ? "Other number" : "رقم آخر"}
              </TabsTrigger>
            </TabsList>

            <TabsContent value="customer" className="space-y-1.5 mt-3">
              <Label className="text-xs">{en ? "Country code and phone" : "بادئة الدولة + الرقم"}</Label>
              <PhoneRow country={custCountry} setCountry={setCustCountry} local={custLocal} setLocal={setCustLocal} />
              {!hasCustomerPhone && (
                <p className="text-xs text-amber-600">{en ? "No saved number. Enter the phone number." : "لا يوجد رقم محفوظ لهذا العميل. أدخل الرقم يدويًا."}</p>
              )}
            </TabsContent>

            <TabsContent value="other" className="space-y-1.5 mt-3">
              <Label className="text-xs">{en ? "Other recipient" : "إرسال نفس الرسالة لرقم آخر"}</Label>
              <PhoneRow country={otherCountry} setCountry={setOtherCountry} local={otherLocal} setLocal={setOtherLocal} />
              <p className="text-[10px] text-muted-foreground">
                {en ? "Check that the recipient may view this document." : "تأكد أن المستلم مخوّل بالاطلاع على هذا المستند."}
              </p>
            </TabsContent>
          </Tabs>

          <div className="rounded-md border border-border bg-secondary/40 px-2.5 py-1.5 text-[11px]">
            {phoneClean
              ? <>{en ? "Recipient" : "المستلم"} <b dir="ltr">+{phoneClean}</b></>
              : <span className="text-muted-foreground">{en ? "Enter a recipient phone number." : "أدخل رقم المستلم."}</span>}
          </div>

          <div className="space-y-1">
            <Label className="text-xs">{en ? "Message (optional)" : "رسالة مرافقة (اختياري)"}</Label>
            <Textarea
              rows={4}
              value={msg}
              onChange={(e) => setMsg(e.target.value)}
              placeholder={en ? "Add a message…" : "اكتب رسالة قصيرة لمرافقة الملف…"}
              disabled={busy}
              className="bg-secondary border-border text-sm"
              dir="auto"
            />
          </div>

          <div className="rounded-lg border border-border p-2.5 bg-secondary/30 text-[11px] text-muted-foreground space-y-1">
            <div><b>{fileBaseName}.pdf</b></div>
            <div>{manual
              ? en ? "Review the private document link in WhatsApp and press Send." : "راجع رابط الملف المؤقت واضغط إرسال داخل واتساب."
              : metaReady ? en ? "Send the PDF directly through Meta." : "إرسال ملف PDF مباشرة عبر Meta."
                : en ? "Check the provider or select manual sending in Integrations." : "تحقق من المزوّد أو اختر التأكيد اليدوي في إعدادات التكاملات."}
            </div>
          </div>

          {doneUrl && (
            <div className="flex items-center gap-2 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-2 text-xs text-emerald-500">
              <CheckCircle2 size={14} />
              <span className="flex-1 truncate">{en ? "PDF uploaded" : "تم رفع الملف"}</span>
              <Button size="icon" variant="ghost" className="h-10 w-10" onClick={copyLink} title={en ? "Copy link" : "نسخ"}><Copy size={14} /></Button>
              <a href={doneUrl} target="_blank" rel="noopener noreferrer" className="h-10 w-10 inline-flex items-center justify-center rounded hover:bg-emerald-500/20" title={en ? "Open" : "فتح"}><ExternalLink size={14} /></a>
            </div>
          )}

          <div className="flex flex-col-reverse sm:flex-row gap-2 pt-1">
            <Button variant="outline" onClick={() => setOpen(false)} className="flex-1">{en ? "Cancel" : "إلغاء"}</Button>
            <Button onClick={handleSend} disabled={busy || !phoneClean || (!manual && !metaReady)}
              className="min-h-11 flex-1 gap-2 bg-emerald-700 text-white hover:bg-emerald-800">
              {busy ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />}
              {manual ? en ? "Open WhatsApp with link" : "فتح واتساب مع الرابط" : en ? "Send via Meta" : "إرسال عبر Meta"}
            </Button>
          </div>
        </div>
      </ResponsiveDialog>
    </>
  );
}
