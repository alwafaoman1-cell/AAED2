import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { extractAndPersistDocument } from "@/lib/documentExtraction/engine";
import type { DocumentExtractionResult } from "@/lib/documentExtraction/types";

const mock = vi.hoisted(() => ({ status: vi.fn(), load: vi.fn(), save: vi.fn(), register: vi.fn(), enqueue: vi.fn() }));
vi.mock("@/lib/documentExtraction/config", async original => ({
  ...await original<typeof import("@/lib/documentExtraction/config")>(),
  isDocumentWorkerEnabled: () => true,
}));
vi.mock("@/lib/documentExtraction/fileSafety", async original => ({
  ...await original<typeof import("@/lib/documentExtraction/fileSafety")>(),
  validateDocumentFile: async () => "application/pdf", sha256File: async (file: File) => file.name,
}));
vi.mock("@/lib/documentExtraction/persistence", () => ({
  registerDocumentFile: mock.register, enqueueDocumentProcessing: mock.enqueue,
  loadDocumentProcessingStatus: mock.status, loadDocumentExtraction: mock.load,
  persistDocumentExtraction: mock.save, scopeForDocument: () => "operational",
  claimDocumentProcessing: vi.fn(), markDocumentExtractionFailed: vi.fn(),
}));
const version = "1.0.7-en-worker";
const complete = (status: "verified" | "extracted" = "verified"): DocumentExtractionResult => ({
  status, engineVersion: version, tenantId: "tenant-a", extractionId: "extraction-a", fileId: "file-a",
  fields: {}, pages: [{ number: 1, text: "Insurance Claim\nClaim No: C/004/01/26/9999/00001\nPlate No: 47782 B\nVIN: 1HGCM82633A004352", method: "ocr", confidence: .95 }],
  issues: [], matches: [], timings: { nativeMs: 0, ocrMs: 10, parseMs: 0, matchMs: 0, totalMs: 10 },
} as DocumentExtractionResult);
const run = (name: string, signal?: AbortSignal) => extractAndPersistDocument(new File(["%PDF-"], name, { type: "application/pdf" }),
  { tenantId: "tenant-a", requireWorker: true, expectedType: "insurance_claim", signal,
    match: async () => ({ matches: [], issues: [] }) });

beforeEach(() => {
  vi.resetAllMocks(); vi.useFakeTimers();
  mock.register.mockResolvedValue({ id: "file-a" });
  mock.enqueue.mockResolvedValue({ extractionId: "extraction-a", status: "queued" });
  mock.status.mockResolvedValue({ status: "verified", engineVersion: version });
  mock.load.mockResolvedValue(complete());
  mock.save.mockResolvedValue(undefined);
});
afterEach(() => vi.useRealTimers());

describe("poll metadata until server evidence is ready", () => {
  it("keeps the same two-second cadence and downloads the full result only once", async () => {
    mock.status.mockResolvedValueOnce({ status: "queued", engineVersion: version })
      .mockResolvedValueOnce({ status: "processing", engineVersion: version });
    const pending = run("ready.pdf");
    await vi.advanceTimersByTimeAsync(0);
    expect(mock.status).toHaveBeenCalledTimes(1); expect(mock.load).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1999);
    expect(mock.status).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(mock.status).toHaveBeenCalledTimes(2); expect(mock.load).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2000);
    await expect(pending).resolves.toMatchObject({ status: "verified" });
    expect(mock.status).toHaveBeenCalledTimes(3);
    expect(mock.load).toHaveBeenCalledExactlyOnceWith("tenant-a", "extraction-a");
  });

  it("still parses the actual server pages and saves reviewed fields after extraction", async () => {
    mock.status.mockResolvedValue({ status: "extracted", engineVersion: version });
    mock.load.mockResolvedValue(complete("extracted"));
    const result = await run("parse.pdf");
    expect(result.status).toBe("needs_review");
    expect(result.fields.claim_number.normalizedValue).toBe("C/004/01/26/9999/00001");
    expect(result.fields.plate_number.normalizedValue).toBe("47782");
    expect(result.fields.plate_letters.normalizedValue).toBe("B");
    expect(result.fields.vin.normalizedValue).toBe("1HGCM82633A004352");
    expect(mock.save).toHaveBeenCalledOnce();
  });

  it("keeps the cached-result path at one full read without an extra status round trip", async () => {
    mock.enqueue.mockResolvedValue({ extractionId: "extraction-a", status: "verified" });
    await expect(run("already-ready.pdf")).resolves.toMatchObject({ status: "verified", engineVersion: version });
    expect(mock.status).not.toHaveBeenCalled();
    expect(mock.load).toHaveBeenCalledExactlyOnceWith("tenant-a", "extraction-a");
  });

  it("does not fetch evidence for a failed or wrong-version status", async () => {
    mock.status.mockResolvedValueOnce({ status: "failed", engineVersion: version });
    await expect(run("failed.pdf")).rejects.toThrow("DOCUMENT_PREVIOUS_PROCESSING_FAILED_RETRY");
    mock.status.mockResolvedValueOnce({ status: "verified", engineVersion: "1.0.8-en-worker" });
    await expect(run("old-version.pdf")).rejects.toThrow("DOCUMENT_ENGINE_VERSION_MISMATCH");
    expect(mock.load).not.toHaveBeenCalled(); expect(mock.save).not.toHaveBeenCalled();
  });

  it("rechecks the engine identity on the full read-back before returning success", async () => {
    mock.load.mockResolvedValue({ ...complete(), engineVersion: "1.0.8-en-worker" });
    await expect(run("changed.pdf")).rejects.toThrow("DOCUMENT_ENGINE_VERSION_MISMATCH");
    expect(mock.save).not.toHaveBeenCalled();
  });

  it("does not read evidence or report success after cancellation during the status request", async () => {
    const controller = new AbortController();
    mock.status.mockImplementation(async () => { controller.abort(); return { status: "verified", engineVersion: version }; });
    await expect(run("cancelled.pdf", controller.signal)).rejects.toMatchObject({ code: "DOCUMENT_PROCESSING_CANCELLED" });
    expect(mock.load).not.toHaveBeenCalled(); expect(mock.save).not.toHaveBeenCalled();
  });
});
