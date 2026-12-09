// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PropsWithChildren } from "react";
import InsuranceIndependentEstimates from "@/pages/insurance/InsuranceIndependentEstimates";
import { independentEstimateDate, isIndependentEstimateDate } from "@/lib/independentEstimateDate";
import { workshopDateTime } from "@/lib/workshopDateTime";

const mocks = vi.hoisted(() => ({
  rows: [] as Record<string, unknown>[],
  create: vi.fn(), update: vi.fn(), html: vi.fn(), print: vi.fn(), download: vi.fn(), error: vi.fn(),
}));

vi.mock("react-i18next", () => ({ useTranslation: () => ({ i18n: { language: "ar" }, t: (key: string) => key }) }));
vi.mock("@/hooks/useInsuranceEstimates", () => ({
  useInsuranceEstimates: () => ({ data: mocks.rows, isLoading: false }),
  useCreateInsuranceEstimate: () => ({ mutateAsync: mocks.create, isPending: false }),
  useUpdateInsuranceEstimate: () => ({ mutateAsync: mocks.update, isPending: false }),
  useDeleteInsuranceEstimate: () => ({}),
  useConvertEstimateToClaim: () => ({}),
}));
vi.mock("@/hooks/useInsuranceCompanies", () => ({ useInsuranceCompanies: () => ({ data: [] }) }));
vi.mock("@/lib/pdfGenerator", () => ({ getInsuranceEstimateHtml: mocks.html }));
vi.mock("@/lib/safePdfWindow", () => ({ openAndPrintWindow: mocks.print, openSanitizedPdfWindow: vi.fn() }));
vi.mock("@/lib/htmlToPdf", () => ({ generatePdfFromHtml: mocks.download }));
vi.mock("@/components/PdfPreviewDialog", () => ({ default: () => null }));
vi.mock("@/components/ai/AiExtractButton", () => ({ default: () => null }));
vi.mock("@/components/insurance/VehicleMakeModelPicker", () => ({ default: () => null }));
vi.mock("@/components/StatCard", () => ({ default: () => null }));
vi.mock("@/lib/vehicleIdentity", () => ({ findExistingVehicle: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
vi.mock("@/components/ui/responsive-dialog", () => ({
  ResponsiveDialog: ({ children, open }: PropsWithChildren<{ open: boolean }>) => open ? <section role="dialog">{children}</section> : null,
  ResponsiveDialogHeader: ({ children }: PropsWithChildren) => <header>{children}</header>,
  ResponsiveDialogTitle: ({ children }: PropsWithChildren) => <h2>{children}</h2>,
  ResponsiveDialogDescription: ({ children }: PropsWithChildren) => <p>{children}</p>,
}));
vi.mock("sonner", () => ({ toast: { error: mocks.error, loading: vi.fn(), success: vi.fn() } }));

const legacy = {
  id: "estimate-1", tenant_id: "tenant-1", created_by: "actor-1", estimate_number: "INS-EST-2026-00001",
  estimate_date: null, estimation_type: "lump_sum", lump_sum_amount: 100, status: "draft",
  incident_date: "2026-11-01", created_at: "2026-11-28T21:30:00Z", updated_at: "2026-12-01T08:00:00Z",
};

function mount(route = "/insurance/independent-estimates") {
  return render(<MemoryRouter initialEntries={[route]}><InsuranceIndependentEstimates /></MemoryRouter>);
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.rows = [];
  mocks.create.mockResolvedValue({});
  mocks.update.mockResolvedValue(undefined);
  mocks.html.mockReturnValue("estimate-pdf-html");
  mocks.print.mockReturnValue({});
  mocks.download.mockResolvedValue(undefined);
});
afterEach(cleanup);

describe("standalone insurance estimate number and date", () => {
  it("validates calendar dates and falls back to the older record's Oman creation date", () => {
    expect(isIndependentEstimateDate("2028-02-29")).toBe(true);
    expect(isIndependentEstimateDate("2026-02-29")).toBe(false);
    expect(isIndependentEstimateDate("2026-12-03T00:00:00Z")).toBe(false);
    expect(independentEstimateDate(legacy)).toBe("2026-11-29");
    expect(independentEstimateDate({ ...legacy, estimate_date: "2026-11-24" })).toBe("2026-11-24");
  });

  it("defaults to today in Oman from the create shortcut and sends a chosen number and date", async () => {
    mount("/insurance/independent-estimates?new=1");
    const date = await screen.findByLabelText("تاريخ التقدير");
    expect(date).toHaveValue(workshopDateTime(Date.now()).date);
    fireEvent.change(date, { target: { value: "2026-11-30" } });
    fireEvent.change(screen.getByLabelText("رقم التقدير"), { target: { value: "  INS-MANUAL-15  " } });
    fireEvent.click(screen.getByRole("button", { name: "حفظ التقدير" }));
    await waitFor(() => expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({
      estimate_number: "INS-MANUAL-15", estimate_date: "2026-11-30",
    })));
  });

  it("opens legacy records with a fallback date and saves both fields without sending audit metadata", async () => {
    mocks.rows = [legacy];
    mount();
    fireEvent.click(screen.getByRole("button", { name: "تعديل" }));
    expect(screen.getByLabelText("تاريخ التقدير")).toHaveValue("2026-11-29");
    expect(screen.getByLabelText("رقم التقدير")).toHaveValue(legacy.estimate_number);
    fireEvent.change(screen.getByLabelText("تاريخ التقدير"), { target: { value: "2026-11-20" } });
    fireEvent.change(screen.getByLabelText("رقم التقدير"), { target: { value: "INS-CORRECTED-2" } });
    fireEvent.click(screen.getByRole("button", { name: "حفظ التعديلات" }));
    await waitFor(() => expect(mocks.update).toHaveBeenCalledWith({
      id: legacy.id,
      patch: expect.objectContaining({ estimate_date: "2026-11-20", estimate_number: "INS-CORRECTED-2", incident_date: legacy.incident_date }),
    }));
    const { patch } = mocks.update.mock.calls[0][0];
    for (const field of ["id", "created_at", "updated_at", "tenant_id", "created_by"]) expect(patch).not.toHaveProperty(field);
  });

  it("uses the stored estimate date and corrected number in both print and PDF", async () => {
    mocks.rows = [{ ...legacy, estimate_date: "2026-12-03", estimate_number: "INS-CORRECTED-12" }];
    mount();
    expect(screen.getByText("03/12/2026")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "طباعة" }));
    fireEvent.click(screen.getByRole("button", { name: "PDF" }));
    await waitFor(() => expect(mocks.html).toHaveBeenCalledTimes(2));
    for (const [payload] of mocks.html.mock.calls) {
      expect(payload).toMatchObject({ number: "INS-CORRECTED-12", issueDate: "03/12/2026", incidentDate: "2026-11-01" });
    }
    expect(mocks.print).toHaveBeenCalledWith("estimate-pdf-html");
    expect(mocks.download).toHaveBeenCalledWith({ htmlContent: "estimate-pdf-html", fileName: "Estimate-INS-CORRECTED-12" });
  });
});
