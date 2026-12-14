// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import type { PortalDelivery } from "@/lib/portalDelivery";

const api = vi.hoisted(() => ({
  rpc: vi.fn(), language: "en", intake: vi.fn(), photos: vi.fn(), convert: vi.fn(),
}));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: api.rpc, auth: { onAuthStateChange: vi.fn() } } }));
vi.mock("@/lib/vehicleSignatureMedia", () => ({ loadUnifiedVehiclePortalMedia: api.intake, readPortalDeliveryPhotos: api.photos }));
vi.mock("@/lib/deliveryIdentityImages", () => ({ prepareDeliveryIdentity: api.convert }));
vi.mock("@/lib/vehicleIntakeReceipt", () => ({ buildIntakeReceiptHtml: vi.fn() }));
vi.mock("react-i18next", async (importOriginal) => ({
  ...await importOriginal<typeof import("react-i18next")>(),
  useTranslation: () => ({ i18n: { language: api.language } }),
}));
vi.mock("@/components/ElectronicSignaturePad", () => ({ default: ({ onChange, value }: { onChange: (v: string) => void; value: string }) =>
  <button type="button" onClick={() => onChange("data:image/png;base64,AA==")}>{value ? "Ink" : "Draw"}</button> }));
vi.mock("@/components/PdfPreviewDialog", () => ({ default: ({ open, htmlContent, allowShare, allowDataExport }: { open: boolean; htmlContent: string; allowShare: boolean; allowDataExport: boolean }) =>
  open ? <output data-testid="pdf" data-share={String(allowShare)} data-export={String(allowDataExport)}>{htmlContent}</output> : null }));
import UnifiedVehicleCustomerPortal from "@/pages/public/UnifiedVehicleCustomerPortal";

const id = "00000000-0000-4000-8000-000000000111";
const card = "data:image/jpeg;base64,/9j/2Q==";
const signedAt = "2026-12-13T07:00:00Z";
let row: PortalDelivery, enabled: boolean, failReadback: boolean;
const mount = (hash = "#delivery=" + id) => render(
  <MemoryRouter initialEntries={["/customer/vehicle/synthetic" + hash]}>
    <Routes><Route path="/customer/vehicle/:token" element={<UnifiedVehicleCustomerPortal />} /></Routes>
  </MemoryRouter>
);
async function unlock() {
  const ar = api.language === "ar";
  fireEvent.change(screen.getByLabelText(ar ? "رقم اللوحة" : "Plate digits"), { target: { value: "1122" } });
  fireEvent.change(screen.getByLabelText(ar ? "حروف اللوحة" : "Plate letters"), { target: { value: "BA" } });
  fireEvent.click(screen.getByRole("button", { name: ar ? "فتح البوابة" : "Open portal" }));
  await screen.findByText("Test Customer");
}
const approveButton = () => screen.getByRole("button", { name: /Sign and confirm vehicle receipt|توقيع وتأكيد استلام المركبة/ });
function sign() {
  fireEvent.click(screen.getByText("Draw"));
  fireEvent.click(screen.getByRole("checkbox", { name: /I confirm that|أؤكد أنني/ }));
}

beforeEach(() => {
  vi.clearAllMocks(); api.language = "en"; enabled = true; failReadback = false;
  row = { handover_id: id, entry_id: "00000000-0000-4000-8000-000000000112", receipt_number: "VH-TEST", entry_number: "ENT-TEST",
    digest: "a".repeat(64), vehicle: "Test Car", plate: "BA 1122", delivered_at: "2026-12-13T04:00:00Z",
    work_summary: "Paint correction", vehicle_condition: "Ready", mileage_out: "0", declaration_ar: "إقرار تجريبي", declaration_en: "Test declaration",
    satisfaction_notes: "Recorded notes", warranty_notes: "Warranty details", parts_replaced: null, workshop_representative: null,
    recipient_name: "Previous recipient", recipient_phone: "00000000", recipient_id_number: "00100", has_delivery_photos: true,
    signed_at: null, can_view_document: false, photo_order_id: null };
  api.intake.mockResolvedValue({ data: { revision: 2, unavailable_count: 0, media: [] } });
  api.photos.mockResolvedValue([{ id: "photo", url: "https://example.invalid/delivery.png", caption: "Saved vehicle photo" }]);
  api.convert.mockResolvedValue([card]);
  let confirmation: Record<string, unknown>;
  api.rpc.mockImplementation(async (rpc: string, args: Record<string,unknown>) => {
    if (rpc === "customer_vehicle_portal_unlock") return { data: { session: "session", expires_at: null } };
    if (rpc === "customer_vehicle_portal_read") return { data: {
      vehicle: { make: "Test", plate_number: "1122", plate_letters: "BA" }, customer: { name: "Test Customer" },
      entries: [{ id: row.entry_id, entry_number: row.entry_number, revision: 2, signed: true }],
      order: { enabled: true, id: "different", tracking: { photos: [{ url: "https://example.invalid/wrong.png", caption: "Other visit" }] } },
      delivery: { enabled, receipt_number: row.receipt_number, recipient_name: row.recipient_name },
    } };
    if (rpc === "customer_vehicle_portal_delivery") return { data: { ...row } };
    if (rpc === "customer_vehicle_portal_confirm_delivery") {
      confirmation = { ...row, signed_at: signedAt, signed_language: args.p_language, signature_data_url: args.p_signature, identity_images: args.p_identity_images,
        recipient_name: args.p_name, recipient_phone: args.p_phone, recipient_id_number: args.p_id_number };
      return { data: { handover_id: id, digest: row.digest, signed_at: signedAt } };
    }
    if (rpc === "customer_vehicle_portal_delivery_document") return { data: failReadback ? { ...confirmation, entry_id: "mismatch" } : confirmation };
    throw new Error("Unexpected call " + rpc);
  });
});
afterEach(cleanup);

