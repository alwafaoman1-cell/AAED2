// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useNavigate } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkOrder } from "@/lib/workOrdersStore";
import NewQuote from "@/pages/sales/NewQuote";

const fakes = vi.hoisted(() => ({
  readOrder: vi.fn(),
  cachedOrder: vi.fn(),
  subscribe: vi.fn(),
  saveDraft: vi.fn(),
  issueInvoice: vi.fn(),
  saveCustomer: vi.fn(),
  nextNumber: vi.fn(),
  showSuccess: vi.fn(),
  showError: vi.fn(),
  role: "admin",
}));
vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ profile: { tenant_id: "test-tenant", role: fakes.role }, hasRole: () => false }),
}));
vi.mock("@/lib/cloudSettings", () => ({ readCloudSetting: async () => ({}), subscribeCloudSetting: () => () => {} }));
vi.mock("@/lib/workOrdersStore", () => ({
  fetchWorkOrderFromCloudByIdentifier: fakes.readOrder,
  getWorkOrderById: fakes.cachedOrder,
  subscribeWorkOrders: fakes.subscribe,
}));
vi.mock("@/lib/salesDocumentQueries", () => ({ fetchNextNonInvoiceNumber: fakes.nextNumber }));
vi.mock("@/lib/customersStore", () => ({ customersStore: { getOrCreateByName: fakes.saveCustomer } }));
vi.mock("@/lib/expensesStore", () => ({ getExpensesForWorkOrder: () => [] }));
vi.mock("@/lib/vehiclesStore", () => ({ vehiclesStore: { getAll: () => [] } }));
vi.mock("@/hooks/useInvoiceNumberCorrectionWindow", () => ({ useInvoiceNumberCorrectionWindow: () => ({}) }));
vi.mock("@/lib/pdfGenerator", () => ({ getTemplateSettings: () => ({ vatRate: 5, taxEnabled: true }) }));
vi.mock("@/lib/salesStore", () => ({
  makeEmptyDoc: (type: string) => ({
    id: "test-quote", type, number: "", status: "draft", customerName: "", date: "2026-12-02",
    currency: "OMR", items: [], paidTotal: 0, activity: [],
  }),
  cryptoRandom: () => globalThis.crypto.randomUUID(),
  calculateTotals: () => ({ subtotal: 0, discountTotal: 0, taxTotal: 0, total: 0 }),
  salesStore: { list: () => [], saveDraft: fakes.saveDraft, issueInvoice: fakes.issueInvoice },
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (text: string) => text, i18n: { language: "en", dir: () => "ltr" } }),
}));
vi.mock("@/components/customers/CustomerAutocomplete", () => ({ default: () => null }));
vi.mock("@/components/sales/PartAutocomplete", () => ({ default: () => null }));
vi.mock("@/components/print/TemplatePicker", () => ({ default: () => null }));
vi.mock("@/components/workorders/WorkOrderPickerDialog", () => ({ default: () => null }));
vi.mock("@/components/sales/VehiclePickerDialog", () => ({ default: () => null }));
vi.mock("@/components/sales/ImportItemsFromExcelButton", () => ({ default: () => null }));
vi.mock("sonner", () => ({ toast: { success: fakes.showSuccess, error: fakes.showError } }));

const firstId = "40000000-1240-4310-8000-000000000201";
const secondId = "40000000-1240-4310-8000-000000000202";
const customerId = "40000000-1240-4310-8000-000000000301";
function order(overrides: Partial<WorkOrder> = {}): WorkOrder {
  return {
    id: "WO-I-26-1301", cloudId: firstId, customerId,
    customer: "Quotation Test Customer", phone: "", plate: "TEST 101",
    vehicleType: "Make", model: "Model", year: "2026", vin: "",
    insurance: "", claimNumber: "", entryDate: "", technician: "", serviceType: "Test",
    status: "", totalCost: 99, laborCost: 85, partsCost: 14,
    partsNeeded: [
      { id: "p1", name: " Headlamp ", quantity: 2, notes: "Internal supplier note", estimatedUnitPrice: 95 },
      { id: "p2", name: "Bumper", quantity: 1, status: "received" },
    ],
    ...overrides,
  };
}

function quotePath(id: string) {
  return `/sales/quotes/new?workOrderId=${id}`;
}

