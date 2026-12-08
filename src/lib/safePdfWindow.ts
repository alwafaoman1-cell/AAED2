// Sanitizes generated PDF HTML before opening in a new window.
// Mitigates stored XSS from user-controlled fields interpolated into PDF templates.
import DOMPurify from "dompurify";
import { injectPageMarginStyle } from "./pdfLayoutSettings";
import { generatePdfFromHtml, DEFAULT_MARGINS } from "./htmlToPdf";
import i18n from "i18next";

function sanitizeGeneratedPdfHtml(html: string): string {
  return DOMPurify.sanitize(html, {
    WHOLE_DOCUMENT: true,
    ADD_TAGS: ["style", "link", "meta"],
    ADD_ATTR: ["target", "dir", "lang"],
  });
}

export async function printPdfBlob(blob: Blob): Promise<void> {
  const url = URL.createObjectURL(blob);
  const frame = document.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  frame.style.position = "fixed";
  frame.style.width = "0";
  frame.style.height = "0";
  frame.style.border = "0";
  frame.style.right = "0";
  frame.style.bottom = "0";
  frame.src = url;
  frame.onload = () => {
    setTimeout(() => {
      try {
        frame.contentWindow?.focus();
        frame.contentWindow?.print();
      } finally {
        setTimeout(() => {
          URL.revokeObjectURL(url);
          frame.remove();
        }, 60_000);
      }
    }, 300);
  };
  document.body.appendChild(frame);
}

export function openSanitizedPdfWindow(html: string, targetWindow?: Window | null): Window | null {
  const clean = sanitizeGeneratedPdfHtml(html);
  // Do not pass `noopener` in the feature string here. Some Chromium builds
  // isolate the about:blank popup immediately, which leaves the preview tab
  // empty because document.write() cannot populate it. We write sanitized HTML
  // first, then defensively detach the opener reference below.
  const win = targetWindow || window.open("", "_blank");
  if (!win) return null;
  try {
    // Defensive: ensure no opener reference remains
    (win as any).opener = null;
  } catch {
    /* noop */
  }
  win.document.open();
  win.document.write(clean);
  win.document.close();
  // Inject the unified page-margin override so every printed document respects
  // the operator's configured margins from /settings/pdf-layout.
  try { injectPageMarginStyle(win.document); } catch { /* noop */ }
  return win;
}

/** Preview the generated PDF itself, using the same renderer and margins as
 * download/print. The reserved popup remains a same-origin, script-free shell. */
