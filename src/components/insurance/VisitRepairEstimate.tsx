import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { Calculator, Download, FileText, Loader2, Mail } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import PdfFileLinks from "@/components/PdfFileLinks";
import { CLAIM_ESTIMATE_STATUS_META, hashClaimEstimateContent, readClaimEstimateLifecycle } from "@/lib/claimEstimateLifecycle";
import { downloadPdfBlob } from "@/lib/pdfFileDownload";
import { queryKeys } from "@/lib/queryKeys";
import {
  canUpdateEstimate, estimateDraft, estimatePatch, loadVisitEstimate, saveVisitEstimate, verifyVisitEstimateNumber,
  type EstimateDraft, type VisitEstimate, type VisitEstimateScope,
} from "@/lib/visitRepairEstimate";
import { parseMoneyInput } from "@/lib/formatters/numberFormat";

const PdfPreviewDialog = lazy(() => import("@/components/PdfPreviewDialog"));
const UplItemsEditor = lazy(() => import("@/components/insurance/UplItemsEditor"));

interface Props {
  tenantId: string;
  entryId: string;
  vehicleId?: string | null;
  claimId?: string | null;
  sourceEntryId?: string;
  userId?: string;
  allowWrite: boolean;
  blocked: boolean;
  initialOpen?: boolean;
  onSend?: () => void;
}

export default function VisitRepairEstimate({ tenantId, entryId, vehicleId, claimId, sourceEntryId, blocked, ...props }: Props) {
  const { i18n } = useTranslation();
  const en = i18n.language.startsWith("en");
  const scope = useMemo(() => claimId && vehicleId ? { tenantId, entryId, vehicleId, claimId, sourceEntryId } : null,
    [tenantId, entryId, vehicleId, claimId, sourceEntryId]);
  if (blocked || (claimId && !vehicleId)) return (
    <Button className="min-h-11 gap-2" variant="outline" disabled>
      <Calculator size={16} />{en ? "Estimate · Verify visit link" : "التقدير · تحقق من ربط الزيارة"}
    </Button>
  );
  if (!scope) return props.allowWrite ? (
    <Button asChild className="min-h-11 gap-2" variant="outline">
      <Link to="/insurance/independent-estimates"><Calculator size={16} />
        {en ? "Independent estimates · No linked claim" : "تقديرات مستقلة · لا توجد مطالبة مرتبطة"}
      </Link>
    </Button>
  ) : null;
  return <EstimateActions scope={scope} en={en} {...props} />;
}

type Action = "open" | "create" | "autosave" | "save" | "preview" | "download" | "close" | "send";
type PreparedPdf = { html: string; fileName: string; blob: Blob; language: string };