function renderQuote(path = quotePath(firstId)) {
  function OpenAnotherOrder() {
    const navigate = useNavigate();
    return <button type="button" onClick={() => navigate(quotePath(secondId))}>Open another order</button>;
  }
  return render(
    <MemoryRouter initialEntries={[path]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <OpenAnotherOrder />
      <Routes>
        <Route path="/sales/quotes/new" element={<NewQuote />} />
        <Route path="/sales/quotes/:id" element={<p>Saved quote</p>} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  fakes.role = "admin";
  fakes.readOrder.mockResolvedValue(order());
  fakes.subscribe.mockReturnValue(() => {});
  fakes.saveDraft.mockImplementation(async (doc, options) =>
    options?.allocateQuoteNumber ? { ...doc, number: "QT-2026-0502" } : doc);
  fakes.nextNumber.mockResolvedValue("QT-2026-0501");
});
afterEach(cleanup);

describe("create a quote from work-order spare parts", () => {
  it("loads the cloud order, preserves parts and accepts a manual price using the existing draft save", async () => {
    renderQuote();
    const first = await screen.findByDisplayValue("Headlamp");
    const second = screen.getByDisplayValue("Bumper");
    expect(fakes.readOrder).toHaveBeenCalledExactlyOnceWith(firstId);
    expect(fakes.cachedOrder).not.toHaveBeenCalled();
    expect(screen.queryByDisplayValue(/Internal supplier note/)).toBeNull();
    expect(screen.getAllByPlaceholderText("Detailed description")).toHaveLength(2);
    const [firstQty, firstPrice] = within(first.closest("tr")!).getAllByRole("spinbutton") as HTMLInputElement[];
    const [secondQty, secondPrice] = within(second.closest("tr")!).getAllByRole("spinbutton") as HTMLInputElement[];
    expect([firstQty.value, firstPrice.value, secondQty.value, secondPrice.value]).toEqual(["2", "0", "1", "0"]);
    expect(fakes.saveDraft).not.toHaveBeenCalled();

    fireEvent.change(firstPrice, { target: { value: "10.5" } });
    fireEvent.click(screen.getByRole("button", { name: /^Save$/ }));
    await screen.findByText("Saved quote");
    expect(fakes.saveDraft).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      type: "quote", number: "QT-2026-0501", fromDocId: `WO-${firstId}`, customerId,
      items: [
        expect.objectContaining({ description: "Headlamp", quantity: 2, unitPrice: 10 }),
        expect.objectContaining({ description: "Bumper", quantity: 1, unitPrice: 0 }),
      ],
    }), { allocateQuoteNumber: true });
    expect(fakes.showSuccess).toHaveBeenCalledWith("Quote saved: QT-2026-0502");
    expect(fakes.saveCustomer).not.toHaveBeenCalled();
    expect(fakes.issueInvoice).not.toHaveBeenCalled();
  });

  it("discards a late response from an older route", async () => {
    let resolveFirst!: (value: WorkOrder) => void;
    const pending = new Promise<WorkOrder>((resolve) => { resolveFirst = resolve; });
    fakes.readOrder.mockReturnValueOnce(pending).mockResolvedValueOnce(order({
      cloudId: secondId, partsNeeded: [{ id: "new", name: "Alternator", quantity: 1 }],
    }));
    renderQuote();
    expect(screen.getByRole("status").textContent).toContain("Loading");
    fireEvent.click(screen.getByRole("button", { name: "Open another order" }));
    await screen.findByDisplayValue("Alternator");
    await act(async () => { resolveFirst(order()); await pending; });
    expect(screen.queryByDisplayValue("Headlamp")).toBeNull();
    expect(screen.getByDisplayValue("Alternator")).toBeTruthy();
  });

  it.each([
    [null, "Could not load the work order."],
    [order({ deletedAt: "2026-12-01" }), "Could not load the work order."],
    [order({ partsNeeded: [] }), "This work order has no spare parts to import."],
    [order({ cloudId: secondId }), "Could not load the work order."],
  ])("blocks editing when the source is unavailable (%#)", async (source, message) => {
    fakes.readOrder.mockResolvedValue(source);
    const rendered = renderQuote();
    expect((await within(rendered.container).findByRole("alert")).textContent).toBe(message);
    expect(screen.queryByRole("button", { name: /^Save$/ })).toBeNull();
  });

  it("does not read or seed a direct URL for a role without sales permission", async () => {
    fakes.role = "technician";
    renderQuote();
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("permission"));
    expect(fakes.readOrder).not.toHaveBeenCalled();
  });

  it("keeps an ordinary new quote blank and does not query a work order", async () => {
    renderQuote("/sales/quotes/new");
    const descriptions = await screen.findAllByPlaceholderText<HTMLInputElement>("Detailed description");
    expect(descriptions.map((input) => input.value)).toEqual([""]);
    expect(fakes.readOrder).not.toHaveBeenCalled();
  });

  it.each([
    { message: "SALES_QUOTE_NUMBER_EXISTS" },
    { code: "23505", message: "duplicate key value" },
  ])("preserves the explicit number until the user corrects a collision (%#)", async (conflict) => {
    fakes.saveDraft.mockRejectedValueOnce(conflict);
    renderQuote();
    const number = await screen.findByDisplayValue("QT-2026-0501");
    fireEvent.change(number, { target: { value: "QT-2026-0900" } });
    fireEvent.click(screen.getByRole("button", { name: /^Save$/ }));
    await waitFor(() => expect(fakes.showError).toHaveBeenCalledWith("This quote number is already in use. Choose another number."));
    expect(screen.getByDisplayValue("QT-2026-0900")).toBe(number);
    expect(fakes.saveDraft).toHaveBeenNthCalledWith(1, expect.objectContaining({ number: "QT-2026-0900" }), { allocateQuoteNumber: false });

    fireEvent.change(number, { target: { value: "QT-2026-0901" } });
    fireEvent.click(screen.getByRole("button", { name: /^Save$/ }));
    await screen.findByText("Saved quote");
    expect(fakes.saveDraft).toHaveBeenNthCalledWith(2, expect.objectContaining({ number: "QT-2026-0901" }), { allocateQuoteNumber: false });
  });

  it("lets the server assign the quote number even when the suggestion is unavailable", async () => {
    fakes.nextNumber.mockRejectedValueOnce(new Error("network"));
    renderQuote();
    await screen.findByDisplayValue("Headlamp");
    expect(screen.getByPlaceholderText<HTMLInputElement>("Leave blank for automatic numbering").value).toBe("");
    fireEvent.click(screen.getByRole("button", { name: /^Save$/ }));
    await screen.findByText("Saved quote");
    expect(fakes.saveDraft).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ number: "" }), { allocateQuoteNumber: true });
    expect(fakes.showSuccess).toHaveBeenCalledWith("Quote saved: QT-2026-0502");
  });
});