export async function openSanitizedPdfPreviewWindow(html: string, targetWindow?: Window | null, fileName = "document"): Promise<Window> {
  const win = targetWindow === undefined ? window.open("", "_blank") : targetWindow;
  if (!win) throw new Error("PDF_PREVIEW_POPUP_BLOCKED");
  if (win.closed) throw new Error("PDF_PREVIEW_WINDOW_CLOSED");
  const ar = (i18n.resolvedLanguage || i18n.language || "en").startsWith("ar");
  const previewLabel = ar ? "معاينة PDF" : "PDF preview";
  const loadingLabel = ar ? "جارٍ إنشاء المعاينة المطابقة لملف PDF…" : "Generating the PDF preview…";
  const errorLabel = ar ? "تعذر عرض ملف PDF. أغلق النافذة وأعد المحاولة." : "The PDF could not be displayed. Close this window and retry.";
  const title = `${previewLabel} — ${fileName.replace(/\p{Cc}/gu, "").trim().slice(0, 200) || "document"}`;
  let doc: Document;
  try {
    doc = win.document;
    try { win.opener = null; } catch { /* Older webviews may reject detaching the opener. */ }
    doc.open();
    doc.write("<!doctype html><html><head></head><body></body></html>");
    doc.close();
    doc.title = title;
    doc.documentElement.lang = ar ? "ar" : "en";
    doc.documentElement.dir = ar ? "rtl" : "ltr";
    doc.documentElement.style.cssText = "width:100%;height:100%;margin:0;overflow:hidden";
    doc.body.style.cssText = "width:100%;height:100%;margin:0;background:#202124;color:#fff;font:16px system-ui,sans-serif";
  } catch {
    throw new Error("PDF_PREVIEW_WINDOW_UNAVAILABLE");
  }
  const loading = doc.createElement("p");
  loading.textContent = loadingLabel;
  loading.setAttribute("role", "status");
  loading.setAttribute("aria-live", "polite");
  loading.style.cssText = "position:fixed;inset:0;display:grid;place-items:center;margin:0;padding:24px;text-align:center";
  doc.body.appendChild(loading);
  let url: string | null = null;
  let frame: HTMLIFrameElement | null = null;
  let disposed = false;
  let rejectLoading: ((error: Error) => void) | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    if (timer !== null) clearTimeout(timer);
    timer = null;
    if (frame) { frame.onload = null; frame.onerror = null; frame.remove(); }
    if (url !== null) { URL.revokeObjectURL(url); url = null; }
    window.removeEventListener("pagehide", onPageHide);
    try { win.removeEventListener("pagehide", onPageHide); } catch { /* Popup may have navigated away. */ }
    rejectLoading?.(new Error("PDF_PREVIEW_WINDOW_CLOSED"));
    rejectLoading = null;
  };
  const onPageHide = () => dispose();
  const assertOpen = () => {
    if (disposed || win.closed) throw new Error("PDF_PREVIEW_WINDOW_CLOSED");
    try { if (win.document !== doc) throw new Error("PDF_PREVIEW_WINDOW_UNAVAILABLE"); }
    catch { throw new Error("PDF_PREVIEW_WINDOW_UNAVAILABLE"); }
  };
  try {
    window.addEventListener("pagehide", onPageHide);
    win.addEventListener("pagehide", onPageHide);
    const blob = await generatePdfFromHtml({ htmlContent: sanitizeGeneratedPdfHtml(html), fileName, download: false, margins: DEFAULT_MARGINS });
    assertOpen();
    if (!(blob instanceof Blob) || blob.size === 0) throw new Error("PDF_PREVIEW_EMPTY_DOCUMENT");
    url = URL.createObjectURL(blob);
    assertOpen();
    frame = doc.createElement("iframe");
    frame.title = title;
    frame.setAttribute("aria-label", previewLabel);
    frame.style.cssText = "position:fixed;inset:0;width:100%;height:100%;border:0;display:none";
    frame.src = url;
    await new Promise<void>((resolve, reject) => {
      rejectLoading = reject;
      frame!.onload = () => {
        try { assertOpen(); } catch (error) { reject(error); return; }
        resolve();
      };
      frame!.onerror = () => reject(new Error("PDF_PREVIEW_LOAD_FAILED"));
      timer = setTimeout(() => reject(new Error("PDF_PREVIEW_LOAD_TIMEOUT")), 20_000);
      doc.body.appendChild(frame!);
    });
    if (timer !== null) clearTimeout(timer);
    timer = null;
    rejectLoading = null;
    assertOpen();
    frame.onload = null;
    frame.onerror = null;
    frame.style.display = "block";
    loading.remove();
    return win;
  } catch (error) {
    dispose();
    try {
      if (!win.closed && win.document === doc) {
        loading.textContent = errorLabel;
        loading.setAttribute("role", "alert");
        doc.body.replaceChildren(loading);
      }
    } catch { /* A closed/cross-origin window cannot receive an error message. */ }
    throw error;
  }
}

/**
 * Opens a sanitized HTML window and triggers print() only after the document
 * is fully loaded (images, fonts, layout). Prevents the "blank print preview"
 * race that happens with a fixed setTimeout.
 */
export async function openAndPrintWindow(html: string): Promise<void> {
  const clean = sanitizeGeneratedPdfHtml(html);
  const blob = await generatePdfFromHtml({
    htmlContent: clean,
    fileName: `print-${Date.now()}`,
    download: false,
    margins: DEFAULT_MARGINS,
  });
  await printPdfBlob(blob);
}

/** Download the same sanitized template used by preview and printing. */
export async function downloadSanitizedPdf(html: string, fileName: string): Promise<void> {
  await generatePdfFromHtml({
    htmlContent: sanitizeGeneratedPdfHtml(html),
    fileName,
    download: true,
    margins: DEFAULT_MARGINS,
  });
}

export async function printCurrentPageAsPdf(fileName = "report"): Promise<void> {
  const blob = await generatePdfFromHtml({
    htmlContent: document.documentElement.outerHTML,
    fileName,
    download: false,
    margins: DEFAULT_MARGINS,
  });
  await printPdfBlob(blob);
}
