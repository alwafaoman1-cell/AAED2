// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const api = vi.hoisted(() => ({ generate: vi.fn(), inject: vi.fn(), language: "en" }));
vi.mock("@/lib/htmlToPdf", () => ({ generatePdfFromHtml: api.generate, DEFAULT_MARGINS: { top: 12, right: 10, bottom: 14, left: 10 } }));
vi.mock("@/lib/pdfLayoutSettings", () => ({ injectPageMarginStyle: api.inject }));
vi.mock("i18next", () => ({ default: { get language() { return api.language; }, get resolvedLanguage() { return api.language; } } }));
import { openSanitizedPdfPreviewWindow } from "@/lib/safePdfWindow";
const rawHtml = '<!doctype html><html><head><style>.page{color:#123}</style></head><body><main class="page">Original signed entry<script>window.unsafe=1</script><img src="x" onerror="alert(1)"></main></body></html>';
let created: ReturnType<typeof vi.fn>, revoked: ReturnType<typeof vi.fn>;
let popup: Window & { closed: boolean };
let nativePrint: ReturnType<typeof vi.spyOn>;
function makePopup() {
  const events = new EventTarget();
  const value = { document: document.implementation.createHTMLDocument(), closed: false, opener: window,
    print: vi.fn(), focus: vi.fn(), addEventListener: events.addEventListener.bind(events), removeEventListener: events.removeEventListener.bind(events), dispatchEvent: events.dispatchEvent.bind(events) };
  return value as unknown as Window & { closed: boolean };
}
async function loadFrame(pending: Promise<Window>, target = popup) {
  await vi.waitFor(() => expect(target.document.querySelector("iframe")).not.toBeNull());
  const frame = target.document.querySelector("iframe")!;
  frame.dispatchEvent(new Event("load"));
  await pending;
  return frame;
}
beforeEach(() => {
  vi.clearAllMocks(); api.language = "en"; popup = makePopup();
  api.generate.mockResolvedValue(new Blob(["%PDF-1.7\nactual generated PDF"], { type: "application/pdf" }));
  created = vi.fn(() => "blob:generated-preview"); revoked = vi.fn();
  vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: created, revokeObjectURL: revoked }));
  nativePrint = vi.spyOn(window, "print").mockImplementation(() => undefined);
});
afterEach(() => { window.dispatchEvent(new Event("pagehide")); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); });
describe("actual generated PDF popup preview", () => {
  it("sanitizes the source and uses the exact download/print renderer and margins", async () => {
    const parentBefore = document.body.innerHTML;
    const pending = openSanitizedPdfPreviewWindow(rawHtml, popup, "ENTRY-001");
    await loadFrame(pending);
    const request = api.generate.mock.calls[0][0];
    expect(request).toMatchObject({ fileName: "ENTRY-001", download: false, margins: { top: 12, right: 10, bottom: 14, left: 10 } });
    expect(request.htmlContent).toContain("Original signed entry"); expect(request.htmlContent).toContain(".page{color:#123}");
    expect(request.htmlContent).not.toContain("<script>"); expect(request.htmlContent).not.toContain("onerror");
    expect(rawHtml).toContain("onerror"); expect(rawHtml).toContain("<script>"); expect(document.body.innerHTML).toBe(parentBefore);
    expect(popup.document.body.textContent).not.toContain("Original signed entry"); expect(api.inject).not.toHaveBeenCalled();
    expect(nativePrint).not.toHaveBeenCalled(); expect(popup.print).not.toHaveBeenCalled();
  });
  it("shows a localized loader then a full-height blob iframe without exposing generated HTML", async () => {
    let finish!: (blob: Blob) => void; api.generate.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const pending = openSanitizedPdfPreviewWindow(rawHtml, popup, "ENTRY-001");
    expect(popup.document.querySelector('[role="status"]')?.textContent).toBe("Generating the PDF preview…");
    expect(popup.document.querySelector("iframe")).toBeNull();
    finish(new Blob(["%PDF-1.7"], { type: "application/pdf" }));
    const frame = await loadFrame(pending);
    expect(frame.src).toBe("blob:generated-preview"); expect(frame.style.height).toBe("100%"); expect(frame.style.width).toBe("100%");
    expect(frame.style.display).toBe("block"); expect(frame.title).toBe("PDF preview — ENTRY-001"); expect(frame.getAttribute("aria-label")).toBe("PDF preview");
    expect(popup.document.querySelector('[role="status"]')).toBeNull(); expect(popup.opener).toBeNull();
  });
  it("supports Arabic RTL loader, iframe title and accessibility labels", async () => {
    api.language = "ar"; const pending = openSanitizedPdfPreviewWindow(rawHtml, popup, "ENT-1");
    expect(popup.document.documentElement.lang).toBe("ar"); expect(popup.document.documentElement.dir).toBe("rtl");
    expect(popup.document.querySelector('[role="status"]')?.textContent).toContain("جارٍ إنشاء");
    const frame = await loadFrame(pending); expect(frame.title).toBe("معاينة PDF — ENT-1"); expect(frame.getAttribute("aria-label")).toBe("معاينة PDF");
  });
  it("keeps filenames as text and interface labels English-only in English", async () => {
    const pending = openSanitizedPdfPreviewWindow(rawHtml, popup, '<img src=x onerror="alert(1)">');
    await loadFrame(pending);
    expect(popup.document.querySelector("img,script")).toBeNull(); expect(popup.document.title).toContain('<img src=x onerror="alert(1)">');
    expect(popup.document.documentElement.lang).toBe("en"); expect(popup.document.documentElement.dir).toBe("ltr");
    expect(popup.document.documentElement.textContent).not.toMatch(/[\u0600-\u06ff]/);
  });
  it("revokes the URL once when the parent page is hidden", async () => {
    const frame = await loadFrame(openSanitizedPdfPreviewWindow(rawHtml, popup, "ENTRY-001"));
    expect(revoked).not.toHaveBeenCalled(); window.dispatchEvent(new Event("pagehide"));
    expect(revoked).toHaveBeenCalledExactlyOnceWith("blob:generated-preview"); expect(frame.isConnected).toBe(false);
    window.dispatchEvent(new Event("pagehide")); expect(revoked).toHaveBeenCalledOnce();
  });
  it("revokes on popup pagehide and removes the parent listener", async () => {
    await loadFrame(openSanitizedPdfPreviewWindow(rawHtml, popup)); popup.dispatchEvent(new Event("pagehide"));
    expect(revoked).toHaveBeenCalledOnce(); window.dispatchEvent(new Event("pagehide")); expect(revoked).toHaveBeenCalledOnce();
  });
  it("rejects a blocked explicit target without generating or attempting another popup", async () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    await expect(openSanitizedPdfPreviewWindow(rawHtml, null)).rejects.toThrow("PDF_PREVIEW_POPUP_BLOCKED");
    expect(open).not.toHaveBeenCalled(); expect(api.generate).not.toHaveBeenCalled(); expect(created).not.toHaveBeenCalled();
  });
  it("opens a popup only when no reserved target was supplied", async () => {
    const open = vi.spyOn(window, "open").mockReturnValue(popup);
    const pending = openSanitizedPdfPreviewWindow(rawHtml); await loadFrame(pending);
    expect(open).toHaveBeenCalledExactlyOnceWith("", "_blank");
  });
  it("rejects a target already closed before generation", async () => {
    Object.defineProperty(popup, "closed", { value: true, configurable: true });
    await expect(openSanitizedPdfPreviewWindow(rawHtml, popup)).rejects.toThrow("PDF_PREVIEW_WINDOW_CLOSED"); expect(api.generate).not.toHaveBeenCalled();
  });
  it("does not allocate a URL or resolve when the popup closes during generation", async () => {
    let finish!: (blob: Blob) => void; api.generate.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const pending = openSanitizedPdfPreviewWindow(rawHtml, popup);
    Object.defineProperty(popup, "closed", { value: true, configurable: true }); finish(new Blob(["%PDF-1.7"]));
    await expect(pending).rejects.toThrow("PDF_PREVIEW_WINDOW_CLOSED"); expect(created).not.toHaveBeenCalled();
  });
  it("revokes a URL if the window closes immediately after its allocation", async () => {
    created.mockImplementationOnce(() => { Object.defineProperty(popup, "closed", { value: true, configurable: true }); return "blob:closed-preview"; });
    await expect(openSanitizedPdfPreviewWindow(rawHtml, popup)).rejects.toThrow("PDF_PREVIEW_WINDOW_CLOSED");
    expect(revoked).toHaveBeenCalledExactlyOnceWith("blob:closed-preview");
  });
  it("rejects failed generation with a localized error and no source HTML or URL", async () => {
    api.generate.mockRejectedValueOnce(new Error("Rendering failed"));
    await expect(openSanitizedPdfPreviewWindow(rawHtml, popup)).rejects.toThrow("Rendering failed");
    expect(created).not.toHaveBeenCalled(); expect(popup.document.querySelector('[role="alert"]')?.textContent).toBe("The PDF could not be displayed. Close this window and retry.");
    expect(popup.document.querySelector("main,script,img")).toBeNull();
  });
  it("rejects empty generated documents without allocating a URL", async () => {
    api.generate.mockResolvedValueOnce(new Blob()); await expect(openSanitizedPdfPreviewWindow(rawHtml, popup)).rejects.toThrow("PDF_PREVIEW_EMPTY_DOCUMENT"); expect(created).not.toHaveBeenCalled();
  });
  it("revokes the URL and rejects if the iframe fails to load", async () => {
    const pending = openSanitizedPdfPreviewWindow(rawHtml, popup);
    await vi.waitFor(() => expect(popup.document.querySelector("iframe")).not.toBeNull());
    popup.document.querySelector("iframe")!.dispatchEvent(new Event("error"));
    await expect(pending).rejects.toThrow("PDF_PREVIEW_LOAD_FAILED"); expect(revoked).toHaveBeenCalledOnce(); expect(popup.document.querySelector("iframe")).toBeNull();
  });
  it("rejects popup closure while waiting for PDF load and cleans the URL", async () => {
    const pending = openSanitizedPdfPreviewWindow(rawHtml, popup);
    await vi.waitFor(() => expect(popup.document.querySelector("iframe")).not.toBeNull());
    popup.dispatchEvent(new Event("pagehide")); await expect(pending).rejects.toThrow("PDF_PREVIEW_WINDOW_CLOSED"); expect(revoked).toHaveBeenCalledOnce();
  });
  it("rejects and cleans up when loading times out", async () => {
    vi.useFakeTimers(); const pending = openSanitizedPdfPreviewWindow(rawHtml, popup); const outcome = expect(pending).rejects.toThrow("PDF_PREVIEW_LOAD_TIMEOUT");
    await vi.advanceTimersByTimeAsync(20_001); await outcome;
    expect(revoked).toHaveBeenCalledOnce(); expect(popup.document.querySelector("iframe")).toBeNull();
  });
  it("rejects an inaccessible target without trying to write generated content", async () => {
    Object.defineProperty(popup, "document", { get() { throw new DOMException("Blocked", "SecurityError"); } });
    await expect(openSanitizedPdfPreviewWindow(rawHtml, popup)).rejects.toThrow("PDF_PREVIEW_WINDOW_UNAVAILABLE"); expect(api.generate).not.toHaveBeenCalled(); expect(created).not.toHaveBeenCalled();
  });
});

