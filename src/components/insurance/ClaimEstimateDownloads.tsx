import { useEffect, useMemo, useRef, useState } from "react";
import { Download, ExternalLink, Loader2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import PdfFileLinks from "@/components/PdfFileLinks";
import { generatePdfFromHtml } from "@/lib/htmlToPdf";
import { downloadPdfBlob } from "@/lib/pdfFileDownload";
import type { ClaimEstimateLifecycle } from "@/lib/claimEstimateLifecycle";
import type { ClaimMediaRecord } from "@/lib/insurance/claimMediaService";
import { parseMediaStorageReference } from "@/lib/vehicleMediaUrls";

interface Props {
  claimId: string;
  lifecycle: ClaimEstimateLifecycle;
  media: ClaimMediaRecord[];
  draft: boolean;
  prepareNumber: () => Promise<string>;
  buildPdf: (number: string) => string;
  obtainPdf?: (number: string, html: string) => Promise<Blob>;
}

// Several revisions can have identical filenames. Only the current
// object, resolved for this claim by the existing media query, is safe to offer.
function savedPdf({ claimId, lifecycle, media }: Props) {
  const path = lifecycle.storagePath;
  const regenerated = lifecycle.status === "modified_after_send" && lifecycle.generatedAt && lifecycle.modifiedAt
    && Date.parse(lifecycle.generatedAt) >= Date.parse(lifecycle.modifiedAt);
  if (!path?.endsWith(".pdf") || !(regenerated || ["ready", "sent"].includes(lifecycle.status))) return null;
  const row = media.find(m => m.claim_id === claimId && !m.deleted_at && m.category === "claim_estimate"
    && m.media_type === "document" && m.storage_bucket === "insurance-docs" && m.storage_path === path);
  if (!row?.url || !path.startsWith(`${row.tenant_id}/${claimId}/claim_estimate/`)) return null;
  const reference = parseMediaStorageReference(row.url);
  if (reference?.bucket !== row.storage_bucket || reference.path !== path) return null;
  if (!row.url.startsWith(`${import.meta.env.VITE_SUPABASE_URL?.replace(/\/$/, "")}/storage/v1/object/sign/`)) return null;
  return path.includes("/working-") ? row.url + "&v=" + lifecycle.revision : row.url;
}

export default function ClaimEstimateDownloads(props: Props) {
  const { i18n } = useTranslation();
  const en = i18n.language?.startsWith("en");
  const savedUrl = savedPdf(props);
  const [preparing, setPreparing] = useState(false);
  const [prepared, setPrepared] = useState<{ html: string; number: string; fileName: string; blob: Blob }>();
  const activeRequest = useRef<symbol | null>(null);
  useEffect(() => () => { activeRequest.current = null; }, []);
  const { draft, buildPdf, prepareNumber, lifecycle } = props;
  const currentFile = useMemo(() => prepared && prepared.html === buildPdf(prepared.number) ? prepared : null, [prepared, buildPdf]);

  async function download() {
    if (activeRequest.current) return;
    const request = Symbol();
    activeRequest.current = request;
    setPreparing(true);
    setPrepared(undefined);
    try {
      const number = await prepareNumber();
      if (activeRequest.current !== request) return;
      const html = buildPdf(number);
      const name = `Estimate-${number}${draft ? "-draft" : ""}`;
      const blob = props.obtainPdf ? await props.obtainPdf(number, html)
        : await generatePdfFromHtml({ htmlContent: html, fileName: name, download: false });
      if (activeRequest.current !== request) return;
      const fileName = `${name.replace(/[^A-Za-z0-9._-]/g, "_")}.pdf`;
      setPrepared({ html, number, fileName, blob });
      downloadPdfBlob(blob, fileName);
    } catch (error) {
      if (activeRequest.current === request) {
        toast.error(error instanceof Error ? error.message : (en ? "Could not download the estimate" : "تعذّر تنزيل تقدير الإصلاح"));
      }
    } finally {
      if (activeRequest.current === request) {
        activeRequest.current = null;
        setPreparing(false);
      }
    }
  }

  return <>
    <Button type="button" variant="outline" size="sm" disabled={preparing} onClick={download} className="min-h-11 gap-1.5 whitespace-normal">
      {preparing ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />}
      {preparing ? (en ? "Preparing PDF…" : "جارٍ تجهيز PDF…") : draft
        ? (en ? "Download draft" : "تنزيل المسودة")
        : (en ? "Download repair estimate" : "تحميل تقدير الإصلاح")}
    </Button>
    {savedUrl && <Button asChild variant="outline" size="sm" className="min-h-11 gap-1.5 whitespace-normal">
      <a href={savedUrl} target="_blank" rel="noopener noreferrer">
        <ExternalLink size={14} />
        {en ? "Open saved PDF for printing" : "فتح النسخة المحفوظة للطباعة"} · {en ? "Rev." : "م"}{lifecycle.revision}
      </a>
    </Button>}
    {draft && <p role="status" className="basis-full text-xs text-amber-700 dark:text-amber-300">
      {en ? "The draft includes unsaved changes. Printing it will not update the archive."
        : "تتضمن المسودة تعديلات غير محفوظة. طباعتها أو تنزيلها لن يحدّث الأرشيف."}
    </p>}
    {currentFile && <PdfFileLinks blob={currentFile.blob} fileName={currentFile.fileName} />}
  </>;
}
