import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import { isGeneratedColumnWriteError, sanitizeInvoiceGeneratedWritePayload } from "@/lib/supabasePayload";
import { queryKeys } from "@/lib/queryKeys";
import { useTranslation } from "react-i18next";
import { correctIssuedInvoiceNumber, invoiceNumberCorrectionError } from "@/lib/invoiceNumberCorrection";
import { insuranceInvoiceError, readActiveClaimInsuranceInvoice } from "@/lib/insuranceInvoiceEligibility";

export interface InsuranceInvoice {
  id: string;
  tenant_id: string;
  claim_id: string;
  covered_claim_ids?: string[];
  invoice_number: string;
  insurance_company_id: string | null;
  insurance_company_name: string;
  vehicle_make: string | null;
  vehicle_model: string | null;
  vehicle_plate: string | null;
  subtotal: number;
  vat: number;
  total: number;
  paid_amount: number;
  settlement_discount_amount?: number;
  status: "issued" | "partial" | "paid" | "overdue" | "cancelled";
  pdf_url: string | null;
  invoice_date: string | null;
  issued_at: string;
  last_payment_date: string | null;
  due_date: string | null;
  notes: string | null;
  lpo_number: string | null;
  items: Array<{ description: string; quantity: number; unit_price: number }>;
  created_at: string;
  updated_at: string;
}

export interface InsuranceInvoiceInsert {
  tenant_id: string;
  claim_id: string;
  covered_claim_ids?: string[];
  insurance_company_id?: string | null;
  insurance_company_name: string;
  vehicle_make?: string | null;
  vehicle_model?: string | null;
  vehicle_plate?: string | null;
  subtotal: number;
  vat: number;
  total: number;
  paid_amount?: number;
  status?: "issued" | "partial" | "paid" | "overdue" | "cancelled";
  pdf_url?: string | null;
  invoice_date?: string | null;
  issued_at?: string;
  due_date?: string | null;
  notes?: string | null;
  lpo_number?: string | null;
  items?: Array<{ description: string; quantity: number; unit_price: number }>;
  /** مفتاح إيدمبوتنسي لمنع تكرار الفاتورة عند إعادة الإرسال */
  idempotency_key?: string | null;
}

export function useInsuranceInvoices() {
  return useQuery({
    queryKey: queryKeys.insuranceInvoices.all,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("insurance_invoices" as any)
        .select("*")
        .order("invoice_date", { ascending: false, nullsFirst: false })
        .order("issued_at", { ascending: false });
      if (error) throw error;
      return (data || []) as unknown as InsuranceInvoice[];
    },
  });
}
async function readInvoiceForRequest(tenantId: string, requestKey: string): Promise<InsuranceInvoice | null> {
  const { data, error } = await supabase
    .from("insurance_invoices" as any)
    .select("*")
    .eq("tenant_id", tenantId)
    .eq("idempotency_key", requestKey)
    .neq("status", "cancelled")
    .maybeSingle();
  if (error) throw error;
  return data as unknown as InsuranceInvoice | null;
}

export async function createInsuranceInvoice(inv: InsuranceInvoiceInsert): Promise<InsuranceInvoice> {
  // A request key coordinates retries of this write. The database claim lock
  // separately prevents new requests from duplicating any active invoice.
  const requestKey = inv.idempotency_key || `insurance-issue:${crypto.randomUUID()}`;
  if (inv.idempotency_key) {
    const retry = await readInvoiceForRequest(inv.tenant_id, requestKey);
    if (retry) return retry;
  }
  if (await readActiveClaimInsuranceInvoice(inv.claim_id)) {
    throw new Error("INSURANCE_INVOICE_ALREADY_EXISTS");
  }

  const issuedAt = inv.issued_at || new Date().toISOString();
  const payload = {
    ...inv,
    invoice_date: inv.invoice_date || issuedAt.slice(0, 10),
    idempotency_key: requestKey,
    invoice_number: "",
  };
  let { data, error } = await supabase
    .from("insurance_invoices" as any)
    .insert(payload as any)
    .select()
    .single();
  if (error && isGeneratedColumnWriteError(error)) {
    ({ data, error } = await supabase
      .from("insurance_invoices" as any)
      .insert(sanitizeInvoiceGeneratedWritePayload(payload) as any)
      .select()
      .single());
  }
  if (error) {
    if (error.code === "23505") {
      const retry = await readInvoiceForRequest(inv.tenant_id, requestKey);
      if (retry) return retry;
    }
    throw error;
  }

  const saved = data as unknown as InsuranceInvoice | null;
  if (!saved?.id || !saved.invoice_number || saved.claim_id !== inv.claim_id) {
    throw new Error("INSURANCE_INVOICE_SAVE_NOT_CONFIRMED");
  }
  return saved;
}

