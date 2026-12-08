import { beforeEach, describe, expect, it, vi } from "vitest";
import { getLinkedVehicleVisit, type LinkedVehicleVisit } from "@/lib/vehicleVisitLifecycle";
import { getWorkerVehicleCardData } from "@/lib/workerVehicleCardData";

const db = vi.hoisted(() => ({ from: vi.fn(), tenant: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { from: db.from } }));
vi.mock("@/lib/cloud/createCloudStore", () => ({ getCurrentTenantId: db.tenant }));

const savedOrder = {
  displayNumber: "WO-I-26-0133",
  plate: "A 8123",
  vehicleType: "Honda",
  model: "Civic",
  year: "2023",
  technician: "Salim",
  status: "بانتظار قطع الغيار",
  customer: "Test customer private",
  phone: "99999999",
  claimNumber: "PRIVATE-CLAIM",
  entryDate: "2026-11-20",
  totalCost: 950,
  workItems: [{ id: "work", title: "Inspect passenger door", note: "Private note" }],
  partsNeeded: [{ id: "part", name: "Door seal", quantity: 2, estimatedUnitPrice: 45 }],
};

const visit: LinkedVehicleVisit = {
  entryId: "entry-1", number: "VE-1", stage: "in_progress", presence: "in_workshop",
  workOrderCard: { arrivalDate: "2026-11-24", bay: "B2", presence: "in_workshop" },
};

describe("worker card data projection", () => {
  it("uses the linked arrival and operational item whitelist in both directions", () => {
    const card = getWorkerVehicleCardData(savedOrder, visit, "en");
    expect(card).toEqual({
      workOrderNumber: "WO-I-26-0133", plate: "A 8123", vehicle: "Honda · Civic · 2023",
      technician: "Salim", arrivalDate: "2026-11-24", location: "In workshop · B2", status: "Awaiting parts",
      rows: [{ description: "Inspect passenger door" }, { description: "Door seal", quantity: 2 }],
    });
    expect(getWorkerVehicleCardData(savedOrder, visit, "ar")).toMatchObject({
      location: "داخل الورشة · B2", status: "بانتظار قطع الغيار",
    });
    expect(JSON.stringify(card)).not.toMatch(/PRIVATE|private|99999999|950|45/);
  });

  it("leaves unknown fields blank and never uses the order creation date in place of arrival", () => {
    const order = { ...savedOrder, displayNumber: undefined, plate: "—", vehicleType: "", model: "", year: "-", technician: "", status: "", workItems: [], partsNeeded: [] };
    expect(getWorkerVehicleCardData(order, null, "en")).toEqual({
      workOrderNumber: "", plate: "", vehicle: "", technician: "", arrivalDate: "", location: "", status: "", rows: [],
    });
    expect(getWorkerVehicleCardData(savedOrder, { ...visit, workOrderCard: undefined }, "en").arrivalDate).toBe("");
  });

  it("keeps all recorded descriptive items while omitting malformed quantities", () => {
    const card = getWorkerVehicleCardData({
      ...savedOrder,
      partsNeeded: [{ id: "part-1", name: "Door seal", quantity: Number.NaN }, { id: "part-2", name: "Fasteners", quantity: 12 }],
    }, undefined, "en");
    expect(card.rows).toEqual([
      { description: "Inspect passenger door" }, { description: "Door seal" }, { description: "Fasteners", quantity: 12 },
    ]);
  });

  it("uses recorded order custody and bay only when a successful lookup finds no visit", () => {
    const order = { ...savedOrder, vehiclePresenceStatus: "in_workshop", vehicleLocationBay: "C4" };
    expect(getWorkerVehicleCardData(order, null, "en")).toMatchObject({ location: "In workshop · C4", arrivalDate: "" });
    expect(getWorkerVehicleCardData({ ...order, vehiclePresenceStatus: "with_customer" }, null, "en").location).toBe("With customer");
    expect(getWorkerVehicleCardData(order, undefined, "en").location).toBe("");
    expect(getWorkerVehicleCardData(order, { ...visit, workOrderCard: undefined, presence: "needs_review" }, "en").location).toBe("");
    expect(getWorkerVehicleCardData(order, visit, "en").location).toBe("In workshop · B2");
  });
});

