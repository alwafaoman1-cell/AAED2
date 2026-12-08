import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { FileText, ImageIcon, Loader2, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/contexts/AuthContext";
import { Button } from "@/components/ui/button";
import { getVehicleVisitAttachments, removeDraftVehicleVisitMedia, type VehicleVisitAttachment } from "@/lib/vehicleVisitAttachments";
import { getVehicleVisitDocumentUrl } from "@/lib/vehicleVisitLifecycle";
import { queryKeys } from "@/lib/queryKeys";

export function VehicleVisitAttachments({ entryId }: { entryId: string }) {
  const { i18n } = useTranslation();
  const { profile, hasRole } = useAuth();
  const qc = useQueryClient();
  const en = i18n.language.startsWith("en");
  const [opening, setOpening] = useState<string | null>(null);
  const removeLock = useRef(false);
  const assets = useQuery({ queryKey: ["vehicle_visit", "workspace-assets", profile?.tenant_id, entryId],
    queryFn: () => getVehicleVisitAttachments(entryId), enabled: Boolean(profile?.tenant_id && entryId), staleTime: 5_000 });
  const remove = useMutation({ mutationFn: (mediaId: string) => removeDraftVehicleVisitMedia(entryId, mediaId),
    onSuccess: async () => {
      await Promise.all([qc.invalidateQueries({ queryKey: ["vehicle_visit"] }), qc.invalidateQueries({ queryKey: queryKeys.vehicleEntries.all })]);
      toast.success(en ? "Draft attachment removal verified." : "تم التحقق من إزالة المرفق من المسودة.");
    }, onError: () => toast.error(en ? "Could not verify removal. Refresh before retrying." : "تعذّر تأكيد الإزالة. حدّث البيانات قبل إعادة المحاولة."),
    onSettled: () => { removeLock.current = false; },
  });
  function removeItem(item: VehicleVisitAttachment) {
    if (removeLock.current || !window.confirm(en ? "Remove this attachment from the unsigned draft?" : "إزالة هذا المرفق من المسودة غير الموقّعة؟")) return;
    removeLock.current = true;
    remove.mutate(item.id);
  }
  async function open(item: VehicleVisitAttachment) {
    if (opening) return;
    const preview = window.open("about:blank", "_blank");
    if (preview) preview.opener = null;
    setOpening(item.key);
    try {
      const url = item.source === "document_engine" ? await getVehicleVisitDocumentUrl(item.id) : item.url;
      if (!url) throw new Error("FILE_UNAVAILABLE");
      if (preview) preview.location.href = url;
      else toast.error(en ? "Allow pop-ups to preview this file." : "اسمح بالنوافذ المنبثقة لمعاينة الملف.");
    } catch {
      preview?.close();
      toast.error(en ? "Could not open this file. Refresh and retry." : "تعذّر فتح الملف. حدّث البيانات وأعد المحاولة.");
    } finally { setOpening(null); }
  }
  function group(title: string, items: VehicleVisitAttachment[], shared = false) {
    return <section className="space-y-3" aria-label={title}><h3 className="font-semibold">{title} <span className="text-sm text-muted-foreground">({items.length})</span></h3>
      {shared && <p className="text-xs leading-5 text-muted-foreground">{en ? "Files linked to the same claim or confirmed work order. These can include other visits; they do not change the signed intake." : "ملفات مرتبطة بالمطالبة أو أمر العمل المؤكد، وقد تشمل زيارات أخرى. لا تغيّر نموذج الدخول الموقّع."}</p>}
      {!items.length && <p className="text-sm text-muted-foreground">{en ? "No attachments in this group." : "لا توجد مرفقات في هذا القسم."}</p>}
      <div className="grid grid-cols-1 gap-3 min-[420px]:grid-cols-2 lg:grid-cols-3">{items.map(item => <article key={item.key} className="min-w-0 rounded-lg border bg-card"><button type="button"
        className="min-h-24 w-full min-w-0 overflow-hidden rounded-lg bg-card text-start transition-colors hover:bg-muted/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
        disabled={Boolean(opening) || (item.source !== "document_engine" && !item.url)} onClick={() => void open(item)}>
        {item.kind === "image" && item.url ? <img src={item.url} alt="" loading="lazy" className="aspect-[4/3] w-full object-cover" /> : <div className="flex h-20 items-center justify-center bg-muted/30">{item.kind === "image" ? <ImageIcon className="h-7 w-7 text-primary" aria-hidden="true" /> : <FileText className="h-7 w-7 text-primary" aria-hidden="true" />}</div>}
        <span className="flex min-w-0 items-center gap-2 p-3 text-sm"><span className="min-w-0 break-all">{item.name}</span>{opening === item.key && <Loader2 className="h-4 w-4 shrink-0 animate-spin" aria-hidden="true" />}</span>
        {item.source !== "document_engine" && !item.url && <span className="block px-3 pb-3 text-xs text-destructive">{en ? "File reference unavailable; record preserved." : "رابط الملف غير متاح؛ السجل محفوظ."}</span>}
      </button>{!shared && item.source === "media" && assets.data?.canRemoveIntakeMedia && hasRole("admin", "manager") && <div className="flex justify-end border-t p-1"><Button type="button" variant="ghost" className="min-h-11 text-destructive" disabled={remove.isPending} onClick={() => removeItem(item)}><Trash2 className="me-2 h-4 w-4" aria-hidden="true" />{en ? "Remove from draft" : "إزالة من المسودة"}</Button></div>}</article>)}</div>
    </section>;
  }
  return <div className="space-y-6" dir={en ? "ltr" : "rtl"}>
    <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="text-lg font-bold">{en ? "Photos and documents" : "الصور والمستندات"}</h2><Button variant="outline" disabled={assets.isFetching} onClick={() => void assets.refetch()}>{assets.isFetching && <Loader2 className="me-2 h-4 w-4 animate-spin" aria-hidden="true" />}{en ? "Refresh" : "تحديث"}</Button></div>
    {assets.isPending && <p role="status">{en ? "Loading attachments…" : "جارٍ تحميل المرفقات…"}</p>}
    {assets.isError && <p role="alert" className="text-sm text-destructive">{en ? "Could not load attachments. Refresh to retry." : "تعذّر تحميل المرفقات. اضغط تحديث لإعادة المحاولة."}</p>}
    {assets.isSuccess && <>{group(en ? "This intake / visit" : "نموذج الدخول / الزيارة الحالية", assets.data.intake)}{group(en ? "Linked claim and work order" : "المطالبة وأمر العمل المرتبطان", assets.data.linked, true)}</>}
  </div>;
}

export default VehicleVisitAttachments;
