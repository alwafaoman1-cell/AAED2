// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const api = vi.hoisted(() => ({ load: vi.fn(), photos: vi.fn(), part: vi.fn(), expense: vi.fn(), note: vi.fn(), success: vi.fn(), error: vi.fn(), language: "en", mobile: false }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ i18n: { language: api.language }, t: (key: string) => key === "common.close" ? api.language === "ar" ? "إغلاق" : "Close" : key }) }));
vi.mock("@/contexts/useAuth", () => ({ useAuth: () => ({ profile: { tenant_id: "tenant", role: "manager" }, user: { id: "actor" } }) }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => api.mobile }));
vi.mock("sonner", () => ({ toast: { success: api.success, error: api.error } }));
vi.mock("@/lib/vehicleVisitQuickAdd", () => ({ loadVehicleVisitQuickAddRecords: api.load, saveVisitQuickAddPhotos: api.photos, saveVisitQuickAddPart: api.part,
  saveVisitQuickAddExpense: api.expense, saveVisitQuickAddNote: api.note, VehicleVisitQuickAddError: class extends Error { constructor(public code: string) { super(code); } } }));
import { VehicleVisitQuickAdd, VehicleVisitPartsExpenses } from "@/components/vehicle-entry/VehicleVisitQuickAdd";
const entryId = "00000000-0000-4000-8000-000000000001";
let records: any;
function mount(component = <VehicleVisitQuickAdd entryId={entryId} />) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const view = render(<MemoryRouter><QueryClientProvider client={client}>{component}</QueryClientProvider></MemoryRouter>);
  return { client, ...view };
}
async function choose(name: string) {
  fireEvent.click(screen.getByRole("button", { name: api.language === "ar" ? "إضافة إلى ملف الزيارة" : "Add to visit" }));
  fireEvent.click(await screen.findByRole("button", { name }));
  await waitFor(() => expect(api.load).toHaveBeenCalled());
}
beforeEach(() => {
  vi.clearAllMocks(); api.language = "en"; api.mobile = false;
  records = { context: { orderId: "real-order", claimId: "real-claim", order: { id: "WO-1", displayNumber: "WO-1" }, permissions: { photos: true, part: true, expense: true, note: true } },
    photos: [], parts: [{ id: "old-part", name: "Existing part", quantity: 1 }], expenses: [{ id: "old-expense", voucherNumber: "PAY-1", amount: 9, description: "Original expense" }], notes: [],
    categories: [{ id: "department", level: 1, name_en: "Repairs", name_ar: "إصلاحات", code: "R" }, { id: "category", level: 2, parent_id: "department", name_en: "Alignment", name_ar: "ميزان", code: "A" }],
    cashboxes: [{ id: "cashbox", cashboxName: "Main cashbox" }], requireExpensePhoto: false };
  api.load.mockImplementation(async () => structuredClone(records));
  api.photos.mockResolvedValue([]); api.part.mockResolvedValue({}); api.expense.mockResolvedValue({}); api.note.mockResolvedValue({});
});
afterEach(cleanup);
describe("visit quick-add accessible forms and confirmed save UX", () => {
  it("opens a single four-option dialog from the FAB without mutations", async () => {
    mount(); fireEvent.click(screen.getByRole("button", { name: "Add to visit" }));
    for (const name of ["Add vehicle photos", "Add required part", "Add expense", "Add note"]) expect(screen.getByRole("button", { name })).toBeVisible();
    expect(screen.getAllByRole("dialog")).toHaveLength(1); expect(api.load).not.toHaveBeenCalled(); expect(api.photos).not.toHaveBeenCalled();
  });
  it("loads original records before enabling a required-part form", async () => {
    mount(); await choose("Add required part");
    expect(await screen.findByText("Existing part × 1")).toBeVisible(); expect(screen.getByLabelText("Part name")).toBeEnabled();
    expect(api.load).toHaveBeenCalledWith(entryId, "part");
  });
  it("shows an explicit claim-only requirement and never offers a save or fake order", async () => {
    records.context.order = null; records.context.orderId = null; records.context.permissions.part = false;
    mount(); await choose("Add required part");
    expect(await screen.findByText(/A claim alone is insufficient/)).toBeVisible();
    expect(screen.getByRole("link", { name: "Open claim to review linkage" })).toHaveAttribute("href", "/insurance/claims/real-claim");
    expect(screen.queryByRole("button", { name: "Save" })).not.toBeInTheDocument(); expect(api.part).not.toHaveBeenCalled();
  });
  it("does not disguise failed records loading as an empty state", async () => {
    api.load.mockRejectedValue(new Error("42501")); mount(); await choose("Add note");
    expect(await screen.findByRole("alert")).toHaveTextContent("Records could not be verified");
    expect(screen.queryByText("No saved records of this type.")).not.toBeInTheDocument(); expect(screen.queryByRole("button", { name: "Save" })).not.toBeInTheDocument();
  });
  it("blocks double submit and waits for adapter confirmation before showing success", async () => {
    let finish!: () => void; api.note.mockImplementation(() => new Promise<void>(resolve => { finish = resolve; }));
    const onSaved = vi.fn(); mount(<VehicleVisitQuickAdd entryId={entryId} onSaved={onSaved} />); await choose("Add note");
    fireEvent.change(await screen.findByLabelText("Note"), { target: { value: "New operational note" } });
    const save = screen.getByRole("button", { name: "Save" }); fireEvent.click(save); fireEvent.click(save);
    await waitFor(() => expect(api.note).toHaveBeenCalledOnce()); expect(api.success).not.toHaveBeenCalled(); expect(onSaved).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Saving and verifying…" })).toBeDisabled();
    await act(async () => finish()); await waitFor(() => expect(api.success).toHaveBeenCalledOnce()); expect(onSaved).toHaveBeenCalledOnce();
  });
  it("keeps uncertain data and request UUID stable for a safe retry", async () => {
    api.note.mockRejectedValueOnce(new Error("readback failed")); mount(); await choose("Add note");
    fireEvent.change(await screen.findByLabelText("Note"), { target: { value: "Retain this note" } }); fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Save was not confirmed"); expect(api.success).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Note")).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Retry the same data" }));
    await waitFor(() => expect(api.note).toHaveBeenCalledTimes(2));
    expect(api.note.mock.calls[0][0]).toEqual(api.note.mock.calls[1][0]); expect(api.note.mock.calls[0][0].requestId).toMatch(/^[a-f0-9-]{36}$/);
  });
  it("unlocks a known note validation rejection for correction", async () => {
    api.note.mockRejectedValueOnce(new Error("VISIT_NOTE_INVALID")); mount(); await choose("Add note");
    fireEvent.change(await screen.findByLabelText("Note"), { target: { value: "   " } }); fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Check the input"); expect(screen.getByLabelText("Note")).toBeEnabled();
    expect(screen.getByRole("button", { name: "Back to options" })).toBeEnabled(); expect(api.success).not.toHaveBeenCalled();
  });
  it("allows correcting a known duplicate expense rejection", async () => {
    api.expense.mockRejectedValueOnce(Object.assign(new Error("Duplicate"), { name: "ExpensePotentialDuplicateError" }));
    mount(); await choose("Add expense");
    fireEvent.change(await screen.findByLabelText("Amount (OMR)"), { target: { value: "12" } });
    fireEvent.change(screen.getByLabelText("Department"), { target: { value: "department" } }); fireEvent.change(screen.getByLabelText("Category"), { target: { value: "category" } });
    fireEvent.change(screen.getByLabelText("Cashbox"), { target: { value: "cashbox" } }); fireEvent.change(screen.getByLabelText("Expense description"), { target: { value: "Alignment expense" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" })); expect(await screen.findByRole("alert")).toHaveTextContent("A similar expense exists");
    expect(screen.getByLabelText("Amount (OMR)")).toBeEnabled(); expect(screen.getByRole("button", { name: "Back to options" })).toBeEnabled(); expect(api.success).not.toHaveBeenCalled();
  });
  it("unlocks unsupported photo validation before any upload", async () => {
    api.photos.mockRejectedValueOnce(Object.assign(new Error("Unsupported"), { name: "DocumentFileError" }));
    mount(); await choose("Add vehicle photos"); fireEvent.change(await screen.findByLabelText("Vehicle photos"), { target: { files: [new File(["bad"], "bad.svg", { type: "image/svg+xml" })] } });
    fireEvent.click(screen.getByRole("button", { name: "Save" })); expect(await screen.findByRole("alert")).toHaveTextContent("Supported photos are JPG, PNG and WebP");
    expect(screen.getByLabelText("Vehicle photos")).toBeEnabled(); expect(screen.getByRole("button", { name: "Back to options" })).toBeEnabled();
  });
  it("shows per-file confirmed progress on partial upload failure and retains files for retry", async () => {
    api.photos.mockImplementation(async input => { input.onProgress({ fileIndex: 1, fileName: "rear.jpg", totalFiles: 2, completedFiles: 1, phase: "error" }); throw new Error("Storage failure"); });
    mount(); await choose("Add vehicle photos"); const files = [new File(["front"], "front.jpg", { type: "image/jpeg" }), new File(["rear"], "rear.jpg", { type: "image/jpeg" })];
    fireEvent.change(await screen.findByLabelText("Vehicle photos"), { target: { files } }); fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText(/Confirmed photos: 1\/2/)).toBeVisible(); expect(screen.getByRole("progressbar")).toHaveAttribute("value", "1");
    expect(api.success).not.toHaveBeenCalled(); expect(screen.getByLabelText("Vehicle photos")).toBeDisabled();
  });
  it("keeps expense and work-order links canonical in the read-only panel", async () => {
    mount(<VehicleVisitPartsExpenses entryId={entryId} />);
    expect(await screen.findByRole("link", { name: /PAY-1/ })).toHaveAttribute("href", "/accounting/expenses/old-expense/edit");
    expect(screen.getByRole("link", { name: "WO-1" })).toHaveAttribute("href", "/work-orders/WO-1");
    expect(screen.queryByRole("button", { name: /Add/ })).not.toBeInTheDocument();
  });
  it("hides financial rows and disabled actions when permission is absent", async () => {
    records.context.permissions.expense = false; mount(<VehicleVisitPartsExpenses entryId={entryId} />);
    expect(await screen.findByText("Expense permission is required to view expenses.")).toBeVisible(); expect(screen.queryByText(/PAY-1/)).not.toBeInTheDocument();
  });
  it("renders Arabic RTL in the mobile sheet", async () => {
    api.language = "ar"; api.mobile = true; mount(); await choose("إضافة ملاحظة");
    const note = await screen.findByLabelText("الملاحظة"); expect(note.closest('[dir="rtl"]')).toBeTruthy();
    expect(screen.getByRole("button", { name: "حفظ" })).toBeVisible(); expect(screen.queryByText("Add note")).not.toBeInTheDocument();
  });
  it("has English-only interface labels in the expense form", async () => {
    mount(); await choose("Add expense"); await screen.findByLabelText("Amount (OMR)");
    expect(screen.getByLabelText("Department")).toBeVisible(); expect(screen.getByLabelText("Payment method")).toBeVisible();
    expect(screen.getByRole("dialog").textContent).not.toMatch(/[\u0600-\u06ff]/);
  });
});
