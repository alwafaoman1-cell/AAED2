// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "@/i18n";
import SupervisorApp from "@/pages/apps/SupervisorApp";
import { listSupervisorLegacyOrders, listSupervisorVisits, readSupervisorOrder, supervisorCanOpenAction, supervisorEntryPath, supervisorVehicleFromLegacy, supervisorVehicleFromVisit } from "@/lib/supervisorWorkspace";
import type { VehicleVisitItem } from "@/lib/vehicleVisitLifecycle";
import type { WorkOrder } from "@/lib/workOrdersStore";
import { buildPartsRequestMessage, buildSupplierPartsRequest } from "@/lib/partsWhatsApp";
import { SupervisorPartsMessenger } from "@/components/supervisor/SupervisorPartsMessenger";
import { ThemeProvider } from "@/contexts/ThemeContext";

const mocks = vi.hoisted(() => ({ page: vi.fn(), approvalIdle: vi.fn(), legacy: vi.fn(), linked: vi.fn(), read: vi.fn(), from: vi.fn(), send: vi.fn(), can: true, role: "supervisor" }));
vi.mock("@/lib/vehicleVisitLifecycle", () => ({
  VEHICLE_CENTER_RECENT_PAGE_SIZE: 10,
  VISIT_STAGES: ["arrived", "approved", "in_progress", "ready", "delivered", "cancelled", "needs_review"],
  listVehicleVisitCenterPage: mocks.page, getLinkedVehicleVisit: mocks.linked,
  getVehicleCenterTab: vi.fn().mockReturnValue("with_customer"),
  getVehicleVisitBillingKind: (entry: any) => entry.insurance_claim_id ? "insurance" : "cash",
}));
vi.mock("@/lib/vehicleEntryService", () => ({ getVehicleEntryPresence: (entry: any) => entry.vehicle_location === "مع العميل" ? "with_customer" : "in_workshop" }));
vi.mock("@/lib/workOrdersStore", () => ({ fetchWorkOrderListPage: mocks.legacy, fetchWorkOrderFromCloudByIdentifier: mocks.read, isPartStillNeeded: () => true, NEEDED_PART_STATUS_LABELS: {} }));
vi.mock("@/lib/partsWhatsApp", async (original) => ({ ...(await original<typeof import("@/lib/partsWhatsApp")>()), sendWhatsAppAndLog: mocks.send }));
vi.mock("@/lib/messaging/messagingService", () => ({ sendUnifiedMessage: vi.fn() }));
vi.mock("@/lib/systemPreferences", () => ({ readSystemPreferences: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { from: mocks.from, auth: { onAuthStateChange: () => ({ data: { subscription: { unsubscribe: vi.fn() } } }) } },
}));
vi.mock("@/lib/rbac", () => ({ useCan: () => mocks.can }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ profile: { tenant_id: "tenant", role: mocks.role }, hasRole: (...roles: string[]) => roles.includes(mocks.role), signOut: vi.fn() }) }));
vi.mock("@/hooks/useRealtimeSync", () => ({ useRealtimeSync: vi.fn() }));
vi.mock("@/hooks/useApprovalIdleVehicles", async (original) => {
  const actual = await original<typeof import("@/hooks/useApprovalIdleVehicles")>();
  const { useQuery } = await import("@tanstack/react-query");
  return {
    ...actual,
    useApprovalIdleVehicles: ({ enabled = true, pageSize = 1, page = 1 } = {}) => useQuery({
      queryKey: ["approval_idle_test", pageSize, page],
      queryFn: () => mocks.approvalIdle({ pageSize, page }),
      enabled,
    }),
  };
});
vi.mock("@/lib/vehicleRearThumbnails", () => ({ getEntryRearThumbnailUrls: vi.fn().mockResolvedValue({}) }));
vi.mock("@/components/LanguageSwitcher", () => ({ default: () => <span>EN</span> }));

