// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import EditInsuranceInvoiceDialog from "@/components/insurance/EditInsuranceInvoiceDialog";
import type { InsuranceInvoice } from "@/hooks/useInsuranceInvoices";

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  from: vi.fn(),
  update: vi.fn(),
  error: vi.fn(),
  success: vi.fn(),
  close: vi.fn(),
  language: "en",
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: { rpc: mocks.rpc, from: mocks.from },
}));
vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ hasRole: (...roles: string[]) => roles.includes("admin"), user: { id: "actor" } }),
}));
vi.mock("@/hooks/useInvoiceNumberCorrectionWindow", () => ({
  useInvoiceNumberCorrectionWindow: () => ({ data: null }),
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: mocks.language } }),
}));
vi.mock("sonner", () => ({ toast: { error: mocks.error, success: mocks.success } }));

const issued = {
  id: "10000000-0000-4000-8000-000000000001",
  tenant_id: "10000000-0000-4000-8000-000000000002",
  claim_id: "10000000-0000-4000-8000-000000000003",
  invoice_number: "INV-26-000015",
  status: "issued",
  invoice_date: "2026-11-02",
  issued_at: "2026-11-02T05:00:00Z",
  updated_at: "2026-11-02T05:30:00Z",
  lpo_number: "LPO-SYNTHETIC",
  items: [{ description: "Existing item", quantity: 1, unit_price: 49.999 }],
  subtotal: 50,
  vat: 2.5,
  total: 52.5,
  paid_amount: 0,
  notes: null,
  due_date: null,
} as InsuranceInvoice;

function showDialog() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <EditInsuranceInvoiceDialog invoice={issued} open onOpenChange={mocks.close} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.language = "en";
});
afterEach(cleanup);

describe("insurance invoice corrections", () => {
  it("explains in Arabic why a locked issued invoice cannot be replaced after posting", async () => {
    mocks.language = "ar";
    mocks.rpc.mockResolvedValue({
      data: { is_locked: true, can_replace: false, subtotal: null, reason: "INSURANCE_INVOICE_CORRECTION_POSTED" },
      error: null,
    });
    showDialog();
    expect(await screen.findByText(/الفاتورة مرتبطة بقيد محاسبي/)).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: /رقم أمر الشراء/ })).toHaveAttribute("readonly");
    expect(screen.queryByRole("button", { name: "تصحيح البنود والأسعار" })).toBeNull();
    expect(screen.getByRole("button", { name: "حفظ التعديلات" })).toBeEnabled();
  });

  it("uses only the changed metadata when an issuance record protects the billing snapshot", async () => {
    mocks.rpc.mockResolvedValue({ data: { is_locked: true, can_replace: true, subtotal: 50, reason: null }, error: null });
    mocks.from.mockReturnValue({ update: mocks.update });
    mocks.update.mockReturnValue({
      eq: () => ({ select: () => ({ single: async () => ({ data: { id: issued.id }, error: null }) }) }),
    });
    showDialog();
    await screen.findByRole("button", { name: "Correct items and prices" });
    const notes = screen.getByRole("textbox", { name: /notes/i });
    fireEvent.change(notes, { target: { value: "Reviewed by accounting" } });
    fireEvent.click(screen.getByRole("button", { name: /save changes/i }));
    await waitFor(() => expect(mocks.update).toHaveBeenCalledExactlyOnceWith({ notes: "Reviewed by accounting" }));
    expect(mocks.rpc.mock.calls.some(([name]) => name === "replace_issued_insurance_invoice")).toBe(false);
  });

  it("keeps issuance disabled until corrected lines match approval and the user confirms the correction", async () => {
    const replacementId = "10000000-0000-4000-8000-000000000004";
    const replacementNumber = "INV-26-000016";
    mocks.rpc.mockImplementation(async (name: string) => ({
      data: name === "get_insurance_invoice_correction_context"
        ? { is_locked: true, can_replace: true, subtotal: 50, reason: null }
        : { id: replacementId, invoice_number: replacementNumber, original_invoice_id: issued.id, original_invoice_number: issued.invoice_number },
      error: null,
    }));
    const replacement = { ...issued, id: replacementId, invoice_number: replacementNumber };
    const source = { ...issued, status: "cancelled" };
    mocks.from.mockReturnValue({
      select: () => ({
        eq: () => ({ in: async () => ({ data: [replacement, source], error: null }) }),
      }),
    });

    showDialog();
    fireEvent.click(await screen.findByRole("button", { name: "Correct items and prices" }));
    const issue = screen.getByRole("button", { name: "Issue replacement invoice" });
    expect(issue).toBeDisabled();

    fireEvent.change(screen.getByLabelText("Description"), { target: { value: "Corrected item" } });
    fireEvent.change(screen.getByLabelText("Correction reason"), { target: { value: "Updated repair description and pricing" } });
    fireEvent.click(screen.getByRole("checkbox", { name: /I confirm this invoice has not been sent/i }));
    expect(issue).toBeDisabled();

    fireEvent.change(screen.getByLabelText("Unit price"), { target: { value: "50.000" } });
    expect(issue).toBeEnabled();
    fireEvent.click(issue);
    await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith("replace_issued_insurance_invoice", {
      p_invoice_id: issued.id,
      p_expected_updated_at: issued.updated_at,
      p_reason: "Updated repair description and pricing",
      p_items: [{ description: "Corrected item", quantity: 1, unit_price: 50 }],
      p_confirm_unshared: true,
    }));
    await waitFor(() => expect(mocks.success).toHaveBeenCalledWith(expect.stringContaining(replacementNumber)));
    expect(mocks.update).not.toHaveBeenCalled();
  });
});
