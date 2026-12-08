import { useQuery, useMutation, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import { isGeneratedColumnWriteError, sanitizeInvoiceGeneratedWritePayload } from "@/lib/supabasePayload";
import { queryKeys } from "@/lib/queryKeys";
import { useTranslation } from "react-i18next";
import { correctIssuedInvoiceNumber, invoiceNumberCorrectionError } from "@/lib/invoiceNumberCorrection";
import { insuranceInvoiceError, readActiveClaimInsuranceInvoice } from "@/lib/insuranceInvoiceEligibility";
import { insuranceInvoiceCorrectionMessage, parseReplacementItems, toBaiza, type ReplacementItem } from "@/lib/insuranceInvoiceCorrection";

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

export interface InsuranceInvoiceCorrectionContext {
  is_locked: boolean;
  can_replace: boolean;
  subtotal: number | string | null;
  reason: string | null;
}

export function useInsuranceInvoiceCorrectionContext(invoiceId?: string) {
  return useQuery({
    queryKey: [...queryKeys.insuranceInvoices.all, "correction_context", invoiceId],
    enabled: !!invoiceId,
    queryFn: async (): Promise<InsuranceInvoiceCorrectionContext> => {
      const { data, error } = await supabase.rpc("get_insurance_invoice_correction_context" as never, {
        p_invoice_id: invoiceId,
      } as never);
      if (error) throw error;
      const context = data as unknown as InsuranceInvoiceCorrectionContext | null;
      if (!context || typeof context.is_locked !== "boolean" || typeof context.can_replace !== "boolean"
        || (context.can_replace && (context.subtotal == null || toBaiza(context.subtotal) === null))) {
        throw new Error("INSURANCE_INVOICE_CORRECTION_NOT_CONFIRMED");
      }
      return context;
    },
  });
}

type InsuranceInvoiceCorrectionSnapshot = {
  items: ReplacementItem[] | null;
  subtotal: number | null;
  vat: number | null;
  total: number | null;
};

export type InsuranceInvoiceAmendment = {
  amendment_number: string;
  created_at: string;
  reason: string;
  before: InsuranceInvoiceCorrectionSnapshot;
  after: InsuranceInvoiceCorrectionSnapshot;
};

export type InsuranceInvoiceCorrectionReplacement = Pick<InsuranceInvoice, "id" | "invoice_number" | "updated_at" | "items">;

export type InsuranceInvoiceSameNumberContext = {
  mode: "reverse" | "amend" | null;
  reason: string | null;
  subtotal: number | string | null;
  replacement: InsuranceInvoiceCorrectionReplacement | null;
  amendments: InsuranceInvoiceAmendment[];
};

const sameNumberUnconfirmed = "INSURANCE_INVOICE_SAME_NUMBER_NOT_CONFIRMED";

export function useInsuranceInvoiceSameNumberContext(invoiceId?: string) {
  return useQuery({
    queryKey: [...queryKeys.insuranceInvoices.all, "same_number_context", invoiceId],
    enabled: !!invoiceId,
    retry: false,
    queryFn: async (): Promise<InsuranceInvoiceSameNumberContext> => {
      const { data, error } = await supabase.rpc("get_insurance_invoice_same_number_context" as never, {
        p_invoice_id: invoiceId,
      } as never);
      if (error) throw error;
      const context = data as unknown as InsuranceInvoiceSameNumberContext | null;
      if (!context || !Array.isArray(context.amendments)
        || ![null, "reverse", "amend"].includes(context.mode)
        || (context.mode !== null && (context.subtotal == null || toBaiza(context.subtotal) === null))
        || (context.mode === "reverse" && (!context.replacement?.id
          || !context.replacement.invoice_number || !context.replacement.updated_at))
        || (context.mode === "amend" && context.replacement !== null)) {
        throw new Error(sameNumberUnconfirmed);
      }
      return context;
    },
  });
}

type InsuranceInvoiceSameNumberCorrection = {
  id: string;
  invoice_number: string;
  status: "issued";
  claim_id: string;
  cancelled_replacement_id: string | null;
  cancelled_replacement_number: string | null;
  amendment_number: string;
};

function refreshInvoiceCorrectionQueries(qc: QueryClient, claimId: string) {
  return Promise.all([
    qc.invalidateQueries({ queryKey: queryKeys.insuranceInvoices.all }),
    qc.invalidateQueries({ queryKey: queryKeys.insuranceClaims.all }),
    qc.invalidateQueries({ queryKey: queryKeys.claimPayments.all }),
    qc.invalidateQueries({ queryKey: queryKeys.claimAudit(claimId) }),
    qc.invalidateQueries({ queryKey: queryKeys.claimAuditFull(claimId) }),
    qc.invalidateQueries({ queryKey: ["claim_active_invoice"] }),
    qc.invalidateQueries({ queryKey: ["insurance_accounting"] }),
    qc.invalidateQueries({ queryKey: queryKeys.reportCenter.all }),
    qc.invalidateQueries({ queryKey: queryKeys.reports.all }),
  ]);
}

export function useCorrectInsuranceInvoiceSameNumber() {
  const qc = useQueryClient();
  const { i18n } = useTranslation();
  return useMutation({
    mutationFn: async ({ invoice, replacement, reason, items, confirmed }: {
      invoice: InsuranceInvoice;
      replacement: InsuranceInvoiceCorrectionReplacement | null;
      reason: string;
      items: ReplacementItem[];
      confirmed: boolean;
    }): Promise<InsuranceInvoiceSameNumberCorrection> => {
      const expected = parseReplacementItems(items.map(({ description, quantity, unit_price }) => ({
        description, quantity: String(quantity), unit_price: String(unit_price),
      })));
      if (!expected) throw new Error("INSURANCE_INVOICE_CORRECTION_ITEMS_INVALID");
      const { data, error } = await supabase.rpc("correct_insurance_invoice_same_number" as never, {
        p_invoice_id: invoice.id,
        p_expected_updated_at: invoice.updated_at,
        p_expected_replacement_updated_at: replacement?.updated_at ?? null,
        p_reason: reason.trim(),
        p_items: expected.items,
        p_confirm_unshared: confirmed,
      } as never);
      if (error) throw error;

      const result = data as unknown as InsuranceInvoiceSameNumberCorrection | null;
      if (!result || result.id !== invoice.id || result.invoice_number !== invoice.invoice_number
        || result.claim_id !== invoice.claim_id || result.status !== "issued" || !result.amendment_number
        || result.cancelled_replacement_id !== (replacement?.id ?? null)
        || result.cancelled_replacement_number !== (replacement?.invoice_number ?? null)) {
        throw new Error(sameNumberUnconfirmed);
      }
      const { data: saved, error: readError } = await supabase.from("insurance_invoices")
        .select("id, invoice_number, claim_id, status, items, subtotal, vat, total")
        .eq("tenant_id", invoice.tenant_id)
        .in("id", replacement ? [invoice.id, replacement.id] : [invoice.id]);
      const original = saved?.find((row) => row.id === invoice.id);
      const cancelledReplacement = saved?.find((row) => row.id === replacement?.id);
      const savedItems = original?.items as unknown as ReplacementItem[] | null;
      const itemsMatch = Array.isArray(savedItems) && savedItems.length === expected.items.length
        && expected.items.every((item, index) => savedItems[index]?.description === item.description
          && savedItems[index].quantity === item.quantity
          && savedItems[index].unit_price === item.unit_price);
      if (readError || original?.invoice_number !== invoice.invoice_number || original?.claim_id !== invoice.claim_id
        || original?.status !== "issued" || !itemsMatch || toBaiza(original.subtotal) !== expected.subtotal
        || toBaiza(original.vat) !== expected.vat || toBaiza(original.total) !== expected.total
        || (replacement && (cancelledReplacement?.status !== "cancelled"
          || cancelledReplacement.invoice_number !== replacement.invoice_number || cancelledReplacement.claim_id !== invoice.claim_id))) {
        throw new Error(sameNumberUnconfirmed);
      }
      return result;
    },
    onSettled: (_, __, { invoice }) => refreshInvoiceCorrectionQueries(qc, invoice.claim_id),
    onSuccess: ({ invoice_number, cancelled_replacement_number }) => {
      const isAr = i18n.language.startsWith("ar");
      if (cancelled_replacement_number) {
        toast.success(isAr
          ? `أُعيدت الفاتورة ${invoice_number} وأُلغيت الفاتورة البديلة ${cancelled_replacement_number}`
          : `Invoice ${invoice_number} restored and replacement ${cancelled_replacement_number} cancelled`);
      } else {
        toast.success(isAr
          ? `تم حفظ تصحيح الفاتورة ${invoice_number} بنفس الرقم`
          : `Correction saved on invoice ${invoice_number} with its original number`);
      }
    },
    onError: (error) => toast.error(insuranceInvoiceCorrectionMessage(error, !i18n.language.startsWith("ar"))),
  });
}

type InsuranceInvoiceReplacement = {
  id: string;
  invoice_number: string;
  original_invoice_id: string;
  original_invoice_number: string;
};

export function useReplaceInsuranceInvoice() {
  const qc = useQueryClient();
  const { i18n } = useTranslation();
  return useMutation({
    mutationFn: async ({ invoice, reason, items, confirmed }: {
      invoice: InsuranceInvoice;
      reason: string;
      items: ReplacementItem[];
      confirmed: boolean;
    }): Promise<InsuranceInvoiceReplacement> => {
      const { data, error } = await supabase.rpc("replace_issued_insurance_invoice" as never, {
        p_invoice_id: invoice.id,
        p_expected_updated_at: invoice.updated_at,
        p_reason: reason.trim(),
        p_items: items,
        p_confirm_unshared: confirmed,
      } as never);
      if (error) throw error;

      const result = data as unknown as InsuranceInvoiceReplacement | null;
      if (!result?.id || result.id === invoice.id || !result.invoice_number
        || result.invoice_number === invoice.invoice_number || result.original_invoice_id !== invoice.id
        || result.original_invoice_number !== invoice.invoice_number) {
        throw new Error("INSURANCE_INVOICE_CORRECTION_NOT_CONFIRMED");
      }
      const { data: saved, error: readError } = await supabase.from("insurance_invoices")
        .select("id, invoice_number, claim_id, status")
        .eq("tenant_id", invoice.tenant_id)
        .in("id", [invoice.id, result.id]);
      const original = saved?.find((row) => row.id === invoice.id);
      const replacement = saved?.find((row) => row.id === result.id);
      if (readError || original?.invoice_number !== invoice.invoice_number || original.status !== "cancelled"
        || replacement?.claim_id !== invoice.claim_id || replacement.invoice_number !== result.invoice_number
        || replacement.status !== "issued") {
        throw new Error("INSURANCE_INVOICE_CORRECTION_NOT_CONFIRMED");
      }
      return result;
    },
    onSettled: (_, __, { invoice }) => refreshInvoiceCorrectionQueries(qc, invoice.claim_id),
    onSuccess: ({ invoice_number }) => toast.success(i18n.language.startsWith("ar")
      ? `تم إصدار فاتورة التأمين البديلة ${invoice_number}`
      : `Replacement insurance invoice ${invoice_number} issued`),
    onError: (error) => toast.error(insuranceInvoiceCorrectionMessage(error, !i18n.language.startsWith("ar"))),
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
