// إجراءات جماعية للمطالبات — فوترة + تغيير حالات + تحقق ذكي
// Single Source of Truth: يحترم القاعدة "فاتورة واحدة فقط لكل مطالبة" عبر useCreateInsuranceInvoice
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import type { InsuranceClaim } from "@/hooks/useInsuranceClaims";
import { sendWhatsAppMessage } from "@/lib/partsWhatsApp";
import { isWhatsAppDraft, whatsAppText } from "@/lib/messaging/whatsappDraft";
import { addMoney } from "@/lib/money";
import { createInsuranceInvoice } from "@/hooks/useInsuranceInvoices";
import { insuranceInvoiceError, readActiveClaimInsuranceInvoice, readInsuranceBillingEvidence, type InsuranceBillingEvidence } from "@/lib/insuranceInvoiceEligibility";

export interface BulkInvoiceReport {
  created: number;
  skipped: Array<{ claim_number: string; reason: string }>;
  errors: Array<{ claim_number: string; error: string }>;
}

/**
 * تحقق ذكي: هل المطالبة جاهزة لإصدار فاتورة ضريبية؟
 * - حالة = delivered
 * - مبلغ معتمد > 0
 * - بيانات العميل والمركبة موجودة
 */
export function validateClaimForInvoicing(c: InsuranceClaim): string | null {
  if (c.status !== "approved" && c.status !== "paid") return "المطالبة غير معتمدة";
  if (!c.delivered_at && !c.vehicle_delivered_at) return "لم تُسلَّم بعد";
  if (!c.customer_id || !c.vehicle_id) return "بيانات العميل أو المركبة ناقصة";
  return null;
}

interface BillableClaim {
  claim: InsuranceClaim;
  evidence: InsuranceBillingEvidence;
}

async function getBillableClaims(claims: InsuranceClaim[], report: BulkInvoiceReport): Promise<BillableClaim[]> {
  const eligible: BillableClaim[] = [];
  for (const claim of new Map(claims.map((claim) => [claim.id, claim])).values()) {
    try {
      const active = await readActiveClaimInsuranceInvoice(claim.id);
      if (active) {
        report.skipped.push({ claim_number: claim.claim_number, reason: `فاتورة موجودة #${active.invoice_number}` });
        continue;
      }
      eligible.push({ claim, evidence: await readInsuranceBillingEvidence(claim.id) });
    } catch (error) {
      const reason = insuranceInvoiceError(error);
      if ((error as { message?: string })?.message?.startsWith("INSURANCE_INVOICE_")) {
        report.skipped.push({ claim_number: claim.claim_number, reason });
      } else {
        report.errors.push({ claim_number: claim.claim_number, error: reason });
      }
    }
  }
  return eligible;
}

async function issueBulkInvoice(group: BillableClaim[], tenantId: string, report: BulkInvoiceReport) {
  const first = group[0].claim;
  const bundled = group.length > 1;
  const subtotal = addMoney(...group.map(({ evidence }) => evidence.subtotal));
  const vat = addMoney(...group.map(({ evidence }) => evidence.vat));
  const total = addMoney(...group.map(({ evidence }) => evidence.total));
  const issuedAt = group.map(({ evidence }) => evidence.delivery_at).sort().at(-1)!;
  const items = group.map(({ claim, evidence }) => ({
    description: `خدمات إصلاح بموجب المطالبة ${claim.claim_number}${evidence.lpo_number ? ` · LPO ${evidence.lpo_number}` : ""}`,
    quantity: 1,
    unit_price: evidence.subtotal,
  }));
  try {
    await createInsuranceInvoice({
      tenant_id: tenantId,
      claim_id: first.id,
      covered_claim_ids: bundled ? group.map(({ claim }) => claim.id) : undefined,
      insurance_company_id: first.insurance_company_id,
      insurance_company_name: first.insurance_company,
      vehicle_make: bundled ? null : (first as any).vehicle_make ?? first.vehicle?.brand ?? null,
      vehicle_model: bundled ? null : (first as any).vehicle_model ?? first.vehicle?.model ?? null,
      vehicle_plate: bundled ? `جماعي · ${group.length} مطالبة` : (first as any).vehicle_plate ?? first.vehicle?.plate_number ?? null,
      subtotal,
      vat,
      total,
      status: "issued",
      invoice_date: issuedAt.slice(0, 10),
      issued_at: issuedAt,
      lpo_number: group[0].evidence.lpo_number,
      items,
      notes: bundled ? `فاتورة جماعية لمطالبات: ${group.map(({ claim }) => claim.claim_number).join(", ")}` : null,
    });
    report.created++;
  } catch (error) {
    const reason = insuranceInvoiceError(error);
    for (const { claim } of group) {
      if ((error as { code?: string; message?: string })?.code === "23505" ||
        (error as { message?: string })?.message === "INSURANCE_INVOICE_ALREADY_EXISTS") {
        report.skipped.push({ claim_number: claim.claim_number, reason });
      } else {
        report.errors.push({ claim_number: claim.claim_number, error: reason });
      }
    }
  }
}

