// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { mergeRecordedSnapshot, visitRecordedValue } from "@/lib/vehicleVisitPresentation";
describe("visit presentation retains recorded values", () => {
  it("preserves snapshot fallback, real zero, and false without altering either source", () => {
    const snapshot = { vin: "RECORDED-VIN", name: "Customer", mileage: 20, running: true };
    const current = { vin: null, name: "", mileage: 0, running: false };
    expect(mergeRecordedSnapshot(snapshot, current)).toEqual({ vin: "RECORDED-VIN", name: "Customer", mileage: 0, running: false });
    expect(snapshot.mileage).toBe(20); expect(current.vin).toBeNull();
  });
  it.each(["العميل أحضر المركبة", "سائق أحضر المركبة", "وصلت بواسطة رافعة", "فارغ", "نصف"])("translates stored controlled value %s in English only", value => {
    expect(visitRecordedValue(value, true)).not.toMatch(/[\u0600-\u06ff]/);
    expect(visitRecordedValue(value, false)).toBe(value);
  });
  it("keeps unrecorded values separate from actual false or zero", () => {
    expect(visitRecordedValue(null, true)).toBeUndefined(); expect(visitRecordedValue(0, true)).toBe("0"); expect(visitRecordedValue(false, true)).toBe("No");
  });
});
