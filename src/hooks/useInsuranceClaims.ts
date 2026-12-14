import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import { postInsuranceClaimApproval, removeInsuranceClaimJournal } from "@/lib/insuranceAccounting";
import { sanitizeClaimWritePayload } from "@/lib/supabasePayload";
import { queryKeys } from "@/lib/queryKeys";
import { createClaimInCloud } from "@/lib/insurance/claimPayloadService";
import { getCurrentTenantId } from "@/lib/cloud/createCloudStore";

function formatSupabaseNetworkError(error: unknown, fallback: string): string {
  const message = String((error as any)?.message || error || "");
  if (/failed to fetch|networkerror|load failed|fetch/i.test(message)) {
    return "تعذر الاتصال بقاعدة البيانات. تحقق من الاتصال ثم حاول مرة أخرى.";
  }
  return message || fallback;
}

export interface ClaimNeededPart {
  name: string;
  quantity: number;
  notes?: string;
}

export interface ClaimDocument {
  url: string;
  name: string;
  type: string; // "police_report" | "claim_form" | "quote" | "other"
}

export interface InsuranceClaim {
  id: string;
  tenant_id: string;
  job_order_id: string | null;
  customer_id: string;
  vehicle_id: string | null;
  claim_number: string;
  insurance_company: string;
  insurance_company_id: string | null;
  insurance_employee_id: string | null;
  estimated_amount: number;
  approved_amount: number;
  status: "pending" | "approved" | "rejected" | "paid" | "cancelled";
  notes: string | null;
  rejection_reason: string | null;
  approved_at: string | null;
  paid_at: string | null;
  created_at: string;
  updated_at: string;
  // extended fields (kept in DB; UI focuses on inspection/photos/cost only)
  incident_date: string | null;
  incident_location: string | null;
  incident_description: string | null;
  policy_number: string | null;
  policy_expiry_date: string | null;
  adjuster_name: string | null;
  adjuster_phone: string | null;
  deductible_amount: number;
  estimated_cost: number;
  estimation_type: string;
  vehicle_owner_name: string | null;
  vehicle_owner_phone: string | null;
  inspection_id: string | null;
  damage_photos: string[];
  documents: ClaimDocument[];
  needed_parts: ClaimNeededPart[];
  // workflow date tracking
  estimate_date: string | null;
  workshop_arrival_date: string | null;
  work_started_at: string | null;
  work_completed_at: string | null;
  delivered_at: string | null;
  vehicle_delivered_at?: string | null;
  vehicle_presence_status?: string | null;
  /** Server projection from the linked vehicle visit; never a persisted claim field. */
  list_vehicle_location?: string | null;
  temporary_inspection_release_id?: string | null;
  /** Creation provenance only; it never authorizes an operational exception. */
  workflow_requirement_revision?: number | null;
  // joined
  customer?: { name: string; phone: string | null; customer_code?: string | null };
  vehicle?: {
    brand: string;
    model: string;
    plate_number: string;
    plate_letters?: string | null;
    plate_country?: string | null;
    year: number | null;
    vin_number?: string | null;
    vehicle_cover_image_url?: string | null;
    vehicle_thumbnail_url?: string | null;
  };
  job_order?: { order_number: string; status: string };
}

export type ClaimInsert = {
  tenant_id: string;
  job_order_id?: string | null;
  customer_id: string;
  vehicle_id: string | null;
  claim_number: string;
  workflow_requirement_revision?: number | null;
  insurance_company: string;
  insurance_company_id?: string | null;
  insurance_employee_id?: string | null;
  estimated_amount: number;
  approved_amount?: number;
  status?: "pending" | "approved" | "rejected" | "paid" | "cancelled";
  notes?: string;
  incident_date?: string | null;
  incident_location?: string | null;
  incident_description?: string | null;
  policy_number?: string | null;
  policy_expiry_date?: string | null;
  adjuster_name?: string | null;
  adjuster_phone?: string | null;
  deductible_amount?: number;
  estimated_cost?: number;
  vehicle_owner_name?: string | null;
  vehicle_owner_phone?: string | null;
  inspection_id?: string | null;
  damage_photos?: string[];
  documents?: ClaimDocument[];
  needed_parts?: ClaimNeededPart[];
  // vehicle inline data (saved with claim even without vehicle_id)
  vehicle_make?: string | null;
  vehicle_model?: string | null;
  vehicle_plate?: string | null;
  vehicle_year?: number | null;
  vehicle_color?: string | null;
  // estimation type
  estimation_type?: "auto" | "lump_sum" | "upl";
  upl_items?: { description: string; quantity: number; unit_price: number }[];
  // workflow date tracking
  estimate_date?: string | null;
  workshop_arrival_date?: string | null;
  work_started_at?: string | null;
  work_completed_at?: string | null;
};

