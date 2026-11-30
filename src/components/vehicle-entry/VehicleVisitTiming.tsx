import { useTranslation } from "react-i18next";
import { vehicleEntryArrivalTime } from "@/lib/vehicleEntryArrival";
import { isVehicleVisitAwaitingArrival } from "@/lib/vehicleVisitIntake";
import { vehicleVisitElapsedDays } from "@/lib/vehicleVisitTiming";
import "@/lib/i18n/vehicleCenterRefresh";

export function VehicleVisitTiming({ row }: { row: any }) {
  const { t } = useTranslation();
  const days = vehicleVisitElapsedDays(row);
  const pending = isVehicleVisitAwaitingArrival(row);
  return <div className="min-w-0 space-y-1 text-sm">
    <div dir="auto" className="break-words">{row.arrival_date || t("vehicleCenterRefresh.notRecorded")} {vehicleEntryArrivalTime(row)}</div>
    {row._arrivalSource === "claim_registration" ? <p className="text-xs text-warning">{t("vehicleVisit.arrivalFromClaimRegistration")}</p>
      : pending ? <p className="text-xs text-muted-foreground">{t("vehicleCenterRefresh.preparedDate")}</p>
      : <p className="text-xs text-muted-foreground" aria-label={t("vehicleCenterRefresh.stay")}>
        {days == null ? t("vehicleCenterRefresh.notRecorded") : days === 0 ? t("vehicleCenterRefresh.arrivedToday") : t("vehicleCenterRefresh.stayDays", { count: days })}
      </p>}
  </div>;
}
