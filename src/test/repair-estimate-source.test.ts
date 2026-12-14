// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { buildRepairEstimateHtml, joinEstimatePages, repairEstimatePayload, isCurrentRepairEstimate, repairEstimateTotal } from "@/lib/repairEstimate";
import { uniqueEstimateFiles } from "@/lib/claimEstimateLifecycle";
import { formatDateLatin } from "@/lib/numberUtils";

const row = {
  claim_number: "C-DEMO", insurance_company: "Demo insurance", estimate_date: "2026-12-14",
  created_at: "2026-11-01T15:00:00Z", incident_date: "2026-10-15", estimated_cost: 0, estimated_amount: 120.7,
  vehicle: { plate_number: "AB ٠٤٢٠٢", plate_letters: "AB", vin: "DEMO-VIN" }, vehicle_owner_name: "Owner",
  customer: { name: "Customer" }, notes: "Front wing\n[LPO_NOTE:internal]\n[LPO_AMOUNT:4202]",
};
const options = { number: "ALW-DEMO-001", language: "en" } as const;
describe("repair estimate source", () => {
  it("uses the saved estimate date and amount, preserves zero and keeps plate letters once", () => {
    const payload = repairEstimatePayload(row, options);
    expect(payload).toMatchObject({
      date: formatDateLatin(row.estimate_date), incidentDate: formatDateLatin(row.incident_date),
      customerName: "Owner", vehicle: { plate: "AB 04202", vin: "DEMO-VIN" },
      lumpSumAmount: 0, notes: "Front wing", estimationType: "auto",
    });
    expect(payload.terms).toContain("30 days");
    expect(repairEstimateTotal(row)).toBe(0);
    expect(repairEstimateTotal({ ...row, estimation_type: "upl",
      upl_items: [{ description: "Headlight", quantity: 2, unit_price: 22.5 }] })).toBe(45);
    expect(buildRepairEstimateHtml(row, options)).not.toMatch(/[\u0600-\u06ff]|LPO_AMOUNT|internal/u);
  });
  it.each(["ar", "en"] as const)("combines full estimates into one valid %s document without footer-only pages", language => {
    const html = joinEstimatePages(["ALW-DEMO-001", "ALW-DEMO-002"].map(number => buildRepairEstimateHtml(row, { number, language })));
    const parsed = new DOMParser().parseFromString(html, "text/html");
    expect(parsed.documentElement.dir).toBe(language === "ar" ? "rtl" : "ltr");
    expect(parsed.querySelectorAll("body .page")).toHaveLength(2);
    expect(parsed.body.querySelector("style, head, title, script")).toBeNull();
    expect(parsed.body.textContent).toContain("ALW-DEMO-001");
    expect(parsed.body.textContent).toContain("ALW-DEMO-002");
  });
  it("offers a regenerated changed file only after a successful readback", () => {
    const claim = { claim_estimate_storage_path: "test.pdf", claim_estimate_document_status: "modified_after_send",
      claim_estimate_revision: 3, claim_estimate_sent_revision: 2, claim_estimate_modified_at: "2026-12-14T13:00:00Z" };
    expect(isCurrentRepairEstimate(claim)).toBeFalsy();
    expect(isCurrentRepairEstimate({ ...claim, claim_estimate_generated_at: "2026-12-14T12:00:00Z" })).toBe(false);
    expect(isCurrentRepairEstimate({ ...claim, claim_estimate_generated_at: "2026-12-14T14:00:00Z" })).toBe(true);
  });
  it("lists a repeated working path only once while preserving sealed files, invoices and raw audit", () => {
    const rows = ["current", "current", "sealed", "old"].map((file_path, id) => ({ category: "claim_estimate", file_path, id }));
    rows.push({ id: 4, category: "tax_invoice", file_path: "current" });
    expect(uniqueEstimateFiles(rows).map(r => r.id)).toEqual([0, 2, 3, 4]);
    expect(rows).toHaveLength(5);
  });
});