export interface InsuranceClaimListInput {
  tenantId: string;
  page: number;
  pageSize: number;
  search?: string;
  status?: string;
  company?: string;
  employeeId?: string;
  dateRange?: string;
  delivery?: string;
  sortBy?: string;
  sortDir?: "asc" | "desc";
}

export interface InsuranceClaimListResult {
  rows: InsuranceClaim[];
  pagination: { page: number; pageSize: number; totalRows: number; totalPages: number };
  summary: { total: number; estimatedTotal: number };
  filterOptions: { companies: string[] };
}

export async function fetchInsuranceClaimListPage(input: InsuranceClaimListInput): Promise<InsuranceClaimListResult> {
  const page = Math.max(1, Number(input.page) || 1);
  const pageSize = Math.min(100, Math.max(1, Number(input.pageSize) || 20));
  const { data, error } = await (supabase.rpc as any)("insurance_claims_list_rpc", {
    p_tenant_id: input.tenantId,
    p_page: page,
    p_page_size: pageSize,
    p_search: input.search?.trim() || "",
    p_status: input.status || "all",
    p_company: input.company || "all",
    p_employee_id: input.employeeId && input.employeeId !== "all" ? input.employeeId : null,
    p_date_range: input.dateRange || "all",
    p_delivery: input.delivery || "all",
    p_sort_by: input.sortBy || "created_at",
    p_sort_dir: input.sortDir || "desc",
  });
  if (error) throw error;
  const payload = data && typeof data === "object" ? data as Record<string, any> : {};
  const pagination = payload.pagination || {};
  const summary = payload.summary || {};
  const filterOptions = payload.filterOptions || {};
  return {
    rows: Array.isArray(payload.rows) ? payload.rows as InsuranceClaim[] : [],
    pagination: {
      page: Number(pagination.page || page),
      pageSize: Number(pagination.pageSize || pageSize),
      totalRows: Number(pagination.totalRows || 0),
      totalPages: Number(pagination.totalPages || 0),
    },
    summary: {
      total: Number(summary.total || 0),
      estimatedTotal: Number(summary.estimated_total || 0),
    },
    filterOptions: {
      companies: Array.isArray(filterOptions.companies) ? filterOptions.companies.filter(Boolean) : [],
    },
  };
}

export async function fetchAllInsuranceClaimListRows(
  input: Omit<InsuranceClaimListInput, "page" | "pageSize">,
  maxRows = 5000,
): Promise<InsuranceClaim[]> {
  const rows: InsuranceClaim[] = [];
  const pageSize = 100;
  for (let page = 1; rows.length < maxRows; page += 1) {
    const result = await fetchInsuranceClaimListPage({ ...input, page, pageSize });
    rows.push(...result.rows);
    if (page >= result.pagination.totalPages || result.rows.length === 0) break;
  }
  return rows.slice(0, maxRows);
}

export function useInsuranceClaims(enabled = true) {
  return useQuery({
    queryKey: queryKeys.insuranceClaims.all,
    enabled,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("insurance_claims" as any)
        .select(`
          *,
          customer:customers(name, phone, customer_code),
          vehicle:vehicles(brand, model, plate_number, plate_letters, plate_country, year, vin_number, vin, color, vehicle_cover_image_url, vehicle_thumbnail_url),
          job_order:job_orders!insurance_claims_job_order_id_fkey(order_number, status)
        `)
        .is("deleted_at", null)
        .order("created_at", { ascending: false });
      if (error) throw error;
      return data as unknown as InsuranceClaim[];
    },
  });
}

