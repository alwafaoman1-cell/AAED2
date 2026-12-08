import { useEffect, useId, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import PdfPreviewDialog from "@/components/PdfPreviewDialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { useAuth } from "@/contexts/AuthContext";
import { getLinkedVehicleVisit } from "@/lib/vehicleVisitLifecycle";
import { getWorkerVehicleCardData, type WorkerVehicleCardData } from "@/lib/workerVehicleCardData";
import { buildWorkerVehicleCardHtml } from "@/lib/workerVehicleCardDocument";
import type { WorkOrder } from "@/lib/workOrdersStore";

interface Props {
  order: WorkOrder;
  cloudOrderId: string | null;
  language: "ar" | "en";
  title: string;
  onOpenChange: (open: boolean) => void;
}

interface PreparedCard {
  data: WorkerVehicleCardData;
  blank: boolean;
  language: Props["language"];
  attempt: number;
  html: string;
  failed: boolean;
}

export default function WorkerVehicleCardDialog({ order, cloudOrderId, language, title, onOpenChange }: Props) {
  const { profile } = useAuth();
  const blankId = useId();
  const [blank, setBlank] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [prepared, setPrepared] = useState<PreparedCard>();
  const tenantId = profile?.tenant_id;
  const loadVisit = Boolean(tenantId && cloudOrderId);
  const visit = useQuery({
    queryKey: ["vehicle_visit", "linked", "work_order", cloudOrderId, tenantId],
    queryFn: () => getLinkedVehicleVisit("work_order", cloudOrderId!),
    enabled: loadVisit,
    staleTime: 15_000,
    retry: false,
  });
  const waitingForVisit = !blank && loadVisit && visit.isPending;
  const verifiedVisit = visit.isError ? undefined : visit.data;
  const data = useMemo(() => getWorkerVehicleCardData(order, verifiedVisit, language), [order, verifiedVisit, language]);

  useEffect(() => {
    if (waitingForVisit) return;
    let active = true;
    void buildWorkerVehicleCardHtml(data, language, blank).then((html) => {
      if (active) setPrepared({ data, blank, language, attempt, html, failed: false });
    }).catch(() => {
      if (active) setPrepared({ data, blank, language, attempt, html: "", failed: true });
    });
    return () => { active = false; };
  }, [data, blank, language, attempt, waitingForVisit]);

  const current = !waitingForVisit && prepared?.data === data
    && prepared.blank === blank && prepared.language === language && prepared.attempt === attempt
    ? prepared : undefined;
  const label = (ar: string, en: string) => language === "en" ? en : ar;
  const fileName = [title, blank ? label("نسخة فارغة", "Blank copy") : data.workOrderNumber].filter(Boolean).join(" - ");

  return (
    <PdfPreviewDialog
      open
      onOpenChange={onOpenChange}
      title={title}
      fileName={fileName}
      htmlContent={current?.html ?? ""}
      allowShare={false}
      allowDataExport={false}
      documentOptions={
        <div dir={language === "ar" ? "rtl" : "ltr"} className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <label htmlFor={blankId} className="flex min-h-11 cursor-pointer items-center gap-2 text-sm font-medium">
            <Checkbox id={blankId} checked={blank} onCheckedChange={value => setBlank(value === true)} />
            {label("نسخة فارغة للكتابة اليدوية", "Blank copy for handwriting")}
          </label>
          <span className="text-xs text-muted-foreground">{label("A4 · الحجم الفعلي 100%", "A4 · Actual size 100%")}</span>
          {!current && <span role="status" className="text-xs text-muted-foreground">
            {label("جارٍ تجهيز البطاقة…", "Preparing the card…")}
          </span>}
          {current?.failed && <div className="flex flex-wrap items-center gap-2">
            <p role="alert" className="text-sm text-destructive">{label("تعذّر تجهيز البطاقة للطباعة.", "Could not prepare the card for printing.")}</p>
            <Button type="button" size="sm" variant="outline" className="min-h-11" onClick={() => setAttempt(value => value + 1)}>
              {label("إعادة المحاولة", "Retry")}
            </Button>
          </div>}
          {!blank && visit.isError && <p role="status" className="text-xs text-muted-foreground">
            {label("تعذّر تحميل الزيارة المرتبطة. حقول الزيارة فارغة.", "The linked visit could not be loaded. Visit fields are blank.")}
          </p>}
        </div>
      }
    />
  );
}
