import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { MessageSquareText } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { Button } from "@/components/ui/button";
import { listLinkedVehicleVisitNotes, listVehicleVisitNotes } from "@/lib/vehicleVisitNotes";

export function VehicleVisitNotes({ entryId, source, sourceId, compact = false }: {
  entryId?: string; source?: "claim" | "work_order"; sourceId?: string; compact?: boolean;
}) {
  const { i18n } = useTranslation();
  const { profile } = useAuth();
  const en = i18n.language.startsWith("en");
  const notes = useQuery({
    queryKey: ["vehicle_visit", "staff-notes", profile?.tenant_id, entryId || source, sourceId],
    enabled: Boolean(profile?.tenant_id && (entryId || source && sourceId)),
    queryFn: () => entryId ? listVehicleVisitNotes(entryId) : listLinkedVehicleVisitNotes(source!, sourceId!),
    staleTime: 5_000,
  });
  return <section className={compact ? "space-y-3" : "space-y-3 rounded-xl border bg-card p-4"} aria-label={en ? "Visit notes" : "ملاحظات الزيارة"}>
    <h3 className="flex items-center gap-2 font-semibold"><MessageSquareText className="h-4 w-4" aria-hidden="true" />{en ? "Visit notes" : "ملاحظات الزيارة"}</h3>
    {notes.isPending && <p role="status" className="text-sm text-muted-foreground">{en ? "Loading notes…" : "جارٍ تحميل الملاحظات…"}</p>}
    {notes.isError && <div role="alert" className="space-y-2 text-sm text-destructive"><p>{en ? "Could not load saved notes." : "تعذّر تحميل الملاحظات المحفوظة."}</p><Button variant="outline" onClick={() => void notes.refetch()}>{en ? "Retry" : "إعادة المحاولة"}</Button></div>}
    {notes.isSuccess && !notes.data.length && <p className="text-sm text-muted-foreground">{en ? "No visit notes recorded." : "لا توجد ملاحظات مسجلة للزيارة."}</p>}
    {notes.isSuccess && <div className="space-y-2">{notes.data.map(note => <article key={note.id} className="rounded-lg border bg-muted/20 p-3 text-sm">
      <div className="mb-2 flex flex-wrap justify-between gap-2 text-xs text-muted-foreground">{note.entryNumber && <bdi>{note.entryNumber}</bdi>}<time dateTime={note.createdAt}>{new Date(note.createdAt).toLocaleString(en ? "en-GB" : "ar-OM")}</time></div>
      <p className="whitespace-pre-wrap break-words">{note.body}</p>
    </article>)}</div>}
  </section>;
}

export default VehicleVisitNotes;