export function useCreateClaim() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (claimInput: ClaimInsert) => {
      return await createClaimInCloud(claimInput as any) as InsuranceClaim;
    },
    onSuccess: (created) => {
      qc.setQueryData(queryKeys.insuranceClaims.detail(created?.id), created);
      qc.setQueryData<InsuranceClaim[] | undefined>(queryKeys.insuranceClaims.all, (current) => {
        if (!created?.id) return current;
        const list = current || [];
        if (list.some((item: any) => item.id === created.id)) {
          return list.map((item: any) => item.id === created.id ? created : item);
        }
        return [created, ...list];
      });
      qc.invalidateQueries({ queryKey: queryKeys.customers.all });
      qc.invalidateQueries({ queryKey: queryKeys.vehicles.all });
      qc.invalidateQueries({ queryKey: queryKeys.jobOrders.all });
      toast.success("تم إنشاء المطالبة بنجاح");
    },
    onError: (e: any) => toast.error(e?.message === "claim_number_exists" ? (e?.existingClaimInactive ? "Claim number exists in an archived/deleted record. Open or restore the existing record, or use a different number." : "Claim number already exists. Open the existing record.") : e.message),
  });
}
export function useClaim(id: string | undefined) {
  return useQuery({
    queryKey: queryKeys.insuranceClaims.detail(id),
    enabled: !!id,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("insurance_claims" as any)
        .select(`
          *,
          customer:customers(name, phone, customer_code),
          vehicle:vehicles(brand, model, plate_number, plate_letters, plate_country, year, vin_number, vin, color, vehicle_cover_image_url, vehicle_thumbnail_url),
          job_order:job_orders!insurance_claims_job_order_id_fkey(order_number, status)
        `)
        .eq("id", id!)
        .single();
      if (error) throw error;
      return data as unknown as InsuranceClaim;
    },
  });
}

export function useUpdateClaim() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, updates }: { id: string; updates: Partial<ClaimInsert> }) => {
      const payload = sanitizeClaimWritePayload(updates as any);
      const { data, error } = await supabase
        .from("insurance_claims" as any)
        .update(payload)
        .eq("id", id)
        .select("*")
        .single();
      if (error) throw error;
      if (!(data as any)?.id) throw new Error("Claim update could not be verified");
      return data as unknown as InsuranceClaim;
    },
    onSuccess: (_d, vars) => {
      qc.setQueryData(queryKeys.insuranceClaims.detail(vars.id), _d);
      qc.setQueryData<InsuranceClaim[] | undefined>(queryKeys.insuranceClaims.all, (current) =>
        current?.map((claim) => claim.id === vars.id ? ({ ...claim, ...(_d as any) } as InsuranceClaim) : claim)
      );
      toast.success("تم حفظ التعديلات");
    },
    onError: (e: any) => toast.error(formatSupabaseNetworkError(e, "تعذر تحديث حالة المطالبة")),
  });
}

