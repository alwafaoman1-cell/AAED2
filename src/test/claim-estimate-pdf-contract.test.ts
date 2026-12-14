import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { getClaimEstimateHtml } from "@/lib/insurancePdfTemplates";

const basePayload = {
  claimNumber: "CLAIM-PDF-001",
  estimateNumber: "ALW-26-00001",
  date: "2026-07-13",
  insuranceCompany: "Test Insurance",
  vehicle: {
    plate: "12345",
    make: "Toyota",
    model: "Camry",
    year: 2026,
    color: "White",
  },
  lumpSumAmount: 100,
};

describe("claim estimate PDF template", () => {
  it("does not stamp or badge automatic initial estimates as UPL or Lump Sum", () => {
    const html = getClaimEstimateHtml({
      ...basePayload,
      estimationType: "auto",
    });

    expect(html).toContain("Initial Estimate");
    expect(html).toContain("تقدير أولي تلقائي");
    expect(html).not.toContain('<div class="estimation-badge"><span>LUMP SUM</span></div>');
    expect(html).not.toContain('<div class="estimation-badge"><span>UPL</span></div>');
    expect(html).not.toContain("Workshop Stamp");
  });

  it("keeps badges and signature area for finalized UPL and Lump Sum estimate types", () => {
    const uplHtml = getClaimEstimateHtml({
      ...basePayload,
      estimationType: "upl",
      uplItems: [{ description: "Labour", quantity: 1, unit_price: 100 }],
    });
    const lumpHtml = getClaimEstimateHtml({
      ...basePayload,
      estimationType: "lump_sum",
    });

    expect(uplHtml).toContain('<div class="estimation-badge"><span>UPL</span></div>');
    expect(uplHtml).toContain("Workshop Stamp");
    expect(lumpHtml).toContain('<div class="estimation-badge"><span>LUMP SUM</span></div>');
    expect(lumpHtml).toContain("Workshop Stamp");
  });

  it("can hide UPL and Lump Sum badges from printed estimates without changing the estimate type", () => {
    const html = getClaimEstimateHtml({
      ...basePayload,
      estimationType: "upl",
      showEstimateBadge: false,
      uplItems: [{ description: "Labour", quantity: 1, unit_price: 100 }],
    });

    expect(html).not.toContain('<div class="estimation-badge"><span>UPL</span></div>');
    expect(html).not.toContain('<div class="estimation-badge"><span>LUMP SUM</span></div>');
    expect(html).not.toContain("Workshop Stamp");
  });

  it("uses the compact one-page claim estimate print layout", () => {
    const html = getClaimEstimateHtml({
      ...basePayload,
      estimationType: "lump_sum",
      notes: "Compact layout check",
    });

    expect(html).toContain("claim-estimate-page");
    expect(html).toContain("grid-template-columns:repeat(3,minmax(0,1fr))");
    expect(html).toContain(".claim-estimate-page .footer{margin-top:auto");
    expect(html).toContain(".claim-estimate-page .estimation-badge span{padding:4px 18px");
    expect(html).toContain("font-size:11.5px");
  });

  it("never includes damage photos in the claim estimate", () => {
    const html = getClaimEstimateHtml({
      ...basePayload,
      estimationType: "lump_sum",
      damagePhotos: ["https://example.com/damage-1.jpg"],
    });

    expect(html).not.toContain("صور الأضرار / Damage Photos");
    expect(html).not.toContain("damage-1.jpg");
  });

  it.each(["ar", "en"] as const)("keeps the header and full LUMP SUM badge visible in %s", language => {
    const html = getClaimEstimateHtml({ ...basePayload, estimationType: "lump_sum" }, language);
    expect(html).toContain(".claim-estimate-page > .header{flex-shrink:0}");
    expect(html).toMatch(/\.claim-estimate-page \.estimation-badge span\{[^}]*white-space:nowrap/);
  });

  it("supports multiline pasted UPL items without replacing existing rows", () => {
    const source = readFileSync(new URL("../components/insurance/UplItemsEditor.tsx", import.meta.url), "utf8");

    expect(source).toContain("bulkItemsText");
    expect(source).toContain("split(/\\r?\\n/)");
    expect(source).toContain("existingKeys.has(key)");
    expect(source).toContain("quantity: 1");
    expect(source).toContain('unit_price: "" as unknown as number');
    expect(source).toContain("onChange([...items, ...additions])");
  });

  it("does not allow the deprecated editable print template path for claim estimates", () => {
    const pdfGeneratorSource = readFileSync(new URL("../lib/pdfGenerator.ts", import.meta.url), "utf8");
    const resolverSource = readFileSync(new URL("../lib/printTemplates/resolver.ts", import.meta.url), "utf8");

    expect(pdfGeneratorSource).not.toContain('tryCustomTemplate("claim_estimate"');
    expect(resolverSource).toContain("DISABLED_CUSTOM_DOC_TYPES");
    expect(resolverSource).toContain('"claim_estimate"');
  });
});
