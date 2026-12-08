// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import QuickQuoteDialog from "@/components/customers/QuickQuoteDialog";
import type { SalesDoc } from "@/lib/salesStore";

const mocks = vi.hoisted(() => ({
  saveDraft: vi.fn(),
  makeEmptyDoc: vi.fn(),
  renderHtml: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
  changeOpen: vi.fn(),
}));

vi.mock("@/lib/salesStore", () => ({
  salesStore: { saveDraft: mocks.saveDraft },
  makeEmptyDoc: mocks.makeEmptyDoc,
  calculateTotals: () => ({ subtotal: 40, taxTotal: 2, discountTotal: 0, total: 42 }),
  cryptoRandom: () => "test-item-id",
}));
vi.mock("@/lib/pdfGenerator", () => ({
  getTemplateSettings: () => ({ vatRate: 5 }),
  getQuoteHtml: mocks.renderHtml,
}));
vi.mock("@/components/PdfPreviewDialog", () => ({
  default: ({ open, title, htmlContent, fileName }) => open
    ? <div role="region" aria-label={title} data-filename={fileName}>{htmlContent}</div>
    : null,
}));
vi.mock("sonner", () => ({ toast: { error: mocks.error, success: mocks.success } }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } }),
}));

const quoteId = "40000000-1240-4310-8000-000000000511";
const secondDraftId = "40000000-1240-4310-8000-000000000512";
const customerId = "40000000-1240-4310-8000-000000000301";
const savedNumber = "QT-2026-00010";
const localSuggestion = "QT-2026-00008";

function renderQuote() {
  function CustomerScreen() {
    const [open, setOpen] = useState(true);
    return (
      <QuickQuoteDialog
        open={open}
        onOpenChange={(next) => { mocks.changeOpen(next); setOpen(next); }}
        customerId={customerId}
        customerName="Existing customer"
        customerPhone="00000000"
        defaultPlate="QA 101"
        defaultVehicleInfo="QA vehicle"
      />
    );
  }
  return render(
    <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <CustomerScreen />
    </MemoryRouter>,
  );
}

function completeLine() {
  fireEvent.change(screen.getByPlaceholderText("Description"), { target: { value: "Part A" } });
  fireEvent.change(screen.getByPlaceholderText("Quantity"), { target: { value: "2" } });
  fireEvent.change(screen.getByPlaceholderText("Price"), { target: { value: "20" } });
}

function saveQuote() {
  fireEvent.click(screen.getByRole("button", { name: "Save quote and preview PDF" }));
}

beforeEach(() => {
  vi.resetAllMocks();
  const draft = { id: quoteId, type: "quote", date: "2026-12-02", number: localSuggestion };
  mocks.makeEmptyDoc.mockReturnValueOnce(draft).mockReturnValue({ ...draft, id: secondDraftId });
  mocks.renderHtml.mockReturnValue("rendered quote PDF");
});
afterEach(cleanup);

describe("quick quote PDF confirmation", () => {
  it("waits for the saved quote and prints its cloud-assigned number", async () => {
    let confirmSave!: (doc: SalesDoc) => void;
    mocks.saveDraft.mockReturnValueOnce(new Promise<SalesDoc>((resolve) => { confirmSave = resolve; }));
    renderQuote();
    completeLine();
    saveQuote();
    expect(mocks.saveDraft).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      id: quoteId,
      type: "quote",
      customerId,
      customerName: "Existing customer",
      customerPhone: "00000000",
      vehicle: { make: "QA vehicle", plate: "QA 101" },
      items: [expect.objectContaining({ description: "Part A", quantity: 2, unitPrice: 20, tax: 5 })],
      subtotal: 40,
      taxTotal: 2,
      total: 42,
    }), { allocateQuoteNumber: true });
    const pendingButton = screen.getByRole<HTMLButtonElement>("button", { name: /Saving/ });
    expect(pendingButton.disabled).toBe(true);
    expect(mocks.changeOpen).not.toHaveBeenCalled();
    expect(mocks.success).not.toHaveBeenCalled();
    expect(mocks.renderHtml).not.toHaveBeenCalled();
    fireEvent.click(pendingButton);
    expect(mocks.saveDraft).toHaveBeenCalledTimes(1);

    await act(async () => {
      confirmSave({ ...mocks.saveDraft.mock.calls[0][0], number: savedNumber });
    });
    expect(await screen.findByRole("region", { name: `Quote ${savedNumber}` })).toHaveProperty("textContent", "rendered quote PDF");
    expect(screen.getByRole("region").getAttribute("data-filename")).toBe(savedNumber);
    expect(mocks.renderHtml).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      quoteNumber: savedNumber,
      invoiceNumber: savedNumber,
      total: 42,
    }), "en");
    expect(mocks.changeOpen).toHaveBeenCalledWith(false);
    expect(mocks.success).toHaveBeenCalledWith(`Quote ${savedNumber} saved`);
  });

  it("keeps the same quote ID after an unconfirmed save and never opens a PDF for the failed attempt", async () => {
    mocks.saveDraft.mockRejectedValueOnce(new Error("network"));
    mocks.saveDraft.mockImplementationOnce(async (doc) => ({ ...doc, number: savedNumber }));
    renderQuote();
    completeLine();
    saveQuote();
    await waitFor(() => expect(mocks.error).toHaveBeenCalledWith("Could not confirm the quote was saved. Try again."));
    expect(mocks.renderHtml).not.toHaveBeenCalled();
    expect(mocks.changeOpen).not.toHaveBeenCalled();
    expect(mocks.success).not.toHaveBeenCalled();
    expect(screen.getByDisplayValue("Part A")).toBeTruthy();

    saveQuote();
    expect(await screen.findByRole("region", { name: `Quote ${savedNumber}` })).toBeTruthy();
    expect(mocks.makeEmptyDoc).toHaveBeenCalledTimes(2);
    expect(mocks.saveDraft).toHaveBeenCalledTimes(2);
    expect(mocks.saveDraft.mock.calls.map(([doc]) => doc.id)).toEqual([quoteId, quoteId]);
    expect(mocks.renderHtml).toHaveBeenCalledTimes(1);
  });
});
