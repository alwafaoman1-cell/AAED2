import { supabase } from "@/integrations/supabase/client";
import type { InsuranceInvoice } from "@/hooks/useInsuranceInvoices";

export interface InsuranceBillingEvidence {
  amount: number;
  subtotal: number;
  vat: number;
  total: number;
  delivery_at: string;
  lpo_number: string | null;
}

const invoiceErrors: Record<string, readonly [string, string]> = {
  INSURANCE_INVOICE_CLAIM_IDENTITY_REQUIRED: ["تحقق من ربط العميل والمركبة بالمطالبة.", "Verify the customer and vehicle linked to the claim."],
  INSURANCE_INVOICE_APPROVAL_REQUIRED: ["يجب اعتماد المطالبة قبل إصدار الفاتورة.", "Approve the claim before issuing an invoice."],
  INSURANCE_INVOICE_DELIVERY_REQUIRED: ["سجّل التسليم النهائي للمركبة قبل إصدار الفاتورة.", "Record the vehicle's final delivery before issuing an invoice."],
  INSURANCE_INVOICE_LPO_REQUIRED: ["سجّل رقم LPO أو أرفق مستند LPO قبل إصدار الفاتورة.", "Record the LPO number or attach the LPO before issuing an invoice."],
  INSURANCE_INVOICE_APPROVED_AMOUNT_REQUIRED: ["لا يوجد مبلغ معتمد قابل للفوترة.", "There is no approved amount to invoice."],
  INSURANCE_INVOICE_COMPANY_MISMATCH: ["يجب أن تكون جميع المطالبات لشركة التأمين نفسها.", "All claims must belong to the same insurer."],
  INSURANCE_INVOICE_ALREADY_EXISTS: ["توجد فاتورة نشطة للمطالبة.", "The claim already has an active invoice."],
  INSURANCE_INVOICE_AMOUNT_MISMATCH: ["تغيّر المبلغ المعتمد. حدّث بيانات المطالبة قبل إصدار الفاتورة.", "The approved amount changed. Refresh the claim before issuing the invoice."],
  INSURANCE_INVOICE_BILLING_AMOUNTS_UNAVAILABLE: ["تعذّر قراءة صافي الفاتورة والضريبة والإجمالي من سجل المطالبة.", "Could not read the invoice subtotal, VAT and total from the claim."],
  INSURANCE_INVOICE_BILLING_EVIDENCE_IMMUTABLE: ["المبلغ والبنود وشركة التأمين ومرجع LPO مثبتة في سجل إصدار الفاتورة.", "Amounts, line items, insurer and LPO are fixed in the invoice's issuance record."],
  INSURANCE_INVOICE_GROUP_KEY_MISMATCH: ["تغيّرت المطالبات المجمّعة. أعد تحديد المجموعة قبل إصدار الفاتورة.", "The grouped claims changed. Select the group again before issuing the invoice."],
};

export function insuranceInvoiceError(error: unknown, isEnglish = false) {
  const message = String((error as { message?: string } | null)?.message || error || "");
  const translation = Object.entries(invoiceErrors).find(([code]) => message.includes(code))?.[1];
  return translation?.[isEnglish ? 1 : 0] || message || (isEnglish ? "Could not issue the insurance invoice." : "تعذر إصدار فاتورة التأمين.");
}

export async function readInsuranceBillingEvidence(claimId: string): Promise<InsuranceBillingEvidence> {
  const { data, error } = await supabase.rpc("get_claim_insurance_billing_evidence" as never, { p_claim_id: claimId } as never);
  if (error) throw error;
  const evidence = data as unknown as InsuranceBillingEvidence | null;
  if (!evidence || ![evidence.subtotal, evidence.vat, evidence.total].every(Number.isFinite)) {
    throw new Error("INSURANCE_INVOICE_BILLING_AMOUNTS_UNAVAILABLE");
  }
  return evidence;
}

export async function readActiveClaimInsuranceInvoice(claimId: string): Promise<InsuranceInvoice | null> {
  const { data, error } = await supabase
    .rpc("get_active_claim_insurance_invoice" as never, { p_claim_id: claimId } as never)
    .maybeSingle();
  if (error) throw error;
  return data as unknown as InsuranceInvoice | null;
}