export function useCreateInsuranceInvoice() {
  const qc = useQueryClient();
  const { i18n } = useTranslation();
  return useMutation({
    mutationFn: createInsuranceInvoice,

    onSuccess: () => {
      qc.invalidateQueries({ queryKey: queryKeys.insuranceInvoices.all });
      qc.invalidateQueries({ queryKey: queryKeys.insuranceClaims.all });
      qc.invalidateQueries({ queryKey: ["claim_active_invoice"] });
      toast.success("تم إصدار الفاتورة");
    },
    onError: (e) => toast.error(insuranceInvoiceError(e, i18n.language.startsWith("en"))),
  });
}

export function useUpdateInsuranceInvoice() {
  const qc = useQueryClient();
  const { i18n } = useTranslation();
  return useMutation({
    mutationFn: async ({ id, updates }: { id: string; updates: Partial<InsuranceInvoiceInsert> }) => {
      const payload = updates as any;
      if (Object.prototype.hasOwnProperty.call(payload, "invoice_number")) {
        throw new Error("تصحيح رقم الفاتورة يتطلب مسار التصحيح المعتمد، ولا يُحفظ مع التعديلات العادية.");
      }
      let { data, error } = await supabase
        .from("insurance_invoices" as any)
        .update(payload)
        .eq("id", id)
        .select("id")
        .single();
      if (error && isGeneratedColumnWriteError(error)) {
        ({ data, error } = await supabase
          .from("insurance_invoices" as any)
          .update(sanitizeInvoiceGeneratedWritePayload(payload) as any)
          .eq("id", id)
          .select("id")
          .single());
      }
      if (error) throw error;
      if (!data || (data as unknown as { id: string }).id !== id) {
        throw new Error("لم تؤكد قاعدة البيانات حفظ الفاتورة. أعد فتحها وتحقق قبل المتابعة.");
      }
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: queryKeys.insuranceInvoices.all });
      toast.success("تم تحديث الفاتورة");
    },
    onError: (e) => toast.error(insuranceInvoiceError(e, i18n.language.startsWith("en"))),
  });
}

export function useCorrectHistoricalInsuranceInvoiceNumber() {
  const qc = useQueryClient();
  const { i18n } = useTranslation();
  return useMutation({
    mutationFn: async ({ id, oldNumber, newNumber, reason }: {
      id: string; oldNumber: string; newNumber: string; reason: string;
    }) => {
      const { data, error } = await (supabase as any).rpc(
        "correct_historical_insurance_invoice_number",
        {
          p_invoice_id: id,
          p_expected_old_number: oldNumber,
          p_new_number: newNumber,
          p_reason: reason,
        },
      );
      if (error) throw error;
      const result = Array.isArray(data) ? data[0] : data;
      if (result?.invoice_id !== id || result?.invoice_number !== newNumber.trim().toUpperCase()) {
        throw new Error("لم تؤكد قاعدة البيانات تصحيح رقم الفاتورة. أعد فتحها وتحقق قبل المتابعة.");
      }
      return result as { invoice_id: string; invoice_number: string };
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: queryKeys.insuranceInvoices.all });
      qc.invalidateQueries({ queryKey: queryKeys.insuranceClaims.all });
      qc.invalidateQueries({ queryKey: queryKeys.claimPayments.all });
      qc.invalidateQueries({ queryKey: queryKeys.reportCenter.all });
      qc.invalidateQueries({ queryKey: queryKeys.reports.all });
      toast.success("تم تصحيح رقم الفاتورة وتسجيله في سجل التدقيق");
    },
    onError: (error) => toast.error(invoiceNumberCorrectionError(error, i18n.language === "ar")),
  });
}
export function useCorrectIssuedInsuranceInvoiceNumber() {
  const qc = useQueryClient();
  const { i18n } = useTranslation();
  return useMutation({
    mutationFn: async ({ id, oldNumber, newNumber, reason }: {
      id: string; oldNumber: string; newNumber: string; reason: string;
    }) => correctIssuedInvoiceNumber({
      sourceTable: "insurance_invoices", id,
      expectedOldNumber: oldNumber, newNumber, reason,
    }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: queryKeys.insuranceInvoices.all });
      qc.invalidateQueries({ queryKey: queryKeys.insuranceClaims.all });
      qc.invalidateQueries({ queryKey: queryKeys.claimPayments.all });
      qc.invalidateQueries({ queryKey: queryKeys.reportCenter.all });
      qc.invalidateQueries({ queryKey: queryKeys.reports.all });
      toast.success(i18n.language === "ar"
        ? "تم تصحيح رقم الفاتورة وتسجيل الرقم السابق في التدقيق"
        : "Invoice number corrected; the previous number is retained in the audit trail");
    },
    onError: (error) => toast.error(invoiceNumberCorrectionError(error, i18n.language === "ar")),
  });
}
