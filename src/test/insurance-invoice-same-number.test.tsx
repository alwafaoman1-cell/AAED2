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
  error: vi.fn(),
  success: vi.fn(),
  close: vi.fn(),
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: { rpc: mocks.rpc, from: mocks.from },
}));
vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ hasRole: (...roles: string[]) => roles.includes("admin"), user: { id: "local-reviewer" } }),
}));
vi.mock("@/hooks/useInvoiceNumberCorrectionWindow", () => ({
  useInvoiceNumberCorrectionWindow: () => ({ data: null }),
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } }),
}));
vi.mock("sonner", () => ({ toast: { error: mocks.error, success: mocks.success } }));

const original = {
  id: "30000000-0000-4000-8000-000000000111",
  tenant_id: "30000000-0000-4000-8000-000000000112",
  claim_id: "30000000-0000-4000-8000-000000000113",
  invoice_number: "INV-26-000701",
  invoice_date: "2026-11-02",
  issued_at: "2026-11-02T05:00:00Z",
  updated_at: "2026-11-02T07:00:00Z",
  status: "cancelled",
  subtotal: 40,
  vat: 2,
  total: 42,
  lpo_number: "LOCAL-TEST-APPROVAL",
  paid_amount: 0,
  items: [{ description: "Original repair work", quantity: 1, unit_price: 40 }],
} as InsuranceInvoice;

const replacement = {
  id: "30000000-0000-4000-8000-000000000114",
  invoice_number: "INV-26-000702",
  updated_at: "2026-11-02T07:01:00Z",
  items: [{ description: "Corrected repair work", quantity: 2, unit_price: 20 }],
};

function openEditor(invoice: InsuranceInvoice) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <EditInsuranceInvoiceDialog invoice={invoice} open onOpenChange={mocks.close} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function stubReadback(rows: unknown[]) {
  const select = {
    eq: () => select,
    in: async () => ({ data: rows, error: null }),
    single: async () => ({ data: rows[0], error: null }),
    maybeSingle: async () => ({ data: rows[0], error: null }),
  };
  mocks.from.mockReturnValue({ select: () => select });
}

beforeEach(() => vi.resetAllMocks());
afterEach(cleanup);

describe("same-number insurance correction", () => {
  it.each([
    { outcome: "confirmed", savedStatus: "issued" },
    { outcome: "unconfirmed", savedStatus: "cancelled" },
  ])("reports a $outcome reversal only after checking both saved invoices", async ({ savedStatus }) => {
    const saved = { ...original, status: savedStatus, items: replacement.items };
    stubReadback([saved, { ...replacement, status: "cancelled", claim_id: original.claim_id }]);
    mocks.rpc.mockImplementation(async (name: string) => {
      if (name === "get_insurance_invoice_same_number_context") {
        return { data: { mode: "reverse", reason: null, subtotal: 40, replacement, amendments: [] }, error: null };
      }
      if (name === "correct_insurance_invoice_same_number") {
        return {
          data: { id: original.id, invoice_number: original.invoice_number, claim_id: original.claim_id, status: "issued",
            cancelled_replacement_id: replacement.id, cancelled_replacement_number: replacement.invoice_number,
            amendment_number: original.invoice_number + "-A01" },
          error: null,
        };
      }
      return { data: { is_locked: true, can_replace: false, subtotal: null, reason: "INSURANCE_INVOICE_CORRECTION_ALREADY_REPLACED" }, error: null };
    });

    openEditor(original);
    fireEvent.click(await screen.findByRole("button", { name: "Reverse replacement and correct items" }));
    expect(await screen.findByDisplayValue(replacement.items[0].description)).toBeInTheDocument();
    const save = screen.getByRole("button", { name: "Restore original and save correction" });
    expect(save).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Correction reason"), { target: { value: "Restore the original invoice sequence" } });
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(save);

    await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith("correct_insurance_invoice_same_number", {
      p_invoice_id: original.id,
      p_expected_updated_at: original.updated_at,
      p_expected_replacement_updated_at: replacement.updated_at,
      p_reason: "Restore the original invoice sequence",
      p_items: replacement.items,
      p_confirm_unshared: true,
    }));
    if (savedStatus === "issued") {
      await waitFor(() => expect(mocks.close).toHaveBeenCalledWith(false));
      expect(mocks.success).toHaveBeenCalledTimes(1);
    } else {
      await waitFor(() => expect(mocks.error).toHaveBeenCalledTimes(1));
      expect(mocks.success).not.toHaveBeenCalled();
      expect(mocks.close).not.toHaveBeenCalled();
    }
    expect(mocks.rpc.mock.calls.some(([name]) => name === "replace_issued_insurance_invoice")).toBe(false);
  });

  it("keeps the restored number available for later revisions and shows amendment history", async () => {
    const restored = { ...original, status: "issued", items: replacement.items } satisfies InsuranceInvoice;
    const amendmentNumber = original.invoice_number + "-A01";
    mocks.rpc.mockImplementation(async (name: string) => ({
      data: name === "get_insurance_invoice_same_number_context" ? {
        mode: "amend", reason: null, subtotal: 40, replacement: null, amendments: [{
          amendment_number: amendmentNumber, created_at: "2026-11-02T07:10:00Z",
          reason: "Original reinstated", before: { items: original.items, subtotal: 40, vat: 2, total: 42 },
          after: { items: replacement.items, subtotal: 40, vat: 2, total: 42 },
        }],
      } : { is_locked: true, can_replace: false, subtotal: null, reason: null },
      error: null,
    }));

    openEditor(restored);
    expect(await screen.findByRole("button", { name: "Correct items on the same invoice" })).toBeEnabled();
    expect(screen.getByText("Invoice amendment history")).toBeInTheDocument();
    expect(screen.getByText(amendmentNumber)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Correct items and prices" })).not.toBeInTheDocument();
  });
});
