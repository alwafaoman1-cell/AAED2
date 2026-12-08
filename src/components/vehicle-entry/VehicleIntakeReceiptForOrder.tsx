import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { loadVehicleDeliveryVisitId } from "@/lib/vehicleDeliveryReceipt";
import VehicleIntakeReceiptCheck from "./VehicleIntakeReceiptCheck";
export default function VehicleIntakeReceiptForOrder({ orderId, orderNumber, recordVisitId, receiptId, legacyReason, workflowRequirementOverrideId, readOnly, onChange }: {
  orderId: string; orderNumber?: string; receiptId?: string | null; legacyReason?: string | null; readOnly: boolean;
  recordVisitId?: string | null;
  workflowRequirementOverrideId?: string | null;
  onChange: (id: string | null, reason: string) => void;
}) {
  const { i18n } = useTranslation();
  const entry = useQuery({ queryKey: ["handover-intake-visit", orderId], queryFn: () => loadVehicleDeliveryVisitId({ id: orderId, orderNumber }), enabled: recordVisitId === undefined });
  if (readOnly && recordVisitId === null) return <p role="status">{i18n.language.startsWith("en") ? "This historical handover has no recorded visit link." : "لا يوجد رابط زيارة مسجل لهذا المحضر التاريخي."}</p>;
  if (entry.isLoading) return <p role="status">{i18n.language.startsWith("en") ? "Loading intake visit…" : "جارٍ تحميل زيارة الدخول…"}</p>;
  const entryId = recordVisitId === undefined ? entry.data : recordVisitId;
  if (!entryId) return <p role="alert" className="text-destructive">{i18n.language.startsWith("en") ? "A valid visit link is required before delivery." : "يلزم ربط زيارة دخول صحيحة قبل التسليم."}</p>;
  return <VehicleIntakeReceiptCheck entryId={entryId} receiptId={receiptId} legacyReason={legacyReason} workflowRequirementOverrideId={workflowRequirementOverrideId} readOnly={readOnly} onChange={onChange} showMissingReceiptHelp />;
}
