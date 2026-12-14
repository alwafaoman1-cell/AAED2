import type { UplItem } from "@/components/insurance/uplItems";
import { supabase } from "@/integrations/supabase/client";
import type { Tables } from "@/integrations/supabase/types";
import { persistedEntryClaimId } from "@/lib/claimEngineerEmail";
import { getClaimEstimateNumberState } from "@/lib/claimEstimateLifecycle";
import { toEnglishDigits } from "@/lib/formatters/numberFormat";
import { getVehicleEntry } from "@/lib/vehicleEntryService";
import { getReviewVisitContext, isVehicleReviewVisit } from "@/lib/vehicleReviewVisit";

export interface VisitEstimateScope {
  tenantId: string;
  entryId: string;
  claimId: string;
  vehicleId: string;
  sourceEntryId?: string;
}

export interface EstimateDraft {
  date: string;
  type: "auto" | "lump_sum" | "upl";
  amount: string;
  items: UplItem[];
}

type Claim = Tables<"insurance_claims">;

export function estimateDraft(claim: Claim): EstimateDraft {
  return {
    date: claim.estimate_date || claim.created_at.slice(0, 10),
    type: claim.estimation_type === "upl" || claim.estimation_type === "lump_sum" ? claim.estimation_type : "auto",
    amount: String(claim.estimated_cost ?? claim.estimated_amount ?? ""),
    items: Array.isArray(claim.upl_items) ? claim.upl_items as unknown as UplItem[] : [],
  };
}

// Keep the write surface restricted to estimate data. Approval, invoice, LPO,
// notes, workflow and document lifecycle fields must never be sent by this editor.
export function estimatePatch(draft: EstimateDraft) {
  const { date, type, items } = draft;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date))
    || new Date(date).toISOString().slice(0, 10) !== date) return null;
  const amount = toEnglishDigits(draft.amount).trim();
  if (type !== "upl" && !/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,3})?$/.test(amount)) return null;
  if (type === "upl" && (!items.length || items.some(item => !item.description?.trim()
    || !Number.isFinite(item.quantity) || item.quantity <= 0
    || !Number.isFinite(item.unit_price) || item.unit_price < 0))) return null;
  const total = type === "upl" ? items.reduce((sum, item) => sum + item.quantity * item.unit_price, 0)
    : Number(amount.replace(/,/g, ""));
  if (!Number.isFinite(total) || total < 0) return null;
  const rounded = Number(total.toFixed(3));
  return {
    estimation_type: type, estimate_date: date,
    estimated_cost: rounded, estimated_amount: rounded,
    upl_items: type === "upl" ? items.map(item => ({ ...item })) : [],
  };
}

export function canUpdateEstimate(claim: Claim) {
  return !!claim.updated_at && !claim.deleted_at && claim.status === "pending" && !claim.approved_at && !claim.insurance_approved_at
    && claim.claim_estimate_document_status !== "sent";
}

export async function loadVisitEstimate(scope: VisitEstimateScope) {
  const { claimId, tenantId, entryId, vehicleId, sourceEntryId } = scope;
  const [entry, result, review] = await Promise.all([
    getVehicleEntry(entryId, { includeAttachments: false }),
    supabase.from("insurance_claims").select(`
      *, customer:customers(name,phone,customer_code),
      vehicle:vehicles(brand,model,plate_number,plate_letters,plate_country,year,vin_number,vin,color),
      job_order:job_orders!insurance_claims_job_order_id_fkey(order_number,status)
    `).eq("id", claimId).eq("tenant_id", tenantId).eq("vehicle_id", vehicleId).is("deleted_at", null).single(),
    sourceEntryId ? getReviewVisitContext(entryId) : null,
  ]);
  if (result.error) throw result.error;
  const claim = result.data;
  if (!entry || entry.id !== entryId || entry.tenant_id !== tenantId || entry.vehicle_id !== vehicleId
    || claim.id !== claimId || claim.tenant_id !== tenantId || claim.vehicle_id !== vehicleId
    || (claim.vehicle_entry_id && ![entryId, sourceEntryId].includes(claim.vehicle_entry_id))
    || (entry.insurance_claim_id && entry.insurance_claim_id !== claimId)
    || (entry.converted_claim_id && entry.converted_claim_id !== claimId)
    || (sourceEntryId ? !isVehicleReviewVisit(entry) || review?.source_claim_id !== claimId
      || review.source_entry_id !== sourceEntryId || entry.vehicle_condition.review_return.source_entry_id !== sourceEntryId
      || review.source_handover_id !== entry.vehicle_condition.review_return.source_handover_id
      : isVehicleReviewVisit(entry) || persistedEntryClaimId(entry) !== claimId)) throw new Error("VISIT_ESTIMATE_LINK");
  return { claim, cancelled: entry.status === "Cancelled" };
}

