import { useEffect, useMemo, useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, History, RefreshCw, Search } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import LanguageSwitcher from "@/components/LanguageSwitcher";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useAuth } from "@/contexts/AuthContext";
import { fetchSupervisorActivity, SUPERVISOR_ACTIVITY_CATEGORIES } from "@/lib/supervisorActivity";
import { isUuid } from "@/lib/uuid";
import { workshopDateTime } from "@/lib/workshopDateTime";
import "@/lib/i18n/supervisorActivity";

const emptyFilters = { userId: "", category: "", search: "", from: "", to: "" };
const filterControlClass = "block min-h-11 w-full rounded-md border border-input bg-background px-2 text-sm";
const maxDateSpan = 365 * 86_400_000;
const recordPaths = new Map([
  ["vehicle_entry", "/vehicle-entry"],
  ["claim", "/insurance/claims"],
  ["work_order", "/work-orders"],
]);

function getRecordPath(type: string, id: string) {
  const path = recordPaths.get(type);
  return path && isUuid(id) ? `${path}/${id}` : null;
}

export default function SupervisorActivityPage() {
  const { t, i18n } = useTranslation("supervisorActivity");
  const { profile, hasRole } = useAuth();
  const allowed = hasRole("admin", "manager");
  const tenantId = profile?.tenant_id;
  const [draft, setDraft] = useState(emptyFilters);
  const [filters, setFilters] = useState(emptyFilters);
  const [page, setPage] = useState(1);
  const effectiveEndDate = draft.to || workshopDateTime(Date.now()).date;
  const dateSpan = draft.from ? Date.parse(`${effectiveEndDate}T00:00:00Z`) - Date.parse(`${draft.from}T00:00:00Z`) : 0;
  const dateError = dateSpan < 0 ? "dateError" : dateSpan > maxDateSpan ? "dateRangeError" : null;
  const locale = i18n.resolvedLanguage === "ar" ? "ar-OM" : "en-OM";
  const formatter = useMemo(() => new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Asia/Muscat",
  }), [locale]);
  const activity = useQuery({
    queryKey: ["supervisor_activity", tenantId, profile?.user_id, filters, page],
    enabled: allowed && Boolean(tenantId && profile?.user_id),
    queryFn: () => fetchSupervisorActivity({
      tenantId: tenantId!,
      userId: filters.userId || undefined,
      category: filters.category || undefined,
      search: filters.search || undefined,
      from: filters.from || undefined,
      to: filters.to || undefined,
      page,
    }),
    staleTime: 15_000,
    retry: 1,
  });
  const data = activity.data;
  const supervisors = data?.supervisors ?? [];
  const selectedSupervisor = supervisors.find(({ id }) => id === draft.userId);
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  useEffect(() => {
    if (data && page > pages) setPage(pages);
  }, [data, page, pages]);

  function submitFilters(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (dateError) return;
    setFilters({ ...draft, search: draft.search.trim() });
    setPage(1);
  }

  function clearFilters() {
    setDraft(emptyFilters);
    setFilters(emptyFilters);
    setPage(1);
  }

  return <main className="min-h-dvh bg-background text-foreground" dir={i18n.dir()}>
    <header className="app-top-bar supervisor-top-bar sticky top-0 z-20 border-b border-border bg-background pb-2">
      <div className="mx-auto flex max-w-screen-xl items-center justify-between gap-1 sm:gap-3">
        <Button variant="ghost" asChild className="min-h-11 gap-2 px-2 sm:px-3">
          <Link to="/supervisor">
            <ArrowLeft className="size-4 rtl:rotate-180" aria-hidden="true" />
            {t("back")}
          </Link>
        </Button>
        <LanguageSwitcher compactOnMobile />
      </div>
    </header>

    {allowed ? <div className="mx-auto max-w-screen-xl space-y-4 p-3 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-bold sm:text-2xl">
            <History className="size-5 text-primary" aria-hidden="true" />
            {t("title")}
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">{t("limited")}</p>
        </div>
        <Button type="button" variant="outline" className="min-h-11 gap-2"
          disabled={activity.isFetching || !tenantId} onClick={() => void activity.refetch()}>
          <RefreshCw className="size-4" aria-hidden="true" />
          {t("refresh")}
        </Button>
      </div>

      <form aria-label={t("filter")} className="space-y-3 rounded-xl border border-border bg-card p-3 sm:p-4"
        onSubmit={submitFilters}>
        <div className="grid min-w-0 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <label className="min-w-0 space-y-1.5 text-sm sm:col-span-2 lg:col-span-4">
            <span className="font-medium">{t("search")}</span>
            <Input type="search" value={draft.search} maxLength={120} className="min-h-11"
              placeholder={t("searchPlaceholder")} onChange={(event) => setDraft({ ...draft, search: event.target.value })} />
          </label>
          <label className="min-w-0 space-y-1.5 text-sm">
            <span className="font-medium">{t("supervisor")}</span>
            <select className={filterControlClass} value={draft.userId}
              aria-busy={activity.isFetching} onChange={(event) => setDraft({ ...draft, userId: event.target.value })}>
              <option value="">{t("allSupervisors")}</option>
              {draft.userId && !selectedSupervisor && <option value={draft.userId}>{draft.userId}</option>}
              {supervisors.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
            </select>
          </label>
          <label className="min-w-0 space-y-1.5 text-sm">
            <span className="font-medium">{t("category")}</span>
            <select className={filterControlClass} value={draft.category}
              onChange={(event) => setDraft({ ...draft, category: event.target.value })}>
              <option value="">{t("allCategories")}</option>
              {SUPERVISOR_ACTIVITY_CATEGORIES.map((category) => <option key={category} value={category}>{t(category)}</option>)}
            </select>
          </label>
          <label className="min-w-0 space-y-1.5 text-sm">
            <span className="font-medium">{t("from")}</span>
            <Input className="block min-h-11 w-full min-w-0" type="date" value={draft.from} max={draft.to || undefined}
              aria-invalid={dateError ? true : undefined} onChange={(event) => setDraft({ ...draft, from: event.target.value })} />
          </label>
          <label className="min-w-0 space-y-1.5 text-sm">
            <span className="font-medium">{t("to")}</span>
            <Input className="block min-h-11 w-full min-w-0" type="date" value={draft.to} min={draft.from || undefined}
              aria-invalid={dateError ? true : undefined} onChange={(event) => setDraft({ ...draft, to: event.target.value })} />
          </label>
        </div>
        {dateError && <p role="alert" className="text-sm text-destructive">{t(dateError)}</p>}
        <p className="text-xs text-muted-foreground">{t("dateScope")}</p>
        <div className="flex flex-wrap gap-2">
          <Button type="submit" className="min-h-11 gap-2" disabled={Boolean(dateError)}>
            <Search className="size-4" aria-hidden="true" />
            {t("apply")}
          </Button>
          <Button type="button" variant="ghost" className="min-h-11" onClick={clearFilters}>{t("clear")}</Button>
        </div>
      </form>

      {activity.isError ? <div role="alert" className="space-y-3 rounded-xl border border-destructive/40 bg-card p-4">
        <p>{t("error")}</p>
        <Button type="button" variant="outline" onClick={() => void activity.refetch()}>{t("retry")}</Button>
      </div> : !data ? <p role="status" className="p-4 text-muted-foreground">{t("loading")}</p> : <section aria-label={t("title")} className="space-y-3">
        <p aria-live="polite" className="text-sm text-muted-foreground">{t("total")} <bdi>{data.total}</bdi></p>
        {!data.items.length ? <p className="rounded-xl border border-border bg-card p-5 text-sm text-muted-foreground">{t("empty")}</p>
          : <ul className="divide-y divide-border rounded-xl border border-border bg-card">
            {data.items.map((row) => {
              const action = t(`action_${row.action}`, { defaultValue: "" });
              const detailsLink = getRecordPath(row.subjectType, row.subjectId);
              const occurredAt = Date.parse(row.occurredAt);
              const details = row.action === "stage_changed" && row.details
                ? t(`stage_${row.details}`, { defaultValue: "" })
                : row.category === "message" && row.details
                  ? t(`channel_${row.details}`, { defaultValue: "" }) : row.details;
              return <li key={row.id} className="grid min-w-0 gap-2 px-4 py-3 sm:grid-cols-[minmax(0,12rem)_minmax(0,1fr)_auto] sm:items-start">
                <div className="min-w-0">
                  <p className="break-words text-sm font-semibold">{row.actorName}</p>
                  {Number.isFinite(occurredAt) && <time className="text-xs text-muted-foreground" dateTime={row.occurredAt}>
                    {formatter.format(occurredAt)}
                  </time>}
                </div>
                <div className="min-w-0 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant="secondary">{t(row.category)}</Badge>
                    {action && action !== t(row.category) && <span className="text-xs text-muted-foreground">{action}</span>}
                  </div>
                  {row.reference && <p className="break-words text-sm font-medium"><bdi>{row.reference}</bdi></p>}
                  {details && <p className="whitespace-pre-wrap break-words text-sm text-muted-foreground">{details}</p>}
                </div>
                {detailsLink && <Button variant="outline" size="sm" asChild className="min-h-9 justify-self-start">
                  <Link to={detailsLink}>{t("open")}</Link>
                </Button>}
              </li>;
            })}
          </ul>}
        {pages > 1 && <nav aria-label={t("title")} className="flex flex-wrap items-center justify-center gap-2">
          <Button type="button" variant="outline" className="min-h-11" disabled={page <= 1}
            onClick={() => setPage((current) => current - 1)}>{t("previous")}</Button>
          <span className="px-1 text-sm text-muted-foreground">{t("page", { page: data.page, pages })}</span>
          <Button type="button" variant="outline" className="min-h-11" disabled={page >= pages}
            onClick={() => setPage((current) => current + 1)}>{t("next")}</Button>
        </nav>}
      </section>}
    </div> : <p role="alert" className="p-5 text-center">{t("denied")}</p>}
  </main>;
}