const linkedEntry = {
  id: "entry-1", tenant_id: "tenant-1", entry_number: "VE-1", vehicle_id: "vehicle-1", status: "Received",
  arrival_date: "2026-11-24", arrival_time: "08:00", vehicle_location: "داخل الورشة", vehicle_location_bay: "B2",
  work_order_id: "order-1", converted_work_order_id: null, insurance_claim_id: null, converted_claim_id: null,
  work_order: {
    id: "order-1", tenant_id: "tenant-1", vehicle_id: "vehicle-1", vehicle_entry_id: "entry-1",
    work_order_type: "general_customer", claim_id: null, status: "in_progress", vehicle_presence_status: "in_workshop",
  },
};

function readQuery(value: unknown) {
  const result = Promise.resolve({ data: value, error: null });
  const query = {
    select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), is: vi.fn().mockReturnThis(),
    or: vi.fn().mockReturnThis(), limit: vi.fn().mockReturnThis(),
    maybeSingle: vi.fn(() => result), then: result.then.bind(result),
  };
  db.from.mockReturnValueOnce(query);
  return query;
}

function linkedRead(entry: unknown) {
  readQuery([{ id: "entry-1" }]);
  const detail = readQuery(entry);
  readQuery(null);
  readQuery([]);
  readQuery([]);
  return detail;
}

describe("linked visit data for the worker card", () => {
  beforeEach(() => {
    db.from.mockReset();
    db.tenant.mockReset().mockResolvedValue("tenant-1");
  });

  it("reads the bay from the existing tenant-scoped link and uses actual arrival confirmation in Oman", async () => {
    const query = linkedRead({ ...linkedEntry, vehicle_condition: {
      visit_purpose: "inspection", arrival_confirmation: "confirmed", arrival_confirmation_at: "2026-11-24T21:00:00Z",
    } });
    const linked = await getLinkedVehicleVisit("work_order", "order-1");
    expect(linked?.workOrderCard).toEqual({ arrivalDate: "2026-11-25", bay: "B2", presence: "in_workshop" });
    expect(query.eq).toHaveBeenCalledWith("tenant_id", "tenant-1");
    expect(query.select).toHaveBeenCalledWith(expect.stringContaining("vehicle_location_bay"));
  });

  it("omits arrival and old bay for an awaiting-arrival inspection", async () => {
    linkedRead({ ...linkedEntry, status: "Draft", vehicle_location: "مع العميل", vehicle_condition: {
      visit_purpose: "inspection", arrival_confirmation: "pending",
    }, work_order: { ...linkedEntry.work_order, vehicle_presence_status: "with_customer" } });
    const linked = await getLinkedVehicleVisit("work_order", "order-1");
    expect(linked?.workOrderCard).toEqual({ arrivalDate: "", bay: "", presence: "with_customer" });
  });

  it("withholds the card fields when the related work order belongs to a different vehicle", async () => {
    linkedRead({ ...linkedEntry, work_order: { ...linkedEntry.work_order, vehicle_id: "another-vehicle" } });
    const linked = await getLinkedVehicleVisit("work_order", "order-1");
    expect(linked?.workOrderCard).toBeUndefined();
  });

  it("does not present a disputed physical location or bay as verified", async () => {
    linkedRead({ ...linkedEntry, vehicle_location: "مع العميل" });
    const linked = await getLinkedVehicleVisit("work_order", "order-1");
    expect(linked?.workOrderCard).toEqual({ arrivalDate: "2026-11-24", bay: "", presence: null });
  });

  it("withholds the card fields when two entries claim the same work order", async () => {
    readQuery([{ id: "entry-1" }, { id: "entry-2" }]);
    const linked = await getLinkedVehicleVisit("work_order", "order-1");
    expect(linked?.workOrderCard).toBeUndefined();
    expect(db.from).toHaveBeenCalledTimes(1);
  });

  it("keeps a claim-only inference as review evidence instead of printing its intake date", async () => {
    readQuery([]);
    readQuery({ ...linkedEntry.work_order, work_order_type: "insurance", claim_id: "claim-1", vehicle_entry_id: null });
    readQuery([{ id: "entry-1" }]);
    readQuery({
      ...linkedEntry, work_order: null, work_order_id: null, insurance_claim_id: "claim-1",
      claim: { id: "claim-1", vehicle_id: "vehicle-1", status: "approved", vehicle_presence_status: "in_workshop" },
    });
    readQuery(null);
    readQuery([]);
    readQuery([]);
    const linked = await getLinkedVehicleVisit("work_order", "order-1");
    expect(linked?.reviewReason).toBe("work_order_link_conflict");
    expect(linked?.workOrderCard).toBeUndefined();
  });
});
