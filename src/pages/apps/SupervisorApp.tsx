import { Suspense, lazy, useEffect, useMemo, useState, type ClipboardEvent, type FormEvent } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { ArrowLeft, BellRing, ChevronDown, ClockAlert, History, ListFilter, LogOut, Moon, Plus, RefreshCw, Search, Sun } from "lucide-react";
import { useTheme } from "@/contexts/useTheme";
import { useAuth } from "@/contexts/AuthContext";
import { useRealtimeSync } from "@/hooks/useRealtimeSync";
import { useCan } from "@/lib/rbac";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import LanguageSwitcher from "@/components/LanguageSwitcher";
import { ApprovalIdleToast } from "@/components/ApprovalIdleVehicleAlert";
import { SupervisorVehicleCard } from "@/components/supervisor/SupervisorVehicleCard";
import type { SupervisorPanelSelection } from "@/components/supervisor/SupervisorActionPanel";
import { listSupervisorLegacyOrders, listSupervisorMilestones, listSupervisorVisits, supervisorEntryPath, supervisorVehicleFromVisit, SUPERVISOR_CENTER_CHANNEL_SUPPORTED, SUPERVISOR_PAGE_SIZE, type SupervisorChannel, type SupervisorTab, type SupervisorVehicle } from "@/lib/supervisorWorkspace";
import { VISIT_STAGES, type VisitStage } from "@/lib/vehicleVisitLifecycle";
import { extractPlateDigits, extractPlateLetters, parseFullPlate } from "@/lib/plateUtils";
import { queryKeys } from "@/lib/queryKeys";
import { getEntryRearThumbnailUrls } from "@/lib/vehicleRearThumbnails";
import "@/lib/i18n/supervisorWorkspace";
import "@/lib/i18n/vehicleEntryLabels";
import { useSupervisorTheme } from "@/hooks/useSupervisorTheme";
import { APPROVAL_IDLE_ALERT_PARAM, useApprovalIdleVehicles } from "@/hooks/useApprovalIdleVehicles";
import { SUPERVISOR_ACTIVITY_PATH } from "@/lib/supervisorActivity";
import { isQueryDatabaseTimeout } from "@/lib/queryRetry";
import "@/i18n/vehicleCenterUpgrade";

const SupervisorActionPanel = lazy(() => import("@/components/supervisor/SupervisorActionPanel").then((module) => ({ default: module.SupervisorActionPanel })));
const tabs = ["in_workshop", "awaiting_arrival", "with_customer", "needs_review", "delivered", "cancelled", "legacy"] as const;
const visibleListRefreshMs = 60_000;
const backgroundCountRefreshMs = 5 * visibleListRefreshMs;
type SupervisorSearch = { kind: "plate"; digits: string; letters: string } | { kind: "general"; query: string };

