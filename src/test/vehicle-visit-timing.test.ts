import { describe, expect, it } from "vitest";
import { vehicleVisitElapsedDays } from "@/lib/vehicleVisitTiming";

const now = new Date("2026-11-26T09:00:00Z");
const active = { arrival_date: "2026-11-23", _visitStage: "in_progress" };
describe("read-only visit duration presentation", () => {
  it("uses the actual arrival and Oman calendar days including a valid zero", () => {
    expect(vehicleVisitElapsedDays(active, now)).toBe(3);
    expect(vehicleVisitElapsedDays({ arrival_date: "2026-11-26" }, now)).toBe(0);
    expect(vehicleVisitElapsedDays({ arrival_date: "2026-11-26" }, new Date("2026-11-25T21:00:00Z"))).toBe(0);
  });
  it.each([{}, { arrival_date: "2026-02-30" }, { arrival_date: "2026-11-27" }, { ...active, _claimOnly: true }, { ...active, _arrivalSource: "claim_registration" }])("does not invent an arrival for %j", row => {
    expect(vehicleVisitElapsedDays(row, now)).toBeNull();
  });
  it("keeps prepared forms out of actual arrival duration", () => {
    expect(vehicleVisitElapsedDays({ ...active, vehicle_location: "مع العميل", vehicle_condition: { visit_purpose: "inspection", arrival_confirmation: "pending" } }, now)).toBeNull();
  });
  it("starts elapsed workshop time on confirmed arrival after preliminary inspection", () => {
    const vehicle_condition = { visit_purpose: "inspection", preliminary_inspection: true, arrival_confirmation: "confirmed", arrival_confirmation_at: "2026-11-25T21:00:00Z" };
    expect(vehicleVisitElapsedDays({ ...active, vehicle_location: "داخل الورشة", vehicle_condition }, now)).toBe(0);
    expect(vehicleVisitElapsedDays({ ...active, vehicle_condition: { ...vehicle_condition, arrival_confirmation_at: null } }, now)).toBeNull();
  });
  it("stops a delivered visit at its recorded delivery without counting customer days", () => {
    expect(vehicleVisitElapsedDays({ ...active, _visitStage: "delivered", claim: { delivered_at: "2026-11-24T10:00:00Z" } }, now)).toBe(1);
  });
  it("does not substitute previous delivery or the current day for a missing terminal date", () => {
    expect(vehicleVisitElapsedDays({ ...active, _visitStage: "delivered", claim: { delivered_at: "2026-11-22T10:00:00Z" } }, now)).toBeNull();
    expect(vehicleVisitElapsedDays({ ...active, _visitStage: "cancelled" }, now)).toBeNull();
    expect(vehicleVisitElapsedDays({ ...active, _visitStage: "cancelled", cancelled_at: "2026-11-25T07:00:00Z" }, now)).toBe(2);
  });
  it("does not change its supplied source record", () => {
    const row = structuredClone(active); vehicleVisitElapsedDays(row, now); expect(row).toEqual(active);
  });
});