export function useUpdateClaimStatus(options: { notify?: boolean } = {}) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({
      id,
      status,
      approved_amount,
      rejection_reason,
      expected_status,
    }: {
      id: string;
      status: "pending" | "approved" | "rejected" | "paid" | "cancelled";
      approved_amount?: number;
      rejection_reason?: string;
      expected_status?: "pending" | "approved" | "rejected" | "paid" | "cancelled";
    }) => {
      const { data: current, error: currentError } = await supabase
        .from("insurance_claims" as any)
        .select("id,tenant_id,status,approved_amount,rejection_reason,deleted_at")
        .eq("id", id)
        .maybeSingle();
      if (currentError) throw new Error(formatSupabaseNetworkError(currentError, "تعذر قراءة المطالبة قبل تحديث الحالة"));
      if (!(current as any)?.id) throw new Error("Claim was not found in Supabase");
      if ((current as any).deleted_at) throw new Error("Cannot update a deleted claim");
      if (expected_status && (current as any).status !== expected_status) throw new Error("CLAIM_STATUS_CHANGED");

      const updates: any = { status };
      if (status === "approved") {
        updates.approved_at = new Date().toISOString();
        if (approved_amount !== undefined) updates.approved_amount = approved_amount;
      }
      if (status === "paid") updates.paid_at = new Date().toISOString();
      if ((status === "rejected" || status === "cancelled") && rejection_reason) {
        updates.rejection_reason = rejection_reason;
      }

      let write = supabase
        .from("insurance_claims" as any)
        .update(updates)
        .eq("id", id);
      // Optional compare-and-set for reviewed approvals; a competing action
      // cannot be silently overwritten between the fresh read and this write.
      if (expected_status) write = write.eq("tenant_id", (current as any).tenant_id).eq("status", expected_status);
      const { data: updated, error } = await write
        .select("id,tenant_id,status,approved_amount,approved_at,rejection_reason,paid_at")
        .single();
      if (error) throw new Error(formatSupabaseNetworkError(error, "تعذر تحديث حالة المطالبة"));
      if (!(updated as any)?.id || (updated as any).status !== status) throw new Error("Claim status update could not be verified");
      try {
        const { error: auditError } = await supabase.from("claim_audit_logs").insert({
          tenant_id: (updated as any).tenant_id || (current as any).tenant_id,
          claim_id: id,
          action: status === "approved" ? "claim_approved" : "claim_status_changed",
          category: "workflow",
          details: {
            from: (current as any).status,
            to: status,
            approved_amount: (updated as any).approved_amount ?? null,
            rejection_reason: rejection_reason ?? null,
          },
        });
        if (auditError) console.warn("[claim status audit] skipped", auditError.message);
      } catch (auditError: any) {
        console.warn("[claim status audit] skipped", auditError?.message || auditError);
      }

      // قيد محاسبي عند الاعتماد
      if (status === "approved") {
        try {
          const { data: claim, error: claimReadError } = await supabase
          .from("insurance_claims" as any)
          .select("claim_number, insurance_company, approved_amount, estimated_amount, approved_at, created_at")
          .eq("id", id)
          .maybeSingle();
          if (claimReadError) console.warn("[claim approval accounting read] skipped", claimReadError.message);
        const c = claim as any;
        if (c) {
          const amt = Number(c.approved_amount) || Number(c.estimated_amount) || 0;
          postInsuranceClaimApproval({
            claimId: id,
            claimNumber: c.claim_number,
            date: c.approved_at ?? c.created_at ?? new Date().toISOString(),
            amount: amt,
            companyName: c.insurance_company ?? "شركة تأمين",
          });
        }
        } catch (accountingError: any) {
          console.warn("[claim approval accounting] skipped", accountingError?.message || accountingError);
        }
      }
      if (status === "rejected" || status === "cancelled") removeInsuranceClaimJournal(id);
      return updated;
    },
    onSuccess: (_data, vars) => {
      qc.setQueryData(queryKeys.insuranceClaims.detail(vars.id), (current: any) => ({ ...(current || {}), ...(_data as any) }));
      qc.invalidateQueries({ queryKey: queryKeys.insuranceClaims.all });
      // Approval triggers update the canonical visit and linked order as well.
      // Own-action freshness must not depend on a live WebSocket connection.
      qc.invalidateQueries({ queryKey: ["vehicle_visit"] });
      qc.invalidateQueries({ queryKey: ["job_orders"] });
      if (options.notify !== false) toast.success("تم تحديث حالة المطالبة");
    },
    onError: (e: any) => { if (options.notify !== false) toast.error(e.message); },
  });
}

