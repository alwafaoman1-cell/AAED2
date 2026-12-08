import { beforeEach, describe, expect, it, vi } from "vitest";

const { rpc, fileToWebpDataUrl } = vi.hoisted(() => ({ rpc: vi.fn(), fileToWebpDataUrl: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc } }));
vi.mock("@/lib/imageToWebp", () => ({ fileToWebpDataUrl }));

import { saveInsuranceDamageReport } from "@/lib/insuranceDamageReportService";
import type { InsuranceInspectionData } from "@/lib/insuranceInspectionPdf";

const report = {
  reportNo: "DR-00002",
  date: "2026-10-21",
  claimNo: "QA-1",
  regNo: "QA-1",
  sections: [],
} as InsuranceInspectionData;

describe("insurance damage report cloud save", () => {
  beforeEach(() => { rpc.mockReset(); fileToWebpDataUrl.mockReset(); });

  it("uses the confirmed server number, not the provisional preview", async () => {
    rpc.mockResolvedValue({ data: "DR-00039", error: null });
    const saved = await saveInsuranceDamageReport({
      requestId: "00000000-0000-4000-8000-000000000001",
      report,
    });
    expect(rpc).toHaveBeenCalledWith("save_insurance_damage_report", {
      p_existing_code: null,
      p_request_id: "00000000-0000-4000-8000-000000000001",
      p_work_order_number: null,
      p_report: report,
    });
    expect(saved.id).toBe("DR-00039");
    expect(saved.report.reportNo).toBe("DR-00039");
  });

  it("reduces a large linked payload without dropping photos, drawings or claim data", async () => {
    const originalPhoto = `data:image/webp;base64,${"abcd".repeat(500_000)}`;
    const originalAnnotation = `data:image/png;base64,${"YWJj".repeat(875_000)}`;
    const remotePhoto = "https://example.test/context-photo";
    const compressedPhoto = "data:image/webp;base64,d2VicA==";
    const compressedAnnotation = "data:image/jpeg;base64,anBlZw==";
    fileToWebpDataUrl.mockResolvedValueOnce(compressedPhoto).mockResolvedValueOnce(compressedAnnotation);
    const largeReport = { ...report, photos: [originalPhoto, remotePhoto], annotatedImages: [originalAnnotation], remarks: "Keep this note" };
    rpc.mockImplementationOnce(async (_name, args) => ({
      data: { code: "DR-00039", entryId: "entry", claimId: "claim", report: { ...args.p_report, reportNo: "DR-00039" } },
      error: null,
    }));

    const saved = await saveInsuranceDamageReport({ requestId: "same-request", vehicleEntryId: "entry", claimId: "claim", report: largeReport });

    expect(fileToWebpDataUrl).toHaveBeenCalledWith(expect.objectContaining({ type: "image/webp" }),
      { maxDimension: 1600, quality: 0.80, reencodeWebp: true, fallbackToJpeg: true });
    expect(fileToWebpDataUrl).toHaveBeenCalledTimes(2);
    expect(rpc).toHaveBeenCalledWith("save_vehicle_entry_damage_inspection", {
      p_entry_id: "entry", p_existing_code: null, p_request_id: "same-request",
      p_report: { ...report, photos: [compressedPhoto, remotePhoto], annotatedImages: [compressedAnnotation], remarks: "Keep this note" },
    });
    expect(saved.report.annotatedImages).toEqual([compressedAnnotation]);
    expect(largeReport.annotatedImages).toEqual([originalAnnotation]);
  });

  it("retains an attachment when the browser cannot reduce it", async () => {
    const original = `data:image/png;base64,${"abcd".repeat(50_000)}`;
    fileToWebpDataUrl.mockResolvedValueOnce(original);
    rpc.mockResolvedValue({ data: "DR-00039", error: null });

    const saved = await saveInsuranceDamageReport({ requestId: "same-request", report: { ...report, photos: [original] } });

    expect(saved.report.photos).toEqual([original]);
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it("rejects failed or unconfirmed saves instead of showing success", async () => {
    rpc.mockResolvedValueOnce({ data: null, error: new Error("database unavailable") });
    await expect(saveInsuranceDamageReport({ requestId: "retry", report }))
      .rejects.toThrow("database unavailable");
    rpc.mockResolvedValueOnce({ data: null, error: null });
    await expect(saveInsuranceDamageReport({ requestId: "retry", report }))
      .rejects.toThrow("INSPECTION_SAVE_NOT_CONFIRMED");
  });
});
