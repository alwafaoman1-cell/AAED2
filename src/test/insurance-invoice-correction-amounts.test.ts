import { describe, expect, it } from "vitest";

import { formatBaiza, parseReplacementItems, toBaiza } from "@/lib/insuranceInvoiceCorrection";

describe("insurance invoice correction amounts", () => {
  it("rounds lines before adding them and previews VAT at OMR precision", () => {
    const parsed = parseReplacementItems([
      { description: " Labour ", quantity: "0.500", unit_price: "0.001" },
      { description: "Paint", quantity: "1.000", unit_price: "0.009" },
    ]);
    expect(parsed?.items).toEqual([
      { description: "Labour", quantity: 0.5, unit_price: 0.001 },
      { description: "Paint", quantity: 1, unit_price: 0.009 },
    ]);
    expect(parsed?.subtotal).toBe(10n);
    expect(parsed?.vat).toBe(1n);
    expect(formatBaiza(parsed!.total)).toBe("0.011");
  });

  it("preserves a one-baiza difference from the approved subtotal", () => {
    const prices = ["175.000", "110.000", "114.999"];
    const parsed = parseReplacementItems(prices.map((unit_price, index) => ({
      description: `Part ${index + 1}`, quantity: "1", unit_price,
    })));
    expect(parsed?.subtotal).toBe(toBaiza("399.999"));
    expect(parsed?.subtotal).not.toBe(toBaiza(400));
  });

  it("rejects negative, non-decimal and over-precision values without rounding them silently", () => {
    for (const unit_price of ["-2", "1e2", "1.0001", "1000000000.000", ""]) {
      expect(parseReplacementItems([{ description: "Part", quantity: "1", unit_price }])).toBeNull();
    }
    expect(parseReplacementItems([{ description: "Part", quantity: "0", unit_price: "1" }])).toBeNull();
  });
});