/**
 * إنشاء فاتورة ضريبية منفصلة لكل مطالبة محددة.
 * تاريخ الإصدار = تاريخ تسليم المطالبة الأصلي (للمطالبات القديمة).
 */
export async function bulkCreateSeparateInvoices(
  claims: InsuranceClaim[],
  tenantId: string,
): Promise<BulkInvoiceReport> {
  const report: BulkInvoiceReport = { created: 0, skipped: [], errors: [] };
  for (const claim of await getBillableClaims(claims, report)) {
    await issueBulkInvoice([claim], tenantId, report);
  }

  return report;
}

/** تحديث حالة عدة مطالبات دفعة واحدة. */
export async function bulkUpdateStatus(
  claimIds: string[],
  status: "pending" | "approved" | "rejected" | "paid" | "cancelled" | "delivered",
): Promise<{ updated: number; errors: number }> {
  const now = new Date().toISOString();
  // Delivery requires one signed handover record per vehicle and cannot be a bulk action.
  if (status === "delivered") {
    toast.error("تسليم المركبة يتطلب نموذج خروج وتوقيعًا مستقلًا لكل مطالبة");
    return { updated: 0, errors: claimIds.length };
  }

  const updates: any = { status };
  if (status === "approved") updates.approved_at = now;
  if (status === "paid") updates.paid_at = now;

  const { error, count } = await supabase
    .from("insurance_claims" as any)
    .update(updates, { count: "exact" })
    .in("id", claimIds);

  if (error) {
    toast.error(error.message);
    return { updated: 0, errors: claimIds.length };
  }
  return { updated: count ?? claimIds.length, errors: 0 };
}

/** أرشفة (إلغاء ناعم) — يعتمد على وضع الحالة = cancelled. */
export async function bulkArchive(claimIds: string[]) {
  return bulkUpdateStatus(claimIds, "cancelled");
}

// ============================================================
// Phase 2/3: Grouped invoicing, duplicates, CSV export, WhatsApp
// ============================================================

/**
 * إنشاء فاتورة جماعية واحدة لكل شركة تأمين (multi-line items).
 * يجمع المطالبات المؤهلة (delivered + لا فاتورة نشطة) ثم ينشئ فاتورة لكل شركة.
 */
export async function bulkCreateGroupedInvoices(
  claims: InsuranceClaim[],
  tenantId: string,
): Promise<BulkInvoiceReport> {
  const report: BulkInvoiceReport = { created: 0, skipped: [], errors: [] };
  const groups = new Map<string, BillableClaim[]>();
  for (const billable of await getBillableClaims(claims, report)) {
    const { claim } = billable;
    const key = claim.insurance_company_id || `name:${claim.insurance_company.trim().toLowerCase()}`;
    const group = groups.get(key) || [];
    group.push(billable);
    groups.set(key, group);
  }

  for (const group of groups.values()) {
    await issueBulkInvoice(group, tenantId, report);
  }

  return report;
}

