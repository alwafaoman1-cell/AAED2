import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({ rpc: vi.fn(), invoke: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { rpc: mock.rpc, functions: { invoke: mock.invoke } },
}));

describe("optional on-demand worker dispatch", () => {
  beforeEach(() => {
    vi.resetModules();
    const project = "ifnfwssdtjuzdtshnrht";
    vi.stubEnv("VITE_SUPABASE_PROJECT_ID", project);
    vi.stubEnv("VITE_SUPABASE_URL", `https://${project}.supabase.co`);
    vi.stubEnv("VITE_DOCUMENT_ENGINE_ENABLED", "true");
    vi.stubEnv("VITE_DOCUMENT_WORKER_ENABLED", "true");
    vi.stubEnv("VITE_DOCUMENT_WORKER_ON_DEMAND_ENABLED", undefined);
    mock.rpc.mockResolvedValue({ data: [{ extraction_id: "job-1", processing_status: "queued" }], error: null });
    mock.invoke.mockResolvedValue({ error: null });
  });

  afterEach(() => {
    vi.resetAllMocks();
    vi.unstubAllEnvs();
  });

  it("leaves the existing queue to the scheduled worker when dispatch is unset", async () => {
    const { enqueueDocumentProcessing } = await import("@/lib/documentExtraction/persistence");
    await expect(enqueueDocumentProcessing("file-1")).resolves.toEqual({ extractionId: "job-1", status: "queued" });
    expect(mock.rpc).toHaveBeenCalledExactlyOnceWith("document_enqueue_processing",
      { p_file_id: "file-1", p_engine_version: "1.0.7-en-worker" });
    expect(mock.invoke).not.toHaveBeenCalled();
  });

  it("wakes queued work only once when the dispatch flag is enabled", async () => {
    vi.stubEnv("VITE_DOCUMENT_WORKER_ON_DEMAND_ENABLED", "true");
    const { enqueueDocumentProcessing } = await import("@/lib/documentExtraction/persistence");
    await expect(enqueueDocumentProcessing("file-1")).resolves.toEqual({ extractionId: "job-1", status: "queued" });
    expect(mock.rpc).toHaveBeenCalledExactlyOnceWith("document_enqueue_processing",
      { p_file_id: "file-1", p_engine_version: "1.0.8-en-worker" });
    expect(mock.invoke).toHaveBeenCalledExactlyOnceWith("document-worker-dispatch",
      { body: { extraction_id: "job-1" }, signal: expect.any(AbortSignal) });
  });

  it("keeps dispatch off when the current project does not match", async () => {
    vi.stubEnv("VITE_DOCUMENT_WORKER_ON_DEMAND_ENABLED", "true");
    vi.stubEnv("VITE_SUPABASE_URL", "https://wrong.supabase.co");
    const { enqueueDocumentProcessing } = await import("@/lib/documentExtraction/persistence");
    await enqueueDocumentProcessing("file-1");
    expect(mock.rpc).toHaveBeenCalledExactlyOnceWith("document_enqueue_processing",
      { p_file_id: "file-1", p_engine_version: "1.0.7-en-worker" });
    expect(mock.invoke).not.toHaveBeenCalled();
  });
});
