import SalesDocEditorPage from "@/components/sales/SalesDocEditorPage";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/contexts/AuthContext";
import { useWorkOrderDetailRecord } from "@/hooks/useWorkOrderDetailRecord";
import { canAccessPath } from "@/lib/rbac";
import { isUuid } from "@/lib/uuid";
import { getWorkOrderPartsQuoteSource, type WorkOrderPartsQuoteSource } from "@/lib/workOrderPartsQuote";
import { useTranslation } from "react-i18next";
import { Link, useParams, useSearchParams } from "react-router-dom";

function QuoteEditor({ isAr, partsSource }: { isAr: boolean; partsSource?: WorkOrderPartsQuoteSource }) {
  return (
    <SalesDocEditorPage
      type="quote"
      title={isAr ? "إنشاء عرض سعر" : "New quote"}
      backRoute="/sales/quotes"
      detailRoute={(id) => `/sales/quotes/${id}`}
      workOrderPartsQuote={partsSource}
    />
  );
}

function WorkOrderPartsQuote({ workOrderId, isAr }: { workOrderId: string; isAr: boolean }) {
  const { profile } = useAuth();
  const validId = isUuid(workOrderId);
  const canCreateQuote = canAccessPath("/sales/quotes/new", profile?.role);
  const { order, loading, error, retry } = useWorkOrderDetailRecord(
    canCreateQuote && validId ? workOrderId : "",
    profile?.tenant_id,
  );
  const source = order && getWorkOrderPartsQuoteSource(order, workOrderId);

  if (!canCreateQuote) {
    return <p role="alert" className="py-12 text-center text-sm text-muted-foreground">
      {isAr ? "لا تملك صلاحية إنشاء عروض الأسعار." : "You do not have permission to create quotes."}
    </p>;
  }
  if (loading && validId) {
    return <p role="status" className="py-12 text-center text-sm text-muted-foreground">
      {isAr ? "جارٍ تحميل قطع الغيار من أمر العمل…" : "Loading required parts from the work order…"}
    </p>;
  }
  if (error || !source) {
    return <div className="space-y-3 py-12 text-center">
      <p role="alert" className="text-sm text-muted-foreground">
        {error || !order || order.deletedAt || order.cloudId?.toLowerCase() !== workOrderId.toLowerCase()
          ? (isAr ? "تعذّر تحميل أمر العمل." : "Could not load the work order.")
          : (isAr ? "لا توجد قطع غيار قابلة للنقل من أمر العمل." : "This work order has no spare parts to import.")}
      </p>
      <div className="flex justify-center gap-2">
        {error && <Button type="button" variant="outline" onClick={retry}>{isAr ? "إعادة المحاولة" : "Retry"}</Button>}
        <Button asChild variant="outline">
          <Link to={validId ? `/work-orders/${workOrderId}` : "/sales/quotes"}>{isAr ? "رجوع" : "Back"}</Link>
        </Button>
      </div>
    </div>;
  }

  return <QuoteEditor key={`${profile?.tenant_id}:${workOrderId}`} isAr={isAr} partsSource={source} />;
}

export default function NewQuote() {
  const { i18n } = useTranslation();
  const isAr = i18n.language.startsWith("ar");
  const { id } = useParams();
  const [params] = useSearchParams();
  const workOrderId = params.get("workOrderId");

  return !id && workOrderId !== null
    ? <WorkOrderPartsQuote key={workOrderId} workOrderId={workOrderId.trim()} isAr={isAr} />
    : <QuoteEditor isAr={isAr} />;
}
