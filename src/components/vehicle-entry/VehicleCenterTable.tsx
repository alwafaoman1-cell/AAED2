import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { Checkbox } from "@/components/ui/checkbox";
import { VehicleRearThumbnail } from "@/components/vehicles/VehicleRearThumbnail";
import { VehicleCenterRowActions } from "./VehicleCenterRowActions";
import { VehicleCenterRecordDetails } from "./VehicleCenterRecordDetails";
import { PhoneWithCopy, PlateCopyButton } from "./VehicleContactCopy";
import { VehicleLabelCheckbox } from "./VehicleEntryLabelActions";
import { VehicleVisitTiming } from "./VehicleVisitTiming";
import type { VehicleLabelSelection } from "@/hooks/useVehicleLabelSelection";
import type { VehicleCenterTab, VisitStage } from "@/lib/vehicleVisitLifecycle";
import type { VehicleCenterActionRequest } from "@/lib/vehicleCenterPresentation";
import "@/lib/i18n/vehicleCenterRefresh";

export function VehicleCenterTable({ rows, tab, thumbnails, selection, stageLabel, purposeLabel, statusLabel, onOpen }: {
  rows: any[]; tab: VehicleCenterTab; thumbnails: Record<string, string>; selection: VehicleLabelSelection;
  stageLabel: (stage: VisitStage) => string; purposeLabel: (row: any) => string; statusLabel: (status: string) => string;
  onOpen: (row: any, request?: VehicleCenterActionRequest) => void;
}) {
  const { t } = useTranslation();
  const headings = ["vehicleCenterRefresh.vehicleAndPlate", "vehicleEntry.customer", tab === "awaiting_arrival" ? "vehicleCenterRefresh.preparedDate" : "vehicleCenterRefresh.arrivalAndStay", "vehicleVisit.stage", "vehicleVisit.technician", "vehicleCenterRefresh.nextAction"];
  return <div className="min-w-0 overflow-x-auto"><table className="w-full table-fixed text-sm">
    <colgroup>{[7, 22, 17, 14, 12, 10, 18].map((width, index) => <col key={index} style={{ width: `${width}%` }} />)}</colgroup>
    <thead className="bg-muted/50"><tr>
      <th scope="col" className="px-1 py-2 print:hidden"><label className="inline-flex h-11 w-11 cursor-pointer items-center justify-center"><Checkbox aria-label={t("vehicleEntryLabels:page")} checked={selection.pageChecked} disabled={selection.printing || !rows.length} onCheckedChange={value => selection.togglePage(value === true)} /></label></th>
      {headings.map(heading => <th scope="col" key={heading} className="break-words px-2 py-3 text-start text-xs font-semibold text-muted-foreground">{t(heading)}</th>)}
    </tr></thead>
    <tbody>{rows.map(row => {
      const vehicle = row.vehicle || row.vehicle_snapshot || {}, customer = row.customer || row.customer_snapshot || {};
      const order = row.work_order || row.converted_work_order, claim = row.claim || row.converted_claim;
      const number = row.entry_number || claim?.claim_number || t("vehicleVisit.claimOnlyCard");
      const url = row._claimOnly ? `/insurance/${claim.id}` : `/vehicle-entry/${row.id}`;
      return <tr key={row.id} className="border-t border-border align-top transition-colors hover:bg-muted/25">
        <td className="px-1 py-2 print:hidden"><label className="inline-flex h-11 w-11 cursor-pointer items-center justify-center"><VehicleLabelCheckbox row={row} selection={selection} /></label></td>
        <td className="min-w-0 px-2 py-4"><div className="flex min-w-0 items-start gap-2">
          <VehicleRearThumbnail url={thumbnails[row.id]} alt={t("vehicleEntry.rearPhoto", { vehicle: [vehicle.brand || vehicle.make, vehicle.model].filter(Boolean).join(" ") || number })} />
          <div className="min-w-0 space-y-1">
            <div className="flex min-w-0 items-center gap-1">
              <Link to={url} className="min-w-0 break-words font-semibold text-foreground hover:text-primary" dir="auto">{[vehicle.plate_letters, vehicle.plate_number].filter(Boolean).join(" ") || t("vehicleCenterRefresh.notRecorded")}</Link>
              <PlateCopyButton vehicle={vehicle} />
            </div>
            <p className="break-words text-xs text-muted-foreground" dir="auto">{[vehicle.brand || vehicle.make, vehicle.model, vehicle.year].filter(Boolean).join(" ") || "—"}</p>
            <Link to={url} className="block break-all font-mono text-xs text-primary hover:underline" dir="auto">{number}</Link>
            {row._claimOnly && <p className="text-xs text-warning">{t("vehicleVisit.claimOnlyCard")}</p>}
          </div>
        </div></td>
        <td className="min-w-0 px-1 py-4">
          <p className="w-fit max-w-full break-words font-medium" dir="auto">{customer.name || t("vehicleCenterRefresh.notRecorded")}</p>
          <div className="mt-1 text-xs text-muted-foreground"><PhoneWithCopy phone={customer.phone} /></div>
        </td>
        <td className="min-w-0 px-2 py-4"><VehicleVisitTiming row={row} /></td>
        <td className="min-w-0 px-2 py-4"><span className="inline-block break-words rounded-md bg-primary/10 px-2 py-1 text-xs font-semibold text-foreground">{stageLabel(row._visitStage)}</span>{row._reviewReason && <p role="status" className="mt-2 break-words text-xs text-warning">{t(`vehicleVisit.${row._reviewReason}`, { defaultValue: row._reviewReason })}</p>}</td>
        <td className="min-w-0 break-words px-2 py-4" dir="auto">{order?.technician_name || t("vehicleCenterRefresh.notRecorded")}</td>
        <td className="min-w-0 px-2 py-4"><VehicleCenterRowActions row={row} tab={tab} details={<VehicleCenterRecordDetails row={row} purposeLabel={purposeLabel} statusLabel={statusLabel} />} onOpen={onOpen} /></td>
      </tr>;
    })}</tbody>
  </table></div>;
}