const ORDER_ID = "11111111-1111-4111-8111-111111111111";
const SECOND_ID = "22222222-2222-4222-8222-222222222222";
function visit(overrides: Record<string, unknown> = {}): VehicleVisitItem {
  return {
    entry: { id: "entry", tenant_id: "tenant", vehicle_id: "vehicle", entry_number: "VE-1", vehicle_location: "مع العميل",
      customer: { name: "Registry owner", phone: "1" }, customer_snapshot: { name: "Actual visitor" },
      vehicle: { make: "Toyota", model: "Old" }, vehicle_snapshot: { model: "Snapshot model" },
      work_order_id: ORDER_ID,
      work_order: { id: ORDER_ID, tenant_id: "tenant", vehicle_id: "vehicle", vehicle_entry_id: "entry", work_order_type: "general_customer", order_number: "WO-1" },
      ...overrides },
    stage: "in_progress", operationalStage: "in_progress", workflow: null, reviewReason: null, hasFinalHandover: false,
  };
}
function order(id = ORDER_ID): WorkOrder { return { cloudId: id, id: "WO-1", customer: "Owner", plate: "A 123", vehicleType: "Toyota", model: "Camry", year: "2020", status: "تحت الإصلاح" } as WorkOrder; }
function projection(data: unknown, error: unknown = null) {
  const query: any = { select: vi.fn(() => query), eq: vi.fn(() => query), in: vi.fn(async () => ({ data, error })), or: vi.fn(async () => ({ data, error })) };
  return query;
}
beforeEach(async () => {
  vi.clearAllMocks(); mocks.can = true; mocks.role = "supervisor";
  await i18n.changeLanguage("en");
  mocks.page.mockResolvedValue({ items: [], total: 0 });
  mocks.approvalIdle.mockReset().mockResolvedValue({ items: [], total: 0 });
  mocks.linked.mockResolvedValue(null);
  mocks.send.mockResolvedValue({});
  mocks.legacy.mockResolvedValue({ rows: [], pagination: { page: 1, pageSize: 20, totalRows: 0, totalPages: 0 } });
});

describe("reviewed supplier request", () => {
  it("produces English-only controlled template labels, including part status", () => {
    const current = { ...order(), partsNeeded: [{ id: "part", name: "Bumper", quantity: 1, status: "pending" }] } as WorkOrder;
    const customer = buildPartsRequestMessage(current, { language: "en" });
    const supplier = buildSupplierPartsRequest({ supplierName: "Supplier One", parts: current.partsNeeded!, workOrder: current, language: "en" });
    expect(customer).toContain("Pending");
    expect(supplier).toContain("Supplier One");
    expect(customer + supplier).not.toMatch(/[\u0600-\u06ff]/);
  });
  it("requires a selected supplier and sends only to the fresh supplier phone, never the customer", async () => {
    const current = { ...order(), phone: "+96890000001", partsNeeded: [{ id: "part", name: "Bumper", quantity: 1, status: "pending" }] } as WorkOrder;
    const supplier = { id: "supplier", name: "Supplier One", phone: "+96890000002" };
    mocks.read.mockResolvedValue(current);
    mocks.from.mockImplementation(() => {
      const query: any = { select: () => query, eq: () => query, order: () => query, limit: async () => ({ data: [supplier], error: null }), maybeSingle: async () => ({ data: supplier, error: null }) };
      return query;
    });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
    render(<QueryClientProvider client={qc}><SupervisorPartsMessenger row={supervisorVehicleFromLegacy(current)} order={current} target="supplier" onClose={vi.fn()} /></QueryClientProvider>);
    expect((screen.getByRole("button", { name: "Send reviewed request" }) as HTMLButtonElement).disabled).toBe(true);
    await waitFor(() => expect(screen.getByRole("button", { name: /Supplier One/ })).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: /Supplier One/ }));
    fireEvent.click(screen.getByRole("button", { name: "Send reviewed request" }));
    await waitFor(() => expect(mocks.send).toHaveBeenCalledWith(expect.objectContaining({ phone: supplier.phone, recipientType: "supplier", workOrderId: ORDER_ID })));
    expect(mocks.send.mock.calls[0][0].phone).not.toBe(current.phone);
  });
});
afterEach(cleanup);

