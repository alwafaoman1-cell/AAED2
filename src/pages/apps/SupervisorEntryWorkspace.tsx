import { lazy, Suspense, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useIsMutating, useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { ArrowLeft, Download, FileSearch, LoaderCircle, MapPin, Printer } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import Can from "@/components/Can";
import { VehicleEntryInspectionAction } from "@/components/vehicle-entry/VehicleEntryInspectionAction";
import { VehicleVisitLocationPanel } from "@/components/vehicle-entry/VehicleVisitLocationPanel";
import LanguageSwitcher from "@/components/LanguageSwitcher";
import { useAuth } from "@/contexts/AuthContext";
import { useRealtimeSync } from "@/hooks/useRealtimeSync";
import { queryKeys } from "@/lib/queryKeys";
import { getVehicleCenterTab, getVehicleVisitDetail } from "@/lib/vehicleVisitLifecycle";
import { buildVehicleEntryHtml, getVehicleEntry } from "@/lib/vehicleEntryService";
import { getVehicleEntryPrintSource } from "@/lib/vehicleEntryPrintSource";
import { buildVehiclePreliminaryInspectionHtml } from "@/lib/vehiclePreliminaryInspectionReport";
import { getTemplateSettingsAsync } from "@/lib/pdfGenerator";
import { downloadSanitizedPdf, openAndPrintWindow, openSanitizedPdfWindow } from "@/lib/safePdfWindow";
import "@/lib/i18n/supervisorEntry";
import "@/lib/i18n/supervisorWorkspace";
import {hasUnsavedWork} from "@/lib/unsavedWork";
import {AlertDialog,AlertDialogAction,AlertDialogCancel,AlertDialogContent,AlertDialogDescription,AlertDialogFooter,AlertDialogHeader,AlertDialogTitle} from "@/components/ui/alert-dialog";
import { useSupervisorTheme } from "@/hooks/useSupervisorTheme";
import {isVehicleVisitAwaitingArrival, needsPhysicalIntakeCompletion} from '@/lib/vehicleVisitIntake';
import { vehicleEntryArrivalTime } from "@/lib/vehicleEntryArrival";
import { workshopDateTime } from "@/lib/workshopDateTime";
import { listVehicleEntryOperationalPhotos } from "@/lib/linkedOperationalDocuments";

const EntryForm = lazy(() => import("@/pages/vehicle-entry/VehicleEntryForm"));
const ReleasePage = lazy(() => import("@/pages/vehicle-entry/VehicleInspectionReleasePage"));
const TechnicalPage = lazy(() => import("@/pages/vehicle-entry/VehicleTechnicalDeclarationPage"));
const Messages = lazy(() => import("@/components/supervisor/SupervisorVisitMessages").then(m => ({ default: m.SupervisorVisitMessages })));

export default function SupervisorEntryWorkspace({ view = "form" }: { view?: "form" | "complete" | "release" | "technical" }) {
  useRealtimeSync();
  useSupervisorTheme();
  const { t, i18n } = useTranslation();
  const navigate=useNavigate();
  const [entryBusy,setEntryBusy]=useState(false);
  const [leaveOpen,setLeaveOpen]=useState(false);
  const pending=useIsMutating()>0 || entryBusy;
  const back=()=>{if(pending)return;if(hasUnsavedWork())setLeaveOpen(true);else navigate("/supervisor");};
  const loading = <p role="status" className="flex items-center justify-center gap-2 p-8 text-sm"><LoaderCircle aria-hidden="true" className="h-5 w-5 animate-spin" />{t("supervisorEntry:loading")}</p>;
  return <div className="min-h-dvh bg-background text-foreground" dir={i18n.language.startsWith("ar") ? "rtl" : "ltr"}>
    <header className="app-top-bar supervisor-top-bar sticky top-0 z-30 border-b border-border bg-background pb-2">
      <div className="mx-auto flex max-w-screen-2xl items-center justify-between gap-3">
        <Button variant="outline" disabled={pending} onClick={back} className="min-h-11 gap-2"><ArrowLeft className="h-4 w-4 rtl:rotate-180" aria-hidden="true" />{t("supervisorEntry:back")}</Button>
        <p className="hidden text-sm font-semibold sm:block">{t("supervisorEntry:title")}</p>
        <div className="[&_button]:min-h-11 [&_button]:min-w-11"><LanguageSwitcher compactOnMobile /></div>
      </div>
    </header>
    <main className={`mx-auto p-3 pb-8 sm:p-4 md:p-6 [&_button]:min-h-11 [&_input]:min-h-11 [&_select]:min-h-11 ${view === "form" ? "max-w-screen-xl" : "max-w-screen-2xl"}`}>
      <Can module="Vehicles" action="Create/Edit" fallback={<p role="alert">{t("supervisorEntry:denied")}</p>}>
        <Suspense fallback={loading}>
          {view === "complete" ? <SupervisorEntryReceipt /> : view === "release" ? <ReleasePage workspace="supervisor" onBusyChange={setEntryBusy} />
            : view === "technical" ? <TechnicalPage workspace="supervisor" /> : <EntryForm workspace="supervisor" onBusyChange={setEntryBusy} />}
        </Suspense>
      </Can>
    </main>
    <AlertDialog open={leaveOpen} onOpenChange={setLeaveOpen}><AlertDialogContent dir={i18n.dir()}><AlertDialogHeader>
      <AlertDialogTitle>{t("supervisorWorkspace:discardTitle")}</AlertDialogTitle><AlertDialogDescription>{t("supervisorWorkspace:discardDescription")}</AlertDialogDescription>
    </AlertDialogHeader><AlertDialogFooter><AlertDialogCancel disabled={pending}>{t("supervisorWorkspace:keepEditing")}</AlertDialogCancel>
      <AlertDialogAction disabled={pending} onClick={()=>{if(!pending)navigate("/supervisor")}}>{t("supervisorWorkspace:discard")}</AlertDialogAction>
    </AlertDialogFooter></AlertDialogContent></AlertDialog>
  </div>;
}

function SupervisorEntryReceipt() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { profile } = useAuth();
  const { t, i18n } = useTranslation();
  const [pdfBusy, setPdfBusy] = useState(false);
  const detail = useQuery({ queryKey: [...queryKeys.vehicleEntries.detail(id),profile?.tenant_id], queryFn: () => getVehicleEntry(id!), enabled: !!id && !!profile?.tenant_id, staleTime: 0 });
  const visit = useQuery({ queryKey: ["vehicle_visit", "supervisor_receipt", profile?.tenant_id, id], queryFn: () => getVehicleVisitDetail(id!, { includeOperationalFile: false }), enabled: !!id && !!profile?.tenant_id, staleTime: 0 });
  const photos = useQuery({
    queryKey: ["vehicle_visit", "supervisor-file-photos", profile?.tenant_id, id],
    queryFn: () => listVehicleEntryOperationalPhotos(profile!.tenant_id, [id!]),
    enabled: Boolean(profile?.tenant_id && id && detail.data?.id === id),
    staleTime: 5_000,
  });
  if (detail.isLoading || visit.isLoading) return <p role="status">{t("supervisorEntry:loading")}</p>;
  if (detail.error || visit.error || !detail.data || !visit.data) return <div role="alert" className="space-y-3 text-destructive">
    <p>{t("supervisorEntry:failed")}</p><Button variant="outline" onClick={() => { void detail.refetch(); void visit.refetch(); }}>{t("supervisorEntry:retry")}</Button>
  </div>;
  const entry = detail.data;
  const vehicle = { ...entry.vehicle, ...entry.vehicle_snapshot };
  const customer = { ...entry.customer, ...entry.customer_snapshot };
  const draft = entry.status === "Draft";
  const preliminary = entry.vehicle_condition?.preliminary_inspection === true;
  const completionPending = needsPhysicalIntakeCompletion(entry);
  const preliminarySnapshot = entry.vehicle_condition?.preliminary_inspection_snapshot;
  const inspectionTime = preliminarySnapshot
    ? `${preliminarySnapshot.inspection_date} ${vehicleEntryArrivalTime({arrival_time:preliminarySnapshot.inspection_time,vehicle_condition:{arrival_time_precision:preliminarySnapshot.time_precision}})}`
    : `${entry.arrival_date} ${vehicleEntryArrivalTime(entry)}`;
  const actualArrival = workshopDateTime(entry.vehicle_condition?.arrival_confirmation_at);
  const awaitingArrival = isVehicleVisitAwaitingArrival(visit.data.entry);
  const terminal = ["delivered", "cancelled"].includes(visit.data.operationalStage);
  const centerTab = getVehicleCenterTab(visit.data);
  const location = visit.data.operationalStage === "delivered" ? "delivered" : visit.data.reviewReason ? "review"
    : visit.data.entry.vehicle_location === "داخل الورشة" ? "inside"
      : visit.data.entry.vehicle_location === "مع العميل" && (centerTab === "with_customer" || isVehicleVisitAwaitingArrival(visit.data.entry)) ? "withCustomer" : "review";
  const base = `/supervisor/entry/${id}`;

  async function pdf(action: "preview" | "print" | "download", originalInspection = false) {
    if (pdfBusy) return;
    const preview = action === "preview" ? window.open("", "_blank") : null;
    if (action === "preview" && !preview) { toast.error(t("supervisorEntry:failed")); return; }
    if (preview) preview.opener = null;
    setPdfBusy(true);
    try {
      const [fresh, settings] = await Promise.all([detail.refetch(), getTemplateSettingsAsync()]);
      if (fresh.error || !fresh.data) throw fresh.error || new Error(t("supervisorEntry:failed"));
      const shortReport = originalInspection || needsPhysicalIntakeCompletion(fresh.data);
      const source = shortReport ? fresh.data : await getVehicleEntryPrintSource(fresh.data);
      const language = i18n.language.startsWith("en") ? "en" : "ar";
      const html = shortReport ? buildVehiclePreliminaryInspectionHtml(source, language, settings) : buildVehicleEntryHtml(source, language);
      if (action === "preview" && preview) openSanitizedPdfWindow(html, preview);
      else if (action === "print") await openAndPrintWindow(html);
      else await downloadSanitizedPdf(html, shortReport ? `${source.entry_number || "vehicle"}-preliminary-inspection` : source.entry_number || "vehicle-entry");
    } catch (error) {
      preview?.close();
      toast.error(error instanceof Error ? error.message : t("supervisorEntry:failed"));
    } finally { setPdfBusy(false); }
  }

  return <div className="space-y-5">
    <header className="space-y-2"><h1 className="text-xl font-bold">{t(completionPending ? "vehicleIntakeWizard.preliminary.title" : "supervisorEntry:receipt")} · <bdi>{entry.entry_number}</bdi></h1><p className="text-sm text-muted-foreground">{t("supervisorEntry:saved")}</p></header>
    {draft && <p role="status" className="rounded-xl border border-warning/40 bg-warning/5 p-4 text-sm">{t("supervisorEntry:draft")}</p>}
    <div className="grid gap-4 lg:grid-cols-2">
      <Card className="space-y-3 p-4">
        <p className="text-lg font-semibold"><bdi>{[vehicle.plate_letters, vehicle.plate_number].filter(Boolean).join(" ")}</bdi> · {[vehicle.brand || vehicle.make, vehicle.model, vehicle.year].filter(Boolean).join(" ")}</p>
        <p className="text-sm">{t("supervisorEntry:customer")}: {customer.name || "—"} · <bdi>{customer.phone || "—"}</bdi></p>
        <p className="text-sm">{t(preliminary ? "vehicleIntakeWizard.preliminary.timing" : draft ? "supervisorEntry:intakeTime" : "supervisorEntry:arrival")}: <bdi>{inspectionTime}</bdi></p>
        {preliminary && actualArrival.date && <p className="text-sm">{t("vehicleIntakeWizard.preliminary.actualArrival")}: <bdi>{actualArrival.date} {actualArrival.time}</bdi></p>}
        <p className="flex items-center gap-2 text-sm"><MapPin className="h-4 w-4" aria-hidden="true" />{t("supervisorEntry:location")}: <strong>{t(draft ? "supervisorEntry:intakeLocationPending" : `supervisorEntry:${location}`)}</strong></p>
        <p className="text-sm">{t("supervisorEntry:stage")}: <strong>{t(draft ? "supervisorEntry:intakeDraft" : preliminary && awaitingArrival && visit.data.operationalStage === "arrived" ? "vehicleIntakeWizard.preliminary.pendingApproval" : `vehicleVisit.${visit.data.operationalStage}`)}</strong>{preliminary && !draft && awaitingArrival && visit.data.operationalStage === "approved" && <> · {t("vehicleIntakeWizard.preliminary.awaitingArrival")}</>}</p>
      </Card>
      <Card className="space-y-3 p-4">
        <div className="grid gap-2 sm:grid-cols-2">
          <Button variant={draft ? "default" : "outline"} className="min-h-11" asChild>
            <Link to={`${base}/edit`}>{t(draft ? "supervisorEntry:resumeDraft" : "supervisorEntry:edit")}</Link>
          </Button>
          {!completionPending && <Button variant="outline" className="min-h-11" asChild><Link to={`${base}/technical-declaration`}>{t("supervisorEntry:technical")}</Link></Button>}
          <VehicleEntryInspectionAction entry={visit.data.entry} tab={centerTab} fromSupervisor />
          {!draft && !terminal && !completionPending && <Button variant="outline" className="min-h-11 whitespace-normal sm:col-span-2" asChild><Link to={`${base}/inspection-release`}>{t("supervisorEntry:temporaryExit")}</Link></Button>}
        </div>
        {!completionPending && <p className="text-sm text-muted-foreground">{t("supervisorEntry:exitHint")}</p>}
        <div className="flex flex-wrap gap-2">
          {(["preview", "print", "download"] as const).map((action) => <Button key={action} disabled={pdfBusy} variant="outline" className="min-h-11 gap-2" onClick={() => void pdf(action)}>
            {pdfBusy ? <LoaderCircle aria-hidden="true" className="h-4 w-4 animate-spin" /> : action === "preview" ? <FileSearch aria-hidden="true" className="h-4 w-4" /> : action === "print" ? <Printer aria-hidden="true" className="h-4 w-4" /> : <Download aria-hidden="true" className="h-4 w-4" />}{t(`supervisorEntry:${action}`)}
          </Button>)}
          {!completionPending && preliminarySnapshot && <Button variant="outline" disabled={pdfBusy} className="min-h-11 gap-2" onClick={() => void pdf("preview", true)}><FileSearch className="h-4 w-4" aria-hidden="true" />{t("vehicleIntakeWizard.preliminary.preview")}</Button>}
        </div>
      </Card>
    </div>
    {!draft && !terminal && completionPending && <VehicleVisitLocationPanel visit={visit.data} onCompleteIntake={() => navigate(`${base}/edit?completeIntake=1`)}
      onChanged={async () => {
        const [updatedDetail, updatedVisit] = await Promise.all([detail.refetch(), visit.refetch()]);
        if (updatedDetail.error || updatedVisit.error) throw updatedDetail.error || updatedVisit.error;
      }} />}
    <Card className="space-y-3 p-4" aria-labelledby="supervisor-file-photos-title">
      <h2 id="supervisor-file-photos-title" className="font-semibold">{t("supervisorEntry:filePhotos")}</h2>
      {photos.isPending ? <p role="status" className="text-sm text-muted-foreground">{t("supervisorEntry:photosLoading")}</p>
        : photos.isError ? <div role="alert" className="space-y-2 text-sm text-destructive">
          <p>{t("supervisorEntry:photosFailed")}</p>
          <Button variant="outline" onClick={() => void photos.refetch()}>{t("supervisorEntry:retry")}</Button>
        </div> : photos.data.length ? <ul className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {photos.data.map(photo => <li key={photo.id} className="min-w-0 overflow-hidden rounded-md border">
            {photo.url ? <a href={photo.url} target="_blank" rel="noopener noreferrer" className="block">
              <img src={photo.url} alt="" loading="lazy" className="aspect-[4/3] w-full object-cover" />
              <span dir="auto" className="block break-all p-2 text-sm">{photo.name}</span>
            </a> : <div className="space-y-1 p-2 text-sm"><p dir="auto" className="break-all">{photo.name}</p>
              <p className="text-muted-foreground">{t("supervisorEntry:photoUnavailable")}</p></div>}
          </li>)}
        </ul> : <p className="text-sm text-muted-foreground">{t("supervisorEntry:photosEmpty")}</p>}
    </Card>
    {!draft && <Messages entryId={entry.id} />}
  </div>;
}