/** كشف التكرار بين المطالبات المحددة (نفس مركبة + نفس شركة تأمين + تاريخ متقارب). */
export function bulkDetectDuplicates(claims: InsuranceClaim[]): Array<{ key: string; claims: InsuranceClaim[] }> {
  const map = new Map<string, InsuranceClaim[]>();
  for (const c of claims) {
    const plate = ((c as any).vehicle_plate ?? c.vehicle?.plate_number ?? "").trim().toLowerCase();
    const company = (c.insurance_company_id || c.insurance_company || "").trim().toLowerCase();
    const day = (c.incident_date || c.created_at || "").slice(0, 10);
    if (!plate || !company) continue;
    const key = `${plate}|${company}|${day}`;
    if (!map.has(key)) map.set(key, []);
    map.get(key)!.push(c);
  }
  return Array.from(map.entries())
    .filter(([, arr]) => arr.length > 1)
    .map(([key, arr]) => ({ key, claims: arr }));
}

/** تصدير المطالبات المحددة إلى CSV (يتعامل مع Excel بدعم BOM). */
export function bulkExportClaimsCSV(claims: InsuranceClaim[]) {
  const headers = [
    "claim_number", "insurance_company", "customer", "plate", "make", "model",
    "estimated_amount", "approved_amount", "status", "delivered_at", "incident_date", "created_at",
  ];
  const rows = claims.map((c) => [
    c.claim_number,
    c.insurance_company || "",
    c.customer?.name || "",
    (c as any).vehicle_plate || c.vehicle?.plate_number || "",
    (c as any).vehicle_make || c.vehicle?.brand || "",
    (c as any).vehicle_model || c.vehicle?.model || "",
    c.estimated_amount ?? 0,
    c.approved_amount ?? 0,
    c.status,
    (c as any).delivered_at || "",
    c.incident_date || "",
    c.created_at,
  ]);
  const esc = (v: any) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const csv = "\uFEFF" + [headers, ...rows].map((r) => r.map(esc).join(",")).join("\n");
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `claims-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(url);
  toast.success(`تم تصدير ${claims.length} مطالبة`);
}

/** Each manual draft needs a separate confirmation in WhatsApp. */
export async function bulkOpenWhatsAppToCustomers(
  claims: InsuranceClaim[],
  buildMessage: (c: InsuranceClaim) => string,
) {
  let sent = 0;
  let failed = 0;
  let skipped = 0;
  for (const c of claims) {
    const phone = c.customer?.phone?.trim();
    if (!phone) { skipped++; continue; }
    try {
      const result = await sendWhatsAppMessage({
        message: buildMessage(c),
        phone,
        insuranceClaimId: c.id,
        customerId: c.customer_id || undefined,
        recipientName: c.customer?.name,
        recipientType: "customer",
      });
      if (isWhatsAppDraft(result)) continue;
      if (["sent", "delivered", "read"].includes(result.status || "")) sent++;
      else failed++;
    } catch {
      failed++;
    }
  }
  if (sent) toast.success(whatsAppText(`تم إرسال ${sent} رسالة واتساب`, `Sent ${sent} WhatsApp messages`));
  if (skipped) toast.warning(whatsAppText(`تم تخطي ${skipped} مطالبة بدون رقم هاتف`, `Skipped ${skipped} claims without phone numbers`));
  if (failed) toast.warning(whatsAppText(`تعذّر تأكيد إرسال ${failed} رسالة`, `Could not confirm sending ${failed} messages`));
}

/** عرض ملخّص تقرير الفوترة كـ toast واحد. */
export function reportInvoicingResult(report: BulkInvoiceReport) {
  const parts: string[] = [];
  if (report.created) parts.push(`✅ تم إصدار ${report.created} فاتورة`);
  if (report.skipped.length) parts.push(`⏭️ تم تخطي ${report.skipped.length}`);
  if (report.errors.length) parts.push(`❌ ${report.errors.length} أخطاء`);
  const msg = parts.join(" · ") || "لم يتم إصدار أي فاتورة";

  if (report.created > 0) {
    toast.success(msg, {
      description: report.skipped.length
        ? `مُتخطى: ${report.skipped.slice(0, 3).map((s) => `${s.claim_number} (${s.reason})`).join("، ")}${report.skipped.length > 3 ? "..." : ""}`
        : undefined,
      duration: 6000,
    });
  } else {
    toast.warning(msg, {
      description: report.skipped.length
        ? report.skipped.slice(0, 3).map((s) => `${s.claim_number}: ${s.reason}`).join("\n")
        : undefined,
      duration: 6000,
    });
  }
}
