import { lazy,Suspense,useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { CarFront, FileSpreadsheet, Filter, LayoutGrid, List, Loader2, Plus, Printer, Search, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { getVehicleEntryPresence, getVehicleEntryVisitPurpose, vehicleEntryStatusKey, VEHICLE_ENTRY_STATUSES } from "@/lib/vehicleEntryService";
import { listAllMatchingVehicleCenter, listVehicleVisitCenterPage, VEHICLE_CENTER_TABS, VISIT_STAGES, type VehicleCenterFilters, type VehicleCenterTab, type VisitStage } from "@/lib/vehicleVisitLifecycle";
import { TablePaginationControls } from "@/components/ui/table-pagination-controls";
import "@/i18n/vehicleCenterUpgrade";
import "@/lib/i18n/vehicleVisitWorkspace";
import "@/lib/i18n/vehicleCenterMobile";
import { getEntryRearThumbnailUrls } from "@/lib/vehicleRearThumbnails";
import { VehicleEntryStartChoices } from "@/components/vehicle-entry/VehicleEntryStartChoices";
import { useAuth, type UserProfile } from "@/contexts/AuthContext";
import { toast } from "sonner";
import { useIsMobile } from "@/hooks/use-mobile";
import { VehicleCenterCard } from "@/components/vehicle-entry/VehicleCenterCard";
import { VehicleCenterTable } from "@/components/vehicle-entry/VehicleCenterTable";
import { WorkshopMonthlyActivity, WorkshopStageSummary } from "@/components/vehicle-entry/VehicleWorkshopOverview";
import { formatWorkshopMonth } from "@/lib/i18n/vehicleWorkshop";
import "@/lib/i18n/vehicleCenterRefresh";
import { VehicleCenterNavigation } from "@/components/vehicle-entry/VehicleCenterNavigation";
import { CENTER_LOCATION_TABS, CENTER_WORK_STAGES, type VehicleCenterActionRequest } from "@/lib/vehicleCenterPresentation";
import WorkflowRequirementsBanner from "@/components/WorkflowRequirementsBanner";
import { useWorkflowRequirements } from "@/hooks/useWorkflowRequirements";
import { isVehicleVisitAwaitingArrival } from "@/lib/vehicleVisitIntake";
import { vehicleEntryArrivalTime } from "@/lib/vehicleEntryArrival";
import { listVehicleWorkshopActivityYears, listVehicleWorkshopMonthlyActivity, type VehicleWorkshopActivityMetric } from "@/lib/vehicleWorkshopMonthlyActivity";
import { workshopDateTime } from "@/lib/workshopDateTime";
import { formatPlate } from "@/lib/plateUtils";
import { Checkbox } from "@/components/ui/checkbox";
import { useVehicleLabelSelection } from "@/hooks/useVehicleLabelSelection";
import { VehicleEntryLabelActions } from "@/components/vehicle-entry/VehicleEntryLabelActions";
import { isQueryDatabaseTimeout } from "@/lib/queryRetry";
import "./vehicleWorkshopPrint.css";
const VehicleVisitQuickActionDialog=lazy(()=>import('./VehicleVisitQuickActionDialog').then(m=>({default:m.VehicleVisitQuickActionDialog})));

export default function VehicleEntryList() {
  const { profile, user } = useAuth();
  const { t } = useTranslation();
  if (!profile?.tenant_id || !user || profile.user_id !== user.id) {
    return <p role="status">{t("vehicleEntry.loading")}</p>;
  }
  // Reset dialogs and local selection as well as query data on account changes.
  return <VehicleCenterRecords key={JSON.stringify([profile.tenant_id, user.id, profile.role])} profile={profile} />;
}

function VehicleCenterRecords({ profile }: { profile: UserProfile }) {
  const { t, i18n } = useTranslation();
  const workflowRequirements = useWorkflowRequirements();
  const navigate = useNavigate();
  const isMobile = useIsMobile();
  const [params, setParams] = useSearchParams();
  const activeTab: VehicleCenterTab = VEHICLE_CENTER_TABS.includes(params.get("location") as VehicleCenterTab)
    ? params.get("location") as VehicleCenterTab : "in_workshop";
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const trimmedSearch = search.trim();
  const searchPending = trimmedSearch !== debouncedSearch;
  useEffect(() => {
    if (!searchPending) return;
    const timer = window.setTimeout(() => setDebouncedSearch(trimmedSearch), 400);
    return () => window.clearTimeout(timer);
  }, [trimmedSearch, searchPending]);
  const [status, setStatus] = useState("all");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [choosePurposeOpen, setChoosePurposeOpen] = useState(false);
  const [entryChannel, setEntryChannel] = useState<"cash" | "insurance" | null>(null);
  const [entryPurpose, setEntryPurpose] = useState<"workshop" | "inspection" | null>(null);
  const [exporting, setExporting] = useState(false);
  const [stageFilter, setStageFilter] = useState<VisitStage | "all">("all");
  const [currentWorkshopYear] = useState(() => Number(workshopDateTime(new Date()).date.slice(0, 4)));
  const [year, setYear] = useState(currentWorkshopYear);
  const [metric, setMetric] = useState<VehicleWorkshopActivityMetric>("arrival");
  const [month, setMonth] = useState<number | null>(null);
  const [view, setView] = useState<"list" | "kanban">("list");
  const [technician, setTechnician] = useState("all");
  const [location, setLocation] = useState("all");
  const [minDays, setMinDays] = useState("");
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [labelToolsOpen, setLabelToolsOpen] = useState(false);
  const [quickActionRow, setQuickActionRow] = useState<any | null>(null);
  const [pageState, setPageState] = useState({ key: "", page: 1 });
  const [pageSize, setPageSize] = useState(30);
  const isWorkshop = activeTab === "in_workshop";
  const activeMonth = isWorkshop ? month : null;
  // Intersect with the manual dates without altering those input values.
  const monthPrefix = activeMonth === null ? "" : `${year}-${String(activeMonth).padStart(2, "0")}`;
  const monthFrom = monthPrefix ? `${monthPrefix}-01` : "";
  const monthTo = activeMonth === null ? "" : `${monthPrefix}-${new Date(Date.UTC(year, activeMonth, 0)).getUTCDate()}`;
  const effectiveFrom = monthFrom > from ? monthFrom : from;
  const effectiveTo = monthTo && (!to || monthTo < to) ? monthTo : to;
  const filters: VehicleCenterFilters = useMemo(() => ({
    search: debouncedSearch, status, from: effectiveFrom, to: effectiveTo, technician,
    location: location as VehicleCenterFilters["location"],
    minDays: Math.max(0, Math.floor(Number(minDays) || 0)), stage: activeTab === "in_workshop" ? stageFilter : "all",
  }), [debouncedSearch, status, effectiveFrom, effectiveTo, technician, location, minDays, stageFilter, activeTab]);
  const scopeKey = JSON.stringify([profile.tenant_id, activeTab, filters, pageSize]);
  const page = pageState.key === scopeKey ? pageState.page : 1;
  const setPage = (value: number) => setPageState({ key: scopeKey, page: value });
  const { data: lastPage, dataUpdatedAt, isPending, isFetching, error, refetch } = useQuery({
    queryKey: ["vehicle_visit", "center", profile.tenant_id, profile.user_id, profile.role, activeTab, filters, page, pageSize],
    queryFn: ({ signal }) => listVehicleVisitCenterPage({ tab: activeTab, filters, page, pageSize, signal }),
    enabled: !searchPending,
    staleTime: 15_000, refetchOnWindowFocus: false,
    refetchInterval: (query) => isQueryDatabaseTimeout(query.state.error) ? 5 * 60_000 : 60_000,
  });
  // React Query retains the last successful page for this exact key after a failed
  // refresh. Never feed those rows to actions, counts, selection or exports.
  const isLoading = searchPending || isPending;
  const data = !isLoading && !error ? lastPage : undefined;
  const timedOut = isQueryDatabaseTimeout(error);
  // A later timeout must not revive cached data after a permissions or scope failure.
  const [verifiedPage, setVerifiedPage] = useState<typeof lastPage>();
  useEffect(() => {
    if (!timedOut && !isLoading) setVerifiedPage(data);
  }, [data, timedOut, isLoading]);
  const snapshot = !isLoading && timedOut && verifiedPage === lastPage && lastPage?.items.length ? lastPage.items : undefined;
  const lastUpdate = snapshot ? workshopDateTime(dataUpdatedAt) : undefined;
  useEffect(() => {
    if (pageState.key !== scopeKey) {
      setPageState({ key: scopeKey, page: 1 });
    } else if (data && page > Math.max(1, Math.ceil(data.total / pageSize))) {
      setPageState({ key: scopeKey, page: Math.max(1, Math.ceil(data.total / pageSize)) });
    }
  }, [data, page, pageSize, scopeKey, pageState.key]);
  const activityTenant = profile.tenant_id;
  const activityReader = profile.user_id;
  const showActivity = isWorkshop && profile.role !== "accountant";
  // The two independent chart requests can wait for the primary list.
  const loadActivity = showActivity && Boolean(data);
  const activityYears = useQuery({
    queryKey: ["vehicle_visit", "workshop_activity_years", activityTenant, activityReader, profile.role],
    queryFn: ({ signal }) => listVehicleWorkshopActivityYears({ tenantId: activityTenant, signal }),
    enabled: loadActivity,
    staleTime: 5 * 60_000,
  });
  const activity = useQuery({
    queryKey: ["vehicle_visit", "workshop_activity", activityTenant, activityReader, year, metric, profile.role],
    queryFn: ({ signal }) => listVehicleWorkshopMonthlyActivity({ tenantId: activityTenant, year, metric, signal }),
    enabled: loadActivity,
    staleTime: 60_000,
  });
  const rows = useMemo(() => (data?.items || []).map((visit) => ({
    ...visit.entry, _visitStage: visit.operationalStage, _reviewReason: visit.reviewReason, _hasFinalHandover: visit.hasFinalHandover,
    _canRegisterEntry: ["with_customer", "awaiting_arrival"].includes(activeTab) && (visit.hasSignedTemporaryRelease || isVehicleVisitAwaitingArrival(visit.entry)) && !visit.reviewReason,
  })), [data, activeTab]);
  const labels = useVehicleLabelSelection({ tenant: profile.tenant_id, tab: activeTab, filters, token: data?.scopeToken, total: data?.total || 0, rows, onStale: () => { void refetch(); } });
  const technicians = data?.technicians || [];
  const stageCounts = data?.stages;
  const photoEntryIds = rows.filter((row) => !row._claimOnly).map((row) => row.id);
  const rearPhotos = useQuery({
    queryKey: ["vehicle_media", "entry_rear_thumbnails", profile.tenant_id, profile.user_id, profile.role, photoEntryIds.join("|")],
    queryFn: () => getEntryRearThumbnailUrls(profile.tenant_id, photoEntryIds),
    enabled: photoEntryIds.length > 0,
    staleTime: 2 * 60 * 1000,
  });
  const rearPhotoByEntry = rearPhotos.data || {};
  const statusLabel = (value: string) => {
    const key = vehicleEntryStatusKey(value);
    return key ? t(`vehicleEntry.statuses.${key}`) : value;
  };
  const purposeLabel = (row: any) => {
    if (row._claimOnly) return t("vehicleVisit.claim");
    const purpose = getVehicleEntryVisitPurpose(row);
    return t(purpose === "inspection" ? "vehicleEntry.inspectionPurpose" : purpose === "workshop" ? "vehicleEntry.workshopPurpose" : "vehicleEntry.unknownPurpose");
  };
  const stageLabel = (stage: VisitStage) => t(activeTab === "awaiting_arrival" && stage === "arrived" ? "vehicleEntryLabels:awaiting" : `vehicleVisit.${stage}`);
  const advancedFilterCount = [status !== "all", Boolean(from), Boolean(to), technician !== "all", location !== "all", Number(minDays) > 0].filter(Boolean).length;
  const stageChip = isWorkshop && stageFilter !== "all" ? stageLabel(stageFilter) : "";
  const monthChip = activeMonth === null ? "" : t("vehicleWorkshop.monthFilter", {
    month: formatWorkshopMonth(i18n.language, activeMonth), year: new Intl.NumberFormat(i18n.language, { useGrouping: false }).format(year),
  });
  const hasFilters = advancedFilterCount > 0 || Boolean(search.trim() || stageChip || monthChip);
  function clearFilters() {
    setSearch(""); setDebouncedSearch(""); setStatus("all"); setFrom(""); setTo(""); setTechnician("all"); setLocation("all"); setMinDays(""); setStageFilter("all"); setMonth(null);
  }

  function chooseTab(value: string) {
    const next = new URLSearchParams(params);
    next.set("location", value);
    setParams(next);
    setStageFilter("all");
  }

  const tabLabel = (tab: VehicleCenterTab) => t(tab === "awaiting_arrival" ? "vehicleEntryLabels:awaiting" : tab === "in_workshop" ? "vehicleEntry.workshopTab"
    : tab === "with_customer" ? "vehicleEntry.customerTab"
      : `vehicleCenterUpgrade:${tab === "needs_review" ? "reviewTab" : `${tab}Tab`}`);

  function openRowAction(row: any, request?: VehicleCenterActionRequest) {
    setQuickActionRow({ ...row, _centerAction: request });
  }

  function startEntry(channel: "cash" | "insurance" | null, purpose: "workshop" | "inspection" | null) {
    setEntryChannel(channel);
    setEntryPurpose(purpose);
    if (!channel || !purpose) return;
    setChoosePurposeOpen(false);
    navigate(`/vehicle-entry/new?channel=${channel}&purpose=${purpose}`);
  }

  async function exportExcel() {
    if (!data || exporting) return;
    setExporting(true);
    try {
      const exportMatches = (await listAllMatchingVehicleCenter({ tab: activeTab, filters, expectedScopeToken: data?.scopeToken })).map((visit) => ({
        ...visit.entry, _visitStage: visit.operationalStage, _reviewReason: visit.reviewReason,
      }));
      const XLSX = await import("xlsx");
      const header = [
        t("vehicleEntry.entryNumber"), t("vehicleVisit.recordType"), t(activeTab === "awaiting_arrival" ? "vehicleEntryLabels:formDate" : "vehicleEntry.arrival"), t("vehicleEntry.plate"),
        t("vehicleEntry.vehicle"), t("vehicleEntry.customer"), t("vehicleEntry.phone"),
        t("vehicleEntry.insurance"), t("vehicleEntry.deliveredBy"), t("vehicleEntry.location"),
        t("vehicleEntry.purpose"), t("vehicleEntry.status"), t("unifiedInvoices.claim"),
        t("vehicleEntry.workOrder"), t("vehicleEntry.issuedAt"), t("vehicleVisit.stage"), t("vehicleVisit.technician"), t("vehicleEntry.reviewLocation"), "VIN",
      ];
      const exportRows = exportMatches.map((row) => {
        const vehicle = row.vehicle || row.vehicle_snapshot || {};
        const customer = row.customer || row.customer_snapshot || {};
        return [
          row.entry_number,
          t(row._claimOnly ? "vehicleVisit.claimOnlyCard" : "vehicleVisit.entry"),
          [row.arrival_date, vehicleEntryArrivalTime(row)].filter(Boolean).join(" "),
          [vehicle.plate_letters, vehicle.plate_number].filter(Boolean).join(" "),
          [vehicle.brand || vehicle.make, vehicle.model, vehicle.year].filter(Boolean).join(" "),
          customer.name || "", customer.phone || "",
          row.insurance_snapshot?.company_name || row.insurance_company?.name || "",
          row.delivered_by?.full_name || "",
          t(getVehicleEntryPresence(row) === "in_workshop" ? "vehicleEntry.workshopTab" : getVehicleEntryPresence(row) === "with_customer" ? "vehicleEntry.customerTab" : "vehicleEntry.reviewLocation"),
          purposeLabel(row), row._claimOnly ? t(`vehicleVisit.claimStatus.${row.status}`, { defaultValue: row.status }) : statusLabel(row.status),
          row.claim?.claim_number || row.converted_claim?.claim_number || row.insurance_snapshot?.claim_number || "",
          row.work_order?.order_number || row.converted_work_order?.order_number || "", row.issued_at || "",
          stageLabel(row._visitStage), row.work_order?.technician_name || row.converted_work_order?.technician_name || "",
          row._reviewReason ? t(`vehicleVisit.${row._reviewReason}`, { defaultValue: row._reviewReason }) : "",
          vehicle.vin_number || vehicle.vin || "",
        ].map((cell) => typeof cell === "string" && /^[=+@-]/.test(cell.trimStart()) ? `'${cell}` : cell);
      });
      const ws = XLSX.utils.aoa_to_sheet([header, ...exportRows]);
      ws["!autofilter"] = { ref: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: exportRows.length, c: header.length - 1 } }) };
      ws["!cols"] = header.map((h, i) => ({ wch: Math.max(12, h.length + 2, ...exportRows.map((r) => String(r[i] || "").length + 2)) }));
      const wb = XLSX.utils.book_new();
      wb.Workbook = { Views: [{ RTL: i18n.dir() === "rtl" }] };
      XLSX.utils.book_append_sheet(wb, ws, t("vehicleWorkshop.exportSheet"));
      XLSX.writeFile(wb, t("vehicleWorkshop.exportFile") + "_" + workshopDateTime(new Date()).date + ".xlsx");
    } catch (cause) {
      toast.error((cause as Error)?.message === "VEHICLE_CENTER_EXPORT_CHANGED"
        ? t("vehicleCenterUpgrade:exportChanged") : (cause as Error)?.message || t("vehicleEntry.exportFailed"));
    } finally {
      setExporting(false);
    }
  }

  function renderRows(displayRows: any[]) {
    if (displayRows.length === 0) return <div className="p-8 text-center text-muted-foreground">{t("vehicleEntry.noMatching")}</div>;
    const renderCard = (row: any) => <VehicleCenterCard key={row.id} row={row} tab={activeTab} thumbnail={rearPhotoByEntry[row.id]}
      selection={labels} stageLabel={stageLabel} purposeLabel={purposeLabel} statusLabel={statusLabel} onOpen={openRowAction} />;
    if (view === "kanban") {
      const stages = activeTab === "in_workshop" ? (stageFilter === "all" ? CENTER_WORK_STAGES : [stageFilter])
        : VISIT_STAGES.filter(stage => displayRows.some(row => row._visitStage === stage));
      return <div className="flex min-w-0 snap-x gap-3 overflow-x-auto p-3">{stages.map((stage) => <section key={stage} className="min-w-[260px] max-w-[340px] flex-1 shrink-0 snap-start rounded-xl bg-muted/40 p-3">
        <h3 className="mb-3 flex justify-between gap-2 font-semibold">{stageLabel(stage)} <span>{stageCounts?.[stage] ?? "—"}</span></h3>
        <div className="space-y-2">{displayRows.filter(row => row._visitStage === stage).map(renderCard)}</div>
      </section>)}</div>;
    }
    if (isMobile) return <div className="grid min-w-0 gap-3 p-3">{displayRows.map(renderCard)}</div>;
    return <VehicleCenterTable rows={displayRows} tab={activeTab} thumbnails={rearPhotoByEntry} selection={labels}
      stageLabel={stageLabel} purposeLabel={purposeLabel} statusLabel={statusLabel} onOpen={openRowAction} />;
  }

  return (
    <div className="vehicle-center-page min-w-0 space-y-3 md:space-y-5" data-workshop-view={isWorkshop || undefined} dir={i18n.language.startsWith("ar") ? "rtl" : "ltr"}>
      <WorkflowRequirementsBanner {...workflowRequirements} />
      {quickActionRow&&<Suspense fallback={<p role="status">{t('vehicleEntry.loading')}</p>}><VehicleVisitQuickActionDialog row={quickActionRow} initialAction={quickActionRow._centerAction} open onOpenChange={(open) => { if (!open) setQuickActionRow(null); }} /></Suspense>}
      <div className="flex flex-col justify-between gap-3 md:flex-row md:items-center">
        <div className="min-w-0">
          <h1 className="text-xl font-bold text-foreground sm:text-2xl">{t("vehicleVisit.title")}</h1>
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground sm:text-sm">{t("vehicleEntry.subtitle")}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2" data-workshop-print-control>
          <Button onClick={() => { setEntryChannel(null); setEntryPurpose(null); setChoosePurposeOpen(true); }} className="min-h-11 flex-1 gap-2 sm:flex-none"><Plus size={16} aria-hidden="true" /> {t("vehicleIntakeWizard.preliminary.register")}</Button>
          <DropdownMenu key={data ? "ready" : "waiting"}><DropdownMenuTrigger asChild><Button disabled={!data} variant="outline" className="min-h-11 shrink-0 gap-2" aria-label={t("vehicleCenterRefresh.outputActions")}>
            {exporting ? <Loader2 size={16} className="animate-spin" aria-hidden="true" /> : <Printer size={16} aria-hidden="true" />}<span className="text-xs sm:text-sm">{t("vehicleCenterRefresh.outputActions")}</span>
          </Button></DropdownMenuTrigger><DropdownMenuContent align="end" className="print:hidden">
            <DropdownMenuItem className="min-h-11" onSelect={() => window.print()}><Printer size={16} className="me-2" />{t("vehicleEntry.printLoaded")}</DropdownMenuItem>
            <DropdownMenuItem className="min-h-11" disabled={exporting} onSelect={() => void exportExcel()}><FileSpreadsheet size={16} className="me-2" />{t("vehicleEntry.export")}</DropdownMenuItem>
            <DropdownMenuItem className="min-h-11" onSelect={() => setLabelToolsOpen(open => !open)}><Printer size={16} className="me-2" />{t("vehicleEntryLabels:title")}</DropdownMenuItem>
          </DropdownMenuContent></DropdownMenu>
        </div>
      </div>

      <Dialog open={choosePurposeOpen} onOpenChange={setChoosePurposeOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("vehicleIntakeWizard.preliminary.register")}</DialogTitle>
            <DialogDescription className="sr-only">{t("vehicleIntakeWizard.purposeTitle")}</DialogDescription>
          </DialogHeader>
          <VehicleEntryStartChoices channel={entryChannel} purpose={entryPurpose}
            onChannelChange={(channel) => startEntry(channel, entryPurpose)} onPurposeChange={(purpose) => startEntry(entryChannel, purpose)} />
        </DialogContent>
      </Dialog>

      <div className="print:hidden">
        <VehicleCenterNavigation active={activeTab} counts={data?.tabs} label={tabLabel} onChange={chooseTab} />
      </div>

      {isWorkshop && <WorkshopStageSummary counts={stageCounts} stageFilter={stageFilter} stageLabel={stageLabel} onStageChange={setStageFilter} />}
      {showActivity && <WorkshopMonthlyActivity
        year={year} years={activityYears.data ?? [currentWorkshopYear]} metric={metric} month={month}
        counts={activity.data} isLoading={activity.isLoading} isError={activity.isError} yearsUnavailable={activityYears.isError}
        onYearChange={(value) => { setYear(value); setMonth(null); }} onMetricChange={setMetric} onMonthChange={setMonth}
        onRetry={() => { void activity.refetch(); }} onRetryYears={() => { void activityYears.refetch(); }}
      />}

      <Card className="min-w-0 p-3 sm:p-4 print:hidden">
        <Collapsible open={filtersOpen} onOpenChange={setFiltersOpen} className="space-y-3">
          <div className="flex min-w-0 flex-col gap-3 lg:flex-row lg:items-center">
            <div className="relative min-w-0 flex-1">
              <Search className="pointer-events-none absolute end-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
              <Input aria-label={t("vehicleVisit.search")} value={search} onChange={e => setSearch(e.target.value)}
                onKeyDown={e => { if (e.key === "Enter" && !e.nativeEvent.isComposing) setDebouncedSearch(trimmedSearch); }}
                placeholder={t(isMobile ? "vehicleCenterMobile.search" : "vehicleVisit.search")} className="min-h-11 min-w-0 pe-9 text-sm" />
            </div>
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 sm:justify-start">
              <CollapsibleTrigger asChild><Button variant="outline" className="min-h-11 gap-2 text-xs sm:text-sm"><Filter size={16} aria-hidden="true" />{t("vehicleCenterRefresh.advancedFilters")}
                {advancedFilterCount > 0 && <span className="rounded bg-primary/15 px-1.5 py-0.5 tabular-nums text-primary" aria-label={t("vehicleCenterRefresh.activeFilters", { count: advancedFilterCount })}>{advancedFilterCount}</span>}
              </Button></CollapsibleTrigger>
              <div role="group" aria-label={t("vehicleVisitWorkspace.visibleStage")} className="flex gap-1 rounded-lg bg-muted/40 p-1">
                <Button className="min-h-11 gap-1.5 px-3 text-xs" aria-pressed={view === "list"} variant={view === "list" ? "default" : "ghost"} onClick={() => setView("list")}><List className="h-4 w-4" aria-hidden="true" />{t("vehicleVisit.list")}</Button>
                <Button className="min-h-11 gap-1.5 px-3 text-xs" aria-pressed={view === "kanban"} variant={view === "kanban" ? "default" : "ghost"} onClick={() => setView("kanban")}><LayoutGrid className="h-4 w-4" aria-hidden="true" />{t("vehicleVisit.kanban")}</Button>
              </div>
              {hasFilters && <Button className="min-h-11 text-xs" variant="ghost" onClick={clearFilters}>{t("vehicleCenterMobile.clearFilters")}</Button>}
            </div>
          </div>
          {(stageChip || monthChip) && <div className="flex flex-wrap gap-2">
            {stageChip && <div className="flex max-w-full items-center rounded-full border border-primary/40 bg-primary/5 ps-3 text-xs">
              <span>{stageChip}</span>
              <Button type="button" variant="ghost" size="icon" className="h-11 w-11 shrink-0 rounded-full"
                aria-label={t("vehicleVisitWorkspace.allStages")} title={t("vehicleVisitWorkspace.allStages")} onClick={() => setStageFilter("all")}>
                <X className="h-4 w-4" aria-hidden="true" />
              </Button>
            </div>}
            {monthChip && <Button type="button" variant="outline" className="min-h-11 max-w-full gap-2 whitespace-normal rounded-full border-primary/40 bg-primary/5 text-xs"
              aria-label={t("vehicleWorkshop.removeFilter", { filter: monthChip })} onClick={() => setMonth(null)}>
              {monthChip}<X className="h-4 w-4 shrink-0" aria-hidden="true" />
            </Button>}
          </div>}
          <CollapsibleContent className="border-t border-border pt-3">
            <div className="grid min-w-0 gap-3 sm:grid-cols-2 xl:grid-cols-3">
              <Select value={status} onValueChange={setStatus}><SelectTrigger className="min-h-11" aria-label={t("vehicleEntry.statusFilter")}><SelectValue placeholder={t("vehicleEntry.statusFilter")} /></SelectTrigger><SelectContent>
                <SelectItem value="all">{t("vehicleEntry.allStatuses")}</SelectItem>{VEHICLE_ENTRY_STATUSES.map(value => <SelectItem key={value} value={value}>{statusLabel(value)}</SelectItem>)}
                {(["pending", "approved", "paid", "cancelled", "rejected"] as const).map(value => <SelectItem key={"claim-" + value} value={value}>{t("vehicleVisit.claimStatus." + value)}</SelectItem>)}
              </SelectContent></Select>
              <Input className="min-h-11" type="date" aria-label={t("unifiedInvoices.from")} value={from} onChange={e => setFrom(e.target.value)} />
              <Input className="min-h-11" type="date" aria-label={t("unifiedInvoices.to")} value={to} onChange={e => setTo(e.target.value)} />
              <Select value={technician} onValueChange={setTechnician}><SelectTrigger className="min-h-11" aria-label={t("vehicleVisit.technician")}><SelectValue placeholder={t("vehicleVisit.technician")} /></SelectTrigger><SelectContent>
                <SelectItem value="all">{t("vehicleVisit.allTechnicians")}</SelectItem>{technicians.map((name: string) => <SelectItem key={name} value={name}>{name}</SelectItem>)}
              </SelectContent></Select>
              <Select value={location} onValueChange={setLocation}><SelectTrigger className="min-h-11" aria-label={t("vehicleVisit.location")}><SelectValue placeholder={t("vehicleVisit.location")} /></SelectTrigger><SelectContent>
                <SelectItem value="all">{t("vehicleVisit.allLocations")}</SelectItem><SelectItem value="in_workshop">{t("vehicleEntry.workshopTab")}</SelectItem><SelectItem value="with_customer">{t("vehicleEntry.customerTab")}</SelectItem><SelectItem value="needs_review">{t("vehicleEntry.reviewLocation")}</SelectItem>
              </SelectContent></Select>
              <Input className="min-h-11" type="number" min="0" value={minDays} onChange={e => setMinDays(e.target.value)} placeholder={t("vehicleVisit.minDays")} aria-label={t("vehicleVisit.minDays")} />
            </div>
          </CollapsibleContent>
        </Collapsible>
      </Card>

      <details data-workshop-print-control className="text-xs leading-relaxed text-muted-foreground"><summary className="min-h-11 cursor-pointer py-3">{t("vehicleCenterMobile.help")}</summary>
        <p className="mt-2">{t(activeTab === "awaiting_arrival" ? "vehicleEntryLabels:awaitingHint" : "vehicleEntryLabels:customerHint")}</p>
        <p className="mt-1">{t("vehicleCenterUpgrade:pageHint")}</p>
        <p className="mt-1">{t("vehicleCenterUpgrade:reviewHint")}</p>
      </details>

      {data && <Collapsible data-workshop-print-control open={labelToolsOpen || labels.count > 0}>
        <CollapsibleContent className="[&_button]:min-h-11"><VehicleEntryLabelActions selection={labels} total={data.total} ready /></CollapsibleContent>
      </Collapsible>}
      {(isMobile || view === "kanban") && rows.length > 0 && <label className="flex min-h-11 items-center gap-2 text-sm print:hidden"><Checkbox checked={labels.pageChecked} disabled={labels.printing} onCheckedChange={(value) => labels.togglePage(value === true)} />{t("vehicleEntryLabels:page")}</label>}

      <Card className="min-w-0 overflow-hidden" role="tabpanel" id="vehicle-entry-panel" aria-labelledby={CENTER_LOCATION_TABS.includes(activeTab) ? `vehicle-entry-tab-${activeTab}` : "vehicle-entry-secondary-label"} tabIndex={0}>
        {isLoading ? <div className="min-h-96 space-y-3 p-4 text-muted-foreground" aria-busy="true"><p role="status" className="text-center text-sm"><Loader2 className="me-2 inline h-4 w-4 animate-spin" />{t("vehicleEntry.loading")}</p><div aria-hidden="true" className="space-y-3">{Array.from({length:6},(_,index)=><div key={index} className="h-12 animate-pulse rounded-lg bg-muted motion-reduce:animate-none"/>)}</div></div>
          : error ? <>
            <div role="alert" className="flex flex-wrap items-center justify-between gap-3 bg-muted/40 p-4 text-sm">
              <p className="min-w-0 flex-1 basis-64">{lastUpdate
                ? t("vehicleCenterUpgrade:readOnlySnapshot", lastUpdate)
                : t(timedOut ? "vehicleCenterUpgrade:timedOut" : "vehicleCenterUpgrade:unavailable")}</p>
              <Button variant="outline" className="min-h-11 print:hidden" disabled={isFetching} onClick={() => void refetch({ cancelRefetch: false })}>
                {isFetching && <Loader2 className="me-2 h-4 w-4 animate-spin" aria-hidden="true" />}
                {t("vehicleCenterUpgrade:retryLoad")}
              </Button>
            </div>
            {snapshot && <ul className="divide-y text-sm print:hidden">
              {snapshot.map(({ entry, operationalStage }) => {
                const vehicle = entry.vehicle || entry.vehicle_snapshot;
                return <li key={entry.id} className="grid grid-cols-2 items-center gap-2 break-words p-4 sm:grid-cols-5">
                  <bdi className="font-mono">{entry.entry_number || entry.claim?.claim_number || t("vehicleVisit.claimOnlyCard")}</bdi>
                  <bdi className="font-semibold">{formatPlate(vehicle)}</bdi>
                  <bdi>{[vehicle?.brand || vehicle?.make, vehicle?.model, vehicle?.year].filter(Boolean).join(" ") || "—"}</bdi>
                  <bdi>{(entry.customer || entry.customer_snapshot)?.name || "—"}</bdi>
                  <span>{stageLabel(operationalStage)}</span>
                </li>;
              })}
            </ul>}
          </>
          : renderRows(rows)}
        {data && <div data-workshop-print-control>
          <TablePaginationControls page={page} pageSize={pageSize} totalItems={data.total} onPageChange={setPage} onPageSizeChange={setPageSize} />
        </div>}
      </Card>

      {data && <p className="text-sm text-muted-foreground">{t("vehicleVisit.centerCounts", { entries: data.entryCount, claims: data.claimOnlyCount })}</p>}

      <div data-workshop-print-control className="flex items-center gap-2 text-xs text-muted-foreground">
        <CarFront size={14} />
        <span>{t("vehicleEntry.noAutomaticOrder")}</span>
      </div>
    </div>
  );
}
