import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRight, ChevronDown, ClipboardList, Download, Edit, ExternalLink, FileText, Loader2, Mail, MessageCircle, Printer, QrCode, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { PlateCopyButton } from "@/components/vehicle-entry/VehicleContactCopy";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useAuth } from "@/contexts/AuthContext";
import { useCan } from "@/lib/rbac";
import { queryKeys } from "@/lib/queryKeys";
import { getTemplateSettingsAsync } from "@/lib/pdfGenerator";
import { buildVehicleEntryHtml, currentVehicleEntrySignatures, getVehicleEntryPresence, getVehicleEntryVisitPurpose, getVehicleEntry, issueVehicleEntry, vehicleEntryStatusKey } from "@/lib/vehicleEntryService";
import { downloadSanitizedPdf, openAndPrintWindow, openSanitizedPdfPreviewWindow } from "@/lib/safePdfWindow";
import { printVehicleEntrySticker } from "@/lib/vehicleEntrySticker";
import { VehicleVisitControlPanel } from "./VehicleVisitControlPanel";
import { toast } from "sonner";
import { confirmedWorkshopArrival, vehicleEntryArrivalTime } from "@/lib/vehicleEntryArrival";
import { buildVehiclePreliminaryInspectionHtml } from "@/lib/vehiclePreliminaryInspectionReport";
import VehicleIntakeReceiptPanel from "@/components/vehicle-entry/VehicleIntakeReceiptPanel";
import VehicleCustomerPortalPanel from "@/components/vehicle-entry/VehicleCustomerPortalPanel";
import VehicleCustomerMessageCenter from "@/components/vehicle-entry/VehicleCustomerMessageCenter";
import { getVehicleEntryPrintSource } from "@/lib/vehicleEntryPrintSource";
import ClaimEngineerEmailDialog from "@/components/insurance/ClaimEngineerEmailDialog";
import VisitRepairEstimate from "@/components/insurance/VisitRepairEstimate";
import { persistedEntryClaimId } from "@/lib/claimEngineerEmail";
import { getVehicleVisitDetail } from "@/lib/vehicleVisitLifecycle";
import { hasConfirmedVehicleEntryWorkOrderLink } from "@/lib/vehicleEntryWorkOrderLink";
import { getReviewVisitContext, isVehicleReviewVisit } from "@/lib/vehicleReviewVisit";
import { getIntakeReceiptContext, getIntakeReceiptPermissions } from "@/lib/vehicleIntakeReceipt";
import { VehicleVisitCondition, VehicleVisitSavedSignatures, VisitField } from "@/components/vehicle-entry/VehicleVisitDetailSections";
import { VehicleVisitAttachments } from "@/components/vehicle-entry/VehicleVisitAttachments";
import { VehicleVisitNotes } from "@/components/vehicle-entry/VehicleVisitNotes";
import { VehicleVisitQuickAdd, VehicleVisitPartsExpenses } from "@/components/vehicle-entry/VehicleVisitQuickAdd";
import "@/lib/i18n/vehicleVisitDetailWorkspace";
import { isVehicleVisitAwaitingArrival, needsPhysicalIntakeCompletion } from "@/lib/vehicleVisitIntake";
import "@/lib/i18n/vehicleIntakeWizard";
import { mergeRecordedSnapshot, visitRecordedValue } from "@/lib/vehicleVisitPresentation";

