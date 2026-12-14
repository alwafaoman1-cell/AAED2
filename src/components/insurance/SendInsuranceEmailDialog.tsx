import { useTranslation } from "react-i18next";
import { useMemo, useState } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Badge } from "@/components/ui/badge";
import { Mail, Paperclip, Image as ImageIcon, FileText, Copy, ExternalLink } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";

type PreparedEstimate = { url: string; path: string; revision: number };
type SavedDoc = { id: string; file_path: string; category: string; created_at: string };

interface Props {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  defaultEmail?: string;
  defaultCc?: string;
  claimNumber: string;
  insuranceCompany: string;
  vehiclePlate?: string;
  vehicleInfo?: string;
  damagePhotos: string[];
  /** ملفات أمر العمل المرتبط (قبل/بعد) إن وجدت */
  workOrderPhotos?: string[];
  /** قائمة PDF المحفوظة في أرشيف المطالبة (تقدير/ملخص/فاتورة/قبل-بعد) */
  savedDocs: SavedDoc[];
  /** Seal the exact revision before returning its signed link. */
  buildAndSaveEstimatePdf?: (path?: string) => Promise<PreparedEstimate | null>;
  /** يبني PDF الملخص الشامل ويحفظه ويعيد الرابط العام */
  buildAndSaveSummaryPdf?: () => Promise<string | null>;
  /** Manual confirmation after handoff, bound to the frozen revision. */
  onEstimateSent?: (ref: PreparedEstimate) => Promise<void>;
}

const PUBLIC_BUCKET = "insurance-docs";

const publicUrl = async (path: string) => {
  const { data } = await supabase.storage.from(PUBLIC_BUCKET).createSignedUrl(path, 60 * 60 * 24 * 7);
  return data?.signedUrl ?? "";
};

const arabicLabel = (c: string) =>
  ({
    claim_estimate: "تقدير المطالبة",
    claim_summary: "ملخص المطالبة",
    insurance_invoice: "فاتورة تأمين",
    before_after: "تقرير قبل/بعد",
    inspection_report: "تقرير الفحص",
  } as Record<string, string>)[c] ?? c;

