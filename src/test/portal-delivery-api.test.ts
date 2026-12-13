import { createCanvas } from "@napi-rs/canvas";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  confirmPortalDelivery, deliveryRecipient, readPortalDelivery, readPortalDeliveryDocument,
  type DeliveryConfirmation, type PortalDelivery, type PortalDeliveryDocument,
} from "@/lib/portalDelivery";

const rpc = vi.hoisted(() => vi.fn());
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc } }));

const token = "synthetic-portal", session = "synthetic-session";
const handover = "10000000-0000-4000-8000-000000000001";
const entry = "20000000-0000-4000-8000-000000000002";
const scope = { p_token: token, p_session: session, p_handover_id: handover };
const row: PortalDelivery = {
  entry_id: entry, handover_id: handover, entry_number: "ENT-TEST", receipt_number: "VH-TEST",
  digest: "a".repeat(64), delivered_at: "2026-11-15T12:00:00Z", vehicle: "Sample", plate: "XX 0000",
  recipient_name: "Original recipient", recipient_phone: "00000000", recipient_id_number: "00000",
  mileage_out: "0", vehicle_condition: "Condition", work_summary: "Work", parts_replaced: null,
  warranty_notes: "Terms", satisfaction_notes: null, workshop_representative: null,
  declaration_ar: "إقرار", declaration_en: "Declaration", signed_at: null, can_view_document: false,
  has_delivery_photos: false, photo_order_id: null,
};
const signed = { ...row, signed_at: "2026-11-15T12:03:00Z", can_view_document: true };
const stamp = { handover_id: handover, digest: row.digest, signed_at: signed.signed_at };
const recipient = { recipient_name: "New recipient", recipient_phone: "+96800000000", recipient_id_number: "00123A" };
const sample = createCanvas(40, 24);
sample.getContext("2d").fillRect(0, 0, 20, 10);
const front = sample.toDataURL("image/jpeg");
sample.getContext("2d").fillStyle = "white";
sample.getContext("2d").fillRect(20, 10, 20, 10);
const back = sample.toDataURL("image/jpeg");
const input: DeliveryConfirmation = {
  recipient_name: "  New recipient  ", recipient_phone: " +٩٦٨ (۰۰۰۰) ٠٠-٠٠ ", recipient_id_number: " ٠۰١۲٣A ",
  consent: true, language: "ar", signature: sample.toDataURL("image/png"), images: [front, back],
};
const document: PortalDeliveryDocument = {
  ...signed, ...recipient, signature_data_url: input.signature, signed_language: "ar", identity_images: input.images,
};
const respond = (data: unknown) => rpc.mockResolvedValueOnce({ data, error: null });
const confirm = (overrides: Partial<DeliveryConfirmation> = {}) => confirmPortalDelivery(token, session, row, { ...input, ...overrides });
beforeEach(() => { rpc.mockReset(); });

describe("customer delivery RPC scope and document access", () => {
  it("reads the exact approved receipt using the locked portal session", async () => {
    respond(row);
    await expect(readPortalDelivery(token, session, handover, row.receipt_number)).resolves.toEqual(row);
    expect(rpc).toHaveBeenCalledExactlyOnceWith("customer_vehicle_portal_delivery", scope);
  });

  it("stops malformed link targets before querying", async () => {
    await expect(readPortalDelivery(token, session, "not-a-uuid", row.receipt_number)).rejects.toMatchObject({ code: "changed" });
    await expect(readPortalDelivery(token, session, null, "")).rejects.toMatchObject({ code: "changed" });
    expect(rpc).not.toHaveBeenCalled();
  });

  it.each([{ handover_id: entry }, { entry_id: null }, { receipt_number: "VH-OTHER" }, { digest: "invalid" }, { signed_at: "invalid" }])(
    "rejects mismatched or incomplete delivery details %j", async mismatch => {
      respond({ ...row, ...mismatch });
      await expect(readPortalDelivery(token, session, handover, row.receipt_number)).rejects.toMatchObject({ code: "changed" });
    });

  it("does not request ID images before signing or from another viewer's session", async () => {
    for (const denied of [{ ...row, can_view_document: true }, { ...signed, can_view_document: false }]) {
      await expect(readPortalDeliveryDocument(token, session, denied)).rejects.toMatchObject({ code: "unavailable" });
    }
    expect(rpc).not.toHaveBeenCalled();
  });

  it("honors the server session check even with a prior document grant", async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { message: "PORTAL_SESSION_INVALID" } });
    await expect(readPortalDeliveryDocument(token, session, signed)).rejects.toMatchObject({ code: "session" });
    expect(rpc).toHaveBeenCalledExactlyOnceWith("customer_vehicle_portal_delivery_document", scope);
  });
});

