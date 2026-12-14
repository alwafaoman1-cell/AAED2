// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import i18n from "@/i18n";
import VehicleEntryDetail from "@/pages/vehicle-entry/VehicleEntryDetail";
import { VehicleVisitCondition, VehicleVisitSavedSignatures } from "@/components/vehicle-entry/VehicleVisitDetailSections";

const mock = vi.hoisted(() => ({ entry: {} as any, role: "manager", read: vi.fn(), printSource: vi.fn(), build: vi.fn(), download: vi.fn(), preview: vi.fn(), print: vi.fn(), settings: vi.fn(), context: vi.fn(), review: vi.fn() }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { id: "actor" }, profile: { tenant_id: "tenant", role: mock.role }, hasRole: (...roles: string[]) => roles.includes(mock.role) }) }));
vi.mock("@/lib/vehicleEntryService", async original => ({ ...await original<typeof import("@/lib/vehicleEntryService")>(), getVehicleEntry: mock.read, buildVehicleEntryHtml: mock.build }));
vi.mock("@/lib/vehicleVisitLifecycle", () => ({ getVehicleVisitDetail: async () => ({ entry: mock.entry, stage: "arrived" }) }));
vi.mock("@/lib/vehicleReviewVisit", async original => ({ ...await original<typeof import("@/lib/vehicleReviewVisit")>(), getReviewVisitContext: mock.review }));
vi.mock("@/lib/vehicleEntryPrintSource", () => ({ getVehicleEntryPrintSource: mock.printSource }));
vi.mock("@/lib/pdfGenerator", () => ({ getTemplateSettingsAsync: mock.settings }));
vi.mock("@/lib/safePdfWindow", () => ({ downloadSanitizedPdf: mock.download, openAndPrintWindow: mock.print, openSanitizedPdfPreviewWindow: mock.preview }));
vi.mock("@/lib/vehicleIntakeReceipt", () => ({ getIntakeReceiptPermissions: async () => ({ Print: true }), getIntakeReceiptContext: mock.context }));
vi.mock("@/components/vehicle-entry/VehicleIntakeReceiptPanel", () => ({ default: () => <div>Canonical receipt controls</div> }));
vi.mock("@/components/vehicle-entry/VehicleVisitAttachments", () => ({ VehicleVisitAttachments: () => <div>Scoped attachments</div> }));
vi.mock("@/components/vehicle-entry/VehicleVisitNotes", () => ({ VehicleVisitNotes: () => <div>Cloud notes</div> }));
vi.mock("@/components/vehicle-entry/VehicleCustomerPortalPanel", () => ({ default: ({ showMessageButton }: any) => <div>Portal settings {String(showMessageButton)}</div> }));
vi.mock("@/components/vehicle-entry/VehicleCustomerMessageCenter", () => ({ default: ({ open }: any) => open ? <div role="dialog">Validated WhatsApp context</div> : null }));
vi.mock("@/components/vehicle-entry/VehicleVisitQuickAdd", () => ({ VehicleVisitQuickAdd: () => <button>Add visit record</button>, VehicleVisitPartsExpenses: () => <div>Canonical operations</div> }));
vi.mock("@/components/insurance/ClaimEngineerEmailDialog", () => ({ default: () => null }));
vi.mock("@/pages/vehicle-entry/VehicleVisitControlPanel", () => ({ VehicleVisitControlPanel: ({ presentation }: any) => <div>Canonical workflow {presentation}</div> }));