export function useDeleteClaim() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      // Non-destructive archive: preserve invoices, payments, estimates, work orders, and files.
      const { data: claim, error: claimError } = await supabase
        .from("insurance_claims" as any)
        .select("id, tenant_id, claim_number, auto_job_order_id, job_order_id, status, notes")
        .eq("id", id)
        .maybeSingle();
      if (claimError) throw claimError;
      if (!claim) throw new Error("Claim not found");
      const c: any = claim;
      const archivedAt = new Date().toISOString();

      const audit = async (action: string, details: Record<string, any>) => {
        try {
          await supabase.from("claim_audit_logs" as any).insert({
            tenant_id: c?.tenant_id,
            claim_id: id,
            action,
            category: "delete_policy",
            details,
            created_at: archivedAt,
          });
        } catch (e: any) {
          console.warn("[claim archive audit]", e?.message);
        }
      };

      const joIds = [c?.auto_job_order_id, c?.job_order_id].filter(Boolean) as string[];
      for (const joId of joIds) {
        try {
          const { error } = await supabase
            .from("job_orders")
            .update({ archived_at: archivedAt, deleted_at: archivedAt, deleted_by: null } as any)
            .eq("id", joId);
          if (error && /deleted_at|archived_at|deleted_by|column/i.test(String((error as any).message || ""))) {
            const { error: fallbackError } = await supabase
              .from("job_orders")
              .update({ archived_at: archivedAt } as any)
              .eq("id", joId);
            if (fallbackError) console.warn("[claim archive] job_orders fallback", fallbackError.message);
          } else if (error) {
            console.warn("[claim archive] job_orders", error.message);
          }
        } catch (e: any) { console.warn("[cascade] job_orders", e?.message); }
      }

      // Keep historical accounting entries out of active operational summaries.
      try {
        removeInsuranceClaimJournal(id);
      } catch (e: any) { console.warn("[cascade] journal", e?.message); }

      const archiveNote = `Archived from UI on ${archivedAt}. Related invoices, payments, estimates, work orders, files, and audit records were preserved.`;
      const nextNotes = [String(c?.notes || "").trim(), archiveNote].filter(Boolean).join("\n");
      let updatePayload: any = {
        status: "cancelled",
        deleted_at: archivedAt,
        rejection_reason: "Archived from UI without deleting related records",
        notes: nextNotes,
        updated_at: archivedAt,
      };
      let { data: updated, error } = await supabase
        .from("insurance_claims" as any)
        .update(updatePayload)
        .eq("id", id)
        .select("*")
        .maybeSingle();
      if (error && /rejection_reason|notes|column/i.test(String((error as any).message || ""))) {
        updatePayload = { status: "cancelled", updated_at: archivedAt };
        ({ data: updated, error } = await supabase
          .from("insurance_claims" as any)
          .update(updatePayload)
          .eq("id", id)
          .select("*")
          .maybeSingle());
      }
      if (error) throw error;

      await audit("claim_archived_non_destructive", {
        previous_status: c?.status,
        deleted_at: archivedAt,
        financial_records_preserved: true,
        work_orders_archived: joIds,
      });
      return updated ?? { ...c, ...updatePayload };
    },
    onSuccess: (updated: any) => {
      if (updated?.id) qc.setQueryData(queryKeys.insuranceClaims.detail(updated.id), updated);
      qc.invalidateQueries({ queryKey: queryKeys.insuranceClaims.all });
      qc.invalidateQueries({ queryKey: queryKeys.insuranceInvoices.all });
      qc.invalidateQueries({ queryKey: queryKeys.insuranceEstimates.all });
      qc.invalidateQueries({ queryKey: queryKeys.claimPayments.all });
      qc.invalidateQueries({ queryKey: queryKeys.jobOrders.all });
      toast.success("تمت أرشفة المطالبة بدون حذف السجلات المالية أو التشغيلية");
    },
    onError: (e: any) => toast.error(e.message),
  });
}

// Helper hooks for dropdowns
export function useCustomers() {
  return useQuery({
    queryKey: queryKeys.customers.all,
    queryFn: async () => {
      const tenantId = await getCurrentTenantId();
      if (!tenantId) throw new Error("TENANT_NOT_FOUND");
      const { data, error } = await supabase
        .from("customers")
        .select("id, name, phone, customer_code")
        .eq("tenant_id", tenantId)
        .is("deleted_at", null)
        .order("name");
      if (error) throw error;
      return data;
    },
  });
}

export function useVehiclesByCustomer(customerId: string | null) {
  type CustomerVehicleRow = {
    id: string;
    brand: string | null;
    model: string | null;
    plate_number: string | null;
    year: number | null;
    vin_number?: string | null;
    vehicle_cover_image_url?: string | null;
    vehicle_thumbnail_url?: string | null;
  };
  return useQuery<CustomerVehicleRow[]>({
    queryKey: queryKeys.vehicles.byCustomer(customerId),
    enabled: !!customerId,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("vehicles" as any)
        .select("id, brand, model, plate_number, year, vin_number, vehicle_cover_image_url, vehicle_thumbnail_url")
        .eq("customer_id", customerId!);
      if (error) throw error;
      return ((data || []) as unknown) as CustomerVehicleRow[];
    },
  });
}

export function useJobOrders() {
  return useQuery({
    queryKey: queryKeys.jobOrders.all,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("job_orders")
        .select("id, order_number, customer_id, vehicle_id, status")
        .order("created_at", { ascending: false });
      if (error) throw error;
      return data;
    },
  });
}