export default function SupervisorApp() {
  useRealtimeSync();
  useSupervisorTheme();
  const { t, i18n } = useTranslation("supervisorWorkspace");
  const { resolved: resolvedTheme, setTheme } = useTheme();
  const { profile, signOut, hasRole } = useAuth();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const queryClient = useQueryClient();
  const canEntry = useCan("Vehicles", "Create/Edit");
  const canExpense = useCan("Expenses", "Add/Edit/Delete");
  const canStages = useCan("Work Orders", "Status & delivery");
  const canOrder = useCan("Work Orders", "Create/Edit");
  const canMessages = hasRole("admin", "manager", "insurance", "supervisor");
  const [tab, setTab] = useState<SupervisorTab>("active");
  const [plateDigits, setPlateDigits] = useState("");
  const [plateLetters, setPlateLetters] = useState("");
  const [generalSearch, setGeneralSearch] = useState("");
  const [submittedSearch, setSubmittedSearch] = useState<SupervisorSearch | null>(null);
  const [plateError, setPlateError] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [channel, setChannel] = useState<SupervisorChannel>("all");
  const [stage, setStage] = useState<VisitStage | "all">("all");
  const [pageState, setPageState] = useState({ scope: "", page: 1 });
  const [searchPage, setSearchPage] = useState(1);
  const [overduePage, setOverduePage] = useState<number | null>(null);
  const [approvalIdlePage, setApprovalIdlePage] = useState(1);
  const [selection, setSelection] = useState<SupervisorPanelSelection | null>(null);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const refresh = () => setNow(Date.now());
    const timer = window.setInterval(refresh, 60_000);
    window.addEventListener("focus", refresh);
    return () => { window.clearInterval(timer); window.removeEventListener("focus", refresh); };
  }, []);
  const showingApprovalIdle = searchParams.get("alert") === APPROVAL_IDLE_ALERT_PARAM;
  const showingOverdue = !showingApprovalIdle && overduePage !== null;
  const submittedPlate = submittedSearch?.kind === "plate" ? submittedSearch : null;
  const submittedGeneral = submittedSearch?.kind === "general" ? submittedSearch.query : null;
  const resultTab = showingApprovalIdle ? "approval_idle" : showingOverdue ? "overdue" : submittedSearch ? "all" : tab;
  const filters = useMemo(() => {
    if (showingOverdue) return {};
    if (submittedPlate) return { channel: "all" as const, stage: "all" as const, plateDigits: submittedPlate.digits, plateLetters: submittedPlate.letters };
    if (submittedGeneral) return { channel: "all" as const, stage: "all" as const, supervisorSearch: submittedGeneral };
    return { channel, stage };
  }, [showingOverdue, submittedPlate, submittedGeneral, channel, stage]);
  const scope = JSON.stringify([profile?.tenant_id, tab, channel, stage]);
  const previousListPage = pageState.scope === scope ? pageState.page : 1;
  const page = showingApprovalIdle ? approvalIdlePage : overduePage ?? (submittedSearch ? searchPage : previousListPage);
  const setPage = (value: number) => {
    const nextPage = Math.max(1, value);
    if (showingApprovalIdle) setApprovalIdlePage(nextPage);
    else if (showingOverdue) setOverduePage(nextPage);
    else if (submittedSearch) setSearchPage(nextPage);
    else setPageState({ scope, page: nextPage });
  };
  const usingOverdueFirstPage = showingOverdue && page === 1;
  const center = useQuery({
    queryKey: ["vehicle_visit", "center", "supervisor", profile?.tenant_id, profile?.user_id, profile?.role, resultTab, filters, page],
    queryFn: ({ signal }) => {
      if (resultTab === "legacy" || resultTab === "approval_idle") throw new Error("VEHICLE_CENTER_INVALID_TAB");
      return listSupervisorVisits({ tab: resultTab, page, filters, signal });
    },
    enabled: Boolean(profile?.tenant_id) && !showingApprovalIdle && resultTab !== "legacy" && !usingOverdueFirstPage,
    staleTime: visibleListRefreshMs,
    refetchInterval: (query) => selection ? false : isQueryDatabaseTimeout(query.state.error) ? backgroundCountRefreshMs : visibleListRefreshMs,
  });
  const legacy = useQuery({
    queryKey: ["job_orders", "supervisor_legacy", profile?.tenant_id, channel, page],
    queryFn: () => listSupervisorLegacyOrders({ tenantId: profile!.tenant_id, page, search: "", channel }),
    enabled: Boolean(profile?.tenant_id) && resultTab === "legacy" && canOrder,
    staleTime: visibleListRefreshMs,
  });
  const mainList = resultTab === "legacy" ? legacy : center;
  const backgroundReady = mainList.isSuccess && !mainList.isFetching;
  const overdueRefreshMs = usingOverdueFirstPage ? visibleListRefreshMs : backgroundCountRefreshMs;
  // The count reuses its first page. A direct click gets priority; otherwise
  // let the foreground list finish before asking the server for the count.
  const overdueFirstPage = useQuery({
    queryKey: ["vehicle_visit", "center", "supervisor", profile?.tenant_id, profile?.user_id, profile?.role, "overdue", {}, 1],
    queryFn: ({ signal }) => listSupervisorVisits({ tab: "overdue", page: 1, filters: {}, signal, background: !showingOverdue }),
    enabled: Boolean(profile?.tenant_id) && !showingApprovalIdle && (showingOverdue || backgroundReady),
    staleTime: overdueRefreshMs,
    // Realtime invalidations also refresh these queries when relevant records change.
    refetchInterval: (query) => selection ? false : isQueryDatabaseTimeout(query.state.error) ? backgroundCountRefreshMs : overdueRefreshMs,
  });
  const approvalIdleSummary = useApprovalIdleVehicles({ enabled: !showingApprovalIdle && backgroundReady, pause: Boolean(selection) });
  const approvalIdleList = useApprovalIdleVehicles({ enabled: showingApprovalIdle, page: approvalIdlePage, pageSize: SUPERVISOR_PAGE_SIZE, pause: Boolean(selection) });
  const approvalIdle = showingApprovalIdle ? approvalIdleList : approvalIdleSummary;
  const approvalIdleTotal = approvalIdle.isSuccess ? approvalIdle.data.total : undefined;
  const centerPage = showingApprovalIdle ? approvalIdleList : usingOverdueFirstPage ? overdueFirstPage : center;
  const active = showingApprovalIdle ? approvalIdleList : usingOverdueFirstPage ? overdueFirstPage : mainList;
  const overdueSummary = showingOverdue ? centerPage : overdueFirstPage;
  const overdueTotal = overdueSummary.isError || !profile?.tenant_id ? undefined
    : overdueSummary.data?.total ?? overdueFirstPage.data?.total;
  const error = active.error;
  const rows = useMemo(() => error ? [] : resultTab === "legacy" ? legacy.data?.rows || []
    : (centerPage.data?.items || []).map(supervisorVehicleFromVisit), [resultTab, centerPage.data, legacy.data, error]);
  const total = error ? undefined : resultTab === "legacy" ? legacy.data?.pagination.totalRows : centerPage.data?.total;
  const pages = Math.max(1, resultTab === "active" ? 1 : resultTab === "legacy"
    ? legacy.data?.pagination.totalPages || 1 : Math.ceil((centerPage.data?.total || 0) / SUPERVISOR_PAGE_SIZE));
  useEffect(() => {
    if (active.isFetching || error || total === undefined || page <= pages) return;
    if (showingApprovalIdle) setApprovalIdlePage(pages);
    else if (showingOverdue) setOverduePage(pages);
    else if (submittedSearch) setSearchPage(pages);
    else setPageState({ scope, page: pages });
  }, [active.isFetching, error, total, page, pages, scope, showingApprovalIdle, showingOverdue, submittedSearch]);
  const entryIds = rows.flatMap((row) => row.entryId ? [row.entryId] : []);
  const thumbnails = useQuery({
    queryKey: ["vehicle_media", "entry_rear_thumbnails", profile?.tenant_id, entryIds.join("|")],
    queryFn: () => getEntryRearThumbnailUrls(profile!.tenant_id, entryIds),
    enabled: Boolean(profile?.tenant_id) && entryIds.length > 0 && !error,
    staleTime: 120_000,
  });
  const milestones = useQuery({
    queryKey: ["vehicle_visit", "supervisor_timing", profile?.tenant_id, entryIds.join("|")],
    queryFn: () => listSupervisorMilestones(profile!.tenant_id, entryIds),
    enabled: Boolean(profile?.tenant_id) && entryIds.length > 0 && !error,
    staleTime: 60_000, retry: 1,
  });
  const filterCount = Number(tab !== "active" && tab !== "all") + Number(channel !== "all") + Number(stage !== "all");

  function setApprovalIdleView(open: boolean) {
    setApprovalIdlePage(1);
    if (open === showingApprovalIdle) return;
    setSearchParams((previous) => {
      const next = new URLSearchParams(previous);
      if (open) next.set("alert", APPROVAL_IDLE_ALERT_PARAM);
      else next.delete("alert");
      return next;
    });
  }

  function closeSearch() {
    setPlateDigits("");
    setPlateLetters("");
    setGeneralSearch("");
    setPlateError(false);
    setSubmittedSearch(null);
    setSearchPage(1);
  }

  function resetList(scope: "active" | "all") {
    closeSearch();
    setApprovalIdleView(false);
    setOverduePage(null);
    setTab(scope);
    setChannel("all");
    setStage("all");
    setPageState({ scope: "", page: 1 });
  }

  function pasteFullPlate(event: ClipboardEvent<HTMLInputElement>) {
    const { digits, letters } = parseFullPlate(event.clipboardData.getData("text/plain"));
    if (!digits || !letters) return;
    event.preventDefault();
    if (digits.length > 7 || letters.length > 4) {
      setPlateError(true);
      return;
    }
    setPlateDigits(digits);
    setPlateLetters(letters);
    setPlateError(false);
  }

  function submitSearch(nextSearch: SupervisorSearch) {
    const isSameSearch = nextSearch.kind === "plate"
      ? submittedPlate?.digits === nextSearch.digits && submittedPlate?.letters === nextSearch.letters
      : submittedGeneral === nextSearch.query;
    setApprovalIdleView(false);
    setOverduePage(null);
    setSearchPage(1);
    if (!showingOverdue && !showingApprovalIdle && searchPage === 1 && isSameSearch) {
      void center.refetch();
    } else setSubmittedSearch(nextSearch);
  }

  function searchByPlate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (plateError || !plateDigits || plateDigits.length > 7 || plateLetters.length > 4) {
      setPlateError(true);
      return;
    }
    setPlateError(false);
    submitSearch({ kind: "plate", digits: plateDigits, letters: plateLetters });
  }

  function searchGenerally(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const query = generalSearch.trim();
    if (query) submitSearch({ kind: "general", query });
  }
  function refreshVehiclePhotoFile(row: SupervisorVehicle) {
    const tenantId = profile?.tenant_id;
    const vehicleId = row.visit?.entry?.vehicle_id;
    if (!tenantId || !row.entryId) return;
    void queryClient.invalidateQueries({ queryKey: ["vehicle_visit", "supervisor-file-photos", tenantId, row.entryId] });
    void queryClient.invalidateQueries({ queryKey: ["vehicle_visit", "workspace-assets", tenantId, row.entryId] });
    if (vehicleId) void queryClient.invalidateQueries({ queryKey: queryKeys.vehicle360.detail(tenantId, vehicleId) });
  }

  function openEntry(row: SupervisorVehicle) {
    if (canEntry) navigate(supervisorEntryPath(row));
  }
  return <main dir={i18n.dir()} className="min-h-dvh bg-background pb-6 text-foreground">
    <ApprovalIdleToast count={approvalIdleTotal} />
    <header className="app-top-bar supervisor-top-bar sticky top-0 z-20 border-b border-border bg-background pb-2">
      <div className="mx-auto flex max-w-screen-2xl flex-wrap items-center justify-between gap-1.5 sm:gap-4">
        <div className="min-w-0">
          <h1 className="text-sm font-bold leading-tight sm:text-lg">{t("title")}</h1>
          <p className="mt-0.5 hidden text-xs text-muted-foreground md:block">{t("subtitle")}</p>
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-0.5 sm:gap-1 [&_button]:min-h-11 [&_button]:min-w-11">
          <Button type="button" variant={showingApprovalIdle ? "secondary" : "ghost"} aria-pressed={showingApprovalIdle}
            aria-label={approvalIdleTotal === undefined ? t("approvalIdleTitle") : t("approvalIdleCountLabel", { count: approvalIdleTotal })}
            title={t("approvalIdleTitle")} className="gap-1.5 px-2 sm:px-3"
            onClick={() => setApprovalIdleView(!showingApprovalIdle)}>
            <BellRing className="h-4 w-4" aria-hidden="true" />
            <span className="hidden text-xs sm:inline sm:text-sm">{t("approvalIdleShort")}</span>
            <bdi className="rounded bg-warning/10 px-1.5 font-semibold tabular-nums text-warning">
              {approvalIdleTotal ?? (approvalIdle.isPending ? "…" : "—")}
            </bdi>
          </Button>
          <Button type="button" variant={showingOverdue ? "secondary" : "ghost"} aria-pressed={showingOverdue}
            aria-label={overdueTotal === undefined ? t("overdueTitle") : t("overdueCountLabel", { count: overdueTotal })}
            title={t("overdueTitle")} className="gap-1.5 px-2 sm:px-3"
            onClick={() => {
              setApprovalIdleView(false);
              setOverduePage(showingOverdue ? null : 1);
            }}>
            <ClockAlert className="h-4 w-4" aria-hidden="true" />
            <span className="text-xs sm:text-sm">{t("overdueShort")}</span>
            <bdi className="rounded bg-warning/10 px-1.5 font-semibold tabular-nums text-warning">
              {overdueTotal ?? (overdueSummary.isPending ? "…" : "—")}
            </bdi>
          </Button>
          <LanguageSwitcher compactOnMobile />
          {hasRole("admin", "manager") && <Button type="button" variant="ghost" className="gap-1.5 px-2 sm:px-3"
            aria-label={t("supervisorActivity")} title={t("supervisorActivity")} onClick={() => navigate(SUPERVISOR_ACTIVITY_PATH)}>
            <History className="size-4" aria-hidden="true" />
            <span className="hidden text-xs sm:inline sm:text-sm">{t("supervisorActivity")}</span>
          </Button>}
          <Button variant="ghost" size="icon" aria-label={t("theme")} title={t(resolvedTheme === "dark" ? "lightTheme" : "darkTheme")}
            onClick={() => setTheme(resolvedTheme === "dark" ? "light" : "dark")}>{resolvedTheme === "dark" ? <Sun className="h-4 w-4" aria-hidden="true" /> : <Moon className="h-4 w-4" aria-hidden="true" />}</Button>
          <Button variant="ghost" className="gap-2 px-0 sm:px-3" aria-label={t("refresh")} title={t("refresh")}
            disabled={active.isFetching} onClick={() => {
              void active.refetch();
              if (!showingApprovalIdle) {
                if (!usingOverdueFirstPage) void overdueFirstPage.refetch();
                void approvalIdleSummary.refetch();
              }
            }}>
            <RefreshCw className={`h-4 w-4 ${active.isFetching ? "animate-spin" : ""}`} aria-hidden="true" />
            <span className="hidden sm:inline">{t("refresh")}</span>
          </Button>
          <Button variant="ghost" className="gap-2 px-0 lg:px-3" aria-label={t("signOut")} title={t("signOut")} onClick={() => void signOut()}>
            <LogOut className="h-4 w-4" aria-hidden="true" />
            <span className="hidden lg:inline">{t("signOut")}</span>
          </Button>
        </div>
      </div>
    </header>
    <div className="mx-auto max-w-screen-2xl space-y-3 p-3 sm:p-4">
      <section aria-label={t("vehicleSearch")} className="space-y-2 rounded-xl border border-border bg-card p-3">
        <div className="flex flex-wrap items-center gap-2 sm:gap-3">
          <form aria-label={t("searchLabel")} className="grid w-full min-w-0 grid-cols-[minmax(0,1fr)_4.5rem_auto] gap-2 sm:w-auto sm:min-w-64 sm:flex-1 sm:grid-cols-[minmax(0,1fr)_6rem_auto]" onSubmit={searchByPlate}>
            <label className="min-w-0"><span className="sr-only">{t("plateNumber")}</span>
              <Input type="text" inputMode="numeric" pattern="[0-9]*" className="h-11" value={plateDigits}
                onChange={(event) => { setPlateDigits(extractPlateDigits(event.target.value)); setPlateError(false); }}
                onPaste={pasteFullPlate} placeholder={t("plateNumber")} maxLength={7} autoComplete="off" spellCheck={false}
                aria-invalid={plateError || undefined} aria-describedby={plateError ? "supervisor-plate-error" : undefined} />
            </label>
            <label className="min-w-0"><span className="sr-only">{t("optionalPlateLetters")}</span>
              <Input type="text" className="h-11 px-2 text-center" value={plateLetters}
                onChange={(event) => { setPlateLetters(extractPlateLetters(event.target.value)); setPlateError(false); }}
                onPaste={pasteFullPlate} placeholder={t("plateLetters")} maxLength={4} autoComplete="off" autoCapitalize="characters" spellCheck={false}
                aria-invalid={plateError || undefined} aria-describedby={plateError ? "supervisor-plate-error" : undefined} />
            </label>
            <Button type="submit" className="min-h-11 gap-1.5 px-3 sm:px-4"><Search className="h-4 w-4" aria-hidden="true" />{t("searchButton")}</Button>
          </form>
          <Button type="button" variant={filtersOpen ? "secondary" : "outline"} className="min-h-11 gap-2"
            aria-expanded={filtersOpen} aria-controls="supervisor-filters"
            onClick={() => setFiltersOpen(open => !open)}>
            <ListFilter className="h-4 w-4" aria-hidden="true" />{t("moreFilters")}
            {filterCount > 0 && <span className="rounded bg-muted px-1.5 tabular-nums">{filterCount}</span>}
          </Button>
          {canEntry && <Button variant="outline" className="min-h-11" onClick={() => navigate("/supervisor/entry/new")}><Plus className="me-1.5 h-4 w-4" aria-hidden="true" />{t("newEntry")}</Button>}
          {canExpense && <DropdownMenu dir={i18n.dir()}>
            <DropdownMenuTrigger asChild><Button variant="outline" className="min-h-11 gap-2">{t("workshopActions")}<ChevronDown className="h-4 w-4" aria-hidden="true" /></Button></DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem className="min-h-11" onSelect={() => setSelection({ action: "expense" })}>{t("generalExpense")}</DropdownMenuItem>
              <DropdownMenuItem className="min-h-11" onSelect={() => setSelection({ action: "expenseHistory" })}>{t("expenseHistory")}</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>}
        </div>
        {plateError && <p id="supervisor-plate-error" role="alert" className="text-sm text-destructive">{t("plateError")}</p>}
        <div id="supervisor-filters" className="space-y-3 border-t border-border pt-3" hidden={!filtersOpen}>
          <form className="grid grid-cols-[minmax(0,1fr)_auto] items-end gap-x-2 gap-y-1" onSubmit={searchGenerally}>
            <label className="min-w-0 space-y-1 text-sm">
              <span>{t("generalSearch")}</span>
              <Input type="search" className="h-11" value={generalSearch} maxLength={100} autoComplete="off"
                aria-describedby="supervisor-general-search-hint" onChange={(event) => setGeneralSearch(event.target.value)} />
            </label>
            <Button type="submit" variant="outline" className="min-h-11 gap-1.5 px-3" disabled={!generalSearch.trim()}>
              <Search className="h-4 w-4" aria-hidden="true" />{t("generalSearchButton")}
            </Button>
            <p id="supervisor-general-search-hint" className="col-span-2 text-xs leading-5 text-muted-foreground">{t("generalSearchHint")}</p>
          </form>
          {!showingApprovalIdle && !showingOverdue && !submittedSearch && <>
            <div className="grid min-w-0 grid-cols-2 items-end gap-2 pt-1 md:grid-cols-[repeat(3,minmax(0,1fr))_auto]">
              <label className="col-span-2 min-w-0 space-y-1 text-xs md:col-span-1">{t("custody")}
                <select className="block min-h-11 w-full rounded-md border border-input bg-background px-2 text-sm" value={tab}
                  onChange={(event) => {
                    const scope = event.target.value as SupervisorTab;
                    if (scope === "active") resetList("active");
                    else {
                      setTab(scope);
                      if (scope === "legacy") closeSearch();
                    }
                  }}>
                  <option value="active">{t("recentVehicles")}</option>
                  <option value="all">{t("allVehicles")}</option>
                  {tabs.filter((value) => value !== "legacy" || canOrder).map((value) => <option key={value} value={value}>{t(value)}</option>)}
                </select>
              </label>
              <label className="min-w-0 space-y-1 text-xs">{t("channel")}
                <select className="block min-h-11 w-full rounded-md border border-input bg-background px-2 text-sm" value={channel}
                  disabled={tab !== "legacy" && !SUPERVISOR_CENTER_CHANNEL_SUPPORTED}
                  onChange={(event) => setChannel(event.target.value as SupervisorChannel)}>
                  {(["all", "cash", "insurance"] as const).map((value) => <option key={value} value={value}>{t(value)}</option>)}
                </select>
              </label>
              <label className="min-w-0 space-y-1 text-xs">{t("stage")}
                <select className="block min-h-11 w-full rounded-md border border-input bg-background px-2 text-sm" value={stage} disabled={tab === "legacy"}
                  onChange={(event) => setStage(event.target.value as VisitStage | "all")}>
                  <option value="all">{t("allStages")}</option>{VISIT_STAGES.map((value) => <option key={value} value={value}>{t(value)}</option>)}
                </select>
              </label>
              {filterCount > 0 && <Button variant="ghost" className="col-span-2 min-h-11 text-xs md:col-span-1" onClick={() => resetList("active")}>
                {t("clearFilters")}
              </Button>}
            </div>
            <p className="px-2 pt-2 text-xs leading-5 text-muted-foreground">{t("timingLegend")}</p>
          </>}
        </div>
      </section>
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <h2 className="min-w-0 text-base font-semibold">
          {showingApprovalIdle ? t("approvalIdleTitle") : showingOverdue ? t("overdueTitle")
            : submittedPlate ? <>{t("plateResults")} <bdi className="ms-1 font-mono">{[submittedPlate.letters, submittedPlate.digits].filter(Boolean).join(" ")}</bdi></>
            : submittedGeneral ? <>{t("generalResults")} <bdi className="ms-1 [overflow-wrap:anywhere]">{submittedGeneral}</bdi></>
            : t(tab === "active" ? "recentVehicles" : tab === "all" ? "allVehicles" : tab)}
        </h2>
        {showingApprovalIdle || showingOverdue || submittedSearch
          ? <Button variant="outline" className="min-h-11 gap-2" onClick={() => {
            if (showingApprovalIdle) setApprovalIdleView(false);
            else if (showingOverdue) setOverduePage(null);
            else closeSearch();
          }}>
            <ArrowLeft className="h-4 w-4 rtl:rotate-180" aria-hidden="true" />{t("backToPreviousList")}
          </Button>
          : <Button variant="ghost" className="min-h-11 px-2" onClick={() => resetList(tab === "active" ? "all" : "active")}>
            {t(tab === "active" ? "showAll" : "backToRecent")}
          </Button>}
      </div>
      {showingApprovalIdle && <p className="text-xs text-muted-foreground">{t("approvalIdleDescription")}</p>}
      {showingOverdue && <p className="text-xs text-muted-foreground">{t("overdueDescription")}</p>}
      {!showingApprovalIdle && !showingOverdue && submittedSearch && <p className="text-xs text-muted-foreground">{t("plateSearchAll")}</p>}
      {milestones.isError && <p role="status" className="text-xs text-warning">{t("timingFailed")}</p>}
      {!showingApprovalIdle && !submittedSearch && !SUPERVISOR_CENTER_CHANNEL_SUPPORTED && resultTab !== "legacy" && <p role="status" className="text-xs text-muted-foreground">{t("channelPending")}</p>}
      {resultTab === "legacy" && <p className="rounded-lg border border-border bg-muted/50 p-3 text-xs">{t("legacyNotice")}</p>}
      {!profile?.tenant_id || active.isPending ? <p role="status" className="py-8 text-center text-sm">{t("loading")}</p>
        : error ? <section role="alert" className="rounded-xl border border-destructive p-4 text-sm"><p>{t(isQueryDatabaseTimeout(error) ? "vehicleCenterUpgrade:timedOut" : "loadError")}</p><Button className="mt-3 min-h-11" disabled={active.isFetching} onClick={() => void active.refetch()}>{t("retry")}</Button></section>
          : <>
            {resultTab !== "active" && total !== undefined && <p role="status" className="text-sm text-muted-foreground">{t(resultTab === "legacy" ? "candidateTotal" : "total", { count: total })}</p>}
            {rows.length ? <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
              {rows.map((row) => <SupervisorVehicleCard key={row.key} row={row} photoUrl={row.entryId ? thumbnails.data?.[row.entryId] : undefined}
                permissions={{ expense: canExpense, stages: canStages, workOrder: canOrder, entry: canEntry, messages: canMessages }}
                milestones={milestones.isError ? undefined : milestones.data} now={now}
                onAction={(action, current) => setSelection({ action, row: current })} onOpenEntry={openEntry} onPhotoSaved={refreshVehiclePhotoFile} />)}
            </div> : <p role="status" className="rounded-xl border border-border p-6 text-center text-sm">
              {t(showingApprovalIdle ? "approvalIdleEmpty" : resultTab === "legacy" && total ? "legacyEmpty" : "empty")}
            </p>}
            {pages > 1 && <div className="flex flex-wrap items-center justify-center gap-3" aria-label={t("pagination", { page, pages })}>
              <Button className="min-h-11" variant="outline" disabled={page <= 1 || active.isFetching} onClick={() => setPage(page - 1)}>{t("previous")}</Button>
              <span className="text-sm" aria-live="polite">{t("pagination", { page, pages })}</span>
              <Button className="min-h-11" variant="outline" disabled={page >= pages || active.isFetching} onClick={() => setPage(page + 1)}>{t("next")}</Button>
            </div>}
          </>}
    </div>
    {selection && <Suspense fallback={<p role="status" className="p-4 text-sm">{t("loading")}</p>}>
      <SupervisorActionPanel key={`${profile?.tenant_id}:${selection.action}:${selection.row?.key || "general"}`} selection={selection} onClose={() => setSelection(null)} />
    </Suspense>}
  </main>;
}