function fmtDateTime(value?: string | null) {
  if (!value || !Number.isFinite(Date.parse(value))) return "—";
  return new Date(value).toLocaleString("en-GB", { timeZone: "Asia/Muscat", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
}

export default function VehicleEntryDetail() {
  const { id } = useParams(); const navigate = useNavigate(); const qc = useQueryClient();
  const openRepairEstimate = useLocation().state?.openRepairEstimate === id;
  const { user, profile, hasRole } = useAuth();
  const { i18n, t } = useTranslation(); const { t: text } = useTranslation("vehicleVisitDetailWorkspace");
  const english = i18n.language.startsWith("en");
  const canCommunicate = hasRole("admin", "manager", "insurance", "supervisor");
  const canAccessEstimates = useCan("Insurance/Claims", "Create/Edit", { strict: true });
  const [printing, setPrinting] = useState(false); const [previewing, setPreviewing] = useState(false);
  const [downloadingPdf, setDownloadingPdf] = useState(false); const [printingSticker, setPrintingSticker] = useState(false);
  const [showEngineerEmail, setShowEngineerEmail] = useState(false); const [messagesOpen, setMessagesOpen] = useState(false);
  const [tab, setTab] = useState("summary");
  const detail = useQuery({ queryKey: queryKeys.vehicleEntries.detail(id), queryFn: () => getVehicleEntry(id!), enabled: !!id, staleTime: 60_000 });
  const intakeIncomplete = needsPhysicalIntakeCompletion(detail.data);
  const visit = useQuery({ queryKey: ["vehicle_visit", "detail", id, "workspace-summary", profile?.tenant_id], queryFn: () => getVehicleVisitDetail(id!, { includeOperationalFile: false }), enabled: !!id && !!profile?.tenant_id, staleTime: 30_000 });
  const reviewContext = useQuery({ queryKey: ["vehicle-review-workspace-context", profile?.tenant_id, id], enabled: !!id && !!profile?.tenant_id && isVehicleReviewVisit(detail.data), queryFn: async () => {
    const result = await getReviewVisitContext(id!); const marker = detail.data?.vehicle_condition?.review_return;
    if (!result || result.source_entry_id !== marker?.source_entry_id || result.source_handover_id !== marker?.source_handover_id
      || detail.data?.insurance_claim_id && detail.data.insurance_claim_id !== result.source_claim_id
      || detail.data?.converted_claim_id && detail.data.converted_claim_id !== result.source_claim_id
      || detail.data?.work_order_id && detail.data.work_order_id !== result.source_work_order_id
      || detail.data?.converted_work_order_id && detail.data.converted_work_order_id !== result.source_work_order_id) throw new Error("REVIEW_LINK_UNVERIFIED");
    return result;
  }});
  const receiptPermissions = useQuery({ queryKey: ["intake-receipt-permissions"], queryFn: getIntakeReceiptPermissions, enabled: !!id && !intakeIncomplete });
  const receiptAccess = !intakeIncomplete && !!receiptPermissions.data && Object.values(receiptPermissions.data).some(Boolean);
  const receipt = useQuery({ queryKey: ["vehicle-intake-receipts", id, detail.data?.intake_revision || 1], queryFn: () => getIntakeReceiptContext(id!), enabled: !!id && receiptAccess });
  const issueMutation = useMutation({ mutationFn: () => issueVehicleEntry(id!, user?.id), onSuccess: row => { qc.setQueryData(queryKeys.vehicleEntries.detail(id), row); void qc.invalidateQueries({ queryKey: queryKeys.vehicleEntries.all }); toast.success(text("issued")); }, onError: (error: Error) => toast.error(error.message || text("issueError")) });
  const entry = detail.data;

  async function freshEntryHtml(preliminaryReport = false) {
    const [refreshed, settings] = await Promise.all([detail.refetch(), getTemplateSettingsAsync()]);
    if (refreshed.error) throw refreshed.error;
    if (!refreshed.data) throw new Error(t("vehicleEntry.pdfSourceMissing"));
    const language = english ? "en" : "ar";
    if (preliminaryReport || needsPhysicalIntakeCompletion(refreshed.data)) {
      return { html: buildVehiclePreliminaryInspectionHtml(refreshed.data, language, settings), entry: refreshed.data };
    }
    const source = await getVehicleEntryPrintSource(refreshed.data);
    return { html: buildVehicleEntryHtml(source, language), entry: source };
  }
  async function printEntry() {
    if (!entry || printing) return; setPrinting(true);
    try { const fresh = await freshEntryHtml(); await openAndPrintWindow(fresh.html); }
    catch (error: any) { toast.error(error?.message || t("vehicleEntry.pdfDownloadFailed")); } finally { setPrinting(false); }
  }
  async function previewEntry(preliminaryReport = false) {
    if (!entry || previewing) return;
    const preview = window.open("", "_blank");
    if (!preview) { toast.error(text("previewFailed")); return; }
    preview.opener = null; setPreviewing(true);
    try { const fresh = await freshEntryHtml(preliminaryReport); if (!preview.closed) await openSanitizedPdfPreviewWindow(fresh.html, preview, fresh.entry.entry_number || "vehicle-entry"); }
    catch (error: any) { preview.close(); toast.error(error?.message?.startsWith("PDF_PREVIEW_") ? text("previewFailed") : error?.message || text("previewFailed")); } finally { setPreviewing(false); }
  }
  async function downloadEntry() {
    if (!entry || downloadingPdf) return; setDownloadingPdf(true);
    try { const fresh = await freshEntryHtml(); await downloadSanitizedPdf(fresh.html, fresh.entry.entry_number || "vehicle-entry"); }
    catch (error: any) { toast.error(error?.message || t("vehicleEntry.pdfDownloadFailed")); } finally { setDownloadingPdf(false); }
  }
  async function printSticker() {
    if (!entry || printingSticker) return; setPrintingSticker(true);
    try { await printVehicleEntrySticker(entry, english ? "en" : "ar"); }
    catch (error: any) { toast.error(error?.message || t("vehicleEntry.stickerFailed")); } finally { setPrintingSticker(false); }
  }
  async function refreshSaved() {
    await Promise.all([
      qc.invalidateQueries({ queryKey: queryKeys.vehicleEntries.detail(id) }),
      qc.invalidateQueries({ queryKey: ["vehicle_visit"] }),
      qc.invalidateQueries({ queryKey: ["vehicle-visit"] }),
    ]);
  }
  if (detail.isLoading) return <div role="status" className="p-6 text-muted-foreground">{text("loading")}</div>;
  if (detail.isError || !entry) return <div className="p-4 sm:p-6"><Card className="space-y-4 p-6 text-center"><p role="alert" className="text-destructive">{text("loadError")}</p><div className="flex justify-center gap-2"><Button variant="outline" className="min-h-11" onClick={() => navigate("/vehicle-entry")}>{text("back")}</Button><Button className="min-h-11" onClick={() => void detail.refetch()}>{text("retry")}</Button></div></Card></div>;

  const customer = mergeRecordedSnapshot(entry.customer_snapshot, entry.customer || entry.customers);
  const vehicle = mergeRecordedSnapshot(entry.vehicle_snapshot, entry.vehicle || entry.vehicles);
  const registeredVehicle = entry.vehicle;
  const portalOwnershipMismatch = registeredVehicle?.id === entry.vehicle_id
    && registeredVehicle?.customer_id !== undefined
    && !!entry.customer_id
    && registeredVehicle.customer_id !== entry.customer_id;
  const insurance = entry.insurance_snapshot || {}; const deliveredBy = entry.delivered_by || entry.delivered_by_snapshot || {};
  const presence = getVehicleEntryPresence(visit.data?.entry || entry); const purpose = getVehicleEntryVisitPurpose(entry);
  const statusKey = vehicleEntryStatusKey(entry.status); const engineerClaimId = persistedEntryClaimId(entry);
  const linkedEntry = visit.data?.entry || entry; const candidateOrder = linkedEntry.work_order || linkedEntry.converted_work_order;
  const order = hasConfirmedVehicleEntryWorkOrderLink(linkedEntry, candidateOrder) ? candidateOrder : null;
  const orderReference = order ? { id: order.id, number: order.order_number } : reviewContext.data?.source_work_order_id ? { id: reviewContext.data.source_work_order_id, number: reviewContext.data.source_work_order_number } : null;
  const linkedClaimId = engineerClaimId || reviewContext.data?.source_claim_id;
  const currentReceipt = receipt.data?.receipts.find(row => row.revision === (entry.intake_revision || 1));
  const signer = currentVehicleEntrySignatures(entry).find((row: any) => row.signature_role === "delivered_by");
  const plate = [vehicle.plate_number, vehicle.plate_letters].filter(Boolean).join(" / ");
  const vehicleName = [vehicle.make || vehicle.brand, vehicle.model, vehicle.year].filter(Boolean).join(" ");
  const locationLabel = text(presence === "in_workshop" ? "workshop" : presence === "with_customer" ? "customerLocation" : "reviewLocation");
  const preliminary = entry.vehicle_condition?.preliminary_inspection === true;
  const observed = entry.vehicle_condition?.preliminary_inspection_snapshot;
  const observationDate = [observed?.inspection_date || entry.arrival_date, vehicleEntryArrivalTime(observed ? { arrival_time: observed.inspection_time, vehicle_condition: { arrival_time_precision: observed.time_precision } } : entry, english ? "en" : "ar")].filter(Boolean).join(" · ");
  const workshopArrival = confirmedWorkshopArrival(linkedEntry);
  const arrival = preliminary ? workshopArrival ? `${workshopArrival.date} · ${workshopArrival.time.slice(0, 5)}` : text("prepared")
    : isVehicleVisitAwaitingArrival(linkedEntry) ? text("prepared") : entry.vehicle_condition?.arrival_time_precision === "date_only" ? `${entry.arrival_date || "—"} · ${vehicleEntryArrivalTime(entry)}` : fmtDateTime(entry.arrival_at || (entry.arrival_date ? `${entry.arrival_date}T${String(entry.arrival_time || "00:00").slice(0, 5)}:00+04:00` : null));
  const tabs = ["summary", "condition", "media", "operations", "messages", "history"];
  return <div className="mx-auto max-w-7xl space-y-4 p-3 pb-28 sm:p-6 sm:pb-28" dir={english ? "ltr" : "rtl"}>
    <header className="space-y-4 rounded-2xl border border-primary/20 bg-card p-4 shadow-sm sm:p-5">
      <div className="flex items-center justify-between gap-3"><Button variant="ghost" className="min-h-11 gap-2 px-2 text-muted-foreground" onClick={() => navigate("/vehicle-entry")}><ArrowRight className={`h-4 w-4 ${english ? "rotate-180" : ""}`} />{text("back")}</Button><span className="text-xs text-muted-foreground">{text("title")}</span></div>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex min-w-0 items-center gap-1">
              <h1 dir="ltr" className="min-w-0 break-words text-2xl font-bold tracking-wide sm:text-3xl">{plate || text("unknown")}</h1>
              <PlateCopyButton vehicle={vehicle} />
            </div>
            <Badge variant={entry.status === "Issued" ? "default" : "secondary"}>{statusKey ? t(`vehicleEntry.statuses.${statusKey}`) : entry.status}</Badge>
          </div>
          <p className="text-base font-medium">{vehicleName || text("unknown")}</p>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2"><span className="font-medium">{customer.name || text("unknown")}</span>{customer.phone && <a className="min-h-11 content-center text-sm text-primary underline-offset-4 hover:underline" dir="ltr" href={`tel:${customer.phone}`}>{customer.phone}</a>}{canCommunicate && <Button className="min-h-11 gap-2 bg-emerald-700 text-white hover:bg-emerald-800" onClick={() => setMessagesOpen(true)}><MessageCircle className="h-4 w-4" />{text("whatsapp")}</Button>}</div>
        </div>
        <div className="flex w-full gap-2 sm:w-auto"><Button variant="outline" className="min-h-11 flex-1 gap-2 sm:flex-none" disabled={previewing} onClick={() => void previewEntry()}>{previewing ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileText className="h-4 w-4" />}{intakeIncomplete ? t("vehicleIntakeWizard.preliminary.preview") : text("preview")}</Button><DropdownMenu dir={english ? "ltr" : "rtl"}><DropdownMenuTrigger asChild><Button variant="outline" className="min-h-11 flex-1 gap-2 sm:flex-none"><ClipboardList className="h-4 w-4" />{text("documents")}<ChevronDown className="h-4 w-4" /></Button></DropdownMenuTrigger><DropdownMenuContent align="end" className="max-w-[calc(100vw-24px)] [&_[role=menuitem]]:min-h-11">
          <DropdownMenuItem disabled={printing} onSelect={() => void printEntry()}><Printer className="me-2 h-4 w-4" />{text("print")}</DropdownMenuItem>
          <DropdownMenuItem disabled={downloadingPdf} onSelect={() => void downloadEntry()}><Download className="me-2 h-4 w-4" />{t(intakeIncomplete ? "vehicleIntakeWizard.preliminary.download" : "vehicleEntry.downloadPdf")}</DropdownMenuItem>
          {preliminary && !intakeIncomplete && <DropdownMenuItem disabled={previewing} onSelect={() => void previewEntry(true)}><FileText className="me-2 h-4 w-4" />{t("vehicleIntakeWizard.preliminary.preview")}</DropdownMenuItem>}
          {!intakeIncomplete && presence === "in_workshop" && (purpose === "workshop" || preliminary || order) && <DropdownMenuItem disabled={printingSticker} onSelect={() => void printSticker()}><QrCode className="me-2 h-4 w-4" />{t("vehicleEntry.printSticker")}</DropdownMenuItem>}
          {!intakeIncomplete && <DropdownMenuItem onSelect={() => setTab("media")}><ShieldCheck className="me-2 h-4 w-4" />{text("receipt")}</DropdownMenuItem>}<DropdownMenuSeparator />
          {!intakeIncomplete && hasRole("admin", "manager", "insurance", "supervisor", "technician") && <DropdownMenuItem onSelect={() => navigate(`/vehicle-entry/${entry.id}/technical-declaration`)}><ClipboardList className="me-2 h-4 w-4" />{text("technical")}</DropdownMenuItem>}
          {canCommunicate && <DropdownMenuItem disabled={!engineerClaimId} onSelect={() => setShowEngineerEmail(true)}><Mail className="me-2 h-4 w-4" />{text("engineer")}</DropdownMenuItem>}
          <DropdownMenuItem onSelect={() => navigate(`/vehicle-entry/${entry.id}/edit`)}><Edit className="me-2 h-4 w-4" />{text("edit")}</DropdownMenuItem>
          {!intakeIncomplete && entry.status === "Draft" && <DropdownMenuItem disabled={issueMutation.isPending} onSelect={() => issueMutation.mutate()}><ShieldCheck className="me-2 h-4 w-4" />{text("issue")}</DropdownMenuItem>}
        </DropdownMenuContent></DropdownMenu></div>
      </div>
      {canCommunicate && canAccessEstimates && profile?.tenant_id && profile.tenant_id === entry.tenant_id && (
        <VisitRepairEstimate key={`${entry.id}:${linkedClaimId}:${profile.tenant_id}`}
          tenantId={profile.tenant_id} entryId={entry.id} vehicleId={entry.vehicle_id} claimId={linkedClaimId}
          sourceEntryId={reviewContext.data?.source_entry_id} userId={user?.id}
          initialOpen={openRepairEstimate}
          allowWrite={hasRole("admin", "manager", "insurance")}
          blocked={!visit.isSuccess || (isVehicleReviewVisit(entry) && !reviewContext.isSuccess)
            || !!((entry.insurance_claim_id || entry.converted_claim_id) && !engineerClaimId)
            || !!(linkedEntry.__inferredClaimLink || persistedEntryClaimId(linkedEntry) !== engineerClaimId)}
          onSend={engineerClaimId ? () => setShowEngineerEmail(true) : undefined} />
      )}
      <dl className={`grid grid-cols-2 gap-x-4 border-t pt-2 ${preliminary ? "lg:grid-cols-5" : "sm:grid-cols-4"}`}><VisitField label={text("visitNumber")} value={entry.entry_number} />{preliminary && <VisitField label={t("vehicleIntakeWizard.preliminary.timing")} value={observationDate} />}<VisitField label={preliminary ? t("vehicleIntakeWizard.preliminary.actualArrival") : text("arrival")} value={arrival} /><VisitField label={text("location")} value={<Badge variant="outline">{locationLabel}</Badge>} /><VisitField label={text("stage")} value={visit.data ? t(`vehicleVisit.${visit.data.stage}`) : visit.isError ? text("reviewLocation") : text("loading")} /></dl>
      {!intakeIncomplete && <div className="flex flex-wrap items-center gap-2 border-t pt-3 text-xs"><Badge variant="outline">{text("revision", { revision: entry.intake_revision || 1 })}</Badge><Badge variant="outline">{text(signer ? "signed" : "unsigned")}</Badge><button type="button" className="min-h-11 text-start text-primary underline-offset-4 hover:underline" onClick={() => setTab("media")}>{text("receipt")} · {currentReceipt ? `${currentReceipt.receipt_number} · ${text(`receipt_${currentReceipt.status}`)}` : receipt.isError || receiptPermissions.isError ? text("receiptUnavailable") : !receiptAccess ? text("unknown") : receipt.isPending ? text("loading") : text("receiptNone")}</button></div>}
    </header>
    {canCommunicate && <VehicleCustomerMessageCenter entryId={entry.id} open={messagesOpen} onOpenChange={setMessagesOpen} />}
    {canCommunicate && engineerClaimId && <ClaimEngineerEmailDialog open={showEngineerEmail} onOpenChange={setShowEngineerEmail} claimId={engineerClaimId} entryId={entry.id} allowOwnerTest={hasRole("admin")} />}
    {presence === "needs_review" && <p role="status" className="rounded-xl border border-warning/40 bg-warning/5 p-3 text-sm">{t("vehicleEntry.reviewDescription")}</p>}
    {!preliminary && purpose === "inspection" && presence === "in_workshop" && <p className="rounded-xl border border-info/30 bg-info/5 p-3 text-sm">{t("vehicleEntry.inspectionNextStep")}</p>}
    <VehicleVisitControlPanel entryId={entry.id} presentation="workspace" />
    {(visit.isError || reviewContext.isError) && <p role="alert" className="rounded-xl border border-destructive/30 p-4 text-sm">{text("linkUnverified")} <Button variant="outline" className="min-h-11" onClick={() => { void visit.refetch(); if (isVehicleReviewVisit(entry)) void reviewContext.refetch(); }}>{text("retry")}</Button></p>}
    {!orderReference && visit.isSuccess && (!isVehicleReviewVisit(entry) || reviewContext.isSuccess) && <aside className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-warning/40 bg-warning/5 p-4"><div className="max-w-3xl space-y-1"><p className="text-sm font-semibold">{text("noOrder")}</p><p className="text-sm leading-6 text-muted-foreground">{text("noOrderHint")}</p></div>{linkedClaimId && <Button variant="outline" className="min-h-11 gap-2" onClick={() => navigate(`/insurance/claims/${linkedClaimId}`)}>{text("openClaim")}<ExternalLink className="h-4 w-4" /></Button>}</aside>}
    <Tabs value={tab} onValueChange={setTab} dir={english ? "ltr" : "rtl"} className="space-y-4"><TabsList aria-label={text("title")} className="grid h-auto w-full grid-cols-2 gap-1 rounded-xl bg-muted/60 p-1 sm:grid-cols-3 xl:grid-cols-6">{tabs.map(key => <TabsTrigger key={key} value={key} className="min-h-11 whitespace-normal px-2 py-2 text-sm">{text(key)}</TabsTrigger>)}</TabsList>
      <TabsContent value="summary" className="space-y-4"><Card className="space-y-4 p-4 sm:p-5"><h2 className="text-lg font-semibold">{text("intakeFacts")}</h2><dl className="grid gap-x-6 sm:grid-cols-2 lg:grid-cols-3"><VisitField label={text("customer")} value={customer.name} /><VisitField label={text("phone")} value={customer.phone} /><VisitField label={text("signer")} value={deliveredBy.full_name} /><VisitField label={text("signerId")} value={deliveredBy.id_number} /><VisitField label={text("vin")} value={vehicle.vin || vehicle.vin_number} /><VisitField label={text("color")} value={visitRecordedValue(vehicle.color, english)} /><VisitField label={text("arrivalMethod")} value={visitRecordedValue(entry.arrival_method, english)} /><VisitField label={text("purpose")} value={t(purpose === "inspection" ? "vehicleEntry.inspectionPurpose" : purpose === "workshop" ? "vehicleEntry.workshopPurpose" : "vehicleEntry.unknownPurpose")} /><VisitField label={text("bay")} value={entry.vehicle_location_bay} /></dl><div className="border-t pt-4"><h3 className="font-semibold">{text("insurance")}</h3><dl className="grid gap-x-6 sm:grid-cols-2 lg:grid-cols-4"><VisitField label={text("insurer")} value={insurance.company_name || insurance.insurance_company_name || entry.insurance_company?.name} /><VisitField label={text("claim")} value={linkedClaimId ? <button className="min-h-11 text-start text-primary underline" onClick={() => navigate(`/insurance/claims/${linkedClaimId}`)}>{linkedEntry.claim?.claim_number || reviewContext.data?.source_claim_number || insurance.claim_number || text("openClaim")}</button> : insurance.claim_number} /><VisitField label={text("order")} value={orderReference ? <button className="min-h-11 text-start text-primary underline" onClick={() => navigate(`/work-orders/${orderReference.id}`)}>{orderReference.number || text("openOrder")}</button> : undefined} /><VisitField label={text("policy")} value={insurance.policy_number} /></dl></div></Card><VehicleVisitNotes entryId={entry.id} /></TabsContent>
      <TabsContent value="condition"><VehicleVisitCondition entry={entry} /></TabsContent>
      <TabsContent value="media" className="space-y-4"><VehicleVisitAttachments entryId={entry.id} />{!intakeIncomplete && <><VehicleIntakeReceiptPanel entryId={entry.id} revision={entry.intake_revision || 1} /><VehicleVisitSavedSignatures entry={entry} /></>}</TabsContent>
      <TabsContent value="operations"><VehicleVisitPartsExpenses entryId={entry.id} /></TabsContent>
      <TabsContent value="messages"><VehicleCustomerPortalPanel entryId={entry.id} showMessageButton={false} ownershipMismatch={portalOwnershipMismatch} /></TabsContent>
      <TabsContent value="history"><Card className="space-y-4 p-4 sm:p-5"><h2 className="text-lg font-semibold">{text("history")}</h2>{!entry.vehicle_entry_audit_logs?.length ? <p className="text-sm text-muted-foreground">{text("noHistory")}</p> : <ol className="space-y-3">{entry.vehicle_entry_audit_logs.map((log: any) => <li key={log.id} className="space-y-1 border-s-2 border-primary/30 py-2 ps-4"><div className="flex flex-wrap justify-between gap-2 text-sm"><span className="font-medium">{log.action === "vehicle_visit.staff_note_added" ? text("noteAdded") : t(`vehicleVisit.audit.${log.action}`, { defaultValue: String(log.action).replaceAll("_", " ").replaceAll(".", " · ") })}</span><time className="text-xs text-muted-foreground">{fmtDateTime(log.created_at)}</time></div>{log.action === "vehicle_visit.staff_note_added" && typeof log.new_value?.body === "string" && <p className="whitespace-pre-wrap break-words text-sm">{log.new_value.body}</p>}{log.reason && <p className="break-words text-sm leading-6 text-muted-foreground">{log.reason}</p>}</li>)}</ol>}</Card></TabsContent>
    </Tabs>
    <VehicleVisitQuickAdd entryId={entry.id} onSaved={refreshSaved} />
  </div>;
}
