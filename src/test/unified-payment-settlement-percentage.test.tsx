// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import UnifiedAddPaymentDialog from "@/components/payments/UnifiedAddPaymentDialog";
import i18n from "@/i18n";
import { calculateInsuranceSettlementPercentage } from "@/lib/insuranceSettlementPayment";
import type { PaymentTarget } from "@/lib/paymentTargets";

const mocks = vi.hoisted(() => ({
  createPayment: vi.fn(),
  getBalance: vi.fn(),
  filters: vi.fn(),
  toast: vi.fn(),
  refreshSalesInvoice: vi.fn(),
  addSalesPayment: vi.fn(),
  role: "admin",
}));

vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ hasRole: (...roles: string[]) => roles.includes(mocks.role) }) }));
vi.mock("@/hooks/useClaimPayments", () => ({ useCreateClaimPayment: () => ({ mutateAsync: mocks.createPayment }) }));
vi.mock("@/lib/salesStore", () => ({ salesStore: { refreshOne: mocks.refreshSalesInvoice, addPayment: mocks.addSalesPayment } }));
vi.mock("sonner", () => ({ toast: { error: mocks.toast, info: vi.fn(), success: vi.fn() } }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: async () => ({ data: "tenant", error: null }),
    from: (table: string) => {
      expect(table).toBe("insurance_invoices");
      const flow = { select: () => flow, eq: (field: string, value: string) => { mocks.filters(field, value); return flow; },
        maybeSingle: () => mocks.getBalance() };
      return flow;
    },
  },
}));

const invoice: PaymentTarget = {
  kind: "insurance_claim", id: "invoice", claimId: "claim", invoiceId: "invoice", number: "INV-1", customerId: null,
  customerName: "Claim owner", vehicleId: null, vehiclePlate: null, workOrderId: null, insuranceCompanyId: "insurer",
  insuranceCompany: "Insurer", subtotal: 95.238, vat: 4.762, total: 100, paid: 30, remaining: 70,
};
const outstandingInvoice = { total: 100, paid_amount: 20, settlement_discount_amount: 0, status: "partial" };

function openDialog(target: PaymentTarget = invoice) {
  const client = new QueryClient();
  const onOpenChange = vi.fn();
  render(<QueryClientProvider client={client}><UnifiedAddPaymentDialog open initialTarget={target} lockInitialTarget
    onOpenChange={onOpenChange} /></QueryClientProvider>);
  return onOpenChange;
}

async function enableDiscount() {
  fireEvent.click(screen.getByRole("switch", { name: "إغلاق الفاتورة بخصم تسوية داخلي" }));
  const percentage = screen.getByRole("textbox", { name: "نسبة الخصم (%)" });
  await waitFor(() => expect(percentage).toBeEnabled());
  fireEvent.change(screen.getByRole("textbox", { name: "سبب الخصم *" }), { target: { value: "تسوية متفق عليها" } });
  return percentage;
}

beforeEach(async () => {
  await i18n.changeLanguage("ar");
  mocks.createPayment.mockReset().mockImplementation(async input => ({ ...input, id: "payment" }));
  mocks.getBalance.mockReset().mockResolvedValue({ data: outstandingInvoice, error: null });
  mocks.filters.mockClear();
  mocks.toast.mockClear();
  mocks.refreshSalesInvoice.mockReset().mockResolvedValue({ id: "cash-invoice" });
  mocks.addSalesPayment.mockReset().mockResolvedValue(undefined);
  mocks.role = "admin";
});

