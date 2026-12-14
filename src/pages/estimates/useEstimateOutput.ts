import { useRef } from "react";
import { toast } from "sonner";
import { generatePdfFromHtml } from "@/lib/htmlToPdf";
import { openAndPrintWindow } from "@/lib/safePdfWindow";

/** The print helper returns a Promise, including when capture fails on mobile. */
export function useEstimateOutput(language: "ar" | "en") {
  const busy = useRef(new Set<string>());
  return async (action: "print" | "download", number: string, render: () => string) => {
    const id = `estimate-${action}-${number}`;
    if (busy.current.has(id)) return;
    busy.current.add(id);
    const text = (ar: string, en: string) => language === "ar" ? ar : en;
    toast.loading(text("جارٍ تجهيز التقدير…", "Preparing estimate…"), { id });
    try {
      const html = render();
      if (action === "print") {
        await openAndPrintWindow(html);
        toast.success(text("تم تجهيز ملف الطباعة", "Print file ready"), { id });
      } else {
        await generatePdfFromHtml({ htmlContent: html, fileName: `Estimate-${number}` });
        toast.success(text("بدأ تنزيل PDF", "PDF download started"), { id });
      }
    } catch {
      toast.error(action === "print"
        ? text("تعذّر تجهيز الطباعة. جرّب تنزيل PDF.", "Could not prepare for printing. Try downloading the PDF.")
        : text("تعذّر تنزيل التقدير. أعد المحاولة.", "Could not download the estimate. Please retry."), { id });
    } finally {
      busy.current.delete(id);
    }
  };
}