function EstimateActions({ scope, userId, allowWrite, onSend, initialOpen, en }: Pick<Props, "userId" | "allowWrite" | "onSend" | "initialOpen"> & {
  scope: VisitEstimateScope; en: boolean;
}) {
  const queryClient = useQueryClient();
  const language = en ? "en" : "ar";
  const title = en ? "Repair estimate" : "تقدير الإصلاح";
  const [open, setOpen] = useState(false);
  const [record, setRecord] = useState<VisitEstimate>();
  const [draft, setDraft] = useState<EstimateDraft>();
  const [baseline, setBaseline] = useState<EstimateDraft>();
  const [busy, setBusy] = useState<Action>();
  const [failure, setFailure] = useState<string>();
  const [auditWarning, setAuditWarning] = useState(false);
  const [refreshPdf, setRefreshPdf] = useState(false);
  const [localOnly, setLocalOnly] = useState(false);
  const [pdf, setPdf] = useState<PreparedPdf>();
  const [preview, setPreview] = useState(false);
  const running = useRef(false);
  const mounted = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const lifecycle = readClaimEstimateLifecycle(record?.claim);
  const editable = allowWrite && record && !record.cancelled && canUpdateEstimate(record.claim);
  const patch = draft && estimatePatch(draft);
  const dirty = !!draft && JSON.stringify(draft) !== JSON.stringify(baseline);
  const created = !!lifecycle.estimateNumber;
  const changingType = draft?.type !== baseline?.type;
  const ready = !!record && created && !dirty && !busy && !failure;
  const currentPdf = !dirty && pdf?.language === language ? pdf : undefined;

  const dismiss = useCallback(() => {
    setOpen(false); setDraft(undefined); setRecord(undefined); setBaseline(undefined); setPdf(undefined);
    setFailure(undefined); setAuditWarning(false); setRefreshPdf(false); setLocalOnly(false);
  }, []);

  const run = useCallback(async (action: Action) => {
    if (running.current) return;
    running.current = true;
    setBusy(action);
    setFailure(undefined);
    setLocalOnly(false);
    setPdf(undefined);
    let step = "read";
    const invalidate = () => {
      const id = scope.claimId;
      for (const queryKey of [queryKeys.insuranceClaims.all, queryKeys.insuranceEstimates.all,
        queryKeys.claimDocuments(id), queryKeys.claimMedia.list(id), queryKeys.claimAudit(id),
        queryKeys.claimArchive(id), queryKeys.insuranceDocumentsArchive,
        queryKeys.claimTimeline(id), queryKeys.claimEstimateNumber(scope.tenantId, id)]) {
        void queryClient.invalidateQueries({ queryKey, refetchType: "none" });
      }
    };
    try {
      let current = record;
      if (!open || action === "open") {
        current = await loadVisitEstimate(scope);
        if (!mounted.current) return;
        const values = estimateDraft(current.claim);
        setRecord(current);
        setBaseline(values);
        setDraft(values);
        if (action === "open" || !current.claim.claim_estimate_number) {
          setOpen(true);
          return;
        }
      }
      if (!current) return;
      if (action === "autosave" || action === "save" || action === "create" || (action === "close" && dirty)) {
        if (!allowWrite || !draft || current.cancelled) return;
        step = "save";
        const { saved, auditSaved } = await saveVisitEstimate(scope, current.claim, draft, userId);
        invalidate();
        if (!mounted.current) return;
        current = saved;
        setRecord(saved);
        setBaseline(draft);
        setRefreshPdf(true);
        if (!auditSaved) setAuditWarning(true);
        if (action === "autosave") return;
      }
      step = "number";
      const { latest, number } = await verifyVisitEstimateNumber(scope, current, action === "create");
      if (!mounted.current) return;
      setRecord(latest);
      if (action === "send" && !refreshPdf) {
        dismiss();
        onSend?.();
        return;
      }
      if (action === "create") invalidate();
      step = "pdf";
      const { buildRepairEstimateHtml, loadRepairEstimateTerms, saveRepairEstimatePdf, renderRepairEstimatePdf, isCurrentRepairEstimate } = await import("@/lib/repairEstimate");
      const html = buildRepairEstimateHtml(latest.claim, { number, language, terms: await loadRepairEstimateTerms() });
      const fileName = `Estimate-${number.replace(/[^A-Za-z0-9._-]/g, "_")}`;
      let blob: Blob;
      const renditionOnly = isCurrentRepairEstimate(latest.claim)
        && await hashClaimEstimateContent(html) !== latest.claim.claim_estimate_content_hash;
      if (allowWrite && !latest.cancelled && canUpdateEstimate(latest.claim) && !renditionOnly) {
        try {
          const stored = await saveRepairEstimatePdf({ claimId: scope.claimId, number, html, expectedUpdatedAt: latest.claim.updated_at });
          invalidate();
          const verified = await loadVisitEstimate(scope);
          if (verified.claim.updated_at !== stored.updatedAt || verified.claim.claim_estimate_storage_path !== stored.path
            || verified.claim.claim_estimate_number !== number) throw new Error("VISIT_ESTIMATE_STALE");
          setRecord(verified);
          setRefreshPdf(false);
          blob = stored.blob;
        } catch (error) {
          // Older deployments may lack the guarded archive RPC. Never write
          // another file as a fallback or mark a local export as archived.
          const code = (error as { code?: string })?.code;
          if (!["PGRST202", "42883"].includes(code) || action === "send" || action === "close") throw error;
          setLocalOnly(true);
          blob = await renderRepairEstimatePdf(html, number);
        }
      } else {
        blob = await renderRepairEstimatePdf(html, number);
      }
      if (!mounted.current) return;
      if (action === "close" || action === "send") {
        dismiss();
        if (action === "send") onSend?.();
        return;
      }
      setPdf({ html, fileName, blob, language });
      if (action === "download") downloadPdfBlob(blob, fileName + ".pdf");
      else if (action !== "save") setPreview(true);
    } catch (error) {
      if (!mounted.current) return;
      const code = (error as { message?: string })?.message;
      setFailure(code?.includes("ESTIMATE_STALE") ? "stale" : code === "VISIT_ESTIMATE_LINK" ? "read"
        : code === "VISIT_ESTIMATE_NUMBER" ? "number" : step);
    } finally {
      running.current = false;
      if (mounted.current) setBusy(undefined);
    }
  }, [allowWrite, dirty, dismiss, draft, language, onSend, open, queryClient, record, refreshPdf, scope, userId]);

  const openedFromRegister = useRef(false);
  useEffect(() => {
    if (!initialOpen || openedFromRegister.current) return;
    openedFromRegister.current = true;
    void run("open");
  }, [initialOpen, run]);

  // Serialize saves. Edits made during a write stay in the form and get their
  // own debounce against the version returned by that write.
  useEffect(() => {
    if (!open || !editable || !created || !dirty || !patch || busy || failure || changingType) return;
    const timer = window.setTimeout(() => void run("autosave"), 900);
    return () => window.clearTimeout(timer);
  }, [open, editable, created, dirty, patch, busy, failure, changingType, run]);

  const confirmDiscard = () => !dirty || window.confirm(en ? "Discard unsaved estimate changes?" : "تجاهل تعديلات التقدير غير المحفوظة؟");
  const close = () => {
    if (running.current) return;
    if (editable && created && !failure && !localOnly && !changingType && patch && (dirty || refreshPdf)) {
      void run("close");
    } else if (confirmDiscard()) dismiss();
  };
  const warning = failure && <div role="alert" className="space-y-1 text-sm text-destructive">
    <p>{failure === "stale" ? (en ? "The claim changed. Reload before editing." : "تغيّرت المطالبة. أعد تحميلها قبل التعديل.")
      : failure === "number" ? (en ? "Check the estimate number in the claim before proceeding." : "تحقق من رقم التقدير في المطالبة قبل المتابعة.")
      : failure === "pdf" ? (en ? "PDF preparation could not be verified. Reload and retry." : "تعذّر تأكيد تجهيز ملف PDF. أعد التحميل وحاول مجددًا.")
      : failure === "save" ? (en ? "Cloud save not confirmed. Review before retrying." : "لم يتأكد الحفظ السحابي. راجع البيانات قبل إعادة المحاولة.")
      : (en ? "Unable to verify the claim and visit link." : "تعذّر التحقق من ارتباط المطالبة بالزيارة.")}</p>
    <Button variant="outline" className="min-h-11" onClick={() => { if (confirmDiscard()) void run("open"); }}>{en ? "Reload" : "إعادة تحميل"}</Button>
  </div>;
  const links = currentPdf && <>
    {localOnly && <p role="alert" className="text-sm">{en ? "Local PDF only. Cloud archive unavailable." : "ملف PDF محلي فقط. تعذّر حفظ الملف السحابي."}</p>}
    <PdfFileLinks blob={currentPdf.blob} fileName={currentPdf.fileName + ".pdf"} />
  </>;
  const download = <Button variant="outline" className="min-h-11 gap-2" disabled={open ? !ready : !!busy}
    onClick={() => void run("download")}>{busy === "download" ? <Loader2 className="animate-spin" size={16} /> : <Download size={16} />}
    {en ? "Download estimate" : "تحميل التقدير"}</Button>;
  return <>
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <Button className="min-h-11 gap-2" variant="outline" disabled={!!busy} onClick={() => void run("open")}>
        {busy === "open" ? <Loader2 className="animate-spin" size={16} /> : <Calculator size={16} />}{title}
      </Button>
      {download}
      {!open && <>{warning}{links}</>}
    </div>
    <Dialog open={open} onOpenChange={next => { if (!next) close(); }}>
      <DialogContent layout="safe" dir={en ? "ltr" : "rtl"} className="sm:max-w-3xl">
        <DialogHeader className="pe-10 text-start">
          <DialogTitle>{title} <bdi>{lifecycle.estimateNumber}</bdi></DialogTitle>
          <DialogDescription>{en ? "Claim" : "المطالبة"} <bdi>{record?.claim.claim_number}</bdi> · {CLAIM_ESTIMATE_STATUS_META[lifecycle.status][language]}</DialogDescription>
        </DialogHeader>
        {draft && <fieldset disabled={!editable || !!busy && busy !== "autosave" || failure === "stale"} className="min-w-0 space-y-4">
          <div className="grid gap-3 sm:grid-cols-3">
            <label className="grid gap-1 text-sm">{en ? "Method" : "نوع التقدير"}
              <select className="h-11 rounded-md border bg-background px-2" value={draft.type} onChange={event => {
                const type = event.target.value as EstimateDraft["type"];
                setDraft({ ...draft, type });
              }}>
                <option value="auto">{en ? "Initial estimate" : "تقدير أولي"}</option>
                <option value="lump_sum">{en ? "Lump Sum" : "مبلغ مقطوع"}</option>
                <option value="upl">{en ? "UPL items" : "بنود UPL"}</option>
              </select>
            </label>
            <label className="grid gap-1 text-sm">{en ? "Estimate date" : "تاريخ التقدير"}
              <Input className="h-11 min-w-0" type="date" value={draft.date} onChange={event => setDraft({ ...draft, date: event.target.value })} />
            </label>
            <label className="grid gap-1 text-sm">{en ? "Estimate (OMR)" : "قيمة التقدير (ر.ع.)"}
              <Input className="h-11" dir="ltr" inputMode="decimal" readOnly={draft.type === "upl"}
                value={draft.type === "upl" ? patch?.estimated_cost.toFixed(3) ?? "" : draft.amount}
                onChange={event => setDraft({ ...draft, amount: event.target.value })} />
            </label>
          </div>
          {draft.type === "upl" && <Suspense fallback={<Loader2 className="animate-spin" />}>
            <UplItemsEditor items={draft.items} readOnly={!editable} suggestedAmount={parseMoneyInput(draft.amount)}
              onChange={items => setDraft({ ...draft, items })} />
          </Suspense>}
        </fieldset>}
        <p className="text-sm text-muted-foreground" role="status">
          {busy ? (en ? "Working…" : "جارٍ التجهيز…")
            : !editable && !created ? (en ? "No estimate issued. Read only." : "لم يصدر تقدير. للقراءة فقط.")
            : !editable ? (en ? "Read only" : "للقراءة فقط")
            : !patch ? (en ? "Check the date, amount and items." : "تحقق من التاريخ والمبلغ والبنود.")
            : !created ? (en ? "Create to save this estimate to the linked claim." : "عند الإنشاء يُحفظ التقدير في المطالبة المرتبطة.")
            : changingType ? (en ? "Save to confirm the method change. Leaving UPL removes its items." : "احفظ لتأكيد تغيير النوع. مغادرة UPL تزيل بنوده.")
            : dirty ? (en ? "Unsaved changes" : "تعديلات غير محفوظة")
            : (en ? "Changes save automatically. Preview, download or close to refresh the PDF." : "تُحفظ التعديلات تلقائيًا، ويتحدّث الملف عند المعاينة أو التحميل أو الإغلاق.")}
        </p>
        {auditWarning && <p role="alert">{en ? "Estimate saved. Audit entry not confirmed." : "حُفظت بيانات التقدير وتعذّر تأكيد سجل التدقيق."}</p>}
        {warning}
        <div className="flex flex-wrap gap-2">
          {editable && (!created || dirty) && <Button className="min-h-11" disabled={!!busy || !patch || !!failure && failure !== "save"}
            onClick={() => void run(created ? "save" : "create")}>{created ? (en ? "Save" : "حفظ") : (en ? "Create and preview" : "إنشاء ومعاينة")}</Button>}
          {created && <><Button className="min-h-11 gap-2" disabled={!ready} onClick={() => void run("preview")}>
            <FileText size={16} />{en ? "Preview and print" : "معاينة وطباعة"}</Button>{download}</>}
          {created && onSend && <Button className="min-h-11 gap-2" variant="outline" disabled={!ready || record?.cancelled || localOnly}
            onClick={() => void run("send")}><Mail size={16} />{en ? "Engineer email" : "إرسال للمهندس"}</Button>}
          <Button variant="outline" className="min-h-11" disabled={!!busy} onClick={close}>
            {en ? "Done" : "تم"}</Button>
        </div>
        {links}
      </DialogContent>
    </Dialog>
    {currentPdf && preview && <Suspense fallback={<Loader2 className="animate-spin" />}>
      <PdfPreviewDialog open onOpenChange={setPreview} title={title} htmlContent={currentPdf.html}
        fileName={currentPdf.fileName} preparedBlob={currentPdf.blob} allowShare={false} />
    </Suspense>}
  </>;
}
