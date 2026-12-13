import { isVehicleVisitAwaitingArrival } from "@/lib/vehicleVisitIntake";

type VisitTimingSource = {
  _claimOnly?: boolean; _arrivalSource?: string; _visitStage?: string;
  arrival_date?: string | null; cancelled_at?: string | null; vehicle_delivered_at?: string | null;
  claim?: Record<string, any> | null; converted_claim?: Record<string, any> | null;
  work_order?: Record<string, any> | null; converted_work_order?: Record<string, any> | null;
  vehicle_condition?: Record<string, any> | null; vehicle_location?: string | null;
};

const omanDateFormatter = new Intl.DateTimeFormat("en", {
  timeZone: "Asia/Muscat", year: "numeric", month: "2-digit", day: "2-digit",
});

function dateDay(value: string): number | null {
  const date = value.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const instant = Date.parse(date + "T00:00:00Z");
  return Number.isFinite(instant) && new Date(instant).toISOString().slice(0, 10) === date ? instant / 86_400_000 : null;
}
function omanDay(value: Date): number | null {
  if (!Number.isFinite(value.getTime())) return null;
  const parts = omanDateFormatter.formatToParts(value);
  return dateDay(["year", "month", "day"].map(type => parts.find(part => part.type === type)?.value).join("-"));
}

/** Display only. A prepared form/claim registration is never an actual arrival.
 * Terminal visits need a saved end date; their stay must not keep growing. */
export function vehicleVisitElapsedDays(row: VisitTimingSource, now = new Date()): number | null {
  if (row._claimOnly || row._arrivalSource === "claim_registration" || isVehicleVisitAwaitingArrival(row)) return null;
  const condition = row.vehicle_condition;
  const usesConfirmedArrival = condition?.preliminary_inspection === true || condition?.arrival_confirmation === "confirmed";
  const arrival = usesConfirmedArrival
    ? omanDay(new Date(String(condition?.arrival_confirmation_at || "")))
    : dateDay(String(row.arrival_date || ""));
  const today = omanDay(now);
  if (arrival == null || today == null || arrival > today) return null;
  const claim = row.claim || row.converted_claim, order = row.work_order || row.converted_work_order;
  let end = today;
  if (["delivered", "cancelled"].includes(row._visitStage || "")) {
    const candidates = row._visitStage === "cancelled" ? [row.cancelled_at, claim?.cancelled_at]
      : [row.vehicle_delivered_at, order?.vehicle_delivered_at, claim?.vehicle_delivered_at, claim?.delivered_at];
    const dates = candidates.filter(Boolean).map(value => omanDay(new Date(value))).filter((value): value is number => value != null && value >= arrival && value <= today);
    if (!dates.length) return null;
    end = Math.min(...dates);
  }
  return end - arrival;
}
