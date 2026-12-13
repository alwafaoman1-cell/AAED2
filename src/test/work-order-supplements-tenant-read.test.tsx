// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import SupplementsSection from "@/components/workorders/SupplementsSection";

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(), send: vi.fn(), success: vi.fn(), error: vi.fn(), mode: vi.fn(),
  eq: vi.fn(),
  order: vi.fn(),
  from: vi.fn(),
  getTenant: vi.fn(),
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: { from: mocks.from, functions: { invoke: mocks.invoke } },
}));
vi.mock("@/lib/cloud/createCloudStore", () => ({
  getCurrentTenantId: mocks.getTenant,
}));
vi.mock("@/lib/partsWhatsApp", () => ({ sendWhatsAppMessage: mocks.send }));
vi.mock("@/lib/messaging/whatsappMode", () => ({ useWhatsAppMode: mocks.mode, readWhatsAppMode: mocks.mode }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key, i18n: { language: "ar" } }) }));
vi.mock("sonner", () => ({ toast: { success: mocks.success, error: mocks.error } }));
vi.mock("@/lib/vehicleMediaUrls", () => ({
  canonicalMediaReference: (ref: string) => ref,
  resolveImageReferences: vi.fn().mockResolvedValue([]),
}));

const orderId = "52c890fa-2f6d-47fa-b194-3d57492135ad";

afterEach(cleanup);
beforeEach(() => {
  vi.clearAllMocks();
  mocks.mode.mockReturnValue("manual");
  mocks.eq.mockReset();
  mocks.order.mockReset();
  mocks.from.mockReset();
  mocks.getTenant.mockReset().mockResolvedValue("tenant-1");
  const query = { select: () => query, eq: mocks.eq, order: mocks.order };
  mocks.eq.mockReturnValue(query);
  mocks.from.mockReturnValue(query);
});

describe("work-order supplements tenant read", () => {
  it.each(["draft_opened", "draft_ready", "blocked", "sent"])("keeps the parallel SMS provider-only for %s", async status => {
    const link = "https://example.test/sign/fixture";
    const expectedMode = status === "sent" ? "provider" : "manual";
    mocks.mode.mockReturnValue(expectedMode);
    mocks.order.mockResolvedValue({ data: [
      { id: "part-1", description: "Sample part", photos: [], quantity: 1, unit_price: 5, status: "pending_customer" },
    ], error: null });
    mocks.invoke.mockResolvedValue({ data: { link } });
    if (status === "blocked") mocks.send.mockRejectedValueOnce(new Error("Blocked"));
    else mocks.send.mockResolvedValueOnce({ ok: true, status });
    render(<SupplementsSection jobOrderId={orderId} customerPhone="96890000000" />);
    await screen.findByText("Sample part");
    fireEvent.click(screen.getByRole("button", { name: "إرسال للعميل" }));
    await screen.findByText("تم إنشاء رابط الموافقة");
    expect(mocks.send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ expectedMode, message: expect.stringContaining(link) }));
    expect(mocks.invoke.mock.calls.map(([name]) => name)).toEqual(
      status === "sent" ? ["send-supplement-link", "send-sms"] : ["send-supplement-link"]);
    expect(mocks.success).toHaveBeenCalledTimes(status === "sent" ? 1 : 0);
    expect(mocks.error).toHaveBeenCalledTimes(status === "blocked" ? 1 : 0);
  });

  it("reads supplements for the current tenant and work order only", async () => {
    mocks.order.mockResolvedValue({ data: [], error: null });
    render(<SupplementsSection jobOrderId={orderId} />);
    await waitFor(() => expect(screen.getByText(/لا توجد أعمال إضافية بعد/)).toBeTruthy());
    expect(mocks.from).toHaveBeenCalledWith("work_order_supplements");
    expect(mocks.eq).toHaveBeenCalledWith("tenant_id", "tenant-1");
    expect(mocks.eq).toHaveBeenCalledWith("job_order_id", orderId);
  });

  it("does not turn a cloud read failure into a false empty list", async () => {
    mocks.order.mockResolvedValue({ data: null, error: { message: "RLS denied" } });
    render(<SupplementsSection jobOrderId={orderId} />);
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("RLS denied"));
    expect(screen.queryByText(/لا توجد أعمال إضافية بعد/)).toBeNull();
  });
});
