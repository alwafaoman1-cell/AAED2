import { useEffect, useState } from "react";
import { Download, ExternalLink } from "lucide-react";
import { useTranslation } from "react-i18next";

/** A user gesture on a real link still works when a delayed print or save request was ignored. */
export default function PdfFileLinks({ blob, fileName, onExport }: { blob: Blob; fileName: string; onExport?: () => void }) {
  const { i18n } = useTranslation();
  const en = i18n.language?.startsWith("en");
  const [file, setFile] = useState<{ blob: Blob; url: string } | null>(null);
  useEffect(() => {
    const url = URL.createObjectURL(blob);
    setFile({ blob, url });
    // An open or save can continue after the dialog closes on mobile.
    return () => { window.setTimeout(() => URL.revokeObjectURL(url), 60_000); };
  }, [blob]);

  if (file?.blob !== blob) return null;
  const linkClass = "inline-flex min-h-10 items-center gap-1.5 rounded-md px-2 text-sm font-medium text-primary underline underline-offset-4 hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring";
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2" dir={en ? "ltr" : "rtl"}>
      <a className={linkClass} href={file.url} target="_blank" rel="noopener noreferrer" onClick={onExport}>
        <ExternalLink size={15} aria-hidden />{en ? "Open PDF for printing" : "فتح PDF للطباعة"}
      </a>
      <a className={linkClass} href={file.url} download={fileName} rel="noopener" onClick={onExport}>
        <Download size={15} aria-hidden />{en ? "Save file directly" : "حفظ الملف مباشرة"}
      </a>
    </div>
  );
}
