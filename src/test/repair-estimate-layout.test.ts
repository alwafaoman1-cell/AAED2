// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { buildEstimatePdfHtml } from "@/lib/estimatePdf";
import { getInsuranceEstimateHtml, type InsuranceEstimateData } from "@/lib/pdfGenerator";
import { getClaimEstimateHtml } from "@/lib/insurancePdfTemplates";
import type { UnifiedEstimate } from "@/lib/unifiedEstimates";
import { sanitizePdfHtml } from "@/lib/safeHtml";

const number = "EST-DEMO-001";
const estimate = {
  number, issueDate: "2026-12-14", customerName: "Demo customer",
  insuranceCompany: "Demo insurance", claimNumber: "CLAIM-009",
  vehiclePlate: "DE 4202", vehicleInfo: "Example 2022", customFields: [],
  docType: "quote", template: "default",
  items: [{ description: "Headlamp", quantity: 2, unitPrice: 100, discount: 10, tax: 5 }],
  subtotal: 200, discountTotal: 20, taxTotal: 9, total: 189,
} satisfies InsuranceEstimateData;

const supplementary = {
  estimate_number: number, estimate_type: "supplementary", status: "draft",
  estimate_date: estimate.issueDate, vat_enabled: true, vat_rate: 5,
  vehicle: { brand: "Example", plate_number: "4202", plate_letters: "DE", vin_number: "TEST-VIN" },
  customer: { name: estimate.customerName }, work_order: { order_number: "WO-DEMO" },
  claim: { claim_number: estimate.claimNumber, insurance_company: estimate.insuranceCompany },
  items: [{ category: "labor", description_ar: "إصلاح", description_en: "Repair", quantity: 1,
    unit_price: 100, line_subtotal: 100, vat_amount: 5, line_total: 105 }],
  subtotal: 100, vat_amount: 5, total: 105, internal_notes: "INTERNAL",
} as UnifiedEstimate;

function parse(html: string) {
  return new DOMParser().parseFromString(sanitizePdfHtml(html), "text/html");
}

describe("one repair estimate template", () => {
  it.each(["ar", "en"] as const)("uses the same A4 structure in %s with document-specific rows", lang => {
    const claim = getClaimEstimateHtml({
      estimateNumber: number, date: estimate.issueDate, incidentDate: "2026-12-08",
      claimNumber: estimate.claimNumber, insuranceCompany: estimate.insuranceCompany,
      vehicle: { plate: estimate.vehiclePlate }, estimationType: "upl",
      uplItems: [{ description: "Labor", quantity: 2, unit_price: 100 }],
    }, lang);
    const sources = [claim, getInsuranceEstimateHtml(estimate, lang), buildEstimatePdfHtml(supplementary, lang)];
    const documents = sources.map(parse);
    for (const doc of documents) {
      expect(doc.documentElement.dir).toBe(lang === "ar" ? "rtl" : "ltr");
      expect(doc.querySelectorAll('.page[data-pdf-fixed-form="repair-estimate"]')).toHaveLength(1);
      expect(doc.querySelector(".header .number")?.textContent).toBe(number);
      expect(doc.querySelector(".header .date")?.textContent).toBe("14/12/2026");
      expect(doc.querySelector(".vehicle-plate")?.textContent).toBe(estimate.vehiclePlate);
      expect(doc.querySelector(".insurance-banner")?.textContent).toContain(estimate.claimNumber);
      expect(doc.querySelector("[data-pdf-continuation-header]")?.textContent).toContain(number);
      expect(doc.querySelector(".totals-box[data-pdf-keep-together]")).not.toBeNull();
      if (lang === "en") expect(doc.body.textContent).not.toMatch(/[\u0600-\u06ff]/);
    }
    expect(documents[0].querySelector(".info-grid")?.textContent).toContain("2026-12-08");
    expect(documents.map(doc => doc.querySelectorAll("thead th").length)).toEqual([5, 7, 8]);
    expect(documents.map(doc => doc.querySelector(".totals-row.total .amount")?.textContent))
      .toEqual(["200.000 OMR", "189.000 OMR", "105.000 OMR"]);
    expect(documents[1].querySelector("tbody td:last-child")?.textContent).toBe("180.000 OMR");
    expect(documents[2].body.textContent).toContain("TEST-VIN");
    expect(documents[2].body.textContent).toContain("WO-DEMO");
    expect(documents[2].body.textContent).not.toContain("INTERNAL");
  });

  it("uses persisted amounts, preserves line counts and does not invent a claim for standalone estimates", () => {
    const standalone = parse(buildEstimatePdfHtml({
      ...supplementary, estimate_type: "independent", claim: null, work_order: null,
      subtotal: 300, vat_amount: 15, total: 315,
      items: Array.from({ length: 60 }, (_, i) => ({ ...supplementary.items![0], description_en: `Line ${i + 1}` })),
    }, "en"));
    expect(standalone.querySelector(".insurance-banner")).toBeNull();
    expect(standalone.querySelectorAll("tbody tr")).toHaveLength(60);
    expect(standalone.querySelector("tbody tr:last-child .desc")?.textContent).toBe("Line 60");
    expect(standalone.querySelector(".totals-row.total .amount")?.textContent).toBe("315.000 OMR");
    const withoutClaim = parse(getInsuranceEstimateHtml({ ...estimate, claimNumber: "" }, "en"));
    expect(withoutClaim.querySelector(".insurance-banner")?.textContent).not.toContain(number);
    expect(withoutClaim.body.textContent).not.toContain("Claim #");
  });

  it("treats values as text before sanitization and keeps automatic estimates unsigned", () => {
    const unsafe = '<em id="unsafe">Example</em>';
    const html = getClaimEstimateHtml({
      estimateNumber: unsafe, date: estimate.issueDate, claimNumber: estimate.claimNumber,
      insuranceCompany: estimate.insuranceCompany, customerName: unsafe,
      vehicle: {}, estimationType: "auto", lumpSumAmount: 100, notes: unsafe,
    }, "en");
    const doc = new DOMParser().parseFromString(html, "text/html");
    expect(doc.querySelector("#unsafe")).toBeNull();
    expect(doc.querySelector(".notes-box")?.textContent).toContain(unsafe);
    expect(doc.querySelector(".signature-area")).toBeNull();
  });
});
