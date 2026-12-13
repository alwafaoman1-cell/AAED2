import { VehicleReviewWorkflowPanel } from "@/components/vehicle-entry/VehicleReviewWorkflowPanel";
import { isVehicleReviewVisit } from "@/lib/vehicleReviewVisit";
import { VehicleReviewReturnAction } from "@/components/vehicle-entry/VehicleReviewReturnAction";
import { useCallback,useEffect,useRef,useState, type ReactNode } from "react";
import { Link, useNavigate } from "react-router-dom";
import { VehicleEntryInspectionAction } from "@/components/vehicle-entry/VehicleEntryInspectionAction";
import { VehicleVisitInlineActions,type VehicleVisitInlineActionHandle } from "@/components/vehicle-entry/VehicleVisitInlineActions";
import { VehicleVisitLocationPanel, type VehicleVisitLocationHandle } from "@/components/vehicle-entry/VehicleVisitLocationPanel";
import { VehicleVisitManagerControls, type VehicleVisitManagerControlsHandle } from "@/components/vehicle-entry/VehicleVisitManagerControls";
import type { VehicleCenterActionRequest } from "@/lib/vehicleCenterPresentation";
import {needsPhysicalIntakeCompletion,vehicleVisitActionTime} from '@/lib/vehicleVisitIntake';
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { ArrowDown, ArrowRight, ClipboardList, Loader2, ShieldAlert } from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/contexts/AuthContext";
import { useWorkflowRequirements } from "@/hooks/useWorkflowRequirements";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { queryKeys } from "@/lib/queryKeys";
import { isUuid } from "@/lib/uuid";
import { getArchivedCancelledClaimReturnEntryId, getCancelledClaimVehicleReturn, isReopenedInsuranceVisitPendingReview } from "@/lib/vehicleCancelledClaimReturn";
import { confirmVehicleEntryWorkOrderLink } from "@/lib/vehicleEntryService";
import "@/lib/i18n/vehicleEntryLinks";
import {hasConfirmedVehicleEntryWorkOrderLink} from "@/lib/vehicleEntryWorkOrderLink";
import { supabase } from "@/integrations/supabase/client";
import type { VehicleVisitTransition } from "@/lib/vehicleVisitLifecycle";
import "@/lib/i18n/supervisorWorkspace";
import "@/lib/i18n/vehicleVisitMessages";
import { advanceVehicleVisit, canReconcileVehicleVisitCustody, getVehicleCenterTab, getVehicleVisitBillingKind, getVehicleVisitDetail, getVehicleVisitDocumentUrl, getVehicleVisitNextBlocker, getVehicleVisitReverseBlocker, listVehicleVisitStaff, reconcileVehicleVisitCustody, type PersistedVisitStage, type VisitStage } from "@/lib/vehicleVisitLifecycle";