describe("delivery recipient signature and independent readback", () => {
  it("normalizes Arabic and Persian digits without losing leading zeros and verifies the signed document before preview", async () => {
    expect(deliveryRecipient(input)).toEqual(recipient);
    respond(stamp); respond(document);
    const result = await confirm();
    expect(result.document).toEqual(document);
    expect(result.confirmed.signed_at).toBe(stamp.signed_at);
    expect(rpc.mock.calls).toEqual([
      ["customer_vehicle_portal_confirm_delivery", {
        ...scope, p_digest: row.digest, p_name: recipient.recipient_name, p_phone: recipient.recipient_phone,
        p_id_number: recipient.recipient_id_number, p_signature: input.signature, p_identity_images: input.images,
        p_language: "ar", p_consent: true,
      }],
      ["customer_vehicle_portal_delivery_document", scope],
    ]);
  });

  it.each([
    { recipient_name: " " }, { recipient_phone: "not a phone" }, { recipient_id_number: "" },
    { recipient_id_number: "0\n01" }, { consent: false }, { signature: "" },
    { images: ["data:application/pdf;base64,JVBERg=="] }, { images: [front, back, front] },
  ])("does not submit incomplete or unsafe input (%#)", async overrides => {
    await expect(confirm(overrides)).rejects.toThrow();
    expect(rpc).not.toHaveBeenCalled();
  });

  it("does not request a second confirmation on an already signed delivery", async () => {
    await expect(confirmPortalDelivery(token, session, signed, input)).rejects.toThrow();
    expect(rpc).not.toHaveBeenCalled();
  });

  it.each([null, { ...stamp, handover_id: entry }, { ...stamp, digest: "b".repeat(64) }, { ...stamp, signed_at: "invalid" }])(
    "rejects inconsistent confirmation metadata before reading private images (%#)", async result => {
      respond(result);
      await expect(confirm()).rejects.toMatchObject({ code: "changed" });
      expect(rpc).toHaveBeenCalledTimes(1);
    });

  it("does not retry a stale handover or render a document after a conflict", async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { message: "PORTAL_DELIVERY_CHANGED" } });
    await expect(confirm()).rejects.toMatchObject({ code: "changed" });
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it.each([
    { entry_id: handover }, { receipt_number: "VH-OTHER" }, { handover_id: entry }, { signed_at: row.delivered_at },
    { digest: "b".repeat(64) }, { recipient_name: row.recipient_name }, { recipient_phone: row.recipient_phone },
    { recipient_id_number: row.recipient_id_number }, { signed_language: "en" }, { signature_data_url: createCanvas(20, 20).toDataURL("image/png") },
    { identity_images: [back, front] }, { identity_images: [front] }, { identity_images: null },
  ])("refuses a preview if the independent read differs from the signed submission (%#)", async mismatch => {
    respond(stamp); respond({ ...document, ...mismatch });
    await expect(confirm()).rejects.toMatchObject({ code: "changed" });
    expect(rpc).toHaveBeenCalledTimes(2);
  });

  it("never returns a local substitute when the read after signing fails", async () => {
    respond(stamp);
    rpc.mockResolvedValueOnce({ data: null, error: { message: "PORTAL_SESSION_INVALID" } });
    await expect(confirm()).rejects.toMatchObject({ code: "session" });
    expect(rpc).toHaveBeenCalledTimes(2);
  });
});
