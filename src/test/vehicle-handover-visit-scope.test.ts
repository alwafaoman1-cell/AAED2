import { beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "@/i18n";

const mocks = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn(), auth: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { from: mocks.from, rpc: mocks.rpc, auth: { getUser: mocks.auth } } }));
vi.mock("@/lib/cloud/createCloudStore", () => ({ getCurrentTenantId: async () => "tenant" }));

import { cancelLatestFinalizedVehicleHandover, listVehicleHandoverHistory, loadVehicleDeliveryReceiptDraft, saveVehicleDeliveryReceiptDraft } from "@/lib/vehicleDeliveryReceipt";

const workOrderId = "00000000-0000-4000-8000-000000000001";
const order = { id: workOrderId, tenant_id: "tenant", vehicle_entry_id: "original-visit", metadata: {}, deleted_at: null };
const original = { id: "original-handover", tenant_id: "tenant", work_order_id: workOrderId, claim_id: "claim", vehicle_entry_id: "original-visit", review_return_id: null, status: "finalized" };
const review = { ...original, id: "review-handover", vehicle_entry_id: "return-visit", review_return_id: "review" };

function fixtureQuery(input: Array<Record<string, unknown>>) {
  let rows = [...input];
  const query = {
    select: () => query,
    eq: (key: string, value: unknown) => { rows = rows.filter(row => row[key] === value); return query; },
    is: (key: string, value: unknown) => query.eq(key, value),
    in: (key: string, values: unknown[]) => { rows = rows.filter(row => values.includes(row[key])); return query; },
    order: () => query,
    limit: (size: number) => { rows = rows.slice(0, size); return query; },
    update: vi.fn(() => query),
    maybeSingle: async () => ({ data: rows[0] || null, error: null }),
    single: async () => ({ data: rows[0] || null, error: null }),
    then: (resolve: (value: { data: typeof rows; error: null }) => unknown) => resolve({ data: rows, error: null }),
  };
  return query;
}

beforeEach(async () => {
  vi.resetAllMocks();
  mocks.from.mockImplementation(table => fixtureQuery(table === "job_orders" ? [order] : [review, original]));
  mocks.rpc.mockResolvedValue({ data: { ...original, status: "cancelled" }, error: null });
  mocks.auth.mockResolvedValue({ data: { user: { id: "person" } } });
  await i18n.changeLanguage("en");
});

describe("handover identity across ordinary and review visits", () => {
  it("opens the original visit's handover even when a review is newer and retains both in history", async () => {
    await expect(loadVehicleDeliveryReceiptDraft({ id: workOrderId })).resolves.toMatchObject({ recordId: original.id, visitId: "original-visit" });
    await expect(listVehicleHandoverHistory({ id: workOrderId })).resolves.toMatchObject([
      { recordId: review.id, visitId: "return-visit", reviewReturnId: "review" },
      { recordId: original.id, visitId: "original-visit", reviewReturnId: null },
    ]);
  });

  it("targets the original and refuses a review record or an unknown visit", async () => {
    const originalRequest = { workOrderId, claimId: "claim", visitId: "original-visit", reason: "Synthetic correction" };
    await cancelLatestFinalizedVehicleHandover(originalRequest);
    expect(mocks.rpc).toHaveBeenCalledWith("cancel_vehicle_handover", { p_record_id: original.id, p_reason: originalRequest.reason });
    await expect(cancelLatestFinalizedVehicleHandover({ ...originalRequest, recordId: review.id })).rejects.toThrow("linked visit could not be found");
    await expect(cancelLatestFinalizedVehicleHandover({ ...originalRequest, visitId: "missing" })).rejects.toThrow("linked visit could not be found");
    expect(mocks.rpc).toHaveBeenCalledOnce();
  });

  it("does not overwrite a draft from another visit even with a supplied ID", async () => {
    mocks.from.mockImplementation(table => fixtureQuery(table === "job_orders" ? [order] : [{ ...review, status: "draft" }]));
    await expect(saveVehicleDeliveryReceiptDraft({ id: workOrderId }, {
      recordId: review.id, deliveredAt: "2026-11-10T10:20:30+04:00",
    })).rejects.toThrow("could not be confirmed");
  });
});
