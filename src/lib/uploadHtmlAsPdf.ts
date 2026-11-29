// رفع مستند المطالبة إلى Storage كـ PDF حقيقي (وليس HTML خام)
// + تسجيله في claim_audit_logs كـ "document_generated"
// PDF يفتح مباشرة في المتصفح والجوال — يدعم المعاينة inline والتنزيل والمشاركة عبر واتساب.

import { supabase } from "@/integrations/supabase/client";
import { generatePdfFromHtml } from "./htmlToPdf";
import { isUuid } from "@/lib/uuid";
import { getClaimEstimateNumberState, hashClaimEstimateContent, recordClaimEstimateDocument } from "@/lib/claimEstimateLifecycle";

export type ClaimDocCategory =
  | "claim_estimate"   // تقدير المطالبة
  | "tax_invoice"      // فاتورة ضريبية
  | "delivery_proof"   // محضر تسليم
  | "cancelled_delivery_proof" // تسليم المركبة بعد إلغاء المطالبة
  | "inspection"       // تقرير فحص
  | "claim_summary";   // ملخص المطالبة

export interface SaveClaimDocOpts {
  claimId: string;
  category: ClaimDocCategory;
  fileBaseName: string;          // مثلاً: "TaxInvoice-INS-INV-00001"
  htmlContent: string;
  meta?: Record<string, any>;    // إضافات تُحفظ في details
}

async function recordGeneratedClaimMedia(params: {
  tenantId: string;
  claimId: string;
  path: string;
  url: string;
  category: ClaimDocCategory;
  fileName: string;
  mimeType: string;
  userId?: string | null;
}) {
  try {
    const { data: claim } = await supabase
      .from("insurance_claims" as any)
      .select("id,vehicle_id,job_order_id,auto_job_order_id")
      .eq("id", params.claimId)
      .eq("tenant_id", params.tenantId)
      .maybeSingle();
    const c = claim as any;
    await supabase.from("vehicle_media" as any).upsert({
      tenant_id: params.tenantId,
      claim_id: params.claimId,
      vehicle_id: c?.vehicle_id || null,
      work_order_id: c?.job_order_id || c?.auto_job_order_id || null,
      storage_bucket: "insurance-docs",
      storage_path: params.path,
      public_url: params.url || null,
      media_type: "document",
      category: params.category,
      file_name: params.fileName,
      mime_type: params.mimeType,
      source: "generated_claim_document",
      uploaded_by: params.userId || null,
      uploaded_at: new Date().toISOString(),
    } as any, { onConflict: "tenant_id,storage_bucket,storage_path" });
  } catch (error) {
    console.warn("record generated claim media failed", error);
  }
}

/**
 * يحوّل HTML المستند إلى PDF حقيقي عبر html2canvas، يرفعه إلى bucket: insurance-docs
 * يُنشئ سجل في claim_audit_logs مع category + file_path + details + mime_type
 * يعيد public URL للوصول السريع (يفتح مباشرة في المتصفح/الجوال).
 */
