import { workshopDateTime } from "@/lib/workshopDateTime";

export function isIndependentEstimateDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith("0000-")) return false;
  const timestamp = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(timestamp.getTime()) && timestamp.toISOString().slice(0, 10) === value;
}

export function independentEstimateDate(row: { estimate_date?: string | null; created_at?: string | null }): string {
  if (isIndependentEstimateDate(row.estimate_date)) return row.estimate_date;
  return workshopDateTime(row.created_at).date;
}
