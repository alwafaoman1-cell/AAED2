import { Link } from "react-router-dom";
import { ClipboardCheck } from "lucide-react";
import { useTranslation } from "react-i18next";
import Can from "@/components/Can";
import { Button } from "@/components/ui/button";
import { canInspectVehicleEntry, vehicleEntryInspectionPath } from "@/lib/vehicleEntryInspection";
import type { VehicleCenterTab } from "@/lib/vehicleVisitLifecycle";
import "@/i18n/vehicleEntryInspection";

export function VehicleEntryInspectionAction({ entry, tab, fromSupervisor = false }: {
  entry: any;
  tab?: VehicleCenterTab;
  fromSupervisor?: boolean;
}) {
  const { t } = useTranslation("vehicleEntryInspection");
  if (!canInspectVehicleEntry(entry, tab)) return null;
  return <Can module="Insurance Inspection" action="Create/Edit">
    <Button asChild variant="outline" size="sm" className="min-h-11 gap-2">
      <Link to={vehicleEntryInspectionPath(entry.id)} state={fromSupervisor ? { fromSupervisor: true } : undefined}
        aria-label={t("actionFor", { number: entry.entry_number })}>
        <ClipboardCheck className="h-4 w-4" aria-hidden="true" />{t("action")}
      </Link>
    </Button>
  </Can>;
}
