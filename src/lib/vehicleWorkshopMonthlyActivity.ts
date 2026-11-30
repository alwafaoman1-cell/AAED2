import { supabase } from "@/integrations/supabase/client";
import { workshopDateTime } from "@/lib/workshopDateTime";

export type VehicleWorkshopActivityMetric = "arrival" | "delivered";

type ActivityScope = { tenantId: string; signal?: AbortSignal };
type ActivityRow = { id: string; arrival_date?: string; confirmed_at?: string | null; delivered_at?: string };

const PAGE_SIZE = 500;
const CONFIRMATION = "vehicle_condition->>arrival_confirmation";
const CONFIRMED_AT = "vehicle_condition->>arrival_confirmation_at";
const confirmedDateSelection = `confirmed_at:${CONFIRMED_AT}`;

function handoverRecords() {
  // The existing table is present in the migrations and absent from the generated types.
  return supabase.from("vehicle_handover_records" as never);
}

function yearBoundary(year: number) {
  return `${year}-01-01T00:00:00+04:00`;
}

function arrivalDate(row: ActivityRow) {
  return row.confirmed_at ? workshopDateTime(row.confirmed_at).date : row.arrival_date;
}

export async function listVehicleWorkshopMonthlyActivity({
  tenantId, year, metric, signal,
}: ActivityScope & { year: number; metric: VehicleWorkshopActivityMetric }): Promise<number[]> {
  if (!tenantId || !Number.isInteger(year) || year < 1900 || year >= 9999) {
    throw new Error("VEHICLE_WORKSHOP_ACTIVITY_INVALID_SCOPE");
  }

  const months = Array<number>(12).fill(0);
  const arrivalStart = `${year}-01-01`;
  const arrivalEnd = `${year + 1}-01-01`;

  // Confirmation is stored as a JSON timestamp and may differ from the planned
  // intake date. Widen its text filter at the year boundaries, then bucket by
  // the exact Oman date in JS. Drafts with no confirmation event are excluded.
  const recordedIntake = [
    `${CONFIRMED_AT}.is.null`, "status.neq.Draft", `or(${CONFIRMATION}.neq.pending,${CONFIRMATION}.is.null)`,
    `arrival_date.gte.${arrivalStart}`, `arrival_date.lt.${arrivalEnd}`,
  ].join(",");
  const confirmedInspection = [
    `${CONFIRMATION}.eq.confirmed`, `${CONFIRMED_AT}.gte.${year - 1}-12-31`, `${CONFIRMED_AT}.lt.${year + 1}-01-02`,
  ].join(",");
  let afterId: string | undefined;

  for (;;) {
    const base = metric === "arrival"
      ? supabase.from("vehicle_entries").select<string, ActivityRow>(`id,arrival_date,${confirmedDateSelection}`)
        .eq("tenant_id", tenantId).is("deleted_at", null).or(`and(${recordedIntake}),and(${confirmedInspection})`)
      : handoverRecords().select<string, ActivityRow>("id,delivered_at")
        .eq("tenant_id", tenantId).eq("status", "finalized")
        .gte("delivered_at", yearBoundary(year)).lt("delivered_at", yearBoundary(year + 1));
    const request = base.order("id").limit(PAGE_SIZE);
    if (afterId) request.gt("id", afterId);
    if (signal) request.abortSignal(signal);
    const { data, error } = await request;
    if (error) throw error;

    const rows: ActivityRow[] = data;
    for (const row of rows) {
      const date = metric === "arrival" ? arrivalDate(row) : workshopDateTime(row.delivered_at).date;
      const month = Number(date?.slice(5, 7));
      if (date?.startsWith(`${year}-`) && month >= 1 && month <= 12) months[month - 1]++;
    }

    if (rows.length < PAGE_SIZE) return months;
    afterId = rows[rows.length - 1].id;
  }
}

export async function listVehicleWorkshopActivityYears({ tenantId, signal }: ActivityScope): Promise<number[]> {
  if (!tenantId) throw new Error("VEHICLE_WORKSHOP_ACTIVITY_INVALID_SCOPE");

  const intake = supabase.from("vehicle_entries").select("arrival_date")
    .eq("tenant_id", tenantId).is("deleted_at", null).neq("status", "Draft")
    .is(CONFIRMED_AT, null).or(`${CONFIRMATION}.neq.pending,${CONFIRMATION}.is.null`)
    .order("arrival_date").limit(1);
  const confirmed = supabase.from("vehicle_entries").select<string, Pick<ActivityRow, "confirmed_at">>(confirmedDateSelection)
    .eq("tenant_id", tenantId).is("deleted_at", null).eq(CONFIRMATION, "confirmed")
    .not(CONFIRMED_AT, "is", null).order(CONFIRMED_AT).limit(1);
  const handover = handoverRecords().select<string, Pick<ActivityRow, "delivered_at">>("delivered_at")
    .eq("tenant_id", tenantId).eq("status", "finalized").not("delivered_at", "is", null)
    .order("delivered_at").limit(1);
  if (signal) {
    intake.abortSignal(signal);
    confirmed.abortSignal(signal);
    handover.abortSignal(signal);
  }
  const [intakeResult, confirmedResult, handoverResult] = await Promise.all([intake, confirmed, handover]);
  const error = intakeResult.error || confirmedResult.error || handoverResult.error;
  if (error) throw error;

  const currentYear = Number(workshopDateTime(Date.now()).date.slice(0, 4));
  const dates = [
    intakeResult.data[0]?.arrival_date,
    workshopDateTime(confirmedResult.data[0]?.confirmed_at).date,
    workshopDateTime(handoverResult.data[0]?.delivered_at).date,
  ];
  const years = dates.map(date => Number(date?.slice(0, 4))).filter(year => year >= 1900 && year <= currentYear);
  const firstYear = Math.min(currentYear, ...years);
  return Array.from({ length: currentYear - firstYear + 1 }, (_, index) => currentYear - index);
}