describe("insurance settlement percentage", () => {
  it("calculates the percentage on the invoice total and rounds a half baisa up", () => {
    expect(calculateInsuranceSettlementPercentage(110.005, 110.005, "10%")).toEqual({
      status: "calculated", discount: 11.001, payment: 99.004,
    });
    expect(calculateInsuranceSettlementPercentage(100, 80, "١٠٫٥٪")).toEqual({
      status: "calculated", discount: 10.5, payment: 69.5,
    });
    expect(calculateInsuranceSettlementPercentage(100, 5, "10")).toEqual({ status: "exceeds_balance" });
    expect(calculateInsuranceSettlementPercentage(0.01, 0.01, "1")).toEqual({ status: "zero_discount" });
    for (const invalid of ["", "-1", "0", "100", "1000", "10a", "1e1", "0.0001"]) {
      expect(calculateInsuranceSettlementPercentage(100, 80, invalid)).toEqual({ status: "invalid_percentage" });
    }
  });

  it("uses the current invoice balance and sends cash and the internal discount as separate amounts", async () => {
    const closed = openDialog();
    const percentage = await enableDiscount();
    fireEvent.change(percentage, { target: { value: "١٠٪" } });
    const amount = screen.getByRole("spinbutton", { name: "المبلغ" });
    expect(amount).toHaveValue(70);
    expect(amount).toHaveAttribute("readonly");
    expect(screen.getByText("10.000 ر.ع")).toBeVisible();
    expect(mocks.filters.mock.calls).toEqual(expect.arrayContaining([
      ["tenant_id", "tenant"], ["id", "invoice"], ["claim_id", "claim"],
    ]));

    fireEvent.click(screen.getByRole("button", { name: "حفظ الدفعة" }));
    await waitFor(() => expect(closed).toHaveBeenCalledWith(false));
    expect(mocks.createPayment).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      claim_id: "claim", offset_against_invoice_id: "invoice", amount: 70, status: "cleared",
      settlement_discount_amount: 10, settlement_discount_reason: "تسوية متفق عليها",
    }));
  });

  it("requires another review if the invoice balance changes immediately before saving", async () => {
    mocks.getBalance.mockResolvedValueOnce({ data: outstandingInvoice, error: null })
      .mockResolvedValue({ data: { ...outstandingInvoice, paid_amount: 25 }, error: null });
    openDialog();
    fireEvent.change(await enableDiscount(), { target: { value: "10" } });
    fireEvent.click(screen.getByRole("button", { name: "حفظ الدفعة" }));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith("تغيّرت قيمة الفاتورة أو رصيدها. راجع المبالغ الجديدة قبل الحفظ."));
    expect(screen.getByRole("spinbutton", { name: "المبلغ" })).toHaveValue(65);
    expect(mocks.createPayment).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "حفظ الدفعة" }));
    await waitFor(() => expect(mocks.createPayment).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      amount: 65, settlement_discount_amount: 10,
    })));
  });

  it("blocks a percentage which uses up the entire remaining balance", async () => {
    mocks.getBalance.mockResolvedValue({ data: { ...outstandingInvoice, paid_amount: 90 }, error: null });
    openDialog();
    fireEvent.change(await enableDiscount(), { target: { value: "10" } });
    expect(screen.getByRole("alert")).toHaveTextContent("يجب أن يكون الخصم أقل من الرصيد المتبقي");
    expect(screen.getByRole("button", { name: "حفظ الدفعة" })).toBeDisabled();
    expect(mocks.createPayment).not.toHaveBeenCalled();
  });

  it("keeps manual settlement available when the percentage is blank", async () => {
    openDialog();
    await enableDiscount();
    const amount = screen.getByRole("spinbutton", { name: "المبلغ" });
    expect(amount).toHaveValue(80);
    fireEvent.change(amount, { target: { value: "75" } });
    fireEvent.click(screen.getByRole("button", { name: "حفظ الدفعة" }));
    await waitFor(() => expect(mocks.createPayment).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      amount: 75, settlement_discount_amount: 5,
    })));
  });

  it("offers settlement only for an existing insurance invoice", async () => {
    await act(async () => { openDialog({ ...invoice, invoiceId: null }); });
    expect(screen.queryByRole("switch")).toBeNull();
    expect(mocks.getBalance).not.toHaveBeenCalled();
  });

  it("does not enable invoice settlement for regular insurance staff", async () => {
    mocks.role = "insurance";
    await act(async () => { openDialog(); });
    expect(screen.queryByRole("switch")).toBeNull();
    expect(mocks.getBalance).not.toHaveBeenCalled();
  });

  it("keeps the cash invoice on the existing sales payment service", async () => {
    const closed = openDialog({
      kind: "sales_invoice", id: "cash-invoice", invoiceId: "cash-invoice", claimId: null, number: "CSH-1",
      customerId: null, customerName: "Cash customer", vehicleId: null, vehiclePlate: null, workOrderId: null,
      total: 100, paid: 20, remaining: 80,
    });
    expect(screen.queryByRole("switch")).toBeNull();
    fireEvent.change(screen.getByRole("spinbutton", { name: "المبلغ" }), { target: { value: "30" } });
    await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: "حفظ الدفعة" }));
    await waitFor(() => expect(closed).toHaveBeenCalledWith(false));
    expect(mocks.addSalesPayment).toHaveBeenCalledExactlyOnceWith("cash-invoice", expect.objectContaining({ amount: 30, method: "cash" }));
    expect(mocks.createPayment).not.toHaveBeenCalled();
    expect(mocks.getBalance).not.toHaveBeenCalled();
  });

  it("shows English-only labels and OMR amounts in the English dialog", async () => {
    await i18n.changeLanguage("en");
    openDialog();
    fireEvent.click(screen.getByRole("switch", { name: "Close invoice with an internal settlement discount" }));
    const percentage = screen.getByRole("textbox", { name: "Discount percentage (%)" });
    await waitFor(() => expect(percentage).toBeEnabled());
    fireEvent.change(percentage, { target: { value: "10" } });
    expect(screen.getByRole("dialog")).toHaveAttribute("dir", "ltr");
    expect(screen.getByRole("dialog").textContent).not.toMatch(/\p{Script=Arabic}/u);
    expect(screen.getByText("10.000 OMR")).toBeVisible();
  });
});