const ORDER: PersistedVisitStage[] = ["arrived", "approved", "in_progress", "ready", "delivered"];
function localDateTime() {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

export function VehicleVisitControlPanel({ entryId, supervisor = false, onRequestWorkOrderStatus, onRequestHandover, onRequestClaimApproval, supervisorActions,compact=false,initialAction,presentation="default" }: {
  entryId: string;
  supervisor?: boolean;
  onRequestWorkOrderStatus?: () => void;
  onRequestHandover?: () => void;
  onRequestClaimApproval?: (claimId: string) => void;
  supervisorActions?: ReactNode;
  compact?:boolean;
  initialAction?:VehicleCenterActionRequest;
  presentation?: "default" | "workspace";
}) {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const { user, profile, hasRole } = useAuth();
  const { requirementsEnabled } = useWorkflowRequirements();
  const inlineActions=useRef<VehicleVisitInlineActionHandle>(null);
  const locationActions=useRef<VehicleVisitLocationHandle>(null);
  const managerActions=useRef<VehicleVisitManagerControlsHandle>(null);
  const initialActionHandled=useRef(false);
  const qc = useQueryClient();
  const [target, setTarget] = useState<PersistedVisitStage | null>(null);
  const [occurredAt, setOccurredAt] = useState(localDateTime);
  const initialTime=useRef(occurredAt);
  const beginTransition=useCallback((stage:PersistedVisitStage)=>{const value=localDateTime();initialTime.current=value;setOccurredAt(value);setResponsible(user?.id||'');setTarget(stage);},[user?.id]);
  const [notes, setNotes] = useState("");
  const [reason, setReason] = useState("");
  const [requirements, setRequirements] = useState("");
  const [responsible, setResponsible] = useState(user?.id || "");
  const [customerApproved, setCustomerApproved] = useState(false);
  const [custodyOpen, setCustodyOpen] = useState(false);
  const [custodyReason, setCustodyReason] = useState("");
  const [physicallyChecked, setPhysicallyChecked] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);

  // Separate cache identity prevents an existing full operational-file query
  // from injecting invoice/expense data into the tablet's lightweight view.
  const workspace = presentation === "workspace";
  const lightweight = supervisor || compact || workspace;
  const readDetail = () => lightweight ? getVehicleVisitDetail(entryId, { includeOperationalFile: false }) : getVehicleVisitDetail(entryId);
  const detailKey = workspace ? ["vehicle_visit", "detail", entryId, "workspace-summary", profile?.tenant_id] : supervisor || compact ? ["vehicle_visit", "detail", entryId, supervisor?"supervisor":"compact", profile?.tenant_id] : ["vehicle_visit", "detail", entryId];
  const detail = useQuery({ queryKey: detailKey, queryFn: readDetail, staleTime: 5_000, refetchOnWindowFocus: "always",refetchOnMount:initialAction?"always":true });
  const staff = useQuery({ queryKey: ["vehicle_visit", "staff", profile?.tenant_id], queryFn: listVehicleVisitStaff, staleTime: 300_000 });
  const visit = detail.data;
  const entry = visit?.entry;
  const completionPending = needsPhysicalIntakeCompletion(entry);
  const claim = entry?.claim || entry?.converted_claim;
  const order = entry?.work_order || entry?.converted_work_order;
  const safeOrderLink=hasConfirmedVehicleEntryWorkOrderLink(entry,order);
  const billingKind = getVehicleVisitBillingKind(entry);
  // Older, consistent visits remain read-only until an explicit user action;
  // the RPC then creates their first workflow event transactionally.
  const current = visit?.workflow?.stage || (visit?.stage !== "needs_review" ? visit?.stage : undefined);
  // Lightweight detail deliberately omits history. Load only transition rows
  // when expanded (or to recover the previous stage of a cancelled visit).
  const historyQuery = useQuery({
    queryKey: ["vehicle_visit", "transitions", entryId, profile?.tenant_id],
    enabled: lightweight && Boolean(profile?.tenant_id) && (historyOpen || current === "cancelled"),
    queryFn: async () => {
      const { data, error } = await supabase.from("vehicle_visit_transitions").select("*")
        .eq("tenant_id", profile!.tenant_id).eq("entry_id", entryId).order("revision", { ascending: false }).limit(500);
      if (error) throw error;
      return (data || []) as VehicleVisitTransition[];
    }, staleTime: 5_000,
  });
  const transitions = lightweight ? historyQuery.data || [] : visit?.transitions || [];
  const next = current ? ORDER[ORDER.indexOf(current) + 1] : undefined;
  const previous = current === "cancelled"
    ? transitions[0]?.from_stage || undefined
    : current ? ORDER[ORDER.indexOf(current) - 1] : undefined;
  const canManage = hasRole("admin", "manager");
  const reopenedInsuranceVisit = isReopenedInsuranceVisitPendingReview(visit);
  const signedCancellationAt = reopenedInsuranceVisit && typeof claim?.cancelled_handover_signed_at === "string"
    ? claim.cancelled_handover_signed_at : null;
  const cancellation = transitions[0];
  const canRegisterCancelledClaimReturn = canManage && Boolean(
    signedCancellationAt && Number.isFinite(Date.parse(signedCancellationAt)) && claim?.status === "pending"
    && entry.status !== "Draft" && entry.status !== "Cancelled"
    && cancellation?.revision === visit?.workflow?.revision && cancellation?.source === "claim"
    && cancellation?.from_stage === "arrived" && cancellation?.to_stage === "cancelled"
    && !order && !entry.work_order_id && !entry.converted_work_order_id && !entry.__inferredOrderLink
    && !visit?.hasFinalHandover && !visit?.handovers.some(row => row.status === "finalized")
    && !visit?.hasSignedTemporaryRelease && !claim.delivered_at && !claim.vehicle_delivered_at
  );
  const returnEntryId = getArchivedCancelledClaimReturnEntryId(entry, visit?.workflow);
  const recordedReturn = useQuery({
    queryKey: ["vehicle_visit", "cancelled-claim-return", entryId, returnEntryId, profile?.tenant_id],
    enabled: Boolean(returnEntryId && profile?.tenant_id && (canManage || hasRole("insurance", "supervisor"))),
    queryFn: () => getCancelledClaimVehicleReturn(entryId),
    retry: false, staleTime: 5_000,
  });
  const previousCancelledClaimVisitId = entry?.vehicle_condition?.cancelled_claim_return?.source_entry_id;
  const managerControlsAvailable = canManage && Boolean(profile?.tenant_id);
  const canConfirmExistingOrder=canManage && visit?.reviewReason==="work_order_link_conflict"
    && entry?.__inferredOrderLink && order?.id && order.vehicle_id===entry.vehicle_id
    && order.work_order_type==="insurance" && order.claim_id===(entry.insurance_claim_id || entry.converted_claim_id)
    && (!order.vehicle_entry_id || order.vehicle_entry_id===entryId)
    && !entry.work_order_id && !entry.converted_work_order_id;
  const canAdvance = !visit?.reviewReason && Boolean(current) && current !== "cancelled" && current !== "delivered";
  const nextBlocker = getVehicleVisitNextBlocker(next, entry, hasRole, Boolean(visit?.hasFinalHandover), requirementsEnabled);
  const canOpenClaimApproval = canAdvance && supervisor && nextBlocker === "claimApprovalRequired"
    && billingKind === "insurance" && claim?.status === "pending" && Boolean(claim.id && onRequestClaimApproval);
  const canOpenHandover=!completionPending&&canAdvance&&next==='delivered'&&nextBlocker==='signedHandoverRequired'&&(!requirementsEnabled||order?.status==='completed')
    &&safeOrderLink&&hasRole('admin','manager','supervisor')&&(!supervisor||Boolean(onRequestHandover));
  const canReviewOrder=canAdvance&&['finishWorkFirst','workOrderStatusInvalid','deliveryWorkOrderConflict'].includes(nextBlocker||'')
    &&safeOrderLink&&hasRole('admin','manager','supervisor','technician')&&(!supervisor||Boolean(onRequestWorkOrderStatus));
  const handleNext=useCallback(()=>{
    if (canOpenClaimApproval) onRequestClaimApproval?.(claim.id);
    else if(canOpenHandover){if(supervisor)onRequestHandover?.();else inlineActions.current?.openOrderAction('delivery');}
    else if(canReviewOrder){if(supervisor)onRequestWorkOrderStatus?.();else inlineActions.current?.openOrderAction('status');}
    else if(next&&!nextBlocker)beginTransition(next);
  },[canOpenClaimApproval,onRequestClaimApproval,claim?.id,canOpenHandover,supervisor,onRequestHandover,canReviewOrder,onRequestWorkOrderStatus,next,nextBlocker,beginTransition]);
  // A list action only opens the canonical UI after a fresh read. Never submit
  // a transition, approval, arrival or handover from an effect or a stale card.
  useEffect(()=>{
    if(isVehicleReviewVisit(entry)||!initialAction||initialActionHandled.current||!visit||detail.isFetching||detail.isError||supervisor)return;
    initialActionHandled.current=true;
    if(visit.reviewReason||visit.operationalStage!==initialAction.expectedStage)return;
    if(initialAction.intent==='arrival')locationActions.current?.openArrival();
    else if(initialAction.intent==='approval')inlineActions.current?.openApproval();
    else if(canAdvance)handleNext();
  },[entry,initialAction,visit,detail.isFetching,detail.isError,supervisor,canAdvance,handleNext]);
  const reverseBlocker = getVehicleVisitReverseBlocker(previous, visit);
  const prerequisiteHref = supervisor ? `/supervisor/entry/${encodeURIComponent(entryId)}/complete` : nextBlocker === "claimApprovalRequired" && claim?.id ? `/insurance/${claim.id}`
    : ["cashWorkOrderRequired", "workOrderRequired", "workshopPresenceRequired"].includes(nextBlocker || "") ? `/vehicle-entry/${entryId}`
    : ["workOrderStatusInvalid", "finishWorkFirst"].includes(nextBlocker || "") && order?.order_number
      ? `/work-orders/${encodeURIComponent(order.order_number)}` : null;
  const cancelBlocker = claim && !["cancelled", "rejected"].includes(claim.status)
    ? "cancelClaimFirst" : order && order.status !== "delivered" ? "closeWorkOrderFirst" : null;
  const canReconcileCustody = canManage && canReconcileVehicleVisitCustody(visit);
  const refreshVisit=async()=>{
    await Promise.all([qc.invalidateQueries({queryKey:["vehicle_visit"]}),qc.invalidateQueries({queryKey:queryKeys.vehicleEntries.all}),qc.invalidateQueries({queryKey:["job_orders"]}),qc.invalidateQueries({queryKey:["insurance_claims"]})]);
    const result=await detail.refetch();
    if(result.error||!result.data)throw result.error||new Error(t("vehicleVisitWorkspace.failed"));
    return result.data;
  };

  const displayError = (error: Error) => {
    const code = error.message?.match(/VEHICLE_VISIT_[A-Z_]+/)?.[0];
    if(code === "VEHICLE_VISIT_REVERSE_SOURCE_FIRST") return t("supervisorWorkspace:reverseSourceFirst");
    return code ? t(`vehicleVisit.errors.${code}`, { defaultValue: error.message }) : error.message || t("vehicleVisit.saveFailed");
  };

  const mutation = useMutation({
    mutationFn: async () => {
      if (!visit || !target) throw new Error("VEHICLE_VISIT_REVIEW_REQUIRED");
      const result = await advanceVehicleVisit({
        entryId,
        revision: visit.workflow?.revision ?? 0,
        stage: target,
        occurredAt: vehicleVisitActionTime(occurredAt,initialTime.current),
        notes,
        reason,
        responsibleUserId: responsible || user?.id || "",
        requirements: { details: requirements.trim(), customer_approved: customerApproved },
      });
      const confirmed = await readDetail();
      if (!confirmed?.workflow || confirmed.workflow.revision !== result.revision || confirmed.workflow.stage !== result.stage) {
        throw new Error("VEHICLE_VISIT_SAVE_NOT_CONFIRMED");
      }
      return confirmed;
    },
    onSuccess: (confirmed) => {
      qc.setQueryData(detailKey, confirmed);
      void qc.invalidateQueries({ queryKey: ["vehicle_visit", "transitions", entryId] });
      void qc.invalidateQueries({ queryKey: ["vehicle_visit", "center"] });
      void qc.invalidateQueries({ queryKey: queryKeys.vehicleEntries.all });
      void qc.invalidateQueries({ queryKey: ["job_orders"] });
      void qc.invalidateQueries({ queryKey: ["insurance_claims"] });
      setTarget(null);
      setNotes(""); setReason(""); setRequirements(""); setCustomerApproved(false);
      toast.success(t("vehicleVisit.saved"));
    },
    onError: (error: Error) => {
      void qc.invalidateQueries({ queryKey: ["vehicle_visit", "detail", entryId] });
      void qc.invalidateQueries({ queryKey: ["vehicle_visit", "center"] });
      toast.error(displayError(error));
    },
  });

  const custodyMutation = useMutation({
    mutationFn: async () => {
      if (!physicallyChecked || custodyReason.trim().length < 8) throw new Error("VEHICLE_VISIT_REASON_REQUIRED");
      await reconcileVehicleVisitCustody(entryId, custodyReason);
      const confirmed = await readDetail();
      if (!confirmed || confirmed.reviewReason === "custody_conflict") throw new Error("VEHICLE_VISIT_SAVE_NOT_CONFIRMED");
      return confirmed;
    },
    onSuccess: (confirmed) => {
      qc.setQueryData(detailKey, confirmed);
      void qc.invalidateQueries({ queryKey: ["vehicle_visit", "center"] });
      void qc.invalidateQueries({ queryKey: queryKeys.vehicleEntries.all });
      setCustodyOpen(false); setCustodyReason(""); setPhysicallyChecked(false);
      toast.success(t("vehicleVisit.custodySaved"));
    },
    onError: (error: Error) => toast.error(displayError(error)),
  });

  const linkMutation=useMutation({
    mutationFn:async()=>{
      if(!canConfirmExistingOrder || !entry.updated_at) throw new Error(t("vehicleEntryLinks.VEHICLE_ENTRY_LINK_STALE"));
      await confirmVehicleEntryWorkOrderLink(entryId,order.id,entry.updated_at);
      const fresh=await readDetail();
      if(!fresh || fresh.entry.work_order_id!==order.id || fresh.entry.converted_work_order_id!==order.id
        || fresh.reviewReason==="work_order_link_conflict") throw new Error(t("vehicleEntryLinks.failed"));
      return fresh;
    },
    onSuccess:(fresh)=>{
      qc.setQueryData(detailKey,fresh);
      for(const key of [queryKeys.vehicleEntries.all,["vehicle_visit","center"],["job_orders"],["insurance_claims"]])
        void qc.invalidateQueries({queryKey:key});
      toast.success(t("vehicleEntryLinks.confirmed"));
    },
    onError:(error:Error)=>{void qc.invalidateQueries({queryKey:["vehicle_visit","detail",entryId]});toast.error(error.message);},
  });

  async function openDocument(fileId: string) {
    const tab = window.open("", "_blank");
    if (tab) tab.opener = null;
    try {
      const url = await getVehicleVisitDocumentUrl(fileId);
      if (tab) tab.location.href = url;
      else toast.error(t("vehicleVisit.openDocumentBlocked"));
    } catch (error) {
      tab?.close();
      toast.error((error as Error).message);
    }
  }

  if (detail.isLoading) return <Card className="p-4 text-sm text-muted-foreground"><Loader2 className="me-2 inline h-4 w-4 animate-spin" />{t("vehicleEntry.loading")}</Card>;
  if (detail.isError || !visit) return <Card className="p-4 text-sm text-destructive">{t("vehicleEntry.loadError")}: {(detail.error as Error)?.message}</Card>;

  if (isVehicleReviewVisit(entry)) return <VehicleReviewWorkflowPanel visit={visit} onChanged={refreshVisit}/>;

  const stageLabel = (stage: VisitStage | null | undefined) => stage ? t(`vehicleVisit.${stage}`) : "—";
  const presenceLabel = (presence: string | null | undefined) => presence === "داخل الورشة" || presence === "in_workshop"
    ? t("vehicleEntry.workshopTab") : presence === "مع العميل" || presence === "with_customer"
      ? t("vehicleEntry.customerTab") : presence || "—";
  const refs = supervisor ? [
    { label: t("vehicleVisit.entry"), value: entry.entry_number, href: `/supervisor/entry/${encodeURIComponent(entryId)}/complete` },
    { label: t("vehicleVisit.claim"), value: claim?.claim_number, href: "" },
    { label: t("vehicleVisit.workOrder"), value: safeOrderLink ? order?.order_number : "", href: "" },
  ] : [
    { label: t("vehicleVisit.entry"), value: entry.entry_number, href: `/vehicle-entry/${entryId}` },
    { label: t("vehicleVisit.claim"), value: claim?.claim_number, href: claim?.id ? `/insurance/${claim.id}` : "" },
    { label: t("vehicleVisit.workOrder"), value: order?.order_number, href: safeOrderLink && order?.order_number ? `/work-orders/${encodeURIComponent(order.order_number)}` : "" },
    { label: t("vehicleVisit.documents"), value: String((entry.vehicle_entry_documents?.length || 0) + visit.documents.length), href: `/vehicle-entry/${entryId}` },
    { label: t("vehicleVisit.photos"), value: String(visit.mediaCount), href: `/vehicle-entry/${entryId}` },
    { label: t("vehicleVisit.expenses"), value: String(visit.expenses.length), href: safeOrderLink && order?.order_number ? `/work-orders/${encodeURIComponent(order.order_number)}` : "" },
    { label: t("vehicleVisit.cashInvoices"), value: String(visit.cashInvoices.length), href: visit.cashInvoices[0]?.id ? `/sales/invoices/${visit.cashInvoices[0].id}` : "" },
    { label: t("vehicleVisit.insuranceInvoices"), value: String(visit.insuranceInvoices.length), href: claim?.id ? `/insurance/${claim.id}` : "" },
    { label: t("vehicleVisit.handover"), value: visit.handovers.find((row: any) => row.status === "finalized" && row.work_order_id === order?.id)?.receipt_number || "—", href: !completionPending && safeOrderLink && order?.order_number ? `/work-orders/${encodeURIComponent(order.order_number)}/delivery` : "" },
  ];
  const referenceCards = <div className={`grid grid-cols-2 gap-2 ${supervisor ? "sm:grid-cols-3" : "md:grid-cols-3 xl:grid-cols-5"}`}>
    {refs.map((ref) => <div key={ref.label} className="min-w-0 rounded-lg border border-border p-3">
      <div className="text-xs text-muted-foreground">{ref.label}</div>
      {ref.href && ref.value ? <Link className="block truncate font-semibold text-primary hover:underline" to={ref.href}>{ref.value}</Link> : <div className="truncate font-semibold">{ref.value || "—"}</div>}
    </div>)}
  </div>;
  const optionalFields = <>
    <label className="block text-sm">{t("vehicleVisit.notes")}<Textarea rows={2} value={notes} maxLength={2000} onChange={(event) => setNotes(event.target.value)} /></label>
    <label className="block text-sm">{t("vehicleVisit.requirements")}<Textarea rows={2} value={requirements} maxLength={2000} onChange={(event) => setRequirements(event.target.value)} /></label>
  </>;
  const intakePath = `${supervisor ? "/supervisor/entry" : "/vehicle-entry"}/${encodeURIComponent(entryId)}/edit?completeIntake=1`;
  const locationPanel = <VehicleVisitLocationPanel ref={locationActions} visit={visit} onChanged={refreshVisit}
    onManagerLocation={managerControlsAvailable ? presence => managerActions.current?.open({ presence }) : undefined}
    onCompleteIntake={() => navigate(intakePath)} />;

  return <Card className={`space-y-4 p-4 ${supervisor ? "[&_button]:min-h-11 [&_input]:min-h-11 [&_summary]:min-h-11 [&_select]:min-h-11" : ""}`} dir={i18n.language.startsWith("ar") ? "rtl" : "ltr"}>
    {!workspace && <div className="flex flex-wrap items-start justify-between gap-3">
      <div>
        <h2 className={`flex items-center gap-2 ${supervisor ? "text-base" : "text-lg"} font-bold`}><ClipboardList className="h-5 w-5" aria-hidden="true" />{t(supervisor ? "vehicleVisit.stage" : "vehicleVisit.operationalFile")}</h2>
        <p className="text-xs leading-5 text-muted-foreground">{t(supervisor ? "supervisorWorkspace:stageGuide" : "vehicleVisit.subtitle")}</p>
      </div>
      <div className="flex flex-wrap gap-2">
        {visit.operationalStage !== "needs_review" && <Badge variant="secondary">{stageLabel(visit.operationalStage)}</Badge>}
        {visit.reviewReason && <Badge variant="destructive">{stageLabel("needs_review")}</Badge>}
      </div>
    </div>}
    {!workspace && <p className="text-sm text-muted-foreground">{t(billingKind === "insurance" ? "vehicleVisit.insuranceFlow" : "vehicleVisit.cashFlow")}</p>}
    {visit.reviewReason && <div role="status" className="flex items-start gap-2 rounded-lg border border-warning/50 bg-warning/5 p-3 text-sm text-warning">
      <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      <div className="min-w-0 space-y-2">
        <p>{reopenedInsuranceVisit
          ? t(signedCancellationAt ? "vehicleVisit.reopenedClaimSignedExit" : "vehicleVisit.reopenedClaimReview")
          : t(`vehicleVisit.${visit.reviewReason}`, { defaultValue: visit.reviewReason })}</p>
        {signedCancellationAt && !canManage && <p>{t("vehicleVisit.reopenedClaimReviewManager")}</p>}
      </div>
    </div>}
    {canRegisterCancelledClaimReturn && signedCancellationAt && <VehicleReviewReturnAction
      entryId={entryId} cancelledClaim={{ id: claim.id, signedAt: signedCancellationAt }}
      onRegistered={() => {
        void qc.invalidateQueries({ queryKey: ["vehicle_visit"] });
        void qc.invalidateQueries({ queryKey: queryKeys.vehicleEntries.all });
        void qc.invalidateQueries({ queryKey: queryKeys.insuranceClaims.all });
        void qc.invalidateQueries({ queryKey: queryKeys.claimOperation(claim.id) });
      }}
    />}
    {returnEntryId && recordedReturn.data?.entry_id === returnEntryId && <Button asChild variant="outline">
      <Link to={`/vehicle-entry/${returnEntryId}`}>{t("vehicleVisit.openCancelledClaimReturn")}</Link>
    </Button>}
    {typeof previousCancelledClaimVisitId === "string" && isUuid(previousCancelledClaimVisitId) && previousCancelledClaimVisitId !== entryId && <Button asChild variant="outline">
      <Link to={`/vehicle-entry/${previousCancelledClaimVisitId}`}>{t("vehicleVisit.openCancelledClaimPreviousVisit")}</Link>
    </Button>}
    {canConfirmExistingOrder && <Button variant="outline" disabled={linkMutation.isPending} onClick={()=>linkMutation.mutate()}>
      {linkMutation.isPending && <Loader2 className="me-2 h-4 w-4 animate-spin" aria-hidden="true"/>}{t("vehicleEntryLinks.confirm")} · <bdi className="ms-1">{order.order_number}</bdi>
    </Button>}
    {canReconcileCustody && <Button variant="outline" onClick={() => setCustodyOpen(true)}>{t("vehicleVisit.reviewCustody")}</Button>}
    {current !== 'cancelled' && <ol className="grid grid-cols-5 gap-1 rounded-lg bg-muted/50 p-2" aria-label={t("vehicleVisit.stage")}>
      {ORDER.map((value, index) => <li key={value} aria-current={visit.operationalStage === value ? "step" : undefined}
        className={`min-w-0 rounded-md p-1 text-center text-xs ${visit.operationalStage === value ? "bg-primary/10 font-bold text-primary" : "text-muted-foreground"}`}>
        <span className="mx-auto mb-1 flex h-6 w-6 items-center justify-center rounded-full border border-current tabular-nums">{index + 1}</span>{stageLabel(value)}
      </li>)}
    </ol>}
    {!workspace && (supervisor || compact ? <details className="rounded-lg border border-border p-2 text-sm">
      <summary className="cursor-pointer py-2 text-xs font-medium">{t("supervisorWorkspace:visitDetails")}</summary>{referenceCards}
    </details> : referenceCards)}
    {!workspace && !supervisor && !compact && (visit.documentFiles.length > 0 || visit.expenses.length > 0 || visit.cashInvoices.length > 0 || visit.insuranceInvoices.length > 0) &&
      <details className="rounded-lg border border-border p-3"><summary className="cursor-pointer font-semibold">{t("vehicleVisit.operationalFile")} · {t("vehicleVisit.documents")} / {t("vehicleVisit.expenses")}</summary>
        <div className="mt-3 grid gap-3 md:grid-cols-2">
          <section><h3 className="text-sm font-semibold">{t("vehicleVisit.documents")}</h3><div className="mt-2 space-y-1">
            {visit.documentFiles.map((file: any) => <button key={file.id} type="button" onClick={() => void openDocument(file.id)} className="block w-full truncate rounded border border-border p-2 text-start text-sm text-primary hover:bg-muted/30">{file.original_file_name}</button>)}
          </div></section>
          <section><h3 className="text-sm font-semibold">{t("vehicleVisit.expenses")}</h3><div className="mt-2 space-y-1">
            {visit.expenses.map((expense: any) => <Link key={expense.id} to={`/accounting/expenses/${expense.id}/edit`} className="block truncate rounded border border-border p-2 text-sm text-primary hover:bg-muted/30">{expense.voucher_number || expense.description || expense.id} · {expense.total ?? expense.amount ?? "—"}</Link>)}
          </div></section>
          <section><h3 className="text-sm font-semibold">{t("vehicleVisit.cashInvoices")}</h3><div className="mt-2 space-y-1">{visit.cashInvoices.map((invoice: any) => <Link key={invoice.id} to={`/sales/invoices/${invoice.id}`} className="block rounded border border-border p-2 text-sm text-primary hover:bg-muted/30">{invoice.doc_number || invoice.id} · {invoice.total ?? "—"}</Link>)}</div></section>
          <section><h3 className="text-sm font-semibold">{t("vehicleVisit.insuranceInvoices")}</h3><div className="mt-2 space-y-1">{visit.insuranceInvoices.map((invoice: any) => <Link key={invoice.id} to={claim?.id ? `/insurance/${claim.id}` : "#"} className="block rounded border border-border p-2 text-sm text-primary hover:bg-muted/30">{invoice.invoice_number || invoice.id} · {invoice.total ?? "—"}</Link>)}</div></section>
        </div>
      </details>}
    {entry.vehicle_condition?.review_return && <section className="rounded-lg border p-3 text-sm space-y-2"><h3 className="font-semibold">{i18n.language.startsWith("en") ? "Review visit after delivery" : "زيارة مراجعة بعد التسليم"}</h3><Link className="text-primary underline" to={`/vehicle-entry/${entry.vehicle_condition.review_return.source_entry_id}`}>{entry.vehicle_condition.review_return.source_entry_number} / {entry.vehicle_condition.review_return.source_handover_number}</Link><p>{entry.vehicle_condition.review_return.reason}</p><p>{entry.vehicle_condition.review_return.arrival_condition}</p><p className="whitespace-pre-wrap">{entry.vehicle_condition.review_return.notes}</p></section>}
    {current === "delivered" && <VehicleReviewReturnAction entryId={entryId} />}
    {(!workspace || completionPending) && locationPanel}
    {!workspace && <VehicleVisitManagerControls ref={managerActions} visit={visit} onChanged={refreshVisit}/>}
    {!supervisor && <VehicleVisitInlineActions ref={inlineActions} entry={entry} onChanged={refreshVisit} hideDeliveryAction={Boolean(canOpenHandover) || completionPending} hideStatusAction={workspace && canReviewOrder} presentation={presentation}/>}
    <div className="flex flex-wrap gap-2">
      {!supervisor && <VehicleEntryInspectionAction entry={visit.entry} tab={getVehicleCenterTab(visit)} />}
      {canAdvance && next && <Button variant={supervisor ? "default" : "outline"} disabled={(Boolean(nextBlocker)&&!canOpenClaimApproval&&!canOpenHandover&&!canReviewOrder) || mutation.isPending} onClick={handleNext}><ArrowRight className="me-2 h-4 w-4 rtl:rotate-180" aria-hidden="true" />{canOpenClaimApproval ? t("vehicleVisitMessages.approve") : canReviewOrder?t('vehicleVisitWorkspace.reviewOrder'):`${t("vehicleVisit.next")}: ${stageLabel(next)}`}</Button>}
      {!workspace && !supervisor && canManage && !managerControlsAvailable && current && previous && <Button variant="outline" disabled={Boolean(reverseBlocker)} onClick={() => beginTransition(previous)}><ArrowDown className="me-2 h-4 w-4" />{t("vehicleVisit.back")}</Button>}
      {!workspace && !supervisor && !claim && canManage && !visit.reviewReason && current !== "cancelled" && current !== "delivered" && current &&
        <Button variant="outline" disabled={Boolean(cancelBlocker)} onClick={() => beginTransition('cancelled')}>{t("vehicleVisit.cancel")}</Button>}
    </div>
    {supervisorActions}
    {!supervisor && canManage && !managerControlsAvailable && reverseBlocker && <div role="status" className="space-y-2 rounded-lg border border-warning/40 p-3 text-sm">
      <p>{t("supervisorWorkspace:reverseSourceFirst")}</p>
    </div>}
    {canAdvance && nextBlocker && <div role="status" className="space-y-2 rounded-lg border border-warning/30 bg-warning/5 p-3 text-sm">{nextBlocker==='deliveryWorkOrderConflict'?t('vehicleVisitWorkspace.deliveryConflict'):t(`vehicleVisit.${nextBlocker}`)}{supervisor && prerequisiteHref && !canReviewOrder && nextBlocker !== "claimApprovalRequired" && <>{" "}{["workOrderStatusInvalid", "finishWorkFirst"].includes(nextBlocker) && onRequestWorkOrderStatus
      ? <Button variant="outline" onClick={onRequestWorkOrderStatus}>{t("vehicleVisit.openPrerequisite")}</Button>
      : <Link to={prerequisiteHref} className="inline-flex min-h-11 items-center font-semibold underline">{t("vehicleVisit.openPrerequisite")}</Link>}</>}</div>}
    {workspace && <details className="rounded-lg border border-border p-3">
      <summary className="min-h-11 cursor-pointer py-2 font-semibold">{i18n.language.startsWith("en") ? "Location and administrative corrections" : "الموقع والتصحيحات الإدارية"}</summary>
      <div className="space-y-3 pt-3">{!completionPending && locationPanel}<VehicleVisitManagerControls ref={managerActions} visit={visit} onChanged={refreshVisit}/></div>
    </details>}
    {!supervisor && !claim && canManage && !visit.reviewReason && current !== "cancelled" && current !== "delivered" && cancelBlocker &&
      <p className="text-sm text-muted-foreground">{t(`vehicleVisit.${cancelBlocker}`)}</p>}
    {(supervisor || workspace) && canManage && current && <details className="rounded-lg border border-border p-2 text-sm">
      <summary className="cursor-pointer py-2 text-xs font-medium">{t("supervisorWorkspace:advancedActions")}</summary>
      <div className="space-y-2 pt-2">
        <div className="flex flex-wrap gap-2">
          {previous && !managerControlsAvailable && <Button variant="outline" disabled={Boolean(reverseBlocker) || mutation.isPending} onClick={() => beginTransition(previous)}>{t("vehicleVisit.back")}</Button>}
          {(!workspace || !claim) && !visit.reviewReason && current !== "cancelled" && current !== "delivered" && <Button variant="outline" disabled={Boolean(cancelBlocker) || mutation.isPending} onClick={() => beginTransition('cancelled')}>{t("vehicleVisit.cancel")}</Button>}
        </div>
        {reverseBlocker && !managerControlsAvailable && <p role="status" className="text-xs leading-5 text-muted-foreground">{t("supervisorWorkspace:reverseSourceFirst")}</p>}
        {reverseBlocker && !managerControlsAvailable && onRequestWorkOrderStatus && <Button variant="outline" onClick={onRequestWorkOrderStatus}>{t("supervisorWorkspace:reviewSource")}</Button>}
        {cancelBlocker && <p className="text-xs text-muted-foreground">{t(`vehicleVisit.${cancelBlocker}`)}</p>}
      </div>
    </details>}
    {visit.reviewReason && !reopenedInsuranceVisit && <p className="text-sm text-muted-foreground">{t("vehicleVisit.reviewBlocked")}</p>}
    <details className="rounded-lg border border-border p-3" onToggle={(event) => setHistoryOpen(event.currentTarget.open)}>
      <summary className="min-h-11 cursor-pointer py-2 font-semibold">{t("vehicleVisit.history")}{!lightweight || historyQuery.isSuccess ? ` (${transitions.length})` : ""}</summary>
      <div className="mt-3 space-y-2">
        {lightweight && historyOpen && historyQuery.isPending && <p role="status">{t("supervisorWorkspace:loading")}</p>}
        {lightweight && historyQuery.isError && <div role="alert"><p>{t("supervisorWorkspace:loadError")}</p><Button variant="outline" onClick={() => void historyQuery.refetch()}>{t("supervisorWorkspace:retry")}</Button></div>}
        {(!lightweight || historyQuery.isSuccess) && transitions.length === 0 && <p className="text-sm text-muted-foreground">{t("vehicleVisit.noHistory")}</p>}
        {(!lightweight || !historyQuery.isError) && transitions.map((event) => <div key={event.id} className="rounded-lg bg-muted/50 p-3 text-sm">
          <div className="flex flex-wrap justify-between gap-2"><strong>{stageLabel(event.from_stage)} → {stageLabel(event.to_stage)}</strong><time dir="ltr">{new Date(event.occurred_at).toLocaleString(i18n.language)}</time></div>
          <div className="text-xs text-muted-foreground">{event.source} · {event.responsible_user_id || "—"}</div>
          {event.notes && <p>{event.notes}</p>}{event.reason && <p>{t("vehicleVisit.reason")}: {event.reason}</p>}
        </div>)}
      </div>
    </details>

    <Dialog open={Boolean(target)} onOpenChange={(open) => { if (!open && !mutation.isPending) setTarget(null); }}>
      <DialogContent layout={supervisor ? "safe" : "default"} className={supervisor ? "overflow-y-auto" : "max-h-[90dvh] overflow-y-auto"} dir={i18n.dir()}>
        <DialogHeader><DialogTitle>{t("vehicleVisit.transition")}: {stageLabel(target)}</DialogTitle><DialogDescription>{t("vehicleVisit.subtitle")}</DialogDescription></DialogHeader>
        <form className="space-y-3" onSubmit={(event) => { event.preventDefault(); if (!mutation.isPending) mutation.mutate(); }}>
          <label className="block text-sm">{t("vehicleVisit.occurredAt")}<Input type="datetime-local" required value={occurredAt} onChange={(event) => setOccurredAt(event.target.value)} /></label>
          <label className="block text-sm">{t("vehicleVisit.responsible")}
            <Select value={responsible} onValueChange={setResponsible}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>
              {(staff.data || []).map((person) => <SelectItem key={person.user_id} value={person.user_id}>{person.full_name || person.user_id}</SelectItem>)}
            </SelectContent></Select>
          </label>
          <details className="space-y-2 rounded-lg border border-border p-2">
            <summary className="cursor-pointer py-2 text-xs font-medium">{t("supervisorWorkspace:optionalDetails")}</summary>{optionalFields}
          </details>
          {target === "approved" && billingKind === "cash" && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={customerApproved} onChange={(event) => setCustomerApproved(event.target.checked)} />{t("vehicleVisit.customerApproved")}</label>}
          {(target === "cancelled" || (current && target && ORDER.indexOf(target) < ORDER.indexOf(current))) && <label className="block text-sm">{t("vehicleVisit.reason")}<Textarea required value={reason} maxLength={1000} onChange={(event) => setReason(event.target.value)} /></label>}
          {target === "ready" && order?.status !== "completed" && <p className="text-sm text-warning">{t("vehicleVisit.finishWorkFirst")}</p>}
          {target === "delivered" && !visit.hasFinalHandover && <p className="text-sm text-warning">{t("vehicleVisit.signedHandoverRequired")}</p>}
          <Button type="submit" disabled={mutation.isPending || !responsible || !occurredAt || (requirementsEnabled && target === "approved" && billingKind === "cash" && !customerApproved) || (target === "delivered" && !visit.hasFinalHandover)}>
            {mutation.isPending && <Loader2 className="me-2 h-4 w-4 animate-spin" />}{t("vehicleVisit.save")}
          </Button>
        </form>
      </DialogContent>
    </Dialog>
    <Dialog open={custodyOpen} onOpenChange={(open) => { if (!custodyMutation.isPending) setCustodyOpen(open); }}>
      <DialogContent layout={supervisor ? "safe" : "default"} dir={i18n.dir()}>
        <DialogHeader><DialogTitle>{t("vehicleVisit.reviewCustody")}</DialogTitle><DialogDescription>{t("vehicleVisit.reviewCustodyDescription")}</DialogDescription></DialogHeader>
        <div className="space-y-3 text-sm">
          <p>{t("vehicleVisit.entryLocation")}: {presenceLabel(entry.vehicle_location)}</p>
          {claim && <p>{t("vehicleVisit.claim")}: {presenceLabel(claim.vehicle_presence_status)}</p>}
          {order && <p>{t("vehicleVisit.workOrder")}: {presenceLabel(order.vehicle_presence_status)}</p>}
          <label className="flex items-center gap-2"><input type="checkbox" checked={physicallyChecked} onChange={(event) => setPhysicallyChecked(event.target.checked)} />{t("vehicleVisit.physicallyChecked")}</label>
          <label className="block">{t("vehicleVisit.reason")}<Textarea required minLength={8} maxLength={1000} value={custodyReason} onChange={(event) => setCustodyReason(event.target.value)} /></label>
          <Button type="button" disabled={custodyMutation.isPending || !physicallyChecked || custodyReason.trim().length < 8} onClick={() => custodyMutation.mutate()}>
            {custodyMutation.isPending && <Loader2 className="me-2 h-4 w-4 animate-spin" />}{t("vehicleVisit.confirmCustody")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  </Card>;
}
