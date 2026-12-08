import { useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { FileText, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/contexts/AuthContext";
import { Button } from "@/components/ui/button";
import { listLinkedOperationalDocuments } from "@/lib/linkedOperationalDocuments";
import { getVehicleVisitDocumentUrl } from "@/lib/vehicleVisitLifecycle";

export function LinkedOperationalDocuments({ source, sourceId }: { source: "claim" | "work_order"; sourceId?: string }) {
  const { i18n } = useTranslation(); const en = i18n.language.startsWith("en"); const { profile } = useAuth();
  const [opening, setOpening] = useState<string | null>(null); const lock = useRef(false);
  const files = useQuery({ queryKey: ["vehicle_visit", "linked-operational-documents", profile?.tenant_id, source, sourceId],
    queryFn: () => listLinkedOperationalDocuments(source, sourceId!), enabled: Boolean(profile?.tenant_id && sourceId), staleTime: 5_000 });
  async function open(fileId: string) {
    if (lock.current) return; lock.current = true;
    const preview = window.open("about:blank", "_blank"); if (preview) preview.opener = null; setOpening(fileId);
    try {
      const url = await getVehicleVisitDocumentUrl(fileId); if (!preview) throw new Error("POPUP_BLOCKED"); preview.location.href = url;
    } catch { preview?.close(); toast.error(en ? "Could not open this linked file. Refresh and retry." : "تعذّر فتح الملف المرتبط. حدّث البيانات وأعد المحاولة."); }
    finally { lock.current = false; setOpening(null); }
  }
  if (files.isSuccess && !files.data.length) return null;
  return <section className="space-y-3 border-t pt-4" aria-label={en ? "Linked operational files" : "الملفات التشغيلية المرتبطة"}>
    <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="text-sm font-semibold">{en ? "Linked operational files" : "الملفات التشغيلية المرتبطة"}{files.isSuccess ? ` (${files.data.length})` : ""}</h3><Button size="sm" variant="ghost" className="min-h-11" disabled={files.isFetching} onClick={() => void files.refetch()}>{en ? "Refresh" : "تحديث"}</Button></div>
    {files.isPending && <p role="status" className="text-sm text-muted-foreground">{en ? "Loading linked files…" : "جارٍ تحميل الملفات المرتبطة…"}</p>}
    {files.isError && <p role="alert" className="text-sm text-destructive">{en ? "Could not load linked files." : "تعذّر تحميل الملفات المرتبطة."}</p>}
    {files.isSuccess && <div className="grid grid-cols-1 gap-3 min-[420px]:grid-cols-2 lg:grid-cols-3">{files.data.map(file => <button key={file.id} type="button" disabled={Boolean(opening)} onClick={() => void open(file.id)} className="min-h-24 min-w-0 overflow-hidden rounded-lg border bg-muted/10 text-start hover:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60">
      {file.kind === "image" && file.url ? <img src={file.url} alt="" loading="lazy" className="aspect-[4/3] w-full object-cover" /> : <div className="flex h-16 items-center justify-center"><FileText className="h-6 w-6 text-primary" aria-hidden="true" /></div>}
      <span className="flex items-center gap-2 break-all p-3 text-sm">{file.name}{opening === file.id && <Loader2 className="h-4 w-4 shrink-0 animate-spin" aria-hidden="true" />}</span>
    </button>)}</div>}
  </section>;
}
