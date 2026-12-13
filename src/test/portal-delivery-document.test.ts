// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import type { PortalDeliveryDocument } from "@/lib/portalDelivery";
import { buildPortalDeliveryDocument, deliveryConfirmationText } from "@/lib/portalDeliveryDocument";
import { sanitizePdfHtml } from "@/lib/safeHtml";

const sample: PortalDeliveryDocument = {
  handover_id: "00000000-0000-4000-8000-000000000011", entry_id: "00000000-0000-4000-8000-000000000012", digest: "a".repeat(64),
  receipt_number: "VH-TEST-0081", entry_number: "ENT-TEST-0037", delivered_at: "2026-11-03T22:55:00Z",
  vehicle: "Test vehicle", plate: "QA 0000", mileage_out: "0", vehicle_condition: "Inspected",
  work_summary: "Replaced trim", parts_replaced: "Exterior trim", warranty_notes: "Recorded terms",
  satisfaction_notes: "Recorded notes", workshop_representative: "Test employee",
  declaration_ar: "إقرار الورشة المحفوظ", declaration_en: "Saved workshop declaration",
  recipient_name: "Test recipient", recipient_phone: "+96800000000", recipient_id_number: "0001234",
  signature_data_url: "data:image/png;base64,iVBORw0KGgo=", signed_at: "2026-11-04T00:03:00Z", signed_language: "ar",
  identity_images: ["data:image/jpeg;base64,/9j/2Q==", "data:image/jpeg;base64,/9j/AA=="],
};

function preview(snapshot: PortalDeliveryDocument, language: "ar" | "en") {
  const html = buildPortalDeliveryDocument(snapshot, language);
  return new DOMParser().parseFromString(sanitizePdfHtml(html), "text/html");
}

describe("protected recipient handover document", () => {
  it.each(["ar", "en"] as const)("shows the frozen confirmation, all identity pages and the actual signer in %s", language => {
    const doc = preview(sample, language);
    const text = doc.body.textContent;
    expect(doc.documentElement.dir).toBe(language === "ar" ? "rtl" : "ltr");
    expect(doc.querySelector(".reference strong")?.textContent).toBe(sample.receipt_number);
    for (const internal of [sample.handover_id, sample.entry_id, sample.digest]) expect(doc.documentElement.outerHTML).not.toContain(internal);
    expect(doc.querySelectorAll(".page")).toHaveLength(1);
    expect(doc.querySelector("[data-pdf-continuation-header]")).toBeTruthy();
    expect(doc.querySelector(".signature img")?.getAttribute("src")).toBe(sample.signature_data_url);
    expect([...doc.querySelectorAll(".attachments img")].map(image => image.getAttribute("src"))).toEqual(sample.identity_images);
    expect(Array.from(doc.querySelectorAll(".fields bdi"), node => node.textContent)).toContain("0");
    for (const value of [
      sample.entry_number, sample.vehicle, sample.plate, sample.vehicle_condition, sample.work_summary, sample.parts_replaced,
      sample.warranty_notes, sample.satisfaction_notes, sample.workshop_representative, sample.recipient_name, sample.recipient_phone,
      sample.recipient_id_number, "2026-11-04  ·  02:55", "2026-11-04  ·  04:03", deliveryConfirmationText[language],
    ]) expect(text).toContain(value);
    expect(text).toContain(language === "en" ? sample.declaration_en : sample.declaration_ar);
    expect(text).not.toContain(language === "en" ? sample.declaration_ar : sample.declaration_en);
    if (language === "en") expect(doc.documentElement.outerHTML).not.toMatch(/[\u0600-\u06ff]/);
  });

  it("omits optional ID images without inserting a blank page or losing the signature", () => {
    const doc = preview({ ...sample, identity_images: [], mileage_out: null }, "en");
    expect(doc.querySelector(".attachments")).toBeNull();
    expect(doc.querySelectorAll("img")).toHaveLength(1);
    expect(doc.querySelector(".signature img")).toBeTruthy();
    expect(doc.body.textContent).not.toContain("null");
  });

  it("keeps every character of extended notes in separately pageable blocks", () => {
    const notes = "Line of text & details\n".repeat(53) + "test".repeat(400);
    const doc = preview({ ...sample, work_summary: notes }, "en");
    const blocks = Array.from(doc.querySelectorAll(".detail")).filter(block => block.querySelector("strong")?.textContent?.startsWith("Work completed"));
    expect(blocks.length).toBeGreaterThan(3);
    expect(blocks.map(block => block.querySelector("p")?.textContent).join("")).toBe(notes);
    expect(blocks.every(block => block.hasAttribute("data-pdf-keep-together"))).toBe(true);
  });

  it("treats every saved value as text, including markup in the recipient and declaration", () => {
    const markup = '<img src="https://invalid.example/track"><script>bad()</script>';
    const html = buildPortalDeliveryDocument({ ...sample, recipient_name: markup, declaration_en: markup, receipt_number: markup }, "en");
    expect(html).not.toContain("<script>");
    const doc = new DOMParser().parseFromString(html, "text/html");
    expect(doc.body.textContent).toContain(markup);
    expect(doc.querySelectorAll("img")).toHaveLength(3);
    expect(doc.querySelector("link,iframe,script,svg,object")).toBeNull();
  });

  it.each(["https://invalid.example/photo.jpg", "blob:1234", "data:image/svg+xml;base64,AAAA", 'data:image/jpeg;base64,/9j/" onload="bad()', "data:image/jpeg;base64,a"])("rejects unsupported image input %s", src => {
    expect(() => buildPortalDeliveryDocument({ ...sample, identity_images: [src] }, "ar")).toThrow("INVALID_DELIVERY_IMAGE");
    expect(() => buildPortalDeliveryDocument({ ...sample, signature_data_url: src }, "en")).toThrow("INVALID_DELIVERY_IMAGE");
  });

  it("refuses to silently drop a third identity page", () => {
    expect(() => buildPortalDeliveryDocument({ ...sample, identity_images: [...sample.identity_images, sample.identity_images[0]] }, "en")).toThrow("INVALID_DELIVERY_IMAGE");
  });
});
