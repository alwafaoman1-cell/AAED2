import { useTranslation } from "react-i18next";
import { getVehicleEntryPresence } from "@/lib/vehicleEntryService";
import { vehicleEntryArrivalTime } from "@/lib/vehicleEntryArrival";
import { PhoneWithCopy } from "./VehicleContactCopy";

export function VehicleCenterRecordDetails({ row, purposeLabel, statusLabel }: {
  row: any; purposeLabel: (row: any) => string; statusLabel: (status: string) => string;
}) {
  const { t } = useTranslation();
  const customer = row.customer || row.customer_snapshot || {}, order = row.work_order || row.converted_work_order, claim = row.claim || row.converted_claim;
  const presence = getVehicleEntryPresence(row);
  const fields = [
    [t("vehicleEntry.arrival"), [row.arrival_date, vehicleEntryArrivalTime(row)].filter(Boolean).join(" ")],
    [t("vehicleEntry.customer"), customer.name], [t("vehicleEntry.phone"), customer.phone && <PhoneWithCopy phone={customer.phone} />],
    [t("vehicleEntry.insurance"), row.insurance_snapshot?.company_name || row.insurance_company?.name],
    [t("vehicleEntry.deliveredBy"), row.delivered_by?.full_name], [t("vehicleEntry.purpose"), purposeLabel(row)],
    [t("vehicleVisit.technician"), order?.technician_name], [t("vehicleEntry.workOrder"), order?.order_number],
    [t("vehicleVisit.claim"), claim?.claim_number || row.insurance_snapshot?.claim_number],
    [t("vehicleEntry.location"), t(presence === "in_workshop" ? "vehicleEntry.workshopTab" : presence === "with_customer" ? "vehicleEntry.customerTab" : "vehicleEntry.reviewLocation")],
    [t("vehicleEntry.status"), row._claimOnly ? t(`vehicleVisit.claimStatus.${row.status}`, { defaultValue: row.status }) : statusLabel(row.status)],
  ];
  return <dl className="grid min-w-0 grid-cols-1 gap-x-4 gap-y-3 text-sm sm:grid-cols-2">
    {fields.map(([label, value]) => <div key={label} className="min-w-0 break-words"><dt className="text-xs text-muted-foreground">{label}</dt><dd dir="auto">{value || "—"}</dd></div>)}
  </dl>;
}
