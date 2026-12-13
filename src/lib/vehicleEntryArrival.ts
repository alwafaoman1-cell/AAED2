import i18n from "@/i18n";

i18n.addResourceBundle("ar", "vehicleEntryArrival", { unknownTime: "الوقت غير موثّق" }, true, true);
i18n.addResourceBundle("en", "vehicleEntryArrival", { unknownTime: "Time not recorded" }, true, true);

type Arrival = { arrival_time?: unknown; vehicle_condition?: { arrival_time_precision?: unknown } };

/** Retain the legacy clock for audit, never present it as an observed arrival. */
export function vehicleEntryArrivalTime(entry: Arrival, language = i18n.language, precision: "minute" | "second" = "minute"): string {
  return entry.vehicle_condition?.arrival_time_precision === "date_only"
    ? i18n.getFixedT(language, "vehicleEntryArrival")("unknownTime")
    : String(entry.arrival_time || "").slice(0, precision === "second" ? 8 : 5);
}

/** A preliminary visit keeps the inspection clock in its original date/time columns. */
export function confirmedWorkshopArrival(entry: { vehicle_condition?: { preliminary_inspection?: boolean; arrival_confirmation_at?: string | null } | null }): { date: string; time: string } | null {
  const condition = entry.vehicle_condition;
  if (condition?.preliminary_inspection !== true || !condition.arrival_confirmation_at) return null;
  const stamp = new Date(condition.arrival_confirmation_at);
  if (!Number.isFinite(stamp.getTime())) return null;
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Muscat", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  }).formatToParts(stamp);
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return { date: `${values.year}-${values.month}-${values.day}`, time: `${values.hour}:${values.minute}:${values.second}` };
}
