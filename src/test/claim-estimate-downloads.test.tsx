// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ClaimEstimateDownloads from "@/components/insurance/ClaimEstimateDownloads";
import type { ClaimMediaRecord } from "@/lib/insurance/claimMediaService";
import type { ClaimEstimateLifecycle } from "@/lib/claimEstimateLifecycle";

const mocks = vi.hoisted(() => ({ generate: vi.fn(), download: vi.fn(), error: vi.fn(), language: "ar" }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ i18n: { language: mocks.language } }) }));
vi.mock("@/lib/htmlToPdf", () => ({ generatePdfFromHtml: mocks.generate }));
vi.mock("@/lib/pdfFileDownload", () => ({ downloadPdfBlob: mocks.download }));
vi.mock("@/lib/refreshSignedUrls", () => ({ refreshSignedUrls: vi.fn() }));
vi.mock("sonner", () => ({ toast: { error: mocks.error } }));

const origin = "https://storage.example.test";
const path = "shop/claim/claim_estimate/estimate-current.pdf";
const url = `${origin}/storage/v1/object/sign/insurance-docs/${path}?token=test`;
const media = {
  claim_id: "claim", tenant_id: "shop", media_type: "document", category: "claim_estimate",
  storage_bucket: "insurance-docs", storage_path: path, url,
} as ClaimMediaRecord;
const lifecycle = { status: "ready", revision: 3, storagePath: path, estimateNumber: "EST-1" } as ClaimEstimateLifecycle;
const props = {
  claimId: "claim", lifecycle, media: [media], draft: true, prepareNumber: vi.fn(async () => "EST-1"),
  buildPdf: (number: string) => `<main>${number}</main>`,
};
const blob = new Blob(["%PDF-test"], { type: "application/pdf" });
beforeEach(() => {
  vi.clearAllMocks();
  mocks.language = "ar";
  mocks.generate.mockResolvedValue(blob);
  vi.stubEnv("VITE_SUPABASE_URL", origin);
  vi.stubGlobal("URL", class extends URL {
    static createObjectURL = vi.fn(() => "blob:test");
    static revokeObjectURL = vi.fn();
  });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe("claim estimate downloads", () => {
  it("opens only the current archived file without reserving a number or generating a draft", () => {
    render(<ClaimEstimateDownloads {...props} media={[{ ...media, storage_path: "old.pdf", url: "old" }, media]} />);
    const link = screen.getByRole("link", { name: /فتح النسخة المحفوظة/ });
    expect(link).toHaveAttribute("href", url);
    expect(link).toHaveTextContent("م3");
    expect(props.prepareNumber).not.toHaveBeenCalled();
    expect(mocks.generate).not.toHaveBeenCalled();
  });
  it.each([
    { claim_id: "another" }, { storage_path: "old.pdf" }, { deleted_at: "2026-01-01" },
    { url: url.replace("current", "previous") }, { url: url.replace(origin, "https://other.example.test") },
  ])("never substitutes another file for the saved copy %o", changes => {
    render(<ClaimEstimateDownloads {...props} media={[{ ...media, ...changes }]} />);
    expect(screen.queryByRole("link")).toBeNull();
  });
  it("distinguishes drafts and preserves working links after a rejected automatic save", async () => {
    mocks.download.mockImplementationOnce(() => { throw new Error("Automatic download blocked"); });
    const view = render(<ClaimEstimateDownloads {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "تنزيل المسودة" }));
    const manual = await screen.findByRole("link", { name: "حفظ الملف مباشرة" });
    expect(manual).toHaveAttribute("download", "Estimate-EST-1-draft.pdf");
    expect(mocks.download).toHaveBeenCalledWith(blob, "Estimate-EST-1-draft.pdf");
    expect(mocks.generate).toHaveBeenCalledExactlyOnceWith({ fileName: "Estimate-EST-1-draft", htmlContent: "<main>EST-1</main>", download: false });
    expect(mocks.error).toHaveBeenCalledOnce();
    view.rerender(<ClaimEstimateDownloads {...props} buildPdf={() => "changed"} />);
    expect(screen.queryByRole("link", { name: "حفظ الملف مباشرة" })).toBeNull();
  });
  it("prevents duplicate requests and renders English links without an obsolete archive", async () => {
    mocks.language = "en";
    const view = render(<ClaimEstimateDownloads {...props} draft={false} lifecycle={{ ...lifecycle, status: "modified_after_send" }} />);
    expect(screen.queryByRole("link")).toBeNull();
    const button = screen.getByRole("button", { name: "Download repair estimate" });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(button).toBeDisabled();
    expect(await screen.findByRole("link", { name: "Save file directly" })).toHaveAttribute("download", "Estimate-EST-1.pdf");
    expect(mocks.download).toHaveBeenCalledOnce();
    expect(view.container.textContent).not.toMatch(/[\u0600-\u06ff]/);
  });

  it("drops a pending export after leaving the claim", async () => {
    let finish!: (blob: Blob) => void;
    mocks.generate.mockImplementationOnce(() => new Promise<Blob>(resolve => { finish = resolve; }));
    const view = render(<ClaimEstimateDownloads {...props} />);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "تنزيل المسودة" })); });
    view.unmount();
    await act(async () => { finish(blob); });
    expect(mocks.download).not.toHaveBeenCalled();
  });
});
