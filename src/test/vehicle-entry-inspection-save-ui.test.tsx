// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import i18n from "@/i18n";
import InsuranceInspectionDialog from "@/components/inspection/InsuranceInspectionDialog";
import type { VehicleEntryInspectionContext } from "@/lib/vehicleEntryInspection";
import type { SaveInsuranceDamageReportInput } from "@/lib/insuranceDamageReportService";

const mocks = vi.hoisted(() => ({
  save: vi.fn(), readSummary: vi.fn(), refreshList: vi.fn(), prime: vi.fn(),
  toastError: vi.fn(), toastSuccess: vi.fn(),
}));
vi.mock("@/lib/insuranceDamageReportService", () => ({ saveInsuranceDamageReport: mocks.save }));
vi.mock("@/lib/inspectionsStore", () => ({
  inspectionsStore: { refreshSummary: mocks.readSummary, refresh: mocks.refreshList },
  getNextDamageReportNumber: vi.fn(),
}));
vi.mock("@/lib/insuranceInspectionStore", () => ({ insuranceInspectionStore: { prime: mocks.prime } }));
vi.mock("@/lib/auditLogStore", () => ({ logActivity: vi.fn() }));
vi.mock("@/lib/workOrdersStore", () => ({ getWorkOrders: () => [], getWorkOrderById: vi.fn() }));
vi.mock("@/hooks/useInsuranceClaims", () => ({ useInsuranceClaims: () => ({ data: [] }) }));
vi.mock("@/components/inspection/VehicleAnnotationCanvas", () => ({
  default: () => null,
  DEFAULT_VEHICLE_SVG_DATA_URL: "",
}));
vi.mock("sonner", () => ({ toast: { error: mocks.toastError, success: mocks.toastSuccess, info: vi.fn() } }));

const context: VehicleEntryInspectionContext = {
  entryId: "entry", entryNumber: "ENT-1", claimId: "claim",
  meta: {
    claimNo: "CL-1", regNo: "AB 123", makeModel: "Toyota Corolla", modelYear: "2026",
    gatePass: "ENT-1", insuranceCompany: "Test insurer", surveyorName: "", customer: "", phone: "",
  },
};

function openSaveStep(onClose: (open: boolean) => void) {
  const client = new QueryClient();
  render(
    <QueryClientProvider client={client}>
      <InsuranceInspectionDialog asPage open onOpenChange={onClose} entryContext={context} />
    </QueryClientProvider>,
  );
  for (let step = 0; step < 3; step++) fireEvent.click(screen.getByRole("button", { name: "التالي" }));
  return screen.getByRole("button", { name: /حفظ فقط/ });
}

beforeEach(async () => {
  vi.resetAllMocks();
  await i18n.changeLanguage("ar");
  mocks.readSummary.mockResolvedValue(undefined);
});
afterEach(cleanup);

it("confirms a linked save while its one-record summary is pending, even if the summary fails", async () => {
  const onClose = vi.fn();
  let rejectSummary!: (error: Error) => void;
  mocks.readSummary.mockReturnValue(new Promise((_, reject) => { rejectSummary = reject; }));
  mocks.save.mockImplementation(async (input: SaveInsuranceDamageReportInput) => ({
    id: "DR-00005", report: { ...input.report, reportNo: "DR-00005" },
  }));
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  try {
    fireEvent.click(openSaveStep(onClose));
    await waitFor(() => expect(onClose).toHaveBeenCalledWith(false));
    expect(mocks.save).toHaveBeenCalledTimes(1);
    expect(mocks.toastSuccess).toHaveBeenCalledWith(i18n.t("vehicleEntryInspection:saved", { number: "DR-00005" }));
    expect(mocks.readSummary).toHaveBeenCalledExactlyOnceWith("DR-00005");
    expect(mocks.refreshList).not.toHaveBeenCalled();
    await act(async () => { rejectSummary(new Error("summary offline")); });
    expect(mocks.toastError).not.toHaveBeenCalled();
  } finally {
    warn.mockRestore();
  }
});

it("reports a timed-out write separately and keeps the same idempotency key on explicit retry", async () => {
  const onClose = vi.fn();
  mocks.save.mockRejectedValueOnce({ code: "57014", message: "canceling statement due to statement timeout" })
    .mockImplementationOnce(async (input: SaveInsuranceDamageReportInput) => ({
      id: "DR-00005", report: { ...input.report, reportNo: "DR-00005" },
    }));
  const save = openSaveStep(onClose);
  fireEvent.click(save);
  await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith(i18n.t("vehicleEntryInspection:saveConnection")));
  expect(onClose).not.toHaveBeenCalled();
  expect(mocks.save).toHaveBeenCalledTimes(1);
  expect(mocks.readSummary).not.toHaveBeenCalled();
  await waitFor(() => expect(save).toBeEnabled());
  fireEvent.click(save);
  await waitFor(() => expect(onClose).toHaveBeenCalledWith(false));
  expect(mocks.save).toHaveBeenCalledTimes(2);
  expect(mocks.save.mock.calls[1][0].requestId).toBe(mocks.save.mock.calls[0][0].requestId);
});
