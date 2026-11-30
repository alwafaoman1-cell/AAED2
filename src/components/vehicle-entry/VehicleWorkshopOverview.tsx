import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { BarChart3, CarFront, ChevronDown, CircleCheck, ClipboardCheck, Wrench } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { CENTER_WORK_STAGES } from "@/lib/vehicleCenterPresentation";
import type { VehicleCenterPage, VisitStage } from "@/lib/vehicleVisitLifecycle";
import type { VehicleWorkshopActivityMetric } from "@/lib/vehicleWorkshopMonthlyActivity";
import "@/lib/i18n/vehicleCenterMobile";
import { formatWorkshopMonth } from "@/lib/i18n/vehicleWorkshop";

const stageAppearance = {
  arrived: { icon: CarFront, edge: "border-t-sky-500", tone: "bg-sky-500/10 text-sky-700 dark:text-sky-300" },
  approved: { icon: ClipboardCheck, edge: "border-t-emerald-500", tone: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300" },
  in_progress: { icon: Wrench, edge: "border-t-amber-500", tone: "bg-amber-500/10 text-amber-800 dark:text-amber-300" },
  ready: { icon: CircleCheck, edge: "border-t-violet-500", tone: "bg-violet-500/10 text-violet-700 dark:text-violet-300" },
} as const;

type WorkshopStage = (typeof CENTER_WORK_STAGES)[number];

export function WorkshopStageSummary({ counts, stageFilter, stageLabel, onStageChange }: {
  counts?: VehicleCenterPage["stages"];
  stageFilter: string;
  stageLabel: (stage: VisitStage) => string;
  onStageChange: (stage: WorkshopStage) => void;
}) {
  const { t } = useTranslation();

  return (
    <section className="space-y-2.5 print:hidden">
      <h2 className="text-sm font-semibold">{t("vehicleCenterMobile.workStages")}</h2>
      <div role="group" aria-label={t("vehicleCenterMobile.stages")} className="grid grid-cols-2 gap-2 sm:gap-3 lg:grid-cols-4">
        {CENTER_WORK_STAGES.map(stage => {
          const { icon: Icon, edge, tone } = stageAppearance[stage];
          const selected = stageFilter === stage;

          return (
            <button
              key={stage}
              type="button"
              aria-pressed={selected}
              aria-controls="vehicle-entry-panel"
              aria-label={[stageLabel(stage), counts?.[stage] ?? "—"].join(" ")}
              onClick={() => onStageChange(stage)}
              className={cn(
                "min-h-20 min-w-0 rounded-xl border border-t-2 bg-card px-3 py-2.5 text-start shadow-sm transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:px-4 sm:py-3",
                selected ? "border-primary/70 ring-1 ring-primary/50" : "border-border",
                edge,
              )}
            >
              <span className="flex items-center justify-between gap-2">
                <span className="text-xl font-semibold leading-none tabular-nums text-foreground sm:text-2xl">{counts?.[stage] ?? "—"}</span>
                <span className={cn("flex h-8 w-8 shrink-0 items-center justify-center rounded-lg sm:h-9 sm:w-9", tone)}>
                  <Icon className="h-4 w-4 sm:h-[18px] sm:w-[18px]" aria-hidden="true" />
                </span>
              </span>
              <span className="mt-1.5 block break-words text-xs font-medium text-foreground/85 sm:text-sm">{stageLabel(stage)}</span>
            </button>
          );
        })}
      </div>
    </section>
  );
}

const metrics: readonly VehicleWorkshopActivityMetric[] = ["arrival", "delivered"];

export function WorkshopMonthlyActivity({
  year, years, metric, month, counts, isLoading, isError, yearsUnavailable, onYearChange, onMetricChange, onMonthChange, onRetry, onRetryYears,
}: {
  year: number;
  years: readonly number[];
  metric: VehicleWorkshopActivityMetric;
  month: number | null;
  counts?: readonly number[] | null;
  isLoading: boolean;
  isError: boolean;
  yearsUnavailable?: boolean;
  onYearChange: (year: number) => void;
  onMetricChange: (metric: VehicleWorkshopActivityMetric) => void;
  onMonthChange: (month: number | null) => void;
  onRetry: () => void;
  onRetryYears?: () => void;
}) {
  const { i18n, t } = useTranslation();
  const [isOpen, setIsOpen] = useState(true);
  const panelId = useId();
  const visibleCounts = isError || isLoading ? undefined : counts;
  const total = visibleCounts?.reduce((sum, count) => sum + count, 0);
  const max = Math.max(1, ...(visibleCounts ?? []));
  const totalText = total === undefined ? "—" : t(metric === "arrival" ? "vehicleWorkshop.arrivalCount" : "vehicleWorkshop.deliveryCount", { count: total });

  return (
    <section className="min-w-0 overflow-hidden rounded-xl border border-border bg-card shadow-sm print:hidden">
      <h2>
        <button
          type="button"
          aria-expanded={isOpen}
          aria-controls={panelId}
          className="flex min-h-12 w-full items-center justify-between gap-3 px-3 py-3 text-start text-sm font-semibold transition-colors hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:px-5 sm:text-base"
          onClick={() => setIsOpen(open => !open)}
        >
          <span className="flex min-w-0 items-center gap-2.5">
            <BarChart3 className="h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
            {t("vehicleWorkshop.monthlyActivity")}
          </span>
          <ChevronDown className={cn("h-5 w-5 shrink-0 text-primary motion-safe:transition-transform", isOpen && "rotate-180")} aria-hidden="true" />
        </button>
      </h2>
      <div id={panelId} hidden={!isOpen}>
        <div className="space-y-3 border-t border-border/60 px-3 pb-3 pt-3 sm:px-5 sm:pb-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <strong className="text-base tabular-nums sm:text-lg">{totalText}</strong>
            <div className="flex flex-wrap items-center gap-2">
              <label className="flex items-center gap-1.5 text-xs text-muted-foreground sm:text-sm">
                <span>{t("vehicleWorkshop.year")}</span>
                <select
                  className="h-11 rounded-md border border-input bg-background px-2 text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  value={year}
                  onChange={event => onYearChange(Number(event.target.value))}
                >
                  {years.map(option => <option key={option} value={option}>{option}</option>)}
                </select>
              </label>
              <div className="flex items-center gap-0.5 rounded-md bg-muted/50 p-0.5" role="group" aria-label={t("vehicleWorkshop.metric")}>
                {metrics.map(value => (
                  <Button
                    key={value}
                    type="button"
                    variant={metric === value ? "default" : "ghost"}
                    size="sm"
                    className="min-h-11 px-2.5 text-xs sm:px-3 sm:text-sm"
                    aria-pressed={metric === value}
                    onClick={() => onMetricChange(value)}
                  >
                    {t(value === "arrival" ? "vehicleWorkshop.arrivals" : "vehicleWorkshop.deliveries")}
                  </Button>
                ))}
              </div>
            </div>
          </div>
          {yearsUnavailable && (
            <div className="flex flex-wrap items-center gap-2">
              <p role="alert" className="text-sm text-destructive">{t("vehicleWorkshop.yearsUnavailable")}</p>
              {onRetryYears && <Button type="button" variant="outline" className="min-h-11" onClick={onRetryYears}>{t("vehicleWorkshop.retryYears")}</Button>}
            </div>
          )}
          {isLoading && <p role="status" className="text-sm text-muted-foreground">{t("vehicleWorkshop.loading")}</p>}
          {isError && (
            <div className="flex flex-wrap items-center gap-2">
              <p role="alert" className="text-sm text-destructive">{t("vehicleWorkshop.unavailable")}</p>
              <Button type="button" variant="outline" className="min-h-11" onClick={onRetry}>{t("vehicleWorkshop.retry")}</Button>
            </div>
          )}
          {visibleCounts && (
            <div role="group" aria-label={t("vehicleWorkshop.months")} className="grid grid-cols-6 gap-x-1 gap-y-2 md:grid-cols-12 md:gap-x-2">
              {visibleCounts.map((count, index) => {
                const value = index + 1;
                const selected = month === value;
                const fullMonth = formatWorkshopMonth(i18n.language, value);

                return (
                  <button
                    key={value}
                    type="button"
                    aria-pressed={selected}
                    aria-controls="vehicle-entry-panel"
                    aria-label={t("vehicleWorkshop.monthCount", { month: fullMonth, count })}
                    onClick={() => onMonthChange(selected ? null : value)}
                    className={cn(
                      "group grid min-w-0 justify-items-center rounded-md px-0.5 pt-1.5 text-xs text-muted-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      selected && "bg-primary/10 font-semibold text-foreground ring-1 ring-inset ring-primary/60",
                    )}
                  >
                    <span
                      aria-hidden="true"
                      className="flex h-14 w-full items-end justify-center border-b border-border bg-[repeating-linear-gradient(to_top,transparent_0,transparent_17px,hsl(var(--border)/0.55)_17px,hsl(var(--border)/0.55)_18px)] sm:h-[72px]"
                    >
                      <span
                        className={cn("w-3/5 max-w-10 rounded-t-sm bg-muted-foreground/60 group-hover:bg-primary/80", selected && "bg-primary")}
                        style={{ height: `${count / max * 100}%` }}
                      />
                    </span>
                    <span className="pt-1 text-[11px] tabular-nums text-foreground" aria-hidden="true">{count}</span>
                    <span className="pb-1 pt-0.5 text-[10px] leading-tight sm:text-xs" aria-hidden="true">{formatWorkshopMonth(i18n.language, value, "short")}</span>
                  </button>
                );
              })}
            </div>
          )}
          <p className="text-xs leading-relaxed text-muted-foreground">
            {t(metric === "arrival" ? "vehicleWorkshop.arrivalDefinition" : "vehicleWorkshop.deliveryDefinition")}
            {visibleCounts && <> {t("vehicleWorkshop.filterHint")}</>}
          </p>
        </div>
      </div>
    </section>
  );
}
