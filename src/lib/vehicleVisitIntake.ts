import type { VehicleRunningStatus } from "@/lib/vehicleRunningStatus";

export type PreliminaryInspectionSnapshot = {
  inspection_date: string;
  inspection_time: string;
  time_precision?: "date_only" | "minute" | null;
  running_status?: VehicleRunningStatus | null;
  visible_damage?: string | null;
  notes?: string | null;
  odometer?: number | string | null;
};

export type VehicleIntakeProgress = {
  arrival_confirmation?: "pending" | "confirmed";
  arrival_confirmation_at?: string | null;
  preliminary_inspection?: boolean;
  physical_intake_completed?: boolean;
  preliminary_inspection_snapshot?: PreliminaryInspectionSnapshot | null;
};

type IntakeVisit = {
  vehicle_location?: string | null;
  vehicle_condition?: (VehicleIntakeProgress & { visit_purpose?: string }) | null;
};

/** A prepared inspection is not an arrival or an undocumented exit. This
 * marker is set only by the atomic intake RPC for new inspection visits. */
export function isVehicleVisitAwaitingArrival(entry: any): boolean {
  return entry?.vehicle_condition?.arrival_confirmation === "pending"
    && entry?.vehicle_condition?.visit_purpose === "inspection"
    && entry?.vehicle_location === "مع العميل";
}

export function needsPhysicalIntakeCompletion(entry?: IntakeVisit | null): boolean {
  return entry?.vehicle_condition?.preliminary_inspection === true
    && entry.vehicle_condition.physical_intake_completed !== true;
}

export function isShortPreliminaryInspection(entry?: IntakeVisit | null): boolean {
  return needsPhysicalIntakeCompletion(entry) && isVehicleVisitAwaitingArrival(entry);
}

export function canCompletePhysicalIntake(entry?: IntakeVisit | null): boolean {
  return needsPhysicalIntakeCompletion(entry)
    && entry?.vehicle_condition?.arrival_confirmation === "confirmed"
    && !!entry.vehicle_condition.arrival_confirmation_at
    && entry.vehicle_location === "داخل الورشة";
}

export function newVehicleVisitLocation(purpose: "workshop" | "inspection" | null): string {
  return purpose === "inspection" ? "مع العميل" : "داخل الورشة";
}

/** An untouched minute-resolution picker means "now", not the start of that
 * minute (which may precede a just-confirmed approval). An edited time is kept. */
export function vehicleVisitActionTime(value:string,initialValue:string,now=new Date()):string{
  const date=value===initialValue?now:new Date(value);
  if(!value||!Number.isFinite(date.getTime()))throw new Error('VEHICLE_VISIT_TIME_INVALID');
  return date.toISOString();
}
