// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkOrder } from "@/lib/workOrdersStore";

const mocks = vi.hoisted(() => ({
  success: vi.fn(),
  save: vi.fn(), ensure: vi.fn(), send: vi.fn(), warn: vi.fn(), updated: vi.fn(), portal: vi.fn(), resolve: vi.fn(),
}));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } }) }));
vi.mock("sonner", () => ({
  toast: { warning: mocks.warn, success: mocks.success, error: vi.fn(), info: vi.fn() },
}));
vi.mock("@/lib/workOrdersStore", () => ({
  WORK_ORDER_STATUSES: ["تحت الفحص", "تحت الإصلاح", "تم التسليم"],
  normalizeWorkOrderStatus: (status: string) => status,
  updateWorkOrderInCloud: mocks.save,
}));
vi.mock("@/hooks/useWorkflowRequirements", () => ({ useWorkflowRequirements: () => ({ requirementsEnabled: true }) }));
vi.mock("@/lib/workflowRequirements", () => ({ readWorkflowRequirementPolicy: async () => ({ requirements_enabled: true }) }));
vi.mock("@/lib/cloud/createCloudStore", () => ({ getCurrentTenantId: async () => "tenant" }));
vi.mock("@/hooks/useWorkOrderPortalToken", () => ({ useWorkOrderPortalToken: (id: string) => {
  mocks.portal(id); return { ensure: mocks.ensure };
} }));
vi.mock("@/lib/customerPortalTokens", () => ({ buildCustomerPortalUrl: () => "https://example.test/customer/vehicle/test" }));
vi.mock("@/lib/partsWhatsApp", () => ({ sendWhatsAppMessage: mocks.send }));
vi.mock("@/lib/workOrderListActions", () => ({ resolveWorkOrderListAction: mocks.resolve }));
vi.mock("@/lib/workOrderPhotosStorage", () => ({ uploadStagePhoto: vi.fn() }));
vi.mock("@/components/workorders/WorkOrderClosingReview", () => ({ default: () => null }));

import WorkOrderStatusDialog from "@/components/workorders/WorkOrderStatusDialog";

const order = {
  id: "WO-I-26-0123", cloudId: "00000000-0000-4000-8000-000000000123", cloudUpdatedAt: "2026-11-29T13:00:00Z",
  status: "تحت الفحص", customer: "Test customer", phone: "96890000000", vehicleType: "Honda",
  customerId: "00000000-0000-4000-8000-000000000321", vehicleId: "00000000-0000-4000-8000-000000000322",
  model: "Accord", photos: [],
} as unknown as WorkOrder;

beforeEach(() => {
  vi.resetAllMocks();
  mocks.save.mockResolvedValue({ ...order, status: "تحت الإصلاح" });
  mocks.resolve.mockResolvedValue(order);
});
afterEach(cleanup);

describe("work-order status and delivery", () => {
  it("hands off the same order to the delivery form without clearing the parent selection", async () => {
    function VisitAction() {
      const [active, setActive] = useState<WorkOrder | null>(order);
      const [delivery, setDelivery] = useState(false);
      return active && (delivery ? <p>{active.id} delivery</p> : <WorkOrderStatusDialog
        order={active} open onOpenChange={open => { if (!open) setActive(null); }}
        onRequestHandover={() => setDelivery(true)}
      />);
    }
    render(<VisitAction />);
    fireEvent.click(screen.getByRole("button", { name: /Delivered/ }));
    expect(await screen.findByText("WO-I-26-0123 delivery")).toBeVisible();
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it("saves and refreshes the order even when the customer portal cannot be prepared", async () => {
    mocks.ensure.mockRejectedValue(new Error("PORTAL_VEHICLE_REQUIRED"));
    render(<WorkOrderStatusDialog order={order} open
      onOpenChange={vi.fn()} onUpdated={mocks.updated} />);
    fireEvent.click(screen.getByRole("button", { name: /Under repair/ }));
    fireEvent.click(screen.getByRole("button", { name: "Save and send" }));
    await waitFor(() => expect(mocks.updated).toHaveBeenCalledOnce());
    expect(mocks.save).toHaveBeenCalledExactlyOnceWith(order.cloudId, { status: "تحت الإصلاح" }, order.cloudUpdatedAt);
    expect(mocks.portal).toHaveBeenCalledWith(order.cloudId);
    expect(mocks.save.mock.invocationCallOrder[0]).toBeLessThan(mocks.ensure.mock.invocationCallOrder[0]);
    expect(mocks.send).not.toHaveBeenCalled();
    expect(mocks.warn).toHaveBeenCalledWith("The work order was saved. The WhatsApp update could not be sent.", expect.anything());
  });

  it.each(["draft_opened", "draft_ready", "sent"])("reports the saved order without misreporting a %s handoff", async status => {
    mocks.ensure.mockResolvedValue({ token: "test" });
    mocks.send.mockResolvedValue({ ok: true, status });
    render(<WorkOrderStatusDialog order={order} open onOpenChange={vi.fn()} onUpdated={mocks.updated} />);
    fireEvent.click(screen.getByRole("button", { name: /Under repair/ }));
    fireEvent.click(screen.getByRole("button", { name: "Save and send" }));
    await waitFor(() => expect(mocks.updated).toHaveBeenCalledOnce());
    expect(mocks.send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      workOrderId: order.cloudId, phone: order.phone, message: expect.stringContaining("https://example.test/customer/vehicle/test"),
    }));
    expect(mocks.success).toHaveBeenCalledExactlyOnceWith(status === "sent" ? "Saved and sent via WhatsApp" : "Work order saved");
    expect(mocks.warn).not.toHaveBeenCalled();
  });

  it("withholds a protected portal link if its reviewed recipient changes during preparation", async () => {
    mocks.ensure.mockResolvedValue({ token: "test" });
    mocks.resolve.mockResolvedValueOnce(order).mockResolvedValueOnce({ ...order, phone: "96890000123" });
    render(<WorkOrderStatusDialog order={order} open onOpenChange={vi.fn()} onUpdated={mocks.updated} />);
    fireEvent.click(screen.getByRole("button", { name: "Save and send" }));
    await waitFor(() => expect(mocks.updated).toHaveBeenCalledOnce());
    expect(mocks.resolve).toHaveBeenCalledTimes(2);
    expect(mocks.send).not.toHaveBeenCalled();
  });
});