export type VisitEstimate = Awaited<ReturnType<typeof loadVisitEstimate>>;

export async function saveVisitEstimate(scope: VisitEstimateScope, initial: Claim, draft: EstimateDraft, userId?: string) {
  const patch = estimatePatch(draft);
  if (!patch || !canUpdateEstimate(initial)) throw new Error("VISIT_ESTIMATE_INVALID");
  const [{ claim, cancelled }, numberState] = await Promise.all([
    loadVisitEstimate(scope), initial.claim_estimate_number ? getClaimEstimateNumberState(scope.claimId) : null,
  ]);
  if (initial.claim_estimate_number && (numberState?.historical_conflict || numberState?.number !== initial.claim_estimate_number)) {
    throw new Error("VISIT_ESTIMATE_NUMBER");
  }
  if (cancelled || !canUpdateEstimate(claim) || initial.id !== claim.id || initial.updated_at !== claim.updated_at) {
    throw new Error("VISIT_ESTIMATE_STALE");
  }
  // Check the version in the UPDATE itself as well as on the subsequent read.
  const { data, error } = await supabase.from("insurance_claims").update(patch)
    .eq("id", scope.claimId).eq("tenant_id", scope.tenantId).eq("vehicle_id", scope.vehicleId)
    .eq("updated_at", initial.updated_at).eq("status", initial.status).is("deleted_at", null)
    .eq("claim_estimate_document_status", initial.claim_estimate_document_status)
    .select("id,updated_at").maybeSingle();
  if (error) throw error;
  if (!data || data.id !== scope.claimId) throw new Error("VISIT_ESTIMATE_STALE");
  const saved = await loadVisitEstimate(scope);
  const verified = estimatePatch(estimateDraft(saved.claim));
  if (saved.cancelled || saved.claim.updated_at !== data.updated_at || !verified
    || saved.claim.estimated_amount !== patch.estimated_amount || saved.claim.estimated_cost !== patch.estimated_cost
    || verified.estimate_date !== patch.estimate_date || verified.estimation_type !== patch.estimation_type
    || verified.upl_items.length !== patch.upl_items.length || verified.upl_items.some((item, i) => {
      const original = patch.upl_items[i];
      return item.description !== original.description || item.quantity !== original.quantity || item.unit_price !== original.unit_price;
    })) throw new Error("VISIT_ESTIMATE_STALE");
  const auditSaved = await supabase.from("claim_audit_logs").insert({
    tenant_id: scope.tenantId, claim_id: scope.claimId, vehicle_id: scope.vehicleId, user_id: userId,
    category: "claim_estimate", action: "visit_estimate_saved",
    details: { entry_id: scope.entryId, estimation_type: patch.estimation_type, estimate_date: patch.estimate_date,
      estimated_cost: patch.estimated_cost, item_count: patch.upl_items.length },
  }).then(({ error }) => !error, () => false);
  return { saved, auditSaved };
}

export async function verifyVisitEstimateNumber(scope: VisitEstimateScope, current: VisitEstimate, create: boolean) {
  const previous = current.claim.claim_estimate_number;
  if (!previous && (!create || current.cancelled || !canUpdateEstimate(current.claim))) throw new Error("VISIT_ESTIMATE_INVALID");
  const state = await getClaimEstimateNumberState(scope.claimId, !previous);
  if (!state.number || state.historical_conflict || (previous && state.number !== previous)) {
    throw new Error("VISIT_ESTIMATE_NUMBER");
  }
  // Reservation can update updated_at. Never build a PDF from pre-reservation
  // data, or accidentally carry another user's edits into the open editor.
  const latest = await loadVisitEstimate(scope);
  if (latest.claim.claim_estimate_number !== state.number || latest.cancelled !== current.cancelled
    || (previous && latest.claim.updated_at !== current.claim.updated_at)
    || JSON.stringify(estimateDraft(latest.claim)) !== JSON.stringify(estimateDraft(current.claim))) {
    throw new Error("VISIT_ESTIMATE_STALE");
  }
  return { latest, number: state.number };
}
