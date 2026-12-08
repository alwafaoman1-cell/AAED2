import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadDocumentProcessingStatus } from "@/lib/documentExtraction/persistence";

const mock = vi.hoisted(() => ({ rpc: vi.fn(), from: vi.fn(), select: vi.fn(), eq: vi.fn(), single: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: mock.rpc, from: mock.from } }));

beforeEach(() => {
  vi.resetAllMocks();
  mock.rpc.mockResolvedValue({ data: "tenant-a", error: null });
  mock.from.mockReturnValue(mock);
  mock.select.mockReturnValue(mock);
  mock.eq.mockReturnValue(mock);
  mock.single.mockResolvedValue({ data: { status: "processing", engine_version: "1.0.8-en-worker" }, error: null });
});

describe("lightweight extraction status keeps tenant authorization", () => {
  it("uses two cloud requests and never downloads pages, fields, file metadata or document text", async () => {
    await expect(loadDocumentProcessingStatus("tenant-a", "extraction-a")).resolves.toEqual({ status: "processing", engineVersion: "1.0.8-en-worker" });
    expect(mock.rpc).toHaveBeenCalledOnce();
    expect(mock.rpc).toHaveBeenCalledWith("get_user_tenant_id");
    expect(mock.from).toHaveBeenCalledOnce();
    expect(mock.from).toHaveBeenCalledWith("document_extractions");
    expect(mock.select).toHaveBeenCalledWith("status,engine_version");
    expect(mock.eq.mock.calls).toEqual([["tenant_id", "tenant-a"], ["id", "extraction-a"]]);
  });

  it("refuses a stale/different tenant before reading any document", async () => {
    mock.rpc.mockResolvedValue({ data: "tenant-b", error: null });
    await expect(loadDocumentProcessingStatus("tenant-a", "extraction-a")).rejects.toThrow("DOCUMENT_TENANT_MISMATCH");
    expect(mock.from).not.toHaveBeenCalled();
  });

  it("does not substitute cached or successful status after a read error", async () => {
    mock.single.mockResolvedValue({ data: null, error: new Error("denied") });
    await expect(loadDocumentProcessingStatus("tenant-a", "extraction-a")).rejects.toThrow("denied");
  });

  it.each([{ status: "made-up", engine_version: "1.0.8-en-worker" }, { status: "verified", engine_version: "" }, null])(
    "rejects malformed status responses", async data => {
      mock.single.mockResolvedValue({ data, error: null });
      await expect(loadDocumentProcessingStatus("tenant-a", "extraction-a")).rejects.toThrow("DOCUMENT_PROCESSING_STATUS_INVALID");
    });
});