describe("supervisor identities and source contracts", () => {
  it("merges visitor/vehicle snapshots over the registry while retaining missing fields", () => {
    const row = supervisorVehicleFromVisit(visit());
    expect(row.customer).toBe("Actual visitor");
    expect(row.vehicle).toBe("Toyota Snapshot model");
    expect(row.workOrderId).toBe(ORDER_ID);
    expect(row.custody).toBe("with_customer");
    expect(row.stage).toBe("in_progress");
  });
  it("never supplies inferred or cross-vehicle orders to write-capable tools", () => {
    expect(supervisorVehicleFromVisit(visit({ __inferredOrderLink: true })).workOrderId).toBeUndefined();
    const source = visit(); source.entry.work_order.vehicle_id = "another-vehicle";
    expect(supervisorVehicleFromVisit(source).workOrderId).toBeUndefined();
  });
  it("claim-only arrivals and legacy orders cannot change canonical stages", () => {
    const claim = supervisorVehicleFromVisit(visit({ _claimOnly: true, insurance_claim_id: "claim" }));
    expect(supervisorCanOpenAction(claim, "stages")).toBe(false);
    expect(supervisorCanOpenAction(claim, "messages")).toBe(true);
    expect(supervisorEntryPath(claim)).toBe("/supervisor/entry/new?claim=claim");
    const legacy = supervisorVehicleFromLegacy(order());
    expect(legacy.custody).toBe("needs_review");
    expect(supervisorCanOpenAction(legacy, "stages")).toBe(false);
    expect(supervisorEntryPath(legacy)).toBe(`/supervisor/entry/new?work_order=${ORDER_ID}`);
  });
  it("existing visits open only supervisor routes", () => {
    const row = supervisorVehicleFromVisit(visit());
    expect(supervisorEntryPath(row)).toBe("/supervisor/entry/entry/complete");
    expect(supervisorEntryPath(row, true)).toBe("/supervisor/entry/entry/edit");
  });
  it("forwards channel and pagination to the canonical server instead of filtering a page", async () => {
    await listSupervisorVisits({ tab: "in_workshop", page: 3, filters: { channel: "insurance", search: "123" } });
    expect(mocks.page).toHaveBeenCalledWith({ tab: "in_workshop", page: 3, pageSize: 20, filters: { channel: "insurance", search: "123" } });
  });
  it("fresh-reads the UUID and rejects changed links before opening tools", async () => {
    const row = supervisorVehicleFromVisit(visit());
    mocks.read.mockResolvedValue(order()); mocks.linked.mockResolvedValue({ entryId: "another-visit" });
    await expect(readSupervisorOrder(row)).rejects.toThrow("SUPERVISOR_ORDER_LINK_CHANGED");
    expect(mocks.read).toHaveBeenCalledWith(ORDER_ID);
    mocks.linked.mockResolvedValue({ entryId: "entry", reviewReason: null });
    expect(await readSupervisorOrder(row)).toEqual(order());
  });
  it("does not resolve order codes by plate or silently accept a missing readback", async () => {
    const row = supervisorVehicleFromLegacy(order()); mocks.read.mockResolvedValue(null);
    await expect(readSupervisorOrder(row)).rejects.toThrow("SUPERVISOR_ORDER_UNAVAILABLE");
    await expect(readSupervisorOrder({ ...row, workOrderId: undefined })).rejects.toThrow("SUPERVISOR_ORDER_ID_REQUIRED");
  });
  it("checks bounded direct/reverse links in two projections, with honest candidate pagination", async () => {
    const pagination = { page: 2, pageSize: 20, totalRows: 80, totalPages: 4 };
    mocks.legacy.mockResolvedValue({ rows: [order(), order(SECOND_ID)], pagination });
    mocks.from.mockImplementation((table: string) => projection(table === "job_orders"
      ? [{ id: ORDER_ID, vehicle_entry_id: null }, { id: SECOND_ID, vehicle_entry_id: null }]
      : [{ id: "entry", work_order_id: SECOND_ID, converted_work_order_id: null }]));
    const result = await listSupervisorLegacyOrders({ tenantId: "tenant", page: 2, search: "", channel: "cash" });
    expect(result.rows.map((row) => row.workOrderId)).toEqual([ORDER_ID]);
    expect(result.pagination).toEqual(pagination);
    expect(mocks.from).toHaveBeenCalledTimes(2);
    expect(mocks.linked).not.toHaveBeenCalled();
    expect(mocks.legacy).toHaveBeenCalledWith(expect.objectContaining({ page: 2, pageSize: 20, filters: { archive: "active", ownership: "cash" } }));
  });
  it("propagates failed link reads, never turning them into an empty list", async () => {
    mocks.legacy.mockResolvedValue({ rows: [order()], pagination: {} });
    mocks.from.mockImplementation((table: string) => projection([], table === "vehicle_entries" ? new Error("offline") : null));
    await expect(listSupervisorLegacyOrders({ tenantId: "tenant", page: 1, search: "", channel: "all" })).rejects.toThrow("offline");
  });
});

