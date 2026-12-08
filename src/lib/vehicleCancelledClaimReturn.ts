import { supabase } from "@/integrations/supabase/client";
import { isUuid } from "@/lib/uuid";
import type { VehicleVisitItem, VehicleVisitWorkflow } from "@/lib/vehicleVisitLifecycle";

export function getArchivedCancelledClaimReturnEntryId(
  entry: { id?: string; tenant_id?: string; vehicle_id?: string; status?: string } | null | undefined,
  workflow: VehicleVisitWorkflow | null | undefined,
): string | null {
  const returnEntryId = workflow?.cancelled_claim_return_entry_id;
  return entry?.status === "Cancelled" && workflow?.stage === "cancelled"
    && workflow.entry_id === entry.id && workflow.tenant_id === entry.tenant_id && workflow.vehicle_id === entry.vehicle_id
    && isUuid(returnEntryId) && returnEntryId !== entry.id ? returnEntryId : null;
}

export function isReopenedInsuranceVisitPendingReview(visit: VehicleVisitItem | null | undefined): boolean {
  const entry = visit?.entry;
  const workflow = visit?.workflow;
  const claim = entry?.claim || entry?.converted_claim;
  return Boolean(
    visit?.reviewReason === "source_regressed" && workflow?.stage === "cancelled"
    && workflow.review_reason === "source_regressed" && workflow.entry_id === entry?.id
    && entry?.vehicle_id && workflow.vehicle_id === entry.vehicle_id && workflow.tenant_id === entry.tenant_id
    && claim?.id && claim.tenant_id === entry.tenant_id && claim.vehicle_id === entry.vehicle_id
    && claim.id === (entry.insurance_claim_id || entry.converted_claim_id)
    && (!entry.insurance_claim_id || !entry.converted_claim_id || entry.insurance_claim_id === entry.converted_claim_id)
    && ["pending", "approved", "paid"].includes(claim.status)
  );
}

export async function getCancelledClaimVehicleReturn(entryId: string): Promise<{ entry_id: string; source_claim_id: string; arrived_at: string } | null> {
  const { data, error } = await supabase.rpc("get_cancelled_claim_vehicle_return" as any, {
    p_source_entry_id: entryId,
  } as any);
  if (error) throw error;
  const row = data as unknown as { entry_id: string; source_claim_id: string; arrived_at: string } | null;
  return row && isUuid(row.entry_id) && row.entry_id !== entryId && isUuid(row.source_claim_id)
    && Number.isFinite(Date.parse(row.arrived_at)) ? row : null;
}
