import { beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "@/i18n";
import { vehicleHandoverWriteError } from "@/lib/i18n/vehicleHandoverLinks";
import {
  finalizeVehicleDeliveryReceipt,
  linkLegacyVehicleDeliveryReceiptDraft,
  loadVehicleDeliveryReceiptDraft,
  saveVehicleDeliveryReceiptDraft,
} from "@/lib/vehicleDeliveryReceipt";

const mocks = vi.hoisted(() => ({ from: vi.fn(), getLinkedVehicleVisit: vi.fn(), getUser: vi.fn(), rpc: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { from: mocks.from, auth: { getUser: mocks.getUser }, rpc: mocks.rpc },
}));
vi.mock("@/lib/vehicleVisitLifecycle", () => ({ getLinkedVehicleVisit: mocks.getLinkedVehicleVisit }));

const orderId = "00000000-0000-4000-8000-000000000001";
const visitId = "00000000-0000-4000-8000-000000000002";
const recordId = "00000000-0000-4000-8000-000000000003";
const savedTime = "2026-11-16T06:00:00+00:00";
const ref = { id: orderId };
const order = {
  id: orderId,
  tenant_id: "tenant",
  customer_id: "customer",
  vehicle_id: "vehicle",
  claim_id: null,
  vehicle_entry_id: visitId,
  visit_number: 6,
  deleted_at: null,
};
const legacy = {
  id: recordId,
  tenant_id: order.tenant_id,
  work_order_id: order.id,
  customer_id: order.customer_id,
  vehicle_id: order.vehicle_id,
  claim_id: order.claim_id,
  vehicle_entry_id: null,
  review_return_id: null,
  status: "draft",
  updated_at: savedTime,
  recipient_name: "Synthetic recipient",
  delivered_at: savedTime,
  signature_data_url: "data:image/png;base64,synthetic",
  snapshot_json: { signatureMethod: "electronic", previousField: "kept" },
};

function fixture(values: ReadonlyArray<Record<string, unknown>> = [legacy]) {
  let rows = values.map((row) => ({ ...row }));
  const updates = vi.fn();
  const inserts = vi.fn();
  const filtersUsed: Array<{ field: string; value: unknown }> = [];
  mocks.from.mockImplementation((table: string) => {
    const filters: Array<{ field: string; value: unknown }> = [];
    let payload: Record<string, unknown> | undefined;
    const query = {
      select: () => query,
      eq: (field: string, value: unknown) => {
        filters.push({ field, value });
        return query;
      },
      is: (field: string, value: unknown) => query.eq(field, value),
      in: (field: string, value: unknown[]) => query.eq(field, value),
      limit: () => query,
      order: () => query,
      insert: inserts,
      update: (input: Record<string, unknown>) => {
        payload = input;
        updates(input);
        return query;
      },
      maybeSingle: async () => {
        const source = table === "job_orders" ? [{ ...order }] : rows;
        const row = source.find((record) => filters.every(({ field, value }) => {
          const actual = (record as Record<string, unknown>)[field];
          return Array.isArray(value) ? value.includes(actual) : actual === value;
        }));
        if (!row || !payload) return { data: row || null, error: null };
        filtersUsed.push(...filters);
        // Model the deployed binder's allowed changes and leave document evidence alone.
        const saved = {
          ...row,
          ...payload,
          vehicle_entry_id: visitId,
          visit_number: order.visit_number,
          updated_at: "2026-11-16T06:01:00+00:00",
          updated_by: "synthetic-actor",
        };
        rows = rows.map((existing) => existing === row ? saved : existing);
        return { data: saved, error: null };
      },
    };
    return query;
  });
  return { updates, inserts, filtersUsed };
}

beforeEach(async () => {
  vi.resetAllMocks();
  await i18n.changeLanguage("en");
  mocks.getLinkedVehicleVisit.mockResolvedValue({
    entryId: visitId,
    stage: "ready",
    presence: "in_workshop",
  });
});

describe("legacy handover draft visit link", () => {
  it("reads the saved signature, links only when requested and reloads the same draft", async () => {
    const { updates, filtersUsed, inserts } = fixture();
    const pending = await loadVehicleDeliveryReceiptDraft(ref);
    expect(pending).toMatchObject({
      recordId,
      requiresVisitLink: true,
      visitId: null,
      linkTargetVisitId: visitId,
      signatureDataUrl: legacy.signature_data_url,
    });
    expect(updates).not.toHaveBeenCalled();
    const linked = await linkLegacyVehicleDeliveryReceiptDraft(ref, { ...pending, receiverName: "Do not save this edit" });
    expect(updates).toHaveBeenCalledExactlyOnceWith({ vehicle_entry_id: null });
    expect(filtersUsed).toEqual(expect.arrayContaining([
      { field: "id", value: recordId },
      { field: "vehicle_entry_id", value: null },
      { field: "review_return_id", value: null },
      { field: "status", value: "draft" },
      { field: "tenant_id", value: order.tenant_id },
      { field: "work_order_id", value: orderId },
      { field: "customer_id", value: order.customer_id },
      { field: "vehicle_id", value: order.vehicle_id },
      { field: "claim_id", value: order.claim_id },
      { field: "updated_at", value: savedTime },
    ]));
    expect(linked.requiresVisitLink).toBeUndefined();
    expect(linked).toMatchObject({
      recordId,
      visitId,
      receiverName: legacy.recipient_name,
      signatureDataUrl: legacy.signature_data_url,
    });
    expect(await loadVehicleDeliveryReceiptDraft(ref)).toEqual(linked);
    expect(inserts).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("blocks ordinary saving and finalization with or without the pending-link marker", async () => {
    const { updates, inserts } = fixture();
    const pending = await loadVehicleDeliveryReceiptDraft(ref);
    await expect(finalizeVehicleDeliveryReceipt(ref, { ...pending })).rejects.toThrow("Link the saved handover draft");
    await expect(saveVehicleDeliveryReceiptDraft(ref, { recordId, visitId: null })).rejects.toThrow("Link the saved handover draft");
    await expect(saveVehicleDeliveryReceiptDraft(ref, { visitId })).rejects.toThrow("Link the saved handover draft");
    expect(updates).not.toHaveBeenCalled();
    expect(inserts).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("refuses a stale draft or a canonical-visit conflict before updating", async () => {
    const { updates } = fixture();
    const pending = await loadVehicleDeliveryReceiptDraft(ref);
    await expect(linkLegacyVehicleDeliveryReceiptDraft(ref, { ...pending, updatedAt: "stale" }))
      .rejects.toThrow("draft link could not be confirmed");
    mocks.getLinkedVehicleVisit.mockResolvedValue({ entryId: visitId, stage: "ready", reviewReason: "work_order_link_conflict" });
    await expect(linkLegacyVehicleDeliveryReceiptDraft(ref, { ...pending })).rejects.toThrow("do not match");
    await expect(loadVehicleDeliveryReceiptDraft(ref)).rejects.toThrow("do not match");
    expect(updates).not.toHaveBeenCalled();
  });

  it.each([
    { customer_id: "different" },
    { claim_id: "different" },
    { vehicle_entry_id: "different" },
    { review_return_id: "review" },
    { status: "finalized" },
  ])("never exposes a draft belonging to another identity or status %o", async (overrides) => {
    fixture([{ ...legacy, ...overrides }]);
    await expect(loadVehicleDeliveryReceiptDraft(ref)).resolves.toBeNull();
    expect(mocks.getLinkedVehicleVisit).not.toHaveBeenCalled();
  });
});

describe("handover failures in the active language", () => {
  it.each([
    ["ar", "توجد مسودة تسليم", "وقت التسليم يسبق"],
    ["en", "A handover draft already exists", "Delivery time precedes"],
  ])("localizes duplicate drafts and delivery chronology for %s", async (language, duplicate, dateOrder) => {
    await i18n.changeLanguage(language);
    expect(vehicleHandoverWriteError({
      code: "23505",
      message: 'duplicate key value violates unique constraint "vehicle_handover_one_draft_per_work_order"',
    })).toMatchObject({ message: expect.stringContaining(duplicate) });
    expect(vehicleHandoverWriteError({
      code: "P0001",
      message: "VEHICLE_VISIT_MANAGER_DATE_ORDER",
    })).toMatchObject({ message: expect.stringContaining(dateOrder) });
    const differentConstraint = { code: "23505", message: "another_unique_constraint" };
    expect(vehicleHandoverWriteError(differentConstraint)).toBe(differentConstraint);
  });
});