function renderWorkspace(path = "/supervisor") {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  render(<QueryClientProvider client={qc}><MemoryRouter initialEntries={[path]}><ThemeProvider><SupervisorApp /></ThemeProvider></MemoryRouter></QueryClientProvider>);
}
describe("supervisor active-tab loading", () => {
  it("shows the activity entry point only to managers and administrators and opens the protected path", () => {
    renderWorkspace();
    expect(screen.queryByRole("button", { name: "Supervisor activity" })).not.toBeInTheDocument();
    cleanup();
    mocks.role = "manager";
    const client = new QueryClient();
    render(<QueryClientProvider client={client}><MemoryRouter initialEntries={["/supervisor"]}>
      <Routes>
        <Route path="/supervisor" element={<ThemeProvider><SupervisorApp /></ThemeProvider>} />
        <Route path="/supervisor/activity" element={<h1>Activity route</h1>} />
      </Routes>
    </MemoryRouter></QueryClientProvider>);
    fireEvent.click(screen.getByRole("button", { name: "Supervisor activity" }));
    expect(screen.getByRole("heading", { name: "Activity route" })).toBeVisible();
  });
  it("uses the real application theme controller instead of an unprovided third-party context", async () => {
    localStorage.setItem("alwafa_theme_v1", "light"); renderWorkspace();
    await waitFor(() => expect(document.documentElement.classList.contains("light")).toBe(true));
    fireEvent.click(screen.getByRole("button", { name: "Display theme" }));
    await waitFor(() => expect(document.documentElement.classList.contains("dark")).toBe(true));
  });
  it("waits for the foreground records before loading the overdue badge", async () => {
    let resolveActive!: (response: { items: VehicleVisitItem[]; total: number }) => void;
    const active = new Promise<{ items: VehicleVisitItem[]; total: number }>((resolve) => { resolveActive = resolve; });
    mocks.page.mockImplementation(({ tab }) => tab === "active" ? active : Promise.resolve({ items: [], total: 22 }));
    renderWorkspace();
    await waitFor(() => expect(mocks.page).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ tab: "active" })));
    expect(screen.queryByRole("button", { name: "Overdue vehicles: 22" })).toBeNull();
    resolveActive({ items: [visit({ entry_number: "ENT-RECENT" })], total: 1 });
    expect(await screen.findByRole("article", { name: /ENT-RECENT/ })).toBeTruthy();
    expect(await screen.findByRole("button", { name: "Overdue vehicles: 22" })).toBeTruthy();
    expect(mocks.page).toHaveBeenNthCalledWith(2, expect.objectContaining({ tab: "overdue", page: 1 }));
  });
  it("keeps the overdue request idle on a database timeout until the foreground retry succeeds", async () => {
    mocks.page.mockRejectedValueOnce({ code: "57014", message: "canceling statement due to statement timeout" });
    renderWorkspace();
    expect(await screen.findByRole("alert")).toHaveTextContent("exceeded the database time limit");
    expect(mocks.page).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ tab: "active" }));
    mocks.page.mockImplementation(async ({ tab }) => tab === "active"
      ? { items: [visit({ entry_number: "ENT-RETRIED" })], total: 1 }
      : { items: [], total: 2 });
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByRole("article", { name: /ENT-RETRIED/ })).toBeVisible();
    expect(await screen.findByRole("button", { name: "Overdue vehicles: 2" })).toBeVisible();
  });
  it("lets a direct overdue click load without waiting for the recent list", async () => {
    mocks.page.mockImplementation(({ tab }) => tab === "active" ? new Promise(() => {})
      : Promise.resolve({ items: [visit({ entry_number: "ENT-LATE" })], total: 1 }));
    renderWorkspace();
    await waitFor(() => expect(mocks.page).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: "Vehicles overdue by more than 25 days" }));
    expect(await screen.findByRole("article", { name: /ENT-LATE/ })).toBeTruthy();
    expect(mocks.page.mock.calls[0][0].signal.aborted).toBe(true);
    expect(mocks.page).toHaveBeenCalledTimes(2);
    expect(mocks.page).toHaveBeenNthCalledWith(2, expect.objectContaining({ tab: "overdue", page: 1 }));
  });
  it("loads the latest ten active visits in one request and opens older records explicitly", async () => {
    mocks.page.mockResolvedValue({ items: Array.from({ length: 10 }, (_, index) =>
      visit({ id: `entry-${index}`, entry_number: `ENT-RECENT-${index}` })), total: 32 });
    renderWorkspace();
    await waitFor(() => expect(mocks.page.mock.calls.filter(([request]) => request.tab === "active")).toHaveLength(1));
    expect(mocks.page).toHaveBeenCalledWith({ signal: expect.any(AbortSignal), tab: "active", page: 1, pageSize: 10, filters: { channel: "all", stage: "all" } });
    await waitFor(() => expect(screen.getAllByRole("article")).toHaveLength(10));
    expect(screen.getByRole("heading", { name: "Latest 10 active vehicles" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Next" })).toBeNull();
    expect(mocks.legacy).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Show all vehicles" }));
    await waitFor(() => expect(mocks.page).toHaveBeenCalledWith(expect.objectContaining({ tab: "all", pageSize: 20 })));
    fireEvent.click(screen.getByRole("button", { name: "Filters" }));
    fireEvent.change(screen.getByLabelText("Custody"), { target: { value: "delivered" } });
    await waitFor(() => expect(mocks.page).toHaveBeenCalledWith(expect.objectContaining({ tab: "delivered" })));
    expect(mocks.page.mock.calls.some(([request]) => request.tab === "cancelled")).toBe(false);
    fireEvent.change(screen.getByLabelText("Custody"), { target: { value: "legacy" } });
    await waitFor(() => expect(mocks.legacy).toHaveBeenCalledTimes(1));
  });
  it("waits for explicit plate search and normalizes Arabic plate digits and letters across all visits", async () => {
    mocks.page.mockImplementation(async ({ tab, filters }) => tab === "all" && filters.plateDigits
      ? { items: [visit({ id: "matched-entry", entry_number: "ENT-MATCH", vehicle_snapshot: { plate_number: "١٢٣٤ م" } })], total: 1 }
      : { items: [], total: 0 });
    renderWorkspace();
    await waitFor(() => expect(mocks.page).toHaveBeenCalledTimes(2));
    const number = screen.getByRole("textbox", { name: "Plate number" });
    const letters = screen.getByRole("textbox", { name: "Plate letters (optional)" });
    expect(number).toHaveAttribute("inputmode", "numeric");
    expect(letters).not.toHaveAttribute("inputmode", "numeric");
    fireEvent.change(number, { target: { value: "١٢٣٤" } });
    fireEvent.change(letters, { target: { value: "م" } });
    expect(number).toHaveValue("1234");
    expect(letters).toHaveValue("M");
    expect(mocks.page).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    await waitFor(() => expect(mocks.page).toHaveBeenLastCalledWith({ signal: expect.any(AbortSignal), tab: "all", page: 1, pageSize: 20,
      filters: { channel: "all", stage: "all", plateDigits: "1234", plateLetters: "M" } }));
    const matched = await screen.findByRole("article", { name: "ENT-MATCH · M 1234" });
    expect(within(matched).getByRole("button", { name: "Update stage" })).toBeTruthy();
    expect(screen.getByText("1 matching visit")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Back to previous list" }));
    expect(screen.getByRole("heading", { name: "Latest 10 active vehicles" })).toBeTruthy();
    expect(number).toHaveValue("");
    expect(letters).toHaveValue("");
  });
  it("searches every custody, stage and channel while keeping the previous filtered page", async () => {
    mocks.page.mockImplementation(async ({ page, filters }) => ({
      items: [visit({ entry_number: filters.plateDigits ? `ENT-SEARCH-${filters.plateDigits}-${page}` : `ENT-LIST-${page}` })],
      total: 32,
    }));
    renderWorkspace();
    await screen.findByRole("article", { name: /ENT-LIST-1/ });
    fireEvent.click(screen.getByRole("button", { name: "Filters" }));
    fireEvent.change(screen.getByLabelText("Custody"), { target: { value: "delivered" } });
    fireEvent.change(screen.getByLabelText("Billing channel"), { target: { value: "insurance" } });
    fireEvent.change(screen.getByLabelText("Repair stage"), { target: { value: "delivered" } });
    fireEvent.click(await screen.findByRole("button", { name: "Next" }));
    await screen.findByRole("article", { name: /ENT-LIST-2/ });

    const input = screen.getByRole("textbox", { name: "Plate number" });
    fireEvent.change(input, { target: { value: "1234" } });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    await screen.findByRole("article", { name: /ENT-SEARCH-1234-1/ });
    expect(mocks.page).toHaveBeenLastCalledWith({ signal: expect.any(AbortSignal),
      tab: "all", page: 1, pageSize: 20, filters: { channel: "all", stage: "all", plateDigits: "1234", plateLetters: "" },
    });
    expect(screen.queryByRole("combobox", { name: "Custody" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await screen.findByRole("article", { name: /ENT-SEARCH-1234-2/ });

    fireEvent.change(input, { target: { value: "5678" } });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    await screen.findByRole("article", { name: /ENT-SEARCH-5678-1/ });
    fireEvent.click(screen.getByRole("button", { name: "Back to previous list" }));
    await screen.findByRole("article", { name: /ENT-LIST-2/ });
    expect(screen.getByLabelText("Custody")).toHaveValue("delivered");
    expect(screen.getByLabelText("Billing channel")).toHaveValue("insurance");
    expect(screen.getByLabelText("Repair stage")).toHaveValue("delivered");
    expect(screen.getByText("Page 2 of 2")).toBeTruthy();
  });
  it("shows plate validation without changing the current list or querying for malformed input", async () => {
    await i18n.changeLanguage("ar");
    renderWorkspace();
    await waitFor(() => expect(mocks.page).toHaveBeenCalledTimes(2));
    fireEvent.change(screen.getByRole("textbox", { name: "رقم اللوحة" }), { target: { value: "AB" } });
    fireEvent.click(screen.getByRole("button", { name: "بحث" }));
    expect(screen.getByRole("alert")).toHaveTextContent("أدخل من رقم واحد إلى 7 أرقام للوحة");
    expect(screen.getByRole("heading", { name: "آخر 10 مركبات نشطة" })).toBeTruthy();
    expect(mocks.page).toHaveBeenCalledTimes(2);
  });
  it("opens the counted overdue list and restores the prior plate results and page", async () => {
    mocks.page.mockImplementation(async ({ tab, filters, page }) => {
      if (tab === "overdue") {
        return { items: [visit({ id: `overdue-${page}`, entry_number: `ENT-OVERDUE-${page}` })], total: 21 };
      }
      return filters.plateDigits
        ? { items: [visit({ entry_number: `ENT-PLATE-${page}` })], total: 24 }
        : { items: [], total: 0 };
    });
    renderWorkspace();
    const overdueButton = await screen.findByRole("button", { name: "Overdue vehicles: 21" });
    fireEvent.change(screen.getByRole("textbox", { name: "Plate number" }), { target: { value: "2988" } });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    fireEvent.click(await screen.findByRole("button", { name: "Next" }));
    await screen.findByRole("article", { name: /ENT-PLATE-2/ });

    fireEvent.click(overdueButton);
    await screen.findByRole("article", { name: /ENT-OVERDUE-1/ });
    expect(overdueButton).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("21 matching visits")).toBeTruthy();
    expect(mocks.page.mock.calls.filter(([request]) => request.tab === "overdue" && request.page === 1)).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await screen.findByRole("article", { name: /ENT-OVERDUE-2/ });
    expect(mocks.page).toHaveBeenCalledWith({ signal: expect.any(AbortSignal), tab: "overdue", page: 2, pageSize: 20, filters: {} });

    fireEvent.click(screen.getByRole("button", { name: "Back to previous list" }));
    await screen.findByRole("article", { name: /ENT-PLATE-2/ });
    expect(screen.getByRole("heading", { name: "Results for plate 2988" })).toBeTruthy();
    expect(overdueButton).toHaveAttribute("aria-pressed", "false");
  });
  it("opens all approved repairs awaiting action and preserves the previous search page", async () => {
    mocks.page.mockImplementation(async ({ filters, page }) => filters.plateDigits
      ? { items: [visit({ entry_number: `ENT-PLATE-${page}` })], total: 24 }
      : { items: [], total: 0 });
    mocks.approvalIdle.mockImplementation(async ({ pageSize, page }) => ({
      items: pageSize === 1 ? [] : [visit({ id: `idle-${page}`, entry_number: `ENT-IDLE-${page}` })],
      total: 21,
    }));
    renderWorkspace();
    const badge = await screen.findByRole("button", { name: "Approved repairs awaiting action: 21" });
    fireEvent.change(screen.getByRole("textbox", { name: "Plate number" }), { target: { value: "2988" } });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    fireEvent.click(await screen.findByRole("button", { name: "Next" }));
    await screen.findByRole("article", { name: /ENT-PLATE-2/ });

    fireEvent.click(badge);
    expect(badge).toHaveAttribute("aria-pressed", "true");
    expect(await screen.findByRole("article", { name: /ENT-IDLE-1/ })).toBeTruthy();
    expect(screen.getByText("21 matching visits")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await screen.findByRole("article", { name: /ENT-IDLE-2/ });
    expect(mocks.approvalIdle).toHaveBeenCalledWith({ pageSize: 20, page: 2 });

    fireEvent.click(screen.getByRole("button", { name: "Back to previous list" }));
    await screen.findByRole("article", { name: /ENT-PLATE-2/ });
    expect(screen.getByRole("heading", { name: "Results for plate 2988" })).toBeTruthy();
    expect(badge).toHaveAttribute("aria-pressed", "false");
  });
  it("opens the Arabic approval alert link directly and retries an unavailable list", async () => {
    await i18n.changeLanguage("ar");
    mocks.approvalIdle.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce({ items: [], total: 0 });
    renderWorkspace("/supervisor?alert=approval-idle");
    expect(screen.getByRole("heading", { name: "إصلاحات معتمدة بانتظار إجراء" })).toBeTruthy();
    expect(await screen.findByRole("alert")).toHaveTextContent("تعذر تحميل السجلات المؤكدة");
    expect(screen.queryByText("لا توجد إصلاحات معتمدة تحتاج إلى متابعة.")).toBeNull();
    expect(mocks.page).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "إعادة المحاولة" }));
    expect(await screen.findByText("لا توجد إصلاحات معتمدة تحتاج إلى متابعة.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "إصلاحات معتمدة بانتظار إجراء: 0" })).toHaveAttribute("aria-pressed", "true");
  });
  it("splits a full pasted plate into numbers and letters in the Arabic interface", async () => {
    await i18n.changeLanguage("ar");
    renderWorkspace();
    await waitFor(() => expect(mocks.page).toHaveBeenCalledTimes(2));
    const number = screen.getByRole("textbox", { name: "رقم اللوحة" });
    const letters = screen.getByRole("textbox", { name: "حروف اللوحة (اختياري)" });
    fireEvent.paste(number, { clipboardData: { getData: () => "م ٠٢٩٨٨" } });
    expect(number).toHaveAttribute("inputmode", "numeric");
    expect(number).toHaveValue("02988");
    expect(letters).toHaveValue("M");
    fireEvent.click(screen.getByRole("button", { name: "بحث" }));
    await waitFor(() => expect(mocks.page).toHaveBeenLastCalledWith({ signal: expect.any(AbortSignal),
      tab: "all", page: 1, pageSize: 20, filters: { channel: "all", stage: "all", plateDigits: "02988", plateLetters: "M" },
    }));
  });
  it("opens the general search from Filters and restores the prior filtered page", async () => {
    mocks.page.mockImplementation(async ({ tab, filters, page }) => {
      if (tab === "overdue") return { items: [], total: 0 };
      return { items: [visit({ entry_number: filters.supervisorSearch ? `ENT-GENERAL-${page}` : `ENT-LIST-${page}` })], total: 25 };
    });
    renderWorkspace();
    await screen.findByRole("article", { name: /ENT-LIST-1/ });
    const filters = screen.getByRole("button", { name: "Filters" });
    expect(filters).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("searchbox", { name: "General search" })).toBeNull();
    fireEvent.click(filters);
    expect(filters).toHaveAttribute("aria-expanded", "true");
    fireEvent.change(screen.getByLabelText("Custody"), { target: { value: "delivered" } });
    fireEvent.click(await screen.findByRole("button", { name: "Next" }));
    await screen.findByRole("article", { name: /ENT-LIST-2/ });

    const search = screen.getByRole("searchbox", { name: "General search" });
    expect(screen.getByRole("button", { name: "Search records" })).toBeDisabled();
    fireEvent.change(screen.getByRole("textbox", { name: "Plate number" }), { target: { value: "2988" } });
    fireEvent.change(search, { target: { value: "  Toyota Camry  " } });
    expect(mocks.page.mock.calls.some(([request]) => request.filters.supervisorSearch)).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Search records" }));
    await screen.findByRole("article", { name: /ENT-GENERAL-1/ });
    expect(mocks.page).toHaveBeenLastCalledWith({ signal: expect.any(AbortSignal),
      tab: "all", page: 1, pageSize: 20, filters: { channel: "all", stage: "all", supervisorSearch: "Toyota Camry" },
    });
    expect(screen.getByRole("heading", { name: "Results for Toyota Camry" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await screen.findByRole("article", { name: /ENT-GENERAL-2/ });
    fireEvent.click(screen.getByRole("button", { name: "Overdue vehicles: 0" }));
    await screen.findByRole("heading", { name: "Vehicles overdue by more than 25 days" });
    fireEvent.click(screen.getByRole("button", { name: "Back to previous list" }));
    await screen.findByRole("article", { name: /ENT-GENERAL-2/ });
    fireEvent.click(screen.getByRole("button", { name: "Back to previous list" }));
    await screen.findByRole("article", { name: /ENT-LIST-2/ });
    expect(screen.getByLabelText("Custody")).toHaveValue("delivered");
    expect(search).toHaveValue("");
  });
  it("keeps the previous list available when the overdue count fails", async () => {
    mocks.page.mockImplementation(async ({ tab }) => {
      if (tab === "overdue") throw new Error("offline");
      return { items: [visit({ entry_number: "ENT-RECENT" })], total: 1 };
    });
    renderWorkspace();
    await screen.findByRole("article", { name: /ENT-RECENT/ });
    const overdueButton = screen.getByRole("button", { name: "Vehicles overdue by more than 25 days" });
    await waitFor(() => expect(overdueButton).toHaveTextContent("—"));
    fireEvent.click(overdueButton);
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not load confirmed records");
    fireEvent.click(screen.getByRole("button", { name: "Back to previous list" }));
    expect(await screen.findByRole("article", { name: /ENT-RECENT/ })).toBeTruthy();
  });
  it("renders a retry error, not a false empty result", async () => {
    mocks.page.mockRejectedValue(new Error("offline")); renderWorkspace();
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Could not load confirmed records"));
    expect(screen.queryByText("No matching visits.")).toBeNull();
  });
  it("keeps legacy fallback and entry/expense creation behind their permissions", async () => {
    mocks.can = false; renderWorkspace();
    await waitFor(() => expect(mocks.page).toHaveBeenCalled());
    expect(screen.queryByRole("option", { name: "Older orders", hidden: true })).toBeNull();
    expect(screen.queryByRole("button", { name: "Vehicle entry" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Workshop actions" })).toBeNull();
    expect(mocks.legacy).not.toHaveBeenCalled();
  });
});
