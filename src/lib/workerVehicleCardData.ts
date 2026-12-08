import { toEnglishDigits } from "@/lib/numberUtils";
import { pdfControlledLabel } from "@/lib/pdfDisplayLabels";
import type { LinkedVehicleVisit } from "@/lib/vehicleVisitLifecycle";
import type { WorkOrder } from "@/lib/workOrdersStore";

export interface WorkerVehicleCardData {
  workOrderNumber: string;
  plate: string;
  vehicle: string;
  arrivalDate: string;
  technician: string;
  location: string;
  status: string;
  rows: Array<{ description: string; quantity?: number | string }>;
}

type WorkerCardOrder = Pick<WorkOrder,
  "displayNumber" | "plate" | "vehicleType" | "model" | "year" | "technician" | "status" | "workItems" | "partsNeeded"
  | "vehiclePresenceStatus" | "vehicleLocationBay"
>;

function recordedText(value: unknown): string {
  const text = typeof value === "string" ? value.trim() : "";
  return text === "-" || text === "—" ? "" : text;
}

function partQuantity(value: unknown): number | string | undefined {
  if (typeof value === "number") return Number.isFinite(value) && value >= 0 ? value : undefined;
  const text = toEnglishDigits(recordedText(value));
  return /^\d+(?:\.\d+)?$/.test(text) ? text : undefined;
}

export function getWorkerVehicleCardData(
  order: WorkerCardOrder,
  visit: LinkedVehicleVisit | null | undefined,
  language: "ar" | "en",
): WorkerVehicleCardData {
  const details = visit?.workOrderCard;
  // A completed lookup can establish that an order has no linked visit.
  // If the lookup is still unknown or flags a conflict, do not use order custody.
  const custody = visit === null ? order.vehiclePresenceStatus : details?.presence;
  const presence = custody === "in_workshop" ? "داخل الورشة" : custody === "with_customer" ? "مع العميل" : "";
  const bay = custody === "in_workshop" ? recordedText(visit === null ? order.vehicleLocationBay : details?.bay) : "";
  const rows: WorkerVehicleCardData["rows"] = [];

  // Only operational descriptions/quantities belong on the card. Existing
  // customer data, expenses and free-form notes stay in their own documents.
  for (const item of order.workItems ?? []) {
    const description = recordedText(item?.title);
    if (description) rows.push({ description });
  }
  for (const part of order.partsNeeded ?? []) {
    const description = recordedText(part?.name);
    if (!description) continue;
    const quantity = partQuantity(part.quantity);
    rows.push(quantity === undefined ? { description } : { description, quantity });
  }

  return {
    workOrderNumber: recordedText(order.displayNumber),
    plate: recordedText(order.plate),
    vehicle: [order.vehicleType, order.model, order.year].map(recordedText).filter(Boolean).join(" · "),
    arrivalDate: recordedText(details?.arrivalDate),
    technician: recordedText(order.technician),
    location: [pdfControlledLabel(presence, "vehicleLocation", language), bay].filter(Boolean).join(" · "),
    status: pdfControlledLabel(recordedText(order.status), "workOrderStatus", language),
    rows,
  };
}
