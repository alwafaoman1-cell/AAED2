import { CircleCheck, ClipboardList, FileInput, MapPin, MessageCircle, MoreHorizontal, Package, QrCode, Receipt } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { VehicleRearThumbnail } from "@/components/vehicles/VehicleRearThumbnail";
import { VehicleEntryInspectionAction } from "@/components/vehicle-entry/VehicleEntryInspectionAction";
import { supervisorCanOpenAction, type SupervisorAction, type SupervisorVehicle } from "@/lib/supervisorWorkspace";
import "@/lib/i18n/supervisorWorkspace";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { SupervisorVisitClocks } from "./SupervisorVisitClocks";
import { SupervisorVehicleCamera } from "./SupervisorVehicleCamera";
import type { SupervisorMilestone } from "@/lib/supervisorVisitTiming";
import { getVehicleCenterTab } from "@/lib/vehicleVisitLifecycle";
import { cn } from "@/lib/utils";
import "@/lib/i18n/vehicleEntryLabels";

export interface SupervisorPermissions {
  expense: boolean;
  stages: boolean;
  workOrder: boolean;
  entry: boolean;
  messages: boolean;
}

export function SupervisorVehicleCard({ row, permissions, photoUrl, onAction, onOpenEntry, onPhotoSaved, milestones, now = Date.now() }: {
  row: SupervisorVehicle;
  permissions: SupervisorPermissions;
  photoUrl?: string;
  onAction: (action: SupervisorAction, row: SupervisorVehicle) => void;
  onOpenEntry: (row: SupervisorVehicle) => void;
  onPhotoSaved?: (row: SupervisorVehicle) => void;
  milestones?: SupervisorMilestone[];
  now?: number;
}) {
  const { t, i18n } = useTranslation("supervisorWorkspace");
  const visit = row.visit;
  // A review return has its own finalized handover. A claim-link warning
  // remains visible independently of that visit's recorded physical exit.
  const reviewExitVerified = visit?.reviewReason === "claim_link_conflict" && visit.entry.vehicle_condition?.review_return?.source_handover_id;
  const deliveredWithExit = Boolean(row.entryId && row.stage === "delivered" && visit?.hasFinalHandover
    && visit.entry.vehicle_location === "مع العميل"
    && ((!row.review && row.custody === "with_customer") || reviewExitVerified));
  const centerTab = visit ? getVehicleCenterTab(visit) : undefined;
  const stageLabel = row.stage === "arrived" && centerTab === "awaiting_arrival"
    ? "awaiting_arrival" : row.stage || "unknown";
  const secondaryActions = [
    { action: "parts", icon: Package, allowed: permissions.workOrder },
    { action: "messages", icon: MessageCircle, allowed: permissions.messages },
  ] as const;
  return <Card role="article" aria-label={`${row.number} · ${row.plate}`} className={cn(
    "flex min-w-0 flex-col gap-2.5 rounded-xl p-3 text-sm shadow-sm",
    deliveredWithExit && "border-s-4 border-success/60 bg-success/5",
  )}>
    <div className="flex items-start gap-3">
      <VehicleRearThumbnail url={photoUrl} alt={row.vehicle || t("unknown")} />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className={cn("whitespace-nowrap font-mono", row.workOrderNumber ? "text-sm font-bold text-destructive" : "text-xs font-semibold")} dir="ltr">
            {row.workOrderNumber || row.number || t("unknown")}
          </p>
          <Badge variant="outline" className="shrink-0 text-xs font-normal">{t(row.channel)}</Badge>
        </div>
        <h2 className="mt-1 break-words text-sm font-semibold leading-5">{row.vehicle || t("unknown")}</h2>
        <p className="mt-0.5 break-words text-xs leading-5 text-muted-foreground">{row.customer || t("unknown")}</p>
        <p className="mt-0.5 font-mono text-base font-bold tracking-wide" dir="ltr">{row.plate || t("unknown")}{row.country ? <span className="ms-1 text-xs font-normal text-muted-foreground"> · {row.country}</span> : null}</p>
      </div>
    </div>
    <div className="flex flex-wrap items-center gap-2 border-y border-border py-1.5">
      <Button variant="ghost" className="min-h-11 gap-1.5 px-2 text-xs" disabled={!permissions.stages || !row.entryId}
        aria-label={`${t("locationAction")}: ${t(row.custody)}`} onClick={() => onAction("location", row)}>
        <MapPin className="h-3.5 w-3.5" aria-hidden="true" />{t(row.custody)}
      </Button>
      <span className={cn("ms-auto inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs font-semibold",
        deliveredWithExit ? "bg-success/10 text-success" : "bg-muted")}>
        {deliveredWithExit && <CircleCheck className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />}
        {t(deliveredWithExit ? "deliveredWithExit" : stageLabel)}
      </span>
    </div>
    <SupervisorVisitClocks row={row} milestones={milestones} now={now} />
    {(row.legacy || !row.entryId || row.review) && <p className="text-xs text-warning" role="status">
      {t(row.legacy ? "noEntry" : !row.entryId ? "claimOnly" : "reviewWarning")}
    </p>}
    <div className="mt-auto grid grid-cols-[minmax(0,1fr)_auto_auto] items-start gap-2">
      <Button className="min-h-11 min-w-0 gap-1.5 whitespace-normal px-2 text-xs" disabled={!permissions.stages || !supervisorCanOpenAction(row, "stages")}
        onClick={() => onAction("stages", row)}><ClipboardList className="h-4 w-4 shrink-0" aria-hidden="true" />{t("updateStage")}</Button>
      <DropdownMenu dir={i18n.dir()}><DropdownMenuTrigger asChild><Button variant="outline" className="h-11 min-w-11 gap-1.5 px-2 text-xs" aria-label={t("moreActions")}>
        <MoreHorizontal className="h-4 w-4" aria-hidden="true" /><span className="hidden min-[375px]:inline">{t("moreActions")}</span>
      </Button></DropdownMenuTrigger><DropdownMenuContent align="end" className="min-w-52">
        <DropdownMenuItem className="min-h-11 gap-2" disabled={!permissions.entry} onSelect={() => onOpenEntry(row)}><FileInput className="h-4 w-4" aria-hidden="true" />{t(row.entryId ? "openEntry" : "registerEntry")}</DropdownMenuItem>
        <DropdownMenuItem className="min-h-11 gap-2" disabled={!permissions.expense || !supervisorCanOpenAction(row, "expense")}
          onSelect={() => onAction("expense", row)}><Receipt className="h-4 w-4" aria-hidden="true" />{t("expense")}</DropdownMenuItem>
        {secondaryActions.map(({ action, icon: Icon, allowed }) => <DropdownMenuItem key={action} className="min-h-11 gap-2"
          disabled={!allowed || !supervisorCanOpenAction(row, action)}
          title={!allowed ? t("noPermission") : !supervisorCanOpenAction(row, action) ? t(action === "messages" ? "noMessages" : "noOrder") : undefined}
          onSelect={() => onAction(action, row)}><Icon className="h-4 w-4" aria-hidden="true" />{t(action)}</DropdownMenuItem>)}
        <DropdownMenuItem className="min-h-11 gap-2" disabled={!permissions.workOrder || !supervisorCanOpenAction(row, "qr")} onSelect={() => onAction("qr", row)}><QrCode className="h-4 w-4" aria-hidden="true" />{t("qr")}</DropdownMenuItem>
      </DropdownMenuContent></DropdownMenu>
      <SupervisorVehicleCamera entryId={row.entryId} vehicleId={row.visit?.entry?.vehicle_id || undefined} allowed={permissions.entry} onSaved={() => onPhotoSaved?.(row)} />
    </div>
    {row.entryId && visit && <VehicleEntryInspectionAction entry={visit.entry} tab={centerTab} fromSupervisor />}
    {!row.entryId && <Button className="min-h-11 text-xs" variant="secondary" disabled={!permissions.entry} onClick={() => onOpenEntry(row)}><FileInput className="me-2 h-4 w-4" aria-hidden="true" />{t("registerEntry")}</Button>}
  </Card>;
}
