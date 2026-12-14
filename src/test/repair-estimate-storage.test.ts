// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({ rpc: vi.fn(), upload: vi.fn(), signed: vi.fn(), fetch: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: {
  rpc: mock.rpc, storage: { from: () => ({ upload: mock.upload, createSignedUrl: mock.signed }) },
} }));
vi.mock("@/lib/insurancePdfTemplates", () => ({}));
vi.mock("@/lib/cloudSettings", () => ({}));
vi.mock("@/lib/pdfTemplateSettings", () => ({}));
vi.mock("@/lib/safeHtml", () => ({}));
vi.mock("@/lib/pdfLayoutSettings", () => ({}));

import { saveRepairEstimatePdf, sealRepairEstimate } from "@/lib/repairEstimate";

const path = "workshop/claim/claim_estimate/working-aaaaaaaa-1111-4222-8888-eeeeeeeeeeee.pdf";
const pdf = "%PDF-1.7\ntest\n%%EOF";
const input = { claimId: "claim", html: "<main>v1</main>", number: "ALW-26-00192",
  expectedUpdatedAt: "2026-12-14T12:00:00Z", blob: new Blob([pdf], { type: "application/pdf" }) };
const current = { path, revision: 2, status: "ready", updated_at: "2026-12-14T12:00:01Z" };

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("fetch", mock.fetch);
  mock.upload.mockResolvedValue({ error: null });
  mock.signed.mockResolvedValue({ data: { signedUrl: "https://storage.invalid/signed?token=yes" } });
  mock.fetch.mockImplementation(async () => new Response(pdf));
  mock.rpc.mockImplementation(async name => ({ data: name === "begin_repair_estimate_write"
    ? { ...current, token: "lease", reuse: false } : current }));
});
afterEach(() => vi.unstubAllGlobals());

describe("repair estimate storage", () => {
  it("coalesces two clicks, verifies exact bytes and commits only after read-back", async () => {
    const [first, second] = await Promise.all([saveRepairEstimatePdf(input), saveRepairEstimatePdf(input)]);
    expect(first).toEqual(second);
    expect(first.blob).toBe(input.blob);
    expect(mock.upload).toHaveBeenCalledExactlyOnceWith(path, input.blob, {
      upsert: true, metadata: { estimate_token: "lease" }, contentType: "application/pdf", cacheControl: "0",
    });
    expect(mock.rpc.mock.calls[0]).toEqual(["begin_repair_estimate_write", {
      p_claim_id: "claim", p_estimate_number: input.number, p_content_hash: expect.stringMatching(/^[a-f0-9]{64}$/),
      p_expected_updated_at: input.expectedUpdatedAt,
    }]);
    expect(mock.fetch).toHaveBeenCalledWith("https://storage.invalid/signed?token=yes&v=lease", { cache: "no-store" });
    expect(mock.fetch.mock.invocationCallOrder[0]).toBeLessThan(mock.rpc.mock.invocationCallOrder[1]);
    expect(mock.rpc).toHaveBeenLastCalledWith("finish_repair_estimate_write", {
      p_claim_id: "claim", p_commit: true, p_token: "lease",
    });
  });
  it("reuses stored bytes rather than regenerating or incrementing a revision", async () => {
    mock.rpc.mockResolvedValueOnce({ data: { ...current, reuse: true } });
    const result = await saveRepairEstimatePdf({ ...input, blob: undefined });
    expect(await result.blob.text()).toBe(pdf);
    expect(result.reused).toBe(true);
    expect(mock.upload).not.toHaveBeenCalled();
    expect(mock.rpc).toHaveBeenCalledOnce();
  });
  it.each(["workshop/claim/claim_estimate/estimate-old.pdf", "workshop/other/claim_estimate/working-aaaa.pdf",
    "workshop/claim/claim_estimate/../working-aaaa.pdf"])("never uploads to %s", async bad => {
    mock.rpc.mockResolvedValueOnce({ data: { path: bad, token: "lease" } });
    await expect(saveRepairEstimatePdf(input)).rejects.toThrow();
    expect(mock.upload).not.toHaveBeenCalled();
    expect(mock.rpc.mock.calls[1][1].p_commit).toBe(false);
  });
  it.each(["upload", "read", "mismatch", "html", "commit"])("never claims success after %s failure", async step => {
    if (step === "upload") mock.upload.mockResolvedValueOnce({ error: new Error("403") });
    if (step === "read") mock.fetch.mockResolvedValueOnce(new Response(null, { status: 404 }));
    if (step === "mismatch") mock.fetch.mockResolvedValueOnce(new Response(pdf.replace("test", "diff")));
    if (step === "html") mock.fetch.mockResolvedValueOnce(new Response("<html>Error</html>"));
    if (step === "commit") mock.rpc.mockResolvedValueOnce({ data: { path, token: "lease" } }).mockResolvedValueOnce({ error: new Error("stale") });
    await expect(saveRepairEstimatePdf(input)).rejects.toThrow();
    expect(mock.rpc).toHaveBeenLastCalledWith("finish_repair_estimate_write", {
      p_claim_id: "claim", p_commit: false, p_token: "lease",
    });
    if (step !== "commit") expect(mock.rpc.mock.calls.some(([, args]) => args.p_commit)).toBe(false);
  });
  it("freezes a handoff without marking it sent and rejects a mismatched revision", async () => {
    await sealRepairEstimate("claim", current);
    expect(mock.rpc).toHaveBeenCalledExactlyOnceWith("seal_repair_estimate", {
      p_claim_id: "claim", p_path: path, p_revision: 2, p_sent: false,
    });
    await expect(sealRepairEstimate("claim", { path, revision: 1 }, true)).rejects.toThrow("STALE");
  });
});