beforeEach(async () => {
  vi.clearAllMocks(); mock.role = "manager"; await i18n.changeLanguage("en");
  mock.entry = { id: "11111111-1111-4111-8111-111111111111", tenant_id: "tenant", entry_number: "ENT-QA-001", vehicle_id: "vehicle", status: "Issued", intake_revision: 8, arrival_at: "2026-11-25T08:00:00+04:00", vehicle_location: "داخل الورشة", insurance_claim_id: "claim", insurance_snapshot: { claim_number: "QA/CLAIM" }, customer_snapshot: { name: "QA Customer" }, vehicle_snapshot: { make: "HONDA", model: "ACCORD", plate_number: "12345", plate_letters: "A", mileage: 0 }, vehicle_condition: { running_status: "running" }, vehicle_contents: { fuel_level: "فارغ" }, declaration_en: "English saved declaration", declaration_ar: "إقرار عربي محفوظ", vehicle_entry_signatures: [], vehicle_entry_audit_logs: [] };
  mock.read.mockImplementation(async () => mock.entry);
  mock.printSource.mockResolvedValue({ ...mock.entry, entry_number: "FROZEN-R8" });
  mock.build.mockReturnValue("<main class='page'>Frozen print source</main>");
  mock.review.mockResolvedValue(null); mock.settings.mockResolvedValue({}); mock.context.mockResolvedValue({ receipts: [{ receipt_number: "VIR-QA-R8", revision: 8, status: "issued" }] });
});
function openPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><MemoryRouter initialEntries={[`/vehicle-entry/${mock.entry.id}`]}><Routes><Route path="/vehicle-entry/:id" element={<VehicleEntryDetail />} /></Routes></MemoryRouter></QueryClientProvider>);
}
async function selectTab(name: string) { fireEvent.mouseDown(screen.getByRole("tab", { name }), { button: 0, ctrlKey: false }); await waitFor(() => expect(screen.getByRole("tab", { name })).toHaveAttribute("aria-selected", "true")); }
async function openDocuments() { fireEvent.keyDown(screen.getByRole("button", { name: "Documents" }), { key: "Enter" }); await screen.findByRole("menu"); }