describe("customer portal delivery handoff", () => {
  it("focuses the linked delivery without centering a visible heading under the phone toolbar", async () => {
    const focus = vi.spyOn(HTMLElement.prototype, "focus");
    const previous = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollIntoView");
    const scroll = vi.fn();
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value: scroll });
    try {
      mount();
      await unlock();
      const heading = await screen.findByRole("heading", { name: "Vehicle delivery confirmation" });
      expect(heading).toHaveFocus();
      expect(focus).toHaveBeenCalledWith({ preventScroll: true });
      expect(scroll).toHaveBeenCalledWith({ block: "nearest", inline: "nearest" });
    } finally {
      focus.mockRestore();
      if (previous) Object.defineProperty(HTMLElement.prototype, "scrollIntoView", previous);
      else Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
    }
  });

  it.each(["ar", "en"])("opens the right approved visit after verification and signs the corrected recipient in %s", async language => {
    api.language = language; mount();
    expect(api.rpc).not.toHaveBeenCalled(); expect(api.photos).not.toHaveBeenCalled();
    expect(screen.queryByDisplayValue("00100")).toBeNull();
    await unlock();
    expect(await screen.findByDisplayValue("00100")).toBeVisible();
    expect(screen.getByText("0")).toBeVisible();
    expect(screen.getByText(language === "ar" ? "إقرار تجريبي" : "Test declaration")).toBeVisible();
    expect(screen.getByText("Warranty details")).toBeVisible();
    expect(screen.getByText("Recorded notes")).toBeVisible();
    expect(api.photos).toHaveBeenCalledWith("synthetic", "session", row.entry_id, id);
    expect(await screen.findByAltText("Saved vehicle photo")).toBeVisible();
    expect(screen.queryByText("Other visit")).toBeNull();
    sign(); expect(approveButton()).toBeEnabled();
    fireEvent.click(screen.getByRole("checkbox", { name: /Someone else|استلم المركبة شخص آخر/ }));
    expect(screen.getByText("Draw")).toBeVisible();
    expect(screen.queryByDisplayValue("00100")).toBeNull();
    for (const [label, value] of [[/Recipient's full name|اسم المستلم الكامل/, "New Person"], [/Phone number|رقم الهاتف/, "٩٧٠٠٠٠٠٠"], [/ID number|رقم البطاقة/, "٠٠١٢٣"]] as const) {
      fireEvent.change(screen.getByLabelText(label), { target: { value } });
    }
    sign();
    fireEvent.change(screen.getByLabelText(/ID file|ملف الهوية/), { target: { files: [new File(["fixture"], "id.pdf", { type: "application/pdf" })] } });
    await screen.findByAltText(/Card preview|معاينة البطاقة/);
    expect(approveButton()).toBeDisabled(); expect(screen.getByText("Draw")).toBeVisible();
    expect(api.rpc.mock.calls.some(([name]) => name.includes("confirm_delivery"))).toBe(false);
    sign(); const submit = approveButton(); fireEvent.click(submit); fireEvent.click(submit);
    const preview = await screen.findByTestId("pdf");
    expect(preview).toHaveAttribute("data-share", "false");
    expect(preview).toHaveAttribute("data-export", "false");
    for (const value of [card, "New Person", "00123", "97000000", "VH-TEST"]) expect(preview.textContent).toContain(value);
    expect(preview.textContent).not.toContain("Previous recipient");
    expect(api.rpc.mock.calls.filter(([name]) => name.includes("confirm_delivery"))).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: /Lock portal|قفل البوابة/ }));
    expect(screen.queryByTestId("pdf")).toBeNull();
  });
  it("does not open a later handover for a stale link", async () => {
    mount("#delivery=00000000-0000-4000-8000-000000000222"); await unlock();
    await screen.findByText(/record changed/i);
    expect(api.photos).not.toHaveBeenCalled(); expect(screen.queryByText("Draw")).toBeNull();
    expect(screen.queryByText("Previous recipient")).toBeNull();
  });
  it("does not load a disabled handover", async () => {
    enabled = false; mount(); await unlock();
    expect(screen.getByText(/This handover is not available/)).toBeVisible();
    expect(api.rpc).toHaveBeenCalledTimes(2); expect(api.photos).not.toHaveBeenCalled();
  });
  it("refuses to show a successful preview from a different visit", async () => {
    failReadback = true; mount(); await unlock(); await screen.findByDisplayValue("00100");
    sign(); fireEvent.click(approveButton());
    expect(await screen.findByText(/record changed/i)).toBeVisible();
    expect(screen.queryByText(/Saving and checking/)).toBeNull();
    expect(screen.getByRole("button", { name: /Refresh delivery status/ })).toBeEnabled();
    expect(screen.queryByTestId("pdf")).toBeNull(); expect(screen.queryByText("Receipt confirmed")).toBeNull();
  });
  it("does not show the new ID or request another signature in a different session", async () => {
    row.signed_at = signedAt; mount(); await unlock();
    await waitFor(() => expect(screen.getByText("Receipt confirmed")).toBeVisible());
    expect(screen.queryByText("Draw")).toBeNull(); expect(screen.queryByTestId("pdf")).toBeNull();
    expect(api.rpc.mock.calls.some(([name]) => name.endsWith("delivery_document"))).toBe(false);
  });
});