export async function saveClaimDocument(opts: SaveClaimDocOpts): Promise<{
  url: string;
  path: string;
} | null> {
  try {
    const { data: tenantId } = await supabase.rpc("get_user_tenant_id");
    if (!tenantId) return null;
    if (!isUuid(opts.claimId)) return null;

    const isCanonicalEstimate = opts.category === "claim_estimate";
    const estimateNumber = isCanonicalEstimate ? await getClaimEstimateNumberState(opts.claimId) : null;
    if (estimateNumber && (!estimateNumber.number || estimateNumber.historical_conflict
      || estimateNumber.number !== opts.meta?.estimate_number)) {
      throw new Error("CLAIM_ESTIMATE_NUMBER_INVALID_OR_CONFLICT");
    }
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const safeName = opts.fileBaseName.replace(/[^A-Za-z0-9._-]/g, "_");
    // Keep each estimate revision as its own immutable file. The claim's
    // storage pointer and document picker identify the current revision.
    const contentHash = isCanonicalEstimate ? await hashClaimEstimateContent(opts.htmlContent) : null;
    const path = isCanonicalEstimate
      ? `${tenantId}/${opts.claimId}/${opts.category}/estimate-${contentHash}.pdf`
      : `${tenantId}/${opts.claimId}/${opts.category}/${stamp}-${safeName}.pdf`;

    async function uploadImmutable(path: string, body: Blob, contentType: string) {
      const bucket = supabase.storage.from("insurance-docs");
      const { error } = await bucket.upload(path, body, { upsert: false, contentType });
      // A retry of the same revision can reuse its file. Read-back is
      // mandatory before an existing object is treated as a success.
      if (error && !(isCanonicalEstimate && String((error as { statusCode?: string }).statusCode) === "409")) throw error;
      const { data, error: readError } = await bucket.createSignedUrl(path, 60 * 60 * 24 * 7);
      if (readError || !data?.signedUrl) throw readError || new Error("CLAIM_DOCUMENT_READBACK_FAILED");
      return data.signedUrl;
    }

    // توليد PDF حقيقي من HTML (بدون تنزيل تلقائي)
    let blob: Blob;
    try {
      blob = await generatePdfFromHtml({
        htmlContent: opts.htmlContent,
        fileName: safeName,
        download: false,
        margins: { top: 0, right: 0, bottom: 0, left: 0 },
      });
    } catch (pdfErr) {
      // fallback: ارفع HTML الأصلي إذا تعذّر تحويل PDF
      console.warn("PDF generation failed, falling back to HTML:", pdfErr);
      const htmlBlob = new Blob([opts.htmlContent], { type: "text/html;charset=utf-8" });
      const fallbackPath = path.replace(/\.pdf$/i, ".html");
      const url = await uploadImmutable(fallbackPath, htmlBlob, "text/html");
      const { data: userRes } = await supabase.auth.getUser();
      if (isCanonicalEstimate) {
        await recordClaimEstimateDocument({
          claimId: opts.claimId,
          htmlContent: opts.htmlContent,
          storagePath: fallbackPath,
          estimateNumber: String(opts.meta?.estimate_number || "") || null,
        });
      }
      await supabase.from("claim_audit_logs").insert({
        tenant_id: tenantId as string,
        claim_id: opts.claimId,
        user_id: userRes?.user?.id ?? null,
        action: "document_generated",
        category: opts.category,
        file_path: fallbackPath,
        details: {
          url,
          file_name: `${safeName}.html`,
          mime_type: "text/html",
          ...(opts.meta || {}),
        },
      } as any);
      await recordGeneratedClaimMedia({
        tenantId: tenantId as string,
        claimId: opts.claimId,
        path: fallbackPath,
        url,
        category: opts.category,
        fileName: `${safeName}.html`,
        mimeType: "text/html",
        userId: userRes?.user?.id ?? null,
      });
      return { url, path: fallbackPath };
    }

    const url = await uploadImmutable(path, blob, "application/pdf");

    // سجل تدقيق
    const { data: userRes } = await supabase.auth.getUser();
    if (isCanonicalEstimate) {
      await recordClaimEstimateDocument({
        claimId: opts.claimId,
        htmlContent: opts.htmlContent,
        storagePath: path,
        estimateNumber: String(opts.meta?.estimate_number || "") || null,
      });
    }
    await supabase.from("claim_audit_logs").insert({
      tenant_id: tenantId as string,
      claim_id: opts.claimId,
      user_id: userRes?.user?.id ?? null,
      action: "document_generated",
      category: opts.category,
      file_path: path,
      details: {
        url,
        file_name: `${safeName}.pdf`,
        mime_type: "application/pdf",
        ...(opts.meta || {}),
      },
    } as any);
    await recordGeneratedClaimMedia({
      tenantId: tenantId as string,
      claimId: opts.claimId,
      path,
      url,
      category: opts.category,
      fileName: `${safeName}.pdf`,
      mimeType: "application/pdf",
      userId: userRes?.user?.id ?? null,
    });

    return { url, path };
  } catch (e) {
    console.warn("saveClaimDocument exception", e);
    return null;
  }
}

const CAT_LABELS_AR: Record<ClaimDocCategory, string> = {
  claim_estimate: "تقدير المطالبة",
  tax_invoice: "فاتورة ضريبية",
  delivery_proof: "محضر تسليم",
  cancelled_delivery_proof: "تسليم مركبة بعد إلغاء المطالبة",
  inspection: "تقرير فحص",
  claim_summary: "ملخص المطالبة",
};
const CAT_LABELS_EN: Record<ClaimDocCategory, string> = {
  claim_estimate: "Claim Estimate",
  tax_invoice: "Tax Invoice",
  delivery_proof: "Delivery Proof",
  cancelled_delivery_proof: "Cancelled Claim Vehicle Handover",
  inspection: "Inspection Report",
  claim_summary: "Claim Summary",
};
export const claimDocLabel = (c: ClaimDocCategory, lang: "ar" | "en" = "ar") =>
  (lang === "ar" ? CAT_LABELS_AR : CAT_LABELS_EN)[c] || c;