describe("real visit workspace integration", () => {
  it("copies only the plate and letters from the visit header, preserving leading zeros", async () => {
    mock.entry.vehicle_snapshot = { plate_number: "00123", plate_letters: "RR" };
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    openPage();
    fireEvent.click(await screen.findByRole("button", { name: "Copy plate number and letters" }));
    expect(writeText.mock.calls).toEqual([["00123/RR"]]);
    expect(screen.getByRole("heading", { name: "00123 / RR" })).toBeTruthy();
  });

  it("reports a denied clipboard write without claiming success", async () => {
    const success = vi.spyOn(toast, "success");
    const failure = vi.spyOn(toast, "error");
    try {
      const writeText = vi.fn().mockRejectedValue(new Error("Denied"));
      Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
      openPage();
      fireEvent.click(await screen.findByRole("button", { name: "Copy plate number and letters" }));
      await waitFor(() => expect(failure).toHaveBeenCalledWith("Could not copy. Select the number and copy it manually."));
      expect(success).not.toHaveBeenCalled();
    } finally {
      success.mockRestore();
      failure.mockRestore();
    }
  });

  it("keeps a claim-only visit explicit, with one WhatsApp entry and canonical document/workflow controls", async () => {
    openPage(); await screen.findByRole("heading", { name: "12345 / A" });
    expect(await screen.findByText("No confirmed work order for this visit")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Repair estimate" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Download estimate" })).toBeEnabled();
    expect(screen.getAllByRole("button", { name: "Customer WhatsApp center" })).toHaveLength(1);
    expect(screen.getByText("Canonical workflow workspace")).toBeInTheDocument();
    expect(screen.getAllByRole("tab")).toHaveLength(6);
    await selectTab("Photos & documents");
    expect(screen.getByText("Canonical receipt controls")).toBeInTheDocument();
    expect(screen.getByText("Scoped attachments")).toBeInTheDocument();
    expect(screen.getByText("English saved declaration")).toBeInTheDocument();
    expect(screen.queryByText("إقرار عربي محفوظ")).toBeNull();
    await selectTab("Communication"); expect(screen.getByText("Portal settings false")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Customer WhatsApp center" }));
    expect(screen.getByRole("dialog")).toHaveTextContent("Validated WhatsApp context");
  });
  it("uses the canonical review reference without manufacturing a new order link", async () => {
    mock.entry.insurance_claim_id = null;
    mock.entry.vehicle_condition.review_return = { source_entry_id: "prior-entry", source_handover_id: "prior-handover" };
    mock.review.mockResolvedValue({ source_entry_id: "prior-entry", source_handover_id: "prior-handover", source_claim_id: "prior-claim", source_claim_number: "PRIOR-CLAIM", source_work_order_id: "prior-order", source_work_order_number: "PRIOR-WO" });
    openPage(); await screen.findByRole("button", { name: "PRIOR-WO" });
    expect(screen.queryByText("No confirmed work order for this visit")).toBeNull();
    expect(mock.entry.work_order_id).toBeUndefined();
  });
  it("refreshes cloud state and uses the frozen canonical source before downloading", async () => {
    openPage(); await screen.findByRole("heading", { name: "12345 / A" }); await openDocuments();
    fireEvent.click(screen.getByRole("menuitem", { name: i18n.t("vehicleEntry.downloadPdf") }));
    await waitFor(() => expect(mock.download).toHaveBeenCalledWith("<main class='page'>Frozen print source</main>", "FROZEN-R8"));
    expect(mock.read.mock.calls.length).toBeGreaterThanOrEqual(2); expect(mock.printSource).toHaveBeenCalledWith(mock.entry); expect(mock.settings).toHaveBeenCalledTimes(1);
    expect(mock.build.mock.calls[0][0].entry_number).toBe("FROZEN-R8");
  });
  it("reserves preview synchronously and uses the same frozen source as download", async () => {
    const popup = { opener: "old", closed: false, close: vi.fn() };
    vi.spyOn(window, "open").mockReturnValue(popup as any);
    openPage(); await screen.findByRole("heading", { name: "12345 / A" }); fireEvent.click(screen.getByRole("button", { name: "Preview" }));
    expect(window.open).toHaveBeenCalledWith("", "_blank"); expect(popup.opener).toBeNull();
    await waitFor(() => expect(mock.preview).toHaveBeenCalledWith("<main class='page'>Frozen print source</main>", popup, "FROZEN-R8"));
  });
  it("does not expose messaging to an unauthorized role", async () => {
    mock.role = "technician"; openPage(); await screen.findByRole("heading", { name: "12345 / A" }); expect(screen.queryByRole("button", { name: "Customer WhatsApp center" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Repair estimate" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Download estimate" })).toBeNull();
  });
  it.each(["ar", "en"])("preserves zero odometer and distinguishes missing fuel and review damage in %s", async language => {
    await i18n.changeLanguage(language);
    mock.entry.vehicle_contents = {}; mock.entry.condition_snapshot = { visible_damage: "Recorded scratch" }; mock.entry.vehicle_condition = {};
    const view = render(<VehicleVisitCondition entry={mock.entry} />);
    expect(screen.getByText("0")).toBeInTheDocument(); expect(screen.getByText("Recorded scratch")).toBeInTheDocument();
    expect(screen.queryByText(language === "en" ? "Any new damage?" : "هل توجد أضرار جديدة؟")).toBeNull();
    expect(screen.getAllByText(language === "en" ? "Not recorded" : "غير مسجل").length).toBeGreaterThan(0);
    view.rerender(<VehicleVisitCondition entry={{ ...mock.entry, vehicle_condition: { review_return: { new_damage: false } } }} />);
    expect(screen.getByText(language === "en" ? "No" : "لا")).toBeInTheDocument();
  });
  it("keeps the saved English declaration free from fixed Arabic labels", () => {
    const { container } = render(<VehicleVisitSavedSignatures entry={mock.entry} />);
    expect(container.textContent).toContain("English saved declaration"); expect(container.textContent).not.toMatch(/[\u0600-\u06ff]/);
  });
  it("renders historical damage relation aliases through the condition tab", () => {
    render(<VehicleVisitCondition entry={{ ...mock.entry, vehicle_entry_damage_marks: [{ id: "mark-1", mark_number: 1, vehicle_part: "Front bumper", damage_type: "Scratch", description: "Recorded damage" }] }} />);
    expect(screen.getByRole("cell", { name: "Front bumper" })).toBeInTheDocument();
    expect(screen.getByRole("cell", { name: "Recorded damage" })).toBeInTheDocument();
  });
});