export default function SendInsuranceEmailDialog({
  open, onOpenChange,
  defaultEmail = "", defaultCc = "",
  claimNumber, insuranceCompany, vehiclePlate, vehicleInfo,
  damagePhotos, workOrderPhotos = [],
  savedDocs,
  buildAndSaveEstimatePdf, buildAndSaveSummaryPdf,
  onEstimateSent,
}: Props) {
  const { i18n } = useTranslation();
  const en = i18n.language.startsWith("en");
  const label = (ar: string, english: string) => en ? english : ar;
  const categoryLabel = (c: string) => en ? ({
    claim_estimate: "Repair estimate", claim_summary: "Claim summary", tax_invoice: "Tax invoice",
    insurance_invoice: "Insurance invoice", before_after: "Before and after", inspection_report: "Inspection report",
  } as Record<string, string>)[c] || c : arabicLabel(c);
  const [to, setTo] = useState(defaultEmail);
  const [cc, setCc] = useState(defaultCc);
  const [subjectOverride, setSubject] = useState<string>();
  const subject = subjectOverride ?? label("تقرير المطالبة رقم ", "Claim report ") + claimNumber + " — " + insuranceCompany;
  const [includeDamage, setIncludeDamage] = useState(true);
  const [includeWorkOrder, setIncludeWorkOrder] = useState(workOrderPhotos.length > 0);
  const [includeFreshEstimate, setIncludeFreshEstimate] = useState(true);
  const [includeFreshSummary, setIncludeFreshSummary] = useState(false);
  const [selectedDocs, setSelectedDocs] = useState<Record<string, boolean>>(
    () => Object.fromEntries(savedDocs.slice(0, 3).map((d) => [d.id, true]))
  );
  const [extraNote, setExtraNote] = useState("");
  const [busy, setBusy] = useState(false);

  const damageLinks = useMemo(
    () => (includeDamage ? damagePhotos.filter(Boolean) : []),
    [includeDamage, damagePhotos]
  );
  const workOrderLinks = useMemo(
    () => (includeWorkOrder ? workOrderPhotos.filter(Boolean) : []),
    [includeWorkOrder, workOrderPhotos]
  );
  const [pending, setPending] = useState<PreparedEstimate | null>(null);
  const selected = savedDocs.filter(d => selectedDocs[d.id] && d.category !== "claim_estimate");
  const selectedEstimate = savedDocs.find(d => selectedDocs[d.id] && d.category === "claim_estimate");
  const withEstimate = includeFreshEstimate || !!selectedEstimate;

  const buildBody = (allDocs: { url: string; label: string }[]) => {
    const lines: string[] = [];
    lines.push(label(`السلام عليكم،`, `Dear team,`));
    lines.push(``);
    lines.push(label(`نرفق لكم تقرير المطالبة رقم ${claimNumber} الخاصة بشركة ${insuranceCompany}.`, `Please find the report for claim ${claimNumber} with ${insuranceCompany}.`));
    if (vehicleInfo || vehiclePlate) {
      lines.push(label(`المركبة: ${[vehicleInfo, vehiclePlate].filter(Boolean).join(" — ")}`, `Vehicle: ${[vehicleInfo, vehiclePlate].filter(Boolean).join(" — ")}`));
    }
    lines.push(``);
    if (allDocs.length) {
      lines.push(label(`📎 المستندات المرفقة:`, `📎 Documents`));
      allDocs.forEach((d, i) => lines.push(`  ${i + 1}. ${d.label}: ${d.url}`));
      lines.push(``);
    }
    if (damageLinks.length) {
      lines.push(label(`📷 صور الفحص/الأضرار (${damageLinks.length}):`, `📷 Inspection photos (${damageLinks.length})`));
      damageLinks.forEach((u, i) => lines.push(`  ${i + 1}. ${u}`));
      lines.push(``);
    }
    if (workOrderLinks.length) {
      lines.push(label(`🛠️ صور أمر العمل (قبل/بعد) (${workOrderLinks.length}):`, `🛠️ Work order photos (${workOrderLinks.length})`));
      workOrderLinks.forEach((u, i) => lines.push(`  ${i + 1}. ${u}`));
      lines.push(``);
    }
    if (extraNote.trim()) {
      lines.push(label(`📝 ملاحظات:`, `📝 Notes`));
      lines.push(extraNote.trim());
      lines.push(``);
    }
    lines.push(label(`للاستفسار يرجى الرد على هذا البريد.`, `Please reply to this email with any questions.`));
    lines.push(label(`مع التحية،`, `Kind regards,`));
    return lines.join("\n");
  };

  const prepareBody = async () => {
    const docs = await Promise.all(selected.map(async d => {
      const url = await publicUrl(d.file_path);
      if (!url) throw new Error(label("تعذّر تجهيز أحد المستندات المحددة.", "Could not prepare a selected document."));
      return { url, label: categoryLabel(d.category) };
    }));
    if (includeFreshSummary && buildAndSaveSummaryPdf) {
      const url = await buildAndSaveSummaryPdf();
      if (!url) throw new Error(label("تعذّر تجهيز ملخص المطالبة.", "Could not prepare the claim summary."));
      docs.push({ url, label: label("ملخص المطالبة (أحدث نسخة)", "Latest claim summary") });
    }
    const estimate = withEstimate ? await buildAndSaveEstimatePdf?.(includeFreshEstimate ? undefined : selectedEstimate?.file_path) : null;
    if (withEstimate && !estimate) throw new Error(label("تعذر تجهيز التقدير. لم يتم تسجيل الإرسال.", "Estimate unavailable. Sending has not been recorded."));
    if (estimate) docs.push({ url: estimate.url, label: label("تقدير المطالبة", "Repair estimate") });
    return { body: buildBody(docs), estimate };
  };

  const handleSend = async () => {
    if (busy || !to.trim()) return;
    setBusy(true);
    try {
      const { body, estimate } = await prepareBody();
      const params = new URLSearchParams();
      params.set("subject", subject);
      params.set("body", body);
      if (cc.trim()) params.set("cc", cc.trim());
      const mailto = `mailto:${encodeURIComponent(to.trim())}?${params.toString().replace(/\+/g, "%20")}`;
      window.location.href = mailto;
      if (estimate && onEstimateSent) setPending(estimate);
      else onOpenChange(false);
    } catch (e: any) {
      toast.error(e?.message ?? label("تعذر تجهيز البريد", "Could not prepare the email."));
    } finally {
      setBusy(false);
    }
  };

  const handleCopyAll = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const { body, estimate } = await prepareBody();
      const text = `${label("إلى", "To")}: ${to}\n${label("نسخة", "CC")}: ${cc}\n${label("الموضوع", "Subject")}: ${subject}\n\n${body}`;
      await navigator.clipboard.writeText(text);
      if (estimate && onEstimateSent) setPending(estimate);
      toast.success(label("تم نسخ النص إلى الحافظة", "Message copied."));
    } catch {
      toast.error(label("تعذر تجهيز النص ونسخه. لم يتم تسجيل الإرسال.", "Copy failed. Sending has not been recorded."));
    } finally {
      setBusy(false);
    }
  };

  const totalAttached =
    selected.length +
    damageLinks.length +
    workOrderLinks.length +
    (withEstimate ? 1 : 0) +
    (includeFreshSummary ? 1 : 0);

  return (
    <Dialog open={open} onOpenChange={value => { if (!value) setPending(null); onOpenChange(value); }}>
      <DialogContent dir={en ? "ltr" : "rtl"} className="max-w-3xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-lg">
            <Mail className="text-primary" size={20} />
            {label("إرسال تقرير التأمين بالبريد", "Email insurance report")}
            <Badge variant="secondary" className="ms-2">
              {totalAttached} {label("مرفق", "attachments")}
            </Badge>
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-4">
          <div className="grid sm:grid-cols-2 gap-3">
            <div>
              <Label className="text-xs">{label("إلى (بريد شركة التأمين) *", "To (insurer email) *")}</Label>
              <Input value={to} onChange={(e) => setTo(e.target.value)} placeholder="claims@insurance.com" dir="ltr" />
            </div>
            <div>
              <Label className="text-xs">{label("نسخة (CC)", "CC")}</Label>
              <Input value={cc} onChange={(e) => setCc(e.target.value)} placeholder="optional@example.com" dir="ltr" />
            </div>
          </div>

          <div>
            <Label className="text-xs">{label("الموضوع", "Subject")}</Label>
            <Input value={subject} onChange={(e) => setSubject(e.target.value)} />
          </div>

          {/* Fresh PDFs */}
          <div className="rounded-lg border p-3 space-y-2 bg-muted/30">
            <div className="flex items-center gap-2 text-sm font-bold">
              <FileText size={14} className="text-primary" /> {label("توليد PDF حديث الآن وإرفاقه كرابط", "Create a PDF and include its link")}
            </div>
            <label className="flex items-center gap-2 text-sm cursor-pointer">
              <Checkbox checked={includeFreshEstimate} onCheckedChange={(v) => setIncludeFreshEstimate(!!v)} />
              {label("تقدير الإصلاح (أحدث نسخة — يُنشأ ويُحفظ لحظياً)", "Latest repair estimate")}
            </label>
            <label className="flex items-center gap-2 text-sm cursor-pointer">
              <Checkbox checked={includeFreshSummary} onCheckedChange={(v) => setIncludeFreshSummary(!!v)} />
              {label("ملخص المطالبة الشامل (أحدث نسخة)", "Latest full claim summary")}
            </label>
          </div>

          {/* Saved docs */}
          {savedDocs.length > 0 && (
            <div className="rounded-lg border p-3 space-y-2">
              <div className="flex items-center gap-2 text-sm font-bold">
                <Paperclip size={14} className="text-primary" /> {label("مستندات محفوظة في أرشيف المطالبة", "Archived claim documents")}
              </div>
              <div className="grid sm:grid-cols-2 gap-1.5 max-h-40 overflow-y-auto">
                {savedDocs.map((d) => (
                  <label key={d.id} className="flex items-center gap-2 text-xs cursor-pointer hover:bg-muted/50 rounded px-1.5 py-1">
                    <Checkbox
                      disabled={d.category === "claim_estimate" && includeFreshEstimate}
                      checked={!!selectedDocs[d.id] && !(d.category === "claim_estimate" && includeFreshEstimate)}
                      onCheckedChange={(v) => setSelectedDocs((s) => ({ ...s, [d.id]: !!v }))}
                    />
                    <span className="font-medium">{categoryLabel(d.category)}</span>
                    <span className="text-muted-foreground">• {new Date(d.created_at).toLocaleDateString(en ? "en-GB" : "ar-OM")}</span>
                    <button
                      type="button"
                      onClick={async () => {
                        const u = await publicUrl(d.file_path);
                        if (u) window.open(u, "_blank", "noreferrer");
                      }}
                      className="ms-auto text-primary hover:underline"
                    >
                      <ExternalLink size={12} />
                    </button>
                  </label>
                ))}
              </div>
            </div>
          )}

          {/* Photos */}
          <div className="rounded-lg border p-3 space-y-2">
            <div className="flex items-center gap-2 text-sm font-bold">
              <ImageIcon size={14} className="text-primary" /> {label("الصور", "Photos")}
            </div>
            <label className="flex items-center justify-between text-sm cursor-pointer">
              <span className="flex items-center gap-2">
                <Checkbox checked={includeDamage} onCheckedChange={(v) => setIncludeDamage(!!v)} />
                {label("صور الفحص/الأضرار", "Inspection photos")}
              </span>
              <Badge variant="outline">{damagePhotos.length}</Badge>
            </label>
            {workOrderPhotos.length > 0 && (
              <label className="flex items-center justify-between text-sm cursor-pointer">
                <span className="flex items-center gap-2">
                  <Checkbox checked={includeWorkOrder} onCheckedChange={(v) => setIncludeWorkOrder(!!v)} />
                  {label("صور أمر العمل (قبل/بعد)", "Before and after photos")}
                </span>
                <Badge variant="outline">{workOrderPhotos.length}</Badge>
              </label>
            )}
          </div>

          <div>
            <Label className="text-xs">{label("ملاحظات إضافية للبريد (اختياري)", "Additional notes (optional)")}</Label>
            <Textarea value={extraNote} onChange={(e) => setExtraNote(e.target.value)} rows={3} placeholder={label("أي ملاحظات تريد إرسالها مع التقرير…", "Notes for the recipient…")} />
          </div>

          <p className="text-[11px] text-muted-foreground bg-info/5 border border-info/20 rounded p-2">
            {label("يتم تثبيت المراجعة عند تجهيز رابطها. بعد الإرسال من تطبيق البريد، أكّد الإرسال هنا لتحديث حالة التقدير.", "The link freezes this revision. After sending the email, confirm here to update the estimate status.")}
          </p>
        </div>

        <DialogFooter className="gap-2">
          {pending && onEstimateSent ? <>
            <Button disabled={busy} variant="outline" onClick={() => setPending(null)}>{label("لم أرسل بعد", "Not sent yet")}</Button>
            <Button disabled={busy} onClick={async () => {
              setBusy(true);
              try {
                await onEstimateSent(pending);
                setPending(null);
                toast.success(label("تم تسجيل إرسال التقدير", "Estimate marked as sent."));
                onOpenChange(false);
              } catch { toast.error(label("لم يتم تسجيل الإرسال. تحقق من مراجعة التقدير والاتصال.", "Sending not confirmed. Check the estimate revision and connection.")); }
              finally { setBusy(false); }
            }}>{label("أؤكد إرسال التقدير · م", "Confirm sent · Rev. ")}{pending.revision}</Button>
          </> : <>
          <Button variant="outline" disabled={busy} onClick={handleCopyAll} className="gap-1.5">
            <Copy size={14} /> {label("نسخ النص", "Copy message")}
          </Button>
          <Button onClick={handleSend} disabled={busy || !to.trim()} className="gap-1.5">
            <Mail size={14} /> {label("فتح البريد", "Open email")}
          </Button>
          </>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
