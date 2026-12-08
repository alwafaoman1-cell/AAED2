import type { SalesDoc } from "@/lib/salesStore";
import type { WorkOrder } from "@/lib/workOrdersStore";
import { isUuid } from "@/lib/uuid";

export function getWorkOrderPartsQuoteSource(order: WorkOrder, workOrderId: string) {
  if (!isUuid(workOrderId) || order.deletedAt || order.cloudId?.toLowerCase() !== workOrderId.toLowerCase()) {
    return null;
  }

  const requiredParts = Array.isArray(order.partsNeeded) ? order.partsNeeded : [];
  const parts = requiredParts.flatMap((part) => {
    const description = typeof part?.name === "string" ? part.name.trim() : "";
    if (!description) return [];
    const quantity = Number(part.quantity);
    return [{ description, quantity: Number.isFinite(quantity) && quantity > 0 ? quantity : 1 }];
  });
  if (!parts.length) return null;

  const customerName = order.customer === "-" ? "" : order.customer;
  const vehicle: SalesDoc["vehicle"] = {
    plate: order.plate,
    make: order.vehicleType,
    model: order.model,
    year: order.year,
    vin: order.vin,
  };
  return {
    fromDocId: `WO-${workOrderId}`,
    customerId: customerName && isUuid(order.customerId) ? order.customerId : undefined,
    customerName,
    vehicle,
    parts,
  };
}

export type WorkOrderPartsQuoteSource = NonNullable<ReturnType<typeof getWorkOrderPartsQuoteSource>>;
